import * as vscode from 'vscode';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { OnlineAccessError } from '@codesys-anywhere/core';
import { tr } from './ui/language';

// Only the extension sees the input. Never use webview messages, command-line
// arguments, stdout or the workspace transport for these two fields.
const sender=String.raw`
$ErrorActionPreference='Stop'
Add-Type -Namespace CA -Name Pipe -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)]
public static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle h, out uint pid);
'@
$pipe=[IO.Pipes.NamedPipeClientStream]::new('.', 'ca-@PIPE@', [IO.Pipes.PipeDirection]::Out,
    [IO.Pipes.PipeOptions]::None, [Security.Principal.TokenImpersonationLevel]::Identification)
try {
    $pipe.Connect(2500)
    [uint32]$ownerId=0
    if (![CA.Pipe]::GetNamedPipeServerProcessId($pipe.SafePipeHandle,[ref]$ownerId) -or $ownerId -ne @PID@) { exit 2 }
    $ide=[Diagnostics.Process]::GetProcessById($ownerId)
    if ($ide.ProcessName -ne 'CODESYS' -or $ide.SessionId -ne [Diagnostics.Process]::GetCurrentProcess().SessionId) { exit 3 }
    $inputBytes=[IO.MemoryStream]::new()
    [Console]::OpenStandardInput().CopyTo($inputBytes)
    $pipe.Write($inputBytes.GetBuffer(),0,$inputBytes.Length)
    $pipe.WaitForPipeDrain()
} finally {
    if ($inputBytes) { [Array]::Clear($inputBytes.GetBuffer(),0,$inputBytes.Length); $inputBytes.Dispose() }
    $pipe.Dispose()
}
`;

export function initialStrength(user:string,value:string) {
  if(!user.trim() || [...value].length<8 || user.toLowerCase()===value.toLowerCase() ||
    !/[A-Z]/.test(value) || !/[a-z]/.test(value) || !/[0-9]/.test(value) || !/[^A-Za-z0-9\s]/.test(value))return 'weak';
  return [...value].length>=12?'strong':'fair';
}

export async function enterDeviceCredentials(label:string, pipe:string, pid:number, current:()=>boolean, canSetup=false) {
  if(process.platform!=='win32' || !process.env.SystemRoot || !/^[0-9a-f]{32}$/.test(pipe) ||
      !Number.isSafeInteger(pid) || pid<=0)throw new OnlineAccessError('PROMPT_INVALID');
  const token=new vscode.CancellationTokenSource();
  const timeout=setTimeout(()=>token.cancel(),80000);
  let setup=false;
  const check=()=>{
    if(token.token.isCancellationRequested || !current() || !vscode.workspace.isTrusted)
      throw new OnlineAccessError('PROMPT_CANCELLED');
  };
  const ask=async(prompt:string,password:boolean,validate?:(s:string)=>vscode.InputBoxValidationMessage|string|undefined)=>{
    check();
    const value=await vscode.window.showInputBox({
      title:tr(setup?'Create first administrator':'Device login')+' · '+label,ignoreFocusOut:true,password,
      prompt:tr(prompt),validateInput:s=>!s || s.length>1024 || s.includes('\0') || (!password && !s.trim())
        ?tr('Enter 1–1024 characters.'):validate?.(s),
    },token.token);
    check();
    if(!value)throw new OnlineAccessError('PROMPT_CANCELLED');
    return value;
  };
  try {
    if(canSetup){
      const action=await vscode.window.showQuickPick([
        {label:tr('Sign in with an existing account'),setup:false},
        {label:tr('Create first administrator'),description:tr('Only for an uninitialized device'),setup:true},
      ],{title:tr('Device login')+' · '+label,ignoreFocusOut:true},token.token);
      if(!action)throw new OnlineAccessError('PROMPT_CANCELLED');
      setup=action.setup;
    }
    const user=await ask('Device username',false);
    const password=await ask(setup?'New password · Device rules may be stricter':'Password for this device only',true,
      setup?s=>{
        const score=initialStrength(user,s);
        if(score==='weak')return tr('Choose at least 8 characters with uppercase, lowercase, a digit and a symbol. Avoid the username.');
        return {message:tr(score==='strong'?'Strength · Strong':'Strength · Fair. Consider 12 or more characters.'),
          severity:vscode.InputBoxValidationSeverity.Info};
      }:undefined);
    if(setup){
      await ask('Confirm new password',true,s=>s===password?undefined:tr('Passwords do not match.'));
      const confirm=tr('Create first administrator');
      const decision=await vscode.window.showWarningMessage(tr('Enable device user management and create its first administrator?'),
        {modal:true,detail:label+'\n'+tr('This changes device access. No application download or start.')},confirm);
      if(decision!==confirm)throw new OnlineAccessError('PROMPT_CANCELLED');
    }
    check();
    const payload=Buffer.from(JSON.stringify(setup?[user,password,'initial-confirmed']:[user,password]),'utf8');
    try {
      if(payload.length>8192)throw new OnlineAccessError('PROMPT_INVALID');
      const command=sender.replace('@PIPE@',pipe).replace('@PID@',String(pid));
      const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
      await new Promise<void>((resolve,reject)=>{
        const child=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',
          Buffer.from(command,'utf16le').toString('base64')],{
          windowsHide:true,stdio:['pipe','ignore','ignore'],timeout:8000,cwd:process.env.SystemRoot,
        });
        const fail=()=>reject(new OnlineAccessError('PROMPT_UNAVAILABLE'));
        child.once('error',fail);
        child.stdin.once('error',fail);
        child.once('close',code=>code===0?resolve():fail());
        child.stdin.end(payload);
      });
    } finally { payload.fill(0); }
  } finally {
    clearTimeout(timeout);
    token.dispose();
  }
}
