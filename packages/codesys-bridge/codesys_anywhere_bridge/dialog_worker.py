# -*- coding: utf-8 -*-
"""Start the workspace's dialog worker outside the UI-thread daemon."""
from __future__ import print_function
import os
import uuid


def start(agent):
    from System import Environment
    from System.Diagnostics import Process, ProcessStartInfo
    from System.IO import File, FileAttributes
    folder = os.path.join(agent.transport_dir, 'dialogs')
    if not os.path.isdir(folder):
        os.makedirs(folder)
    for part in (agent.meta_dir, agent.transport_dir, folder):
        if int(File.GetAttributes(part)) & int(FileAttributes.ReparsePoint):
            raise ValueError('Invalid dialog transport')
    session = uuid.uuid4().hex
    script = File.ReadAllText(os.path.join(os.path.dirname(__file__), 'dialogMonitor.ps1'))
    exe = os.path.join(Environment.SystemDirectory, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    info = ProcessStartInfo(exe)
    info.UseShellExecute = False
    info.CreateNoWindow = True
    info.WorkingDirectory = Environment.SystemDirectory
    # Only the bundled program goes into the command. Never interpolate paths,
    # button labels, or requests from the transport into the command string.
    info.Arguments = '-NoLogo -NoProfile -NonInteractive -Command "' + script.replace('"', '\\"') + '"'
    info.EnvironmentVariables['CA_DIALOG_PID'] = str(os.getpid())
    info.EnvironmentVariables['CA_DIALOG_DIR'] = folder
    info.EnvironmentVariables['CA_DIALOG_SESSION'] = session
    child = Process.Start(info)
    agent.dialog_session = session

    def stop():
        agent.dialog_session = None
        try:
            if not child.HasExited:
                child.Kill()
        except Exception:
            pass
        finally:
            child.Dispose()
            for suffix in ('.json', '.request', '.view'):
                try:
                    os.remove(os.path.join(folder, session + suffix))
                except OSError:
                    pass
    return stop
