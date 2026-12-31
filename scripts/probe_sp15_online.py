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


def inspect_identity(report, apps, contract, project, empty_guid):
    """Compare a single manual simulation login without exposing identifiers."""
    report["stage"] = "no_active_application"
    if project is None:
        return
    active = project.active_application
    if active is None:
        return
    active_guid = str(active.guid).strip("{}").lower()
    if not active_guid or active_guid == str(empty_guid):
        return
    report["stage"] = "device_unresolved"
    devices = [node for node in project.get_children(False)
               if any(str(child.guid).strip("{}").lower() == active_guid
                      for child in node.get_children(True))]
    if len(devices) != 1:
        return
    # On SP15 this is a method, not a property named simulation_mode.
    mode = devices[0].get_simulation_mode()
    report["simulation"] = mode if isinstance(mode, bool) else None
    if mode is not True:
        report["stage"] = "simulation_not_confirmed"
        return
    if apps.Length != 1:
        report["stage"] = "no_login" if apps.Length == 0 else "ambiguous_login"
        return

    report["stage"] = "check_identity"
    def read(name):
        return contract.GetProperty(name).GetValue(apps[0], None)

    matches = str(read("ApplicationGuid")).strip("{}").lower() == active_guid
    report["applicationMatches"] = matches
    if not matches:
        report["stage"] = "application_mismatch"
        return
    report["loggedIn"] = read("IsLoggedIn") is True
    if not report["loggedIn"]:
        report["stage"] = "session_unconfirmed"
        return

    # SP15 simulation can report a negative session ID and empty build IDs
    # even when a matching application is logged in. Do not infer freshness.
    sid = int(read("ApplicationSessionId"))
    report["sessionIdKind"] = "negative" if sid < 0 else "positive" if sid > 0 else "zero"
    for name in ("CodeId", "DataId"):
        value = read(name)
        report[name[0].lower() + name[1:] + "Set"] = value is not None and value != empty_guid
    report["stage"] = "application_matched"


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
    from scriptengine import projects
    inspect_identity(report, apps, app, projects.primary, System.Guid.Empty)


def main():
    report = {"stage": "requires_sp15_ide", "programVerified": False, "variableReadAuthorized": False}
    if sys.platform == "cli":
        try:
            probe(report)
        except Exception as exc:
            report["errorType"] = type(exc).__name__
    print(json.dumps(report, sort_keys=True, ensure_ascii=True))


main()
