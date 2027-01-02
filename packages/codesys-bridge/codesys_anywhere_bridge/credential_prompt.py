# -*- coding: utf-8 -*-
"""One-shot, local Windows credential prompt. Never put input in queue messages."""
from __future__ import unicode_literals

import base64
import json
import os
import time
import uuid

from .read_grant import _require

try:
    text = unicode
except NameError:
    text = str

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
    $u=ReadField 'Username / 用户名'
    if (!$u) { exit 2 }
    $p=ReadField 'Password / 密码'
    if (!$p) { exit 2 }
    $bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -InputObject @($u,$p)))
    $pipe.Write($bytes,0,$bytes.Length)
    $pipe.Flush()
    $pipe.WaitForPipeDrain()
} finally {
    if ($bytes) { [Array]::Clear($bytes,0,$bytes.Length) }
    $u=$p=$null
    $pipe.Dispose()
}
"""


def _console(pipe_id, label):
    from System import Environment
    from System.Diagnostics import Process, ProcessStartInfo
    safe_label = base64.b64encode(label.encode("utf-8")).decode("ascii")
    script = _TERMINAL.replace("@ID@", pipe_id).replace("@TARGET@", safe_label)
    exe = os.path.join(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe")
    info = ProcessStartInfo(exe, "-NoLogo -NoProfile -EncodedCommand " +
                            base64.b64encode(script.encode("utf-16le")).decode("ascii"))
    info.WorkingDirectory = Environment.SystemDirectory
    info.UseShellExecute = True
    return Process.Start(info)


class CredentialPrompt(object):
    def __init__(self, terminal, label):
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
                self.child = _console(self.pipe_id, label)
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
        _require(isinstance(fields, list) and len(fields) == 2 and all(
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
