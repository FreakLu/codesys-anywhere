# -*- coding: utf-8 -*-
"""Manual SP15 probe. In an isolated IDE run this script before and after
manually logging into Simulation. Compare the JSON in the script output.
No application names, GUIDs, paths or variable values are printed.
"""
from __future__ import print_function

import json
import sys


def describe(contract):
    """Inspect public signatures, never invoke discovered members."""
    result = {}
    for iface in [contract] + list(contract.GetInterfaces()):
        signatures = set()
        for method in iface.GetMethods():
            name = method.Name.lower()
            if name.startswith(("set_", "add_", "remove_")):
                continue
            if any(key in name for key in (
                "guid", "application", "project", "simulation", "loggedin",
                "monitor", "readvalue", "readvariable", "device", "session",
                "program", "checksum", "symbol", "instance", "target",
            )):
                signatures.add(str(method))
        if signatures:
            result[str(iface.FullName)] = sorted(signatures)
    return result


def probe(report):
    import clr
    import System
    from System.Diagnostics import Process
    from System.Reflection import BindingFlags

    report["stage"] = "version"
    info = Process.GetCurrentProcess().MainModule.FileVersionInfo
    version = (info.FileMajorPart, info.FileMinorPart, info.FileBuildPart, info.FilePrivatePart)
    report["version"] = ".".join(str(n) for n in version)
    if version[:3] != (3, 5, 15):
        return

    report["stage"] = "public_contract"
    prefix = "_3S.CoDeSys.Core."
    cores = [a for a in System.AppDomain.CurrentDomain.GetAssemblies()
             if a.GetName().Name == "Core" and a.GetType(prefix + "SystemInstances") is not None]
    if len(cores) != 1:
        return
    core = cores[0]
    app = core.GetType(prefix + "Online.IOnlineApplication")
    iface = core.GetType(prefix + "Online.IOnlineManager3")
    if app is None or iface is None or not app.IsInterface or not iface.IsInterface:
        return
    report["applicationApi"] = describe(app)
    report["managerApi"] = describe(iface)

    # Same read-only query as the Bridge write guard. Hidden logins count too.
    report["stage"] = "login_query"
    host = core.GetType(prefix + "SystemInstances")
    getter = host.GetProperty("OnlineMgrOrNull", BindingFlags.Public | BindingFlags.Static)
    if (getter is None or getter.GetGetMethod() is None or getter.GetIndexParameters().Length
            or getter.PropertyType.FullName != prefix + "Online.IOnlineManager"):
        return
    queries = [m for m in iface.GetMethods(BindingFlags.Public | BindingFlags.Instance)
               if m.Name == "GetLoggedInApplications" and not m.ContainsGenericParameters
               and m.ReturnType == app.MakeArrayType() and m.GetParameters().Length == 1]
    if len(queries) != 1:
        return
    param = queries[0].GetParameters()[0]
    if param.Name != "bIgnoreHidden" or param.ParameterType != clr.GetClrType(System.Boolean):
        return
    manager = getter.GetValue(None, None)
    if manager is None or not iface.IsInstanceOfType(manager):
        return
    apps = queries[0].Invoke(manager, System.Array[System.Object]([False]))
    if apps is None:
        return
    report["loginCount"] = int(apps.Length)
    report["stage"] = "metadata_only"


def main():
    report = {"stage": "requires_sp15_ide", "targetVerified": False}
    if sys.platform == "cli":
        try:
            probe(report)
        except Exception as exc:
            report["errorType"] = type(exc).__name__
    print(json.dumps(report, sort_keys=True, ensure_ascii=True))


main()
