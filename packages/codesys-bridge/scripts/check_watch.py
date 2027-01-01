# -*- coding: utf-8 -*-
"""Run manually from the IDE. Report API metadata only, without opening a project or a session."""
import json
import os
import sys
import System
from System.Diagnostics import Process
import scriptengine


def properties(contract, names):
    missing = []
    for name in names:
        try:
            prop = contract.GetProperty(name)
            if prop is not None and prop.GetGetMethod() is not None and not prop.GetIndexParameters().Length:
                continue
        except Exception:
            pass
        missing.append(name)
    return missing


def probe():
    system_api = getattr(scriptengine, "system", None)
    options = getattr(scriptengine, "OnlineChangeOption", globals().get("OnlineChangeOption"))
    result = {
        "scope": "metadata only; simulation reads and login not tested",
        "reportedVersion": str(getattr(system_api, "version", "") or "unknown"),
        "processBits": System.IntPtr.Size * 8,
        "keepOption": hasattr(options, "Keep"),
        "applicationFactory": callable(getattr(getattr(scriptengine, "online", None),
                                                "create_online_application", None)),
        "sessionQuerySignature": False,
    }
    try:
        info = Process.GetCurrentProcess().MainModule.FileVersionInfo
        result["binaryVersion"] = "%d.%d.%d.%d" % (info.FileMajorPart, info.FileMinorPart,
                                                    info.FileBuildPart, info.FilePrivatePart)
    except Exception:
        result["binaryVersion"] = "unknown"
    try:
        from codesys_anywhere_bridge.bridge_core import _bind_sp15_applications
        # Construct the query to validate its signature. Never invoke it.
        _, app = _bind_sp15_applications()
        result["sessionQuerySignature"] = True
        result["missingApplicationProperties"] = properties(app, (
            "IsLoggedIn", "ApplicationGuid", "ApplicationState", "OnlineDevice",
            "ApplicationSessionId", "CodeId", "DataId"))
        device = app.Assembly.GetType("_3S.CoDeSys.Core.Online.IOnlineDevice15")
        result["missingDeviceProperties"] = properties(device, (
            "AreStatusAndMonitoringUpdatesSuspended", "MonitoringIntervalTicks"))
    except Exception as exc:
        result["contractError"] = type(exc).__name__
    return result


folder = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, folder)
try:
    print(json.dumps(probe(), sort_keys=True))
finally:
    sys.path.remove(folder)
