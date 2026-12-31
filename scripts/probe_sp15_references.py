# -*- coding: utf-8 -*-
"""SP15 offline smoke probe for a synthetic Main program in an isolated copy.
Run in an open, compiled project. No Watch, online handle or value is created.
"""
from __future__ import print_function

import sys
import json

SIGNALS = ("Main.caSimEnable", "Main.caSimCounter", "Main.caSimWave", "Main.caSimMissing")


def resolve_references(project):
    import System
    import clr
    prefix = "_3S.CoDeSys.Core."
    cores = [a for a in System.AppDomain.CurrentDomain.GetAssemblies()
             if a.GetName().Name == "Core" and a.GetType(prefix + "SystemInstances") is not None]
    if len(cores) != 1 or project is None or project.active_application is None:
        return {"status": "unavailable"}
    core = cores[0]
    guid = System.Guid(str(project.active_application.guid))
    if guid == System.Guid.Empty:
        return {"status": "no_application"}
    host = core.GetType(prefix + "SystemInstances")
    contract = core.GetType(prefix + "LanguageModel.ILanguageModelManager")
    reference = core.GetType(prefix + "LanguageModel.IVarRef")
    manager = host.GetProperty("LanguageModelMgrOrNull").GetValue(None, None)
    if manager is None or not contract.IsInstanceOfType(manager):
        return {"status": "no_language_model"}
    string = clr.GetClrType(System.String)
    app_id = clr.GetClrType(System.Guid)
    # Distinguish missing model context from a missing symbol. Never retarget by name.
    lookup = contract.GetMethod("GetApplicationGuidByName", System.Array[System.Type]([string]))
    by_name = "unavailable"
    if lookup is not None:
        try:
            name = project.active_application.get_name()
            found = lookup.Invoke(manager, System.Array[System.Object]([name]))
            by_name = "same" if found == guid else "absent" if found == System.Guid.Empty else "different"
        except System.Exception as exc:
            by_name = str(exc.GetBaseException().GetType().FullName)
    results = {}
    for scope, types in (("qualified", [app_id, string]), ("scoped", [app_id, string, string])):
        method = contract.GetMethod("GetVarReference", System.Array[System.Type](types))
        if method is None or method.ReturnType != reference:
            results[scope] = "unsupported_signature"
            continue
        rows = {}
        results[scope] = rows
        for name in SIGNALS:
            args = [guid, name] if scope == "qualified" else [guid] + name.split(".", 1)
            try:
                ref = method.Invoke(manager, System.Array[System.Object](args))
                if ref is None:
                    rows[name] = "missing"
                elif reference.GetProperty("ApplicationGuid").GetValue(ref, None) != guid:
                    rows[name] = "wrong_application"
                else:
                    rows[name] = "matched"
            except System.Exception as exc:
                # Python's StandardError hides the underlying reflection failure.
                cause = exc.GetBaseException()
                rows[name] = {"exception": str(cause.GetType().FullName)}
                if cause.Message in (u"\u672a\u53d1\u73b0\u5e94\u7528\u7a0b\u5e8f", "Application not found"):
                    rows[name]["reason"] = "application_not_found"
    return {"status": "inspected", "modelApplicationByName": by_name, "references": results}


if __name__ == "__main__":
    if sys.platform == "cli":
        from scriptengine import projects
        print(json.dumps(resolve_references(projects.primary), sort_keys=True))
    else:
        print(json.dumps({"status": "requires_sp15_ide"}))
