# -*- coding: utf-8 -*-
"""One-shot, local Windows credential prompt. Never put input in queue messages."""
from __future__ import unicode_literals

import base64
import json
import os
import re
import time
import uuid

from .read_grant import _require

try:
    text = unicode
except NameError:
    text = str

def strong_initial_password(user, value):
    # Local baseline for a new administrator only. The Runtime can be stricter.
    return bool(user.strip() and len(value) >= 8 and value.lower() != user.lower() and
                all(re.search(pattern, value) for pattern in (r"[A-Z]", r"[a-z]", r"[0-9]", r"[^A-Za-z0-9\s]")))


# This fixed program runs in a separate console on the IDE desktop, even when
# MCP uses stdio over SSH. Only an encoded display label and pipe ID are substituted.
_TERMINAL = r"""
$ErrorActionPreference='Stop'
$host.UI.RawUI.WindowTitle='CODESYS Anywhere - Device login'
$pipe=[IO.Pipes.NamedPipeClientStream]::new('.', 'ca-@ID@', [IO.Pipes.PipeDirection]::Out,
    [IO.Pipes.PipeOptions]::None, [Security.Principal.TokenImpersonationLevel]::Identification)
function ReadField([string]$caption) {
    $s=Read-Host $caption -AsSecureString
    try { return [Net.NetworkCredential]::new('', $s).Password } finally { $s.Dispose() }
}
try {
    $pipe.Connect(3000)
    Write-Host 'CODESYS Anywhere | Device login / 设备登录'
    Write-Host ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('@TARGET@')))
    Write-Host 'No download or start. Enter a blank field to cancel. / 不下载或启动，留空取消。'
    $setup=$false
    if (@SETUP@) {
        Write-Host 'Existing account: Enter  /  First administrator: type NEW'
        Write-Host '已有账号按回车。仅首次启用设备用户管理时输入 NEW。'
        $choice=Read-Host 'Enter / NEW'
        if ($choice -ceq 'NEW') { $setup=$true } elseif ($choice) { exit 2 }
    }
    $u=ReadField 'Username / 用户名'
    if (!$u -or !$u.Trim()) { exit 2 }
    if ($setup) {
        Write-Host '8+ characters, A-Z, a-z, 0-9 and a symbol. Device rules may be stricter.'
        Write-Host '本地检查为至少 8 位，含大小写字母、数字和符号。设备可能要求更高。'
        while ($true) {
            $p=ReadField 'New password / 新密码'
            if (!$p) { exit 2 }
            if ($p.Length -lt 8 -or $p -eq $u -or $p -cnotmatch '[A-Z]' -or $p -cnotmatch '[a-z]' -or
                $p -notmatch '[0-9]' -or $p -notmatch '[^A-Za-z0-9\s]') {
                Write-Host 'Weak / 强度不足，请重新输入。'
                continue
            }
            if ($p.Length -ge 12) { Write-Host 'Strong / 较强' } else { Write-Host 'Fair / 合格，建议 12 位以上。' }
            $again=ReadField 'Confirm password / 确认密码'
            if (!$again) { exit 2 }
            if ([string]::Equals($p,$again,[StringComparison]::Ordinal)) { break }
            Write-Host 'Passwords differ / 两次密码不一致。'
        }
        Write-Host 'Enable user management and create the first administrator on this device?'
        Write-Host '将修改此设备的用户管理并创建首个管理员。请核对设备。'
        Write-Host ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('@TARGET@')))
        if ((Read-Host 'Type CREATE to confirm / 输入 CREATE 确认') -cne 'CREATE') { exit 2 }
        $values=@($u,$p,'initial-confirmed')
    } else {
        $p=ReadField 'Password / 密码'
        if (!$p) { exit 2 }
        $values=@($u,$p)
    }
    $bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -InputObject $values))
    $pipe.Write($bytes,0,$bytes.Length)
    $pipe.Flush()
    $pipe.WaitForPipeDrain()
} finally {
    if ($bytes) { [Array]::Clear($bytes,0,$bytes.Length) }
    $u=$p=$again=$values=$null
    $pipe.Dispose()
}
"""


def _console(pipe_id, label, can_setup):
    from System import Environment
    from System.Diagnostics import Process, ProcessStartInfo
    safe_label = base64.b64encode(label.encode("utf-8")).decode("ascii")
    script = _TERMINAL.replace("@ID@", pipe_id).replace("@TARGET@", safe_label)
    script = script.replace("@SETUP@", "$true" if can_setup else "$false")
    exe = os.path.join(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe")
    info = ProcessStartInfo(exe, "-NoLogo -NoProfile -EncodedCommand " +
                            base64.b64encode(script.encode("utf-16le")).decode("ascii"))
    info.WorkingDirectory = Environment.SystemDirectory
    info.UseShellExecute = True
    return Process.Start(info)


class CredentialPrompt(object):
    def __init__(self, terminal, label, can_setup=False):
        self.can_setup = can_setup
        import clr
        clr.AddReference("System.Core")
        from System import Array, Byte
        from System.IO.Pipes import (NamedPipeServerStream, PipeDirection, PipeTransmissionMode,
                                     PipeOptions, PipeSecurity, PipeAccessRule, PipeAccessRights)
        from System.Security.AccessControl import AccessControlType
        from System.Security.Principal import WindowsIdentity, SecurityIdentifier, WellKnownSidType
        self.token = str(uuid.uuid4())
        self.pipe_id = uuid.uuid4().hex
        self.started = time.time()
        self.child = None
        self.reading = None
        self.buffer = Array.CreateInstance(Byte, 8192)
        acl = PipeSecurity()
        acl.SetAccessRuleProtection(True, False)
        acl.AddAccessRule(PipeAccessRule(SecurityIdentifier(WellKnownSidType.NetworkSid, None),
                                         PipeAccessRights.FullControl, AccessControlType.Deny))
        acl.AddAccessRule(PipeAccessRule(WindowsIdentity.GetCurrent().User,
                                         PipeAccessRights.FullControl, AccessControlType.Allow))
        self.pipe = NamedPipeServerStream("ca-" + self.pipe_id, PipeDirection.In, 1,
                                          PipeTransmissionMode.Message, PipeOptions.Asynchronous,
                                          8192, 8192, acl)
        try:
            self.waiting = self.pipe.BeginWaitForConnection(None, None)
            if terminal:
                self.child = _console(self.pipe_id, label, can_setup)
                _require(self.child is not None, "PROMPT_UNAVAILABLE")
        except Exception:
            self.close()
            raise

    def expired(self):
        return not 0 <= time.time() - self.started < 90

    def pump(self):
        # Only poll completed .NET async handles. Never wait on the IDE's timer.
        if self.reading is None:
            if not self.waiting.IsCompleted:
                _require(not self.child or not self.child.HasExited, "PROMPT_UNAVAILABLE")
                return None
            self.pipe.EndWaitForConnection(self.waiting)
            self.reading = self.pipe.BeginRead(self.buffer, 0, self.buffer.Length, None, None)

    def take(self):
        from System.Text import Encoding
        self.pump()
        if self.reading is None or not self.reading.IsCompleted:
            return None
        count = self.pipe.EndRead(self.reading)
        _require(count > 0, "PROMPT_CANCELLED")
        _require(self.pipe.IsMessageComplete, "PROMPT_INVALID")
        fields = json.loads(Encoding.UTF8.GetString(self.buffer, 0, count))
        _require(isinstance(fields, list) and (len(fields) == 2 or (
            self.can_setup and len(fields) == 3 and fields[2] == "initial-confirmed")) and all(
            isinstance(v, (str, text)) and 0 < len(v) <= 1024 and "\x00" not in v for v in fields),
            "PROMPT_INVALID")
        return fields

    def close(self):
        from System import Array
        try:
            self.pipe.Dispose()
        finally:
            Array.Clear(self.buffer, 0, self.buffer.Length)
            if self.child is not None:
                try:
                    if not self.child.HasExited:
                        self.child.Kill()
                except Exception:
                    pass
                self.child.Dispose()
