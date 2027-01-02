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

export async function enterDeviceCredentials(label:string, pipe:string, pid:number, current:()=>boolean) {
  if(process.platform!=='win32' || !process.env.SystemRoot || !/^[0-9a-f]{32}$/.test(pipe) ||
      !Number.isSafeInteger(pid) || pid<=0)throw new OnlineAccessError('PROMPT_INVALID');
  const token=new vscode.CancellationTokenSource();
  const timeout=setTimeout(()=>token.cancel(),80000);
  const ask=async(password:boolean)=>{
    if(!current() || !vscode.workspace.isTrusted) throw new OnlineAccessError('PROMPT_CANCELLED');
    const value=await vscode.window.showInputBox({
      title:tr('Device login')+' · '+label, ignoreFocusOut:true,password,
      prompt:password ? tr('Password for this device only') : tr('Device username'),
      validateInput:s=>!s || s.length>1024 || s.includes('\0') ? tr('Enter 1–1024 characters.') : undefined,
    },token.token);
    if(!value || token.token.isCancellationRequested || !current() || !vscode.workspace.isTrusted)
      throw new OnlineAccessError('PROMPT_CANCELLED');
    return value;
  };
  try {
    const payload=Buffer.from(JSON.stringify([await ask(false),await ask(true)]),'utf8');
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
