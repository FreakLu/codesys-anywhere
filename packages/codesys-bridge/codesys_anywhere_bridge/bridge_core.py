# -*- coding: utf-8 -*-
"""
bridge_core.py - Core request processor for CODESYS Bridge.
CODESYS IronPython 2.7 and CPython 3.x.

Project writes require a verified offline IDE. Raw controller actions are rejected.
Interactive simulation actions and approved read sessions have separate handlers.
The latter cannot download, start or change values.
"""
from __future__ import print_function

import datetime
import hashlib
import io
import json
import os
import re
import shutil
import sys
import time
import traceback

from . import __build__, __device_scan__, __protocol_version__, __version__
from .xml_compat import (
    ZERO_GUID,
    canonical_section,
    detect_xml_format_from_file,
    normalize_guid,
    normalize_newlines,
)

BUILD_CATEGORY_GUID = "97F48D64-A2A3-4856-B640-75C046E37EA9"
TRANSPARENT_CONTAINERS = set(["plc logic", "plc 逻辑", "pous"])

BRIDGE_PROTOCOL_VERSION = __protocol_version__
BRIDGE_CAPABILITIES = (
    "sync_v1",
    "read_messages",
    "inspect_project",
    "project_tree_v1",
    "library_details",
    "plc_probe",
    "communication_info_v1",
    "device_editor_v1",
    __device_scan__,
    "editor_session_v1",
    "device_prompt_v1",
    "device_prompt_v2",
    "device_status_v1",
    "write_guard",
)

FORBIDDEN_PLC_ACTIONS = frozenset(
    [
        "login",
        "logout",
        "connect",
        "disconnect",
        "download",
        "online_change",
        "start_plc",
        "stop_plc",
        "reset_plc",
        "write_variable",
        "force_variable",
        "create_boot_app",
        "install_library",
    ]
)

TYPE_GUID_TO_KIND = {
    "2db5746d-d284-4425-9f7f-2663a34b0ebc": "DUT",
    "ffbfa93a-b94d-45fc-a329-229860183b1d": "GVL",
    "261bd6e6-249c-4232-bb6f-84c2fbeef430": "GVL",
    "3183921b-cc91-4712-9781-c3b6555122b5": "GVL",
    "8ac092e5-3128-4e26-9e7e-11016c6684f2": "ACTION",
    "f8a58466-d7f6-439f-bbb8-d4600e41d099": "METHOD",
    "5a3b8626-d3e9-4f37-98b5-66420063d91e": "PROPERTY",
    "792f2eb6-721e-4e64-ba20-bc98351056db": "PROPERTY",
    "28747452-a93d-4b34-8d05-d2c6018edd7d": "PROPERTY",
    "738bea1e-99bb-4f04-90bb-a7a567e74e3a": "FOLDER",
}


class AgentError(Exception):
    def __init__(self, code, message):
        super(AgentError, self).__init__(message)
        self.code = code
        self.message = message


def atomic_write_json(target_path, payload):
    folder = os.path.dirname(os.path.abspath(target_path))
    if folder and not os.path.isdir(folder):
        os.makedirs(folder)
    tmp_path = "{0}.{1}.tmp".format(target_path, os.getpid())
    serialized = json.dumps(payload, ensure_ascii=False, indent=2)
    if not isinstance(serialized, type(u"")):
        serialized = serialized.decode("utf-8")
    with io.open(tmp_path, "w", encoding="utf-8") as handle:
        handle.write(serialized + u"\n")

    if hasattr(os, "replace"):
        os.replace(tmp_path, target_path)
    elif os.path.exists(target_path):
        # IronPython 2 has no os.replace. Do not unlink a live heartbeat
        # while the extension and MCP are reading it.
        from System.IO import File
        File.Replace(tmp_path, target_path, None)
    else:
        os.rename(tmp_path, target_path)


def read_json_file(path):
    with io.open(path, "r", encoding="utf-8-sig") as handle:
        return json.load(handle)


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            chunk = handle.read(65536)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _paths_equivalent_on_windows_vm(path_a, path_b):
    if not path_a or not path_b:
        return False

    def _canon(raw):
        s = str(raw).strip()
        is_win_abs = (len(s) >= 2 and s[1] == ":") or s.startswith("\\\\") or s.startswith("//")
        if not is_win_abs:
            s = os.path.abspath(s)
        return s.replace("/", "\\").rstrip("\\").lower()

    norm_a = _canon(path_a)
    norm_b = _canon(path_b)
    if norm_a == norm_b:
        return True

    def _strip_mac_share_prefix(p):
        for prefix in ("\\\\mac\\home\\", "c:\\mac\\home\\", "z:\\", "y:\\"):
            if p.startswith(prefix):
                return p[len(prefix) :]
        if p.startswith("\\users\\"):
            parts = p.split("\\")
            if len(parts) > 3:
                return "\\".join(parts[3:])
        return None

    rel_a = _strip_mac_share_prefix(norm_a)
    rel_b = _strip_mac_share_prefix(norm_b)
    if rel_a is not None and rel_a == rel_b:
        return True
    return False


def _parse_codesys_position_text(pos_text):
    """
    Parses real CODESYS IScriptMessageObject.position_text across localized UIs, e.g.:
      - Chinese SP15: '2行,1列 (Impl)' / '5行, 3列 (Decl)'
      - English SP15+: 'Line 2, Column 1 (Impl)' / 'Line 5, Col 3 (Declaration)'
    """
    result = {}
    if not pos_text or str(pos_text) == "None":
        return result
    raw = str(pos_text).strip()
    lower = raw.lower()
    if "(impl" in lower or "implementation" in lower:
        result["section"] = "implementation"
    elif "(decl" in lower or "declaration" in lower:
        result["section"] = "declaration"

    m = re.search(
        r"(?:line\s*)?(\d+)\s*(?:行)?\s*[,，]\s*(?:col(?:umn)?\s*)?(\d+)\s*(?:列)?",
        raw,
        re.IGNORECASE,
    )
    if m:
        result["line"] = int(m.group(1))
        result["column"] = int(m.group(2))
    return result


def _to_guid_arg(guid_str):
    try:
        from System import Guid

        return Guid(str(guid_str).strip("{}"))
    except Exception:
        return str(guid_str).strip("{}")


def _obj_name(obj):
    if obj is None:
        return ""
    getter = getattr(obj, "get_name", None)
    if hasattr(getter, "__call__"):
        try:
            val = getter()
            if val:
                return str(val)
        except Exception:
            pass
    val = getattr(obj, "name", None)
    return str(val) if val is not None else ""


def _obj_type_guid(obj):
    try:
        t = getattr(obj, "type", None)
        if t is not None:
            return normalize_guid(t)
    except Exception:
        pass
    return ZERO_GUID


def _strip_leading_comments_and_pragmas(text):
    rem = normalize_newlines(text).lstrip()
    changed = True
    while changed and rem:
        changed = False
        if rem.startswith("//"):
            nl = rem.find("\n")
            rem = "" if nl == -1 else rem[nl + 1 :].lstrip()
            changed = True
        elif rem.startswith("(*"):
            end = rem.find("*)")
            rem = "" if end == -1 else rem[end + 2 :].lstrip()
            changed = True
        elif rem.startswith("{"):
            end = rem.find("}")
            rem = "" if end == -1 else rem[end + 1 :].lstrip()
            changed = True
    return rem


def _infer_object_kind(obj, decl_text, has_decl, has_impl, type_guid):
    explicit_kind = getattr(obj, "kind", None)
    if explicit_kind in (
        "PROGRAM",
        "FUNCTION_BLOCK",
        "FUNCTION",
        "DUT",
        "GVL",
        "ACTION",
        "METHOD",
        "PROPERTY",
    ):
        return explicit_kind

    stripped = _strip_leading_comments_and_pragmas(decl_text)
    first_line = (stripped.split("\n")[0] if stripped else "").strip().upper()
    if first_line.startswith("FUNCTION_BLOCK"):
        return "FUNCTION_BLOCK"
    if first_line.startswith("FUNCTION"):
        return "FUNCTION"
    if first_line.startswith("PROGRAM"):
        return "PROGRAM"
    if first_line.startswith("METHOD"):
        return "METHOD"
    if first_line.startswith("PROPERTY"):
        return "PROPERTY"
    if first_line.startswith("TYPE"):
        return "DUT"
    if first_line.startswith("VAR_GLOBAL") or first_line.startswith("VAR_CONFIG"):
        return "GVL"

    mapped = TYPE_GUID_TO_KIND.get(type_guid)
    if mapped:
        return mapped
    if not has_decl and has_impl:
        return "ACTION"
    if has_decl and not has_impl:
        return "GVL"
    return "PROGRAM"


def _extract_function_return_type(declaration):
    stripped = _strip_leading_comments_and_pragmas(declaration)
    first_line = (stripped.split("\n")[0] if stripped else "").strip()
    match = re.match(r"^FUNCTION\s+[A-Za-z_][A-Za-z0-9_]*\s*:\s*(.+?)\s*$", first_line, re.IGNORECASE)
    if not match:
        return None
    ret = match.group(1)
    for marker in ("//", "(*"):
        idx = ret.find(marker)
        if idx != -1:
            ret = ret[:idx]
    return ret.strip() or None


def _replace_doc_text(doc, new_text):
    normalized = normalize_newlines(new_text)
    if canonical_section(doc.text) == canonical_section(normalized):
        return False
    try:
        doc.replace(new_text=normalized)
    except TypeError:
        try:
            doc.replace(normalized)
        except Exception:
            doc.text = normalized
    except Exception:
        doc.text = normalized
    return True


def _bind_sp15_login_query():
    query, _ = _bind_sp15_applications()
    return lambda: int(query().Length)


def _bind_sp15_applications():
    # Resolve only the public SP15 contract. Cache metadata, never a session or result.
    import clr
    import System
    from System.Reflection import BindingFlags
    domain = System.AppDomain.CurrentDomain
    prefix = "_3S.CoDeSys.Core."
    cores = [a for a in domain.GetAssemblies() if a.GetName().Name == "Core"
             and a.GetType(prefix + "SystemInstances") is not None]
    if len(cores) != 1:
        raise ValueError("Expected one loaded CODESYS Core, found " + str(len(cores)))
    core = cores[0]
    host = core.GetType(prefix + "SystemInstances")
    iface = core.GetType(prefix + "Online.IOnlineManager3")
    app = core.GetType(prefix + "Online.IOnlineApplication")
    if iface is None or app is None or not iface.IsInterface:
        raise ValueError("Missing online manager contract")
    getter = host.GetProperty("OnlineMgrOrNull", BindingFlags.Public | BindingFlags.Static)
    if (getter is None or getter.GetGetMethod() is None or getter.GetIndexParameters().Length
            or getter.PropertyType.FullName != prefix + "Online.IOnlineManager"):
        raise ValueError("Unexpected OnlineMgrOrNull signature")
    queries = [m for m in iface.GetMethods(BindingFlags.Public | BindingFlags.Instance)
               if m.Name == "GetLoggedInApplications" and not m.ContainsGenericParameters
               and m.ReturnType == app.MakeArrayType() and m.GetParameters().Length == 1]
    if len(queries) != 1:
        raise ValueError("No unique application list query")
    query = queries[0]
    param = query.GetParameters()[0]
    if param.Name != "bIgnoreHidden" or param.ParameterType != clr.GetClrType(System.Boolean):
        raise ValueError("Unexpected query parameter")

    def query_apps():
        manager = getter.GetValue(None, None)
        if manager is None or not iface.IsInstanceOfType(manager):
            raise ValueError("Existing manager unavailable or incompatible")
        # bIgnoreHidden=False: include hidden applications. Any login blocks writes.
        apps = query.Invoke(manager, System.Array[System.Object]([False]))
        if apps is None:
            raise ValueError("Null application list")
        return apps

    return query_apps, app


class CodesysBridge(object):
    def __init__(self, workspace_root, projects_api, system_api, online_api=None, pou_type_enum=None):
        self.workspace_root = os.path.abspath(workspace_root)
        self.projects = projects_api
        self.use_sp15_manager = False
        self.simulation_session = None
        self.online_access = None
        self._last_online_beat = None
        self.online_issue = None
        self.device_selection = None
        self.opening_project = False
        self.watch_launcher = None
        self.dialog_session = None
        self.reload_status = None
        self.watch_ticket = None
        self.watch_issue = None
        self._login_count = None
        self.system = system_api
        self.online = online_api
        self.pou_type_enum = pou_type_enum

        self.meta_dir = os.path.join(self.workspace_root, ".codesys-anywhere")
        self.transport_dir = os.path.join(self.meta_dir, "transport")
        self.requests_dir = os.path.join(self.transport_dir, "requests")
        self.responses_dir = os.path.join(self.transport_dir, "responses")
        self.heartbeat_path = os.path.join(self.transport_dir, "agent-heartbeat.json")
        self.backups_root = os.path.join(self.meta_dir, "backups")
        self._cached_xml_format = None

        for folder in (self.requests_dir, self.responses_dir, self.backups_root):
            if not os.path.isdir(folder):
                os.makedirs(folder)

    def _primary_project(self):
        return getattr(self.projects, "primary", None)

    def _project_kind(self, project):
        if project is None:
            return "none"
        p = getattr(project, "path", "") or ""
        ext = os.path.splitext(p)[1].lower()
        if ext == ".library":
            return "library"
        return "project"

    def _save_stamp(self, project):
        # No export or file reads on idle ticks. Use native ticks on SP15 shared drives.
        if project is None:
            return None
        try:
            if os.name == "nt":
                from System.IO import FileInfo
                info = FileInfo(project.path)
                return "{0}:{1}".format(info.LastWriteTimeUtc.Ticks, info.Length)
        except Exception:
            pass
        try:
            stat = os.stat(project.path)
            return "{0}:{1}".format(getattr(stat, "st_mtime_ns", stat.st_mtime), stat.st_size)
        except Exception:
            return None

    def _project_dirty(self, project):
        if project is None:
            return False
        for attr in ("dirty", "is_dirty"):
            try:
                val = getattr(project, attr, None)
                if hasattr(val, "__call__"):
                    val = val()
                if isinstance(val, bool):
                    return val
            except Exception:
                continue
        return None

    def _loading_libraries(self):
        try:
            return getattr(self.system, "background_loading_of_libraries_finished", None) is False
        except Exception:
            return False

    def _wait_background_libraries(self, max_wait_sec=15.0):
        deadline = time.time() + max_wait_sec
        delay_fn = getattr(self.system, "delay", None)
        while time.time() < deadline:
            try:
                if bool(getattr(self.system, "background_loading_of_libraries_finished", True)):
                    return
            except Exception:
                return
            if hasattr(delay_fn, "__call__"):
                delay_fn(100)
            else:
                time.sleep(0.1)

    def _safe_active_application(self, project):
        if project is None:
            return None
        try:
            # In real CODESYS V3.5 SP15, accessing project.active_application when no Application
            # exists throws ValueError("脚本对象需要一个非空的Guid!") inside the .NET getter!
            return getattr(project, "active_application", None)
        except Exception:
            return None

    def is_plc_online(self):
        self.plc_probe = "no_application_required"
        project = self._primary_project()
        if project is None or self._project_kind(project) == "library":
            return False
        try:
            self.plc_probe = "active_application"
            app = project.active_application
            if app is None:
                return None
            if self.use_sp15_manager:
                self.plc_probe = "OnlineMgrOrNull"
                if self._login_count is None:
                    self._login_count = _bind_sp15_login_query()
                count = self._login_count()
                if type(count) is not int or count < 0:
                    raise ValueError("Invalid online application count")
                self.plc_probe = "OnlineMgrOrNull:verified"
                return count > 0
            self.plc_probe = "online_api"
            if self.online is None:
                return None
            self.plc_probe = "create_online_application"
            try:
                handle = self.online.create_online_application(app)
            except TypeError:
                handle = self.online.create_online_application()
            self.plc_probe = "is_logged_in"
            try:
                status = handle.is_logged_in
                if hasattr(status, "__call__"):
                    status = status()
            finally:
                dispose = getattr(handle, "Dispose", None)
                if dispose is not None:
                    dispose()
            if isinstance(status, bool):
                self.plc_probe = "verified"
                return status
            self.plc_probe = "unexpected_type:" + type(status).__name__
        except Exception as err:
            self.plc_probe += ":" + type(err).__name__ + ": " + str(err)[:240]
        return None

    def _detect_xml_format(self, project):
        if project is None:
            return self._cached_xml_format or "sp15_lines"
        explicit_fmt = getattr(project, "xml_format", None)
        if explicit_fmt in ("sp15_lines", "sp16_blob"):
            self._cached_xml_format = explicit_fmt
            return explicit_fmt
        if self._cached_xml_format:
            return self._cached_xml_format
        tmp_export = os.path.join(self.transport_dir, ".probe-format.export")
        try:
            project.export_native(project.get_children(False), tmp_export, recursive=True)
            self._cached_xml_format = detect_xml_format_from_file(tmp_export)
        except Exception:
            self._cached_xml_format = "sp15_lines"
        finally:
            if os.path.exists(tmp_export):
                try:
                    os.remove(tmp_export)
                except Exception:
                    pass
        return self._cached_xml_format

    def _ide_version(self):
        reported = str(getattr(self.system, "version", "") or "")
        if reported:
            return reported
        # SP15 can expose only "CODESYS.exe". Read the running binary, not the profile name.
        try:
            from System.Diagnostics import Process
            module = Process.GetCurrentProcess().MainModule
            if str(module.ModuleName).lower() == "codesys.exe":
                info = module.FileVersionInfo
                return "{0}.{1}.{2}.{3}".format(info.FileMajorPart, info.FileMinorPart,
                                                info.FileBuildPart, info.FilePrivatePart)
        except Exception:
            pass
        return "unknown"

    def _write_compatible(self):
        if self._ide_version().strip() == "3.5.18.60":
            project = self._primary_project()
            return bool(project is not None and (project.path or "").lower().endswith(".project"))
        return self._sp15_compatible()

    def _sp15_compatible(self):
        version = self._ide_version()
        return version == "3.5.15.40 (MockRuntime)" or bool(
            re.match(r"^(?:CODESYS\s+)?V?3\.5\.15\.0$", version.strip(), re.I))

    def build_status_payload(self):
        project = self._primary_project()
        now_ts = time.time()
        iso_now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now_ts))
        codesys_ver = self._ide_version()
        logged_in = self.is_plc_online()
        stamp = self._save_stamp(project)
        dirty = self._project_dirty(project)
        issue = self.online_issue
        if dirty is True and issue in ("DEVICE_ROUTE_UNVERIFIED", "ONLINE_RELOAD_REQUIRED"):
            issue = "SAVE_PROJECT_FIRST"
        # Conversion can dirty a legacy project at launch. A later save clears
        # that reason but cannot create an online handle on the timer thread.
        if project is not None and (issue == "NO_PROJECT_OPEN" or
                                    (issue == "SAVE_PROJECT_FIRST" and stamp and dirty is False)):
            issue = "ONLINE_RELOAD_REQUIRED"
        activity = "opening" if self.opening_project else "libraries" if project is not None and self._loading_libraries() else None
        access = self.online_access.heartbeat() if self.online_access else None
        watch_session = self.online_access.watch_session(logged_in, access) if self.online_access else None
        return {
            "onlineAccess": access,
            "onlineIssue": issue,
            "pid": os.getpid(),
            "timestamp": now_ts,
            "isoTime": iso_now,
            "agentVersion": __build__ or __version__,
            "agentBuild": __build__,
            "protocolVersion": BRIDGE_PROTOCOL_VERSION,
            "capabilities": list(BRIDGE_CAPABILITIES) + (["bridge_reload_v1"] if self.reload_status else []) + (["simulation_watch_v1"] if self.watch_launcher and self.simulation_session else []) + \
                            (["online_session_v1", "online_watch_v1"] if self.online_access else []) + \
                            (["simulation_session_v1"] if self.simulation_session else []),
            "bridgeReload": self.reload_status,
            "dialogSession": self.dialog_session,
            "watchTicket": self.watch_ticket,
            "watchSession": watch_session,
            "watchIssue": self.watch_issue,
            "projectActivity": activity,
            "simulationState": self.simulation_session.display_state(project, stamp, logged_in) if self.simulation_session else None,
            "writeCompatible": self._write_compatible(),
            "codesysVersion": codesys_ver,
            "xmlFormat": self._detect_xml_format(project),
            "projectOpen": project is not None,
            "openProjectPath": getattr(project, "path", "") if project is not None else "",
            "projectKind": self._project_kind(project),
            "projectSaveStamp": stamp,
            "projectDirty": dirty,
            "plcOnline": logged_in,
            "plcProbe": self.plc_probe,
            "safetyFirewall": "approved_online_read_only" if self.online_access else "offline_only_no_plc_execution",
        }

    def write_heartbeat(self):
        payload = self.build_status_payload()
        atomic_write_json(self.heartbeat_path, payload)
        self._last_online_beat = payload["timestamp"]
        return payload

    def process_pending_requests(self, max_requests=10):
        # Keep the queue responsive without touching the shared project and
        # Windows profile on every 120 ms idle tick. Command replies still
        # publish a fresh state, and all reads validate the target independently.
        if (self._last_online_beat is None or
                not 0 <= time.time() - self._last_online_beat < 0.4):
            self.write_heartbeat()
        if not os.path.isdir(self.requests_dir):
            return 0
        files = sorted(
            name
            for name in os.listdir(self.requests_dir)
            if name.startswith("req-") and name.endswith(".json")
        )
        processed = 0
        for filename in files[:max_requests]:
            req_path = os.path.join(self.requests_dir, filename)
            if not os.path.isfile(req_path):
                continue
            try:
                req = read_json_file(req_path)
            except Exception:
                continue
            try:
                os.remove(req_path)
            except Exception:
                pass

            res = self.dispatch_request(req)
            req_id = req.get("id", filename[4:-5])
            # Connect checks write compatibility as soon as it sees the reply.
            # A slow open can outlive the previous heartbeat by several seconds.
            if req.get("action") in ("device_editor", "save_project", "apply_changes", "open_project",
                                     "simulation_execute", "online_access", "prepare_watch"):
                # Publish the post-command state before the UI releases its busy
                # button. A failed status write must not lose an executed reply.
                try:
                    self.write_heartbeat()
                except Exception as err:
                    print("[CODESYS Anywhere] Heartbeat before reply failed: " + type(err).__name__)
            res_path = os.path.join(self.responses_dir, "res-{0}.json".format(req_id))
            atomic_write_json(res_path, res)
            processed += 1

        if processed > 0:
            self.write_heartbeat()
        return processed

    def _communication_info(self, params):
        from .communication import communication_info
        return communication_info(self, params)

    def dispatch_request(self, req):
        req_id = req.get("id", "unknown")
        action = str(req.get("action", "")).strip()
        params = req.get("params") or {}

        if action.lower() in FORBIDDEN_PLC_ACTIONS:
            return {
                "id": req_id,
                "ok": False,
                "code": "FORBIDDEN_BY_SAFETY_FIREWALL",
                "error": "Action '{0}' is blocked by the CODESYS Anywhere safety firewall.".format(action),
                "timestamp": int(time.time() * 1000),
            }

        handlers = {
            "communication_info": self._communication_info,
            "ping": self._handle_ping,
            "get_status": self._handle_get_status,
            "open_project": self._handle_open_project,
            "export_snapshot": self._handle_export_snapshot,
            "read_messages": self._handle_read_messages,
            "inspect_project": self._handle_inspect_project,
            "read_objects": self._handle_read_objects,
            "apply_changes": self._handle_apply_changes,
            "build": self._handle_build,
            "save_project": self._handle_save_project,
        }

        if action == "device_editor":
            from .device_editor import device_editor
            handlers[action] = lambda payload: device_editor(self, payload)
        if self.online_access:
            handlers["online_access"] = self.online_access.request
        if self.watch_launcher:
            handlers["prepare_watch"] = self._prepare_watch
        if self.simulation_session:
            handlers["simulation_prepare"] = self.simulation_session.prepare
            handlers["simulation_execute"] = self.simulation_session.execute
        handler = handlers.get(action)
        if handler is None:
            return {
                "id": req_id,
                "ok": False,
                "code": "UNKNOWN_ACTION",
                "error": "Unknown agent action: {0}".format(action),
                "timestamp": int(time.time() * 1000),
            }

        try:
            if action in ("save_project", "apply_changes") or (action == "open_project" and
                    (params.get("saveCurrentIfDirty") or params.get("forceCloseDirty"))):
                if not self._write_compatible():
                    raise AgentError("READ_ONLY", "Unverified IDE version. Review the copy manually in CODESYS.")
            data = handler(params)
            return {
                "id": req_id,
                "ok": True,
                "data": data,
                "timestamp": int(time.time() * 1000),
            }
        except AgentError as err:
            return {
                "id": req_id,
                "ok": False,
                "code": err.code,
                "error": err.message,
                "timestamp": int(time.time() * 1000),
            }
        except Exception as err:
            return {
                "id": req_id,
                "ok": False,
                "code": "INTERNAL_ERROR",
                "error": "{0}\n{1}".format(err, traceback.format_exc()),
                "timestamp": int(time.time() * 1000),
            }

    def _prepare_watch(self, params):
        # Only the interactive daemon installs this handler. Never accept scripts,
        # paths, credentials, controller actions or variable names from the request.
        if not self.watch_ticket or params != {"ticket": self.watch_ticket}:
            raise AgentError("WATCH_REQUEST_EXPIRED", "Refresh the Bridge status and retry.")
        import uuid
        self.watch_ticket = str(uuid.uuid4())
        return self._launch_watch()

    def _launch_watch(self):
        self.watch_issue = None
        try:
            self._require_open_project()
            if self.online_access and self.online_access.device:
                return self.online_access.launch_device_watch(self.watch_launcher)
            return self.watch_launcher()
        except AgentError as err:
            self.watch_issue = err.code
            raise
        except Exception as err:
            # Never publish project paths, variable values or the raw exception.
            tb = sys.exc_info()[2]
            while tb.tb_next is not None:
                tb = tb.tb_next
            source = os.path.basename(tb.tb_frame.f_code.co_filename)
            if source not in ("daemon_runner.py", "bridge_core.py", "simulation.py",
                              "resident.py", "sp15_reader.py", "watch_symbols.py"):
                source = "runtime"
            self.watch_issue = "%s:%d %s" % (source, tb.tb_lineno, type(err).__name__)
            raise AgentError("WATCH_INITIALIZATION_FAILED", self.watch_issue)

    def _require_offline(self):
        online = self.is_plc_online()
        if online is None:
            raise AgentError("PLC_STATUS_UNKNOWN", "Cannot verify PLC logout. Check the active application and online API before retrying.")
        if online:
            raise AgentError(
                "PLC_ONLINE",
                "CODESYS is currently logged into a live PLC. Offline mutations are locked out.",
            )

    def _require_open_project(self, expected_path=None):
        project = self._primary_project()
        if project is None:
            raise AgentError("NO_PROJECT_OPEN", "No project or library is currently open in CODESYS.")
        if expected_path:
            if not _paths_equivalent_on_windows_vm(project.path, expected_path):
                raise AgentError(
                    "PROJECT_MISMATCH",
                    "Open project '{0}' does not match expected '{1}'.".format(project.path, expected_path),
                )
        return project

    def _handle_ping(self, _params):
        return self.build_status_payload()

    def _handle_get_status(self, _params):
        return self.build_status_payload()

    def _handle_open_project(self, params):
        self._require_offline()
        target_path = params.get("projectPath")
        if not target_path:
            raise AgentError("INVALID_PARAMS", "projectPath is required for open_project")
        if not os.path.isfile(target_path):
            raise AgentError("PROJECT_NOT_FOUND", "Project file does not exist: {0}".format(target_path))

        ext = os.path.splitext(target_path)[1].lower()
        if ext not in (".project", ".library"):
            raise AgentError("UNSUPPORTED_PROJECT_TYPE", "Expected .project or .library, got: {0}".format(ext))

        current = self._primary_project()
        switched_from = None
        if current is not None:
            if _paths_equivalent_on_windows_vm(current.path, target_path):
                objs = self._collect_live_st_objects(current)
                return {
                    "projectOpen": True,
                    "openProjectPath": current.path,
                    "projectKind": self._project_kind(current),
                    "objectCount": len(objs),
                }

            switched_from = current.path
            dirty = self._project_dirty(current)
            if dirty is None:
                raise AgentError("SAVE_STATE_UNKNOWN", "Cannot verify unsaved changes in the current project.")
            if dirty:
                if params.get("saveCurrentIfDirty", False):
                    self._create_rolling_backup(current, "pre-switch")
                    current.save()
                elif not params.get("forceCloseDirty", False):
                    raise AgentError(
                        "CURRENT_PROJECT_DIRTY",
                        "Current project '{0}' has unsaved changes in CODESYS.".format(current.path),
                    )
            current.close()

        self._cached_xml_format = None
        self.opening_project = True
        try:
            self.write_heartbeat()
            opened = self.projects.open(target_path)
        finally:
            self.opening_project = False
        if self._loading_libraries():
            self.write_heartbeat()
        self._wait_background_libraries()
        objs = self._collect_live_st_objects(opened)
        result = {
            "projectOpen": True,
            "openProjectPath": opened.path,
            "projectKind": self._project_kind(opened),
            "objectCount": len(objs),
        }
        if switched_from:
            result["switchedFrom"] = switched_from
        return result

    def _collect_live_st_objects(self, project):
        results = []

        def walk_children(children, ancestors):
            for obj in children:
                name = _obj_name(obj)
                decl_doc = getattr(obj, "textual_declaration", None)
                impl_doc = getattr(obj, "textual_implementation", None)
                has_decl = decl_doc is not None
                has_impl = impl_doc is not None
                is_st_obj = has_decl or has_impl

                if is_st_obj:
                    guid = normalize_guid(getattr(obj, "guid", None))
                    parent_obj = ancestors[-1] if ancestors else None
                    parent_guid = (
                        normalize_guid(getattr(parent_obj, "guid", None))
                        if parent_obj is not None
                        else ZERO_GUID
                    )
                    type_guid = _obj_type_guid(obj)
                    decl_text = canonical_section(decl_doc.text) if has_decl else ""
                    impl_text = canonical_section(impl_doc.text) if has_impl else ""
                    kind = _infer_object_kind(obj, decl_text, has_decl, has_impl, type_guid)

                    def _is_st_pou_node(node):
                        return (
                            getattr(node, "textual_declaration", None) is not None
                            or getattr(node, "textual_implementation", None) is not None
                        )

                    split_idx = len(ancestors)
                    while split_idx > 0 and _is_st_pou_node(ancestors[split_idx - 1]):
                        split_idx -= 1

                    container_nodes = ancestors[:split_idx]
                    pou_ancestors = ancestors[split_idx:]
                    container_parts = [
                        _obj_name(a)
                        for a in container_nodes
                        if _obj_name(a).lower() not in TRANSPARENT_CONTAINERS
                    ]

                    dto = {
                        "guid": guid,
                        "parentGuid": parent_guid,
                        "typeGuid": type_guid,
                        "name": name,
                        "kind": kind,
                        "containerPath": "/".join([p for p in container_parts if p]),
                        "hasDeclaration": has_decl,
                        "hasImplementation": has_impl,
                        "declaration": decl_text,
                        "implementation": impl_text,
                    }
                    if pou_ancestors:
                        dto["parentName"] = ".".join(
                            [_obj_name(p) for p in pou_ancestors if _obj_name(p)]
                        )
                    results.append(dto)

                try:
                    sub_children = obj.get_children(False)
                except TypeError:
                    sub_children = obj.get_children()
                except Exception:
                    sub_children = []
                if sub_children:
                    walk_children(sub_children, ancestors + [obj])

        try:
            top_children = project.get_children(False)
        except TypeError:
            top_children = project.get_children()
        walk_children(top_children, [])
        return results

    def _handle_inspect_project(self, params):
        from .inspection import inspect_project, inspect_tree
        project = self._require_open_project(params.get("expectedProjectPath"))
        if params.get("treeOnly") is True:
            return inspect_tree(project, _obj_name)
        return inspect_project(project, _obj_name, params.get("libraryDetails") is True)

    def _handle_read_objects(self, params):
        expected = params.get("expectedProjectPath")
        project = self._require_open_project(expected) if expected else self._primary_project()
        if project is None:
            return {
                "projectOpen": False,
                "openProjectPath": "",
                "projectKind": "none",
                "projectDirty": False,
                "plcOnline": False,
                "xmlFormat": self._cached_xml_format or "sp15_lines",
                "objects": [],
            }
        return {
            "projectOpen": True,
            "openProjectPath": project.path,
            "projectKind": self._project_kind(project),
            "projectSaveStamp": self._save_stamp(project),
            "projectDirty": self._project_dirty(project),
            "plcOnline": self.is_plc_online(),
            "xmlFormat": self._detect_xml_format(project),
            "objects": self._collect_live_st_objects(project),
        }

    def _handle_export_snapshot(self, params):
        project = self._require_open_project(params.get("expectedProjectPath"))
        out_path = params.get("outputPath") or os.path.join(self.meta_dir, "snapshots", "latest.export")
        out_dir = os.path.dirname(os.path.abspath(out_path))
        if out_dir and not os.path.isdir(out_dir):
            os.makedirs(out_dir)

        tmp_path = out_path + ".writing"
        project.export_native(project.get_children(False), tmp_path, recursive=True)
        if hasattr(os, "replace"):
            os.replace(tmp_path, out_path)
        else:
            if os.path.exists(out_path):
                os.remove(out_path)
            os.rename(tmp_path, out_path)

        return {
            "snapshotPath": out_path,
            "sha256": sha256_file(out_path),
            "xmlFormat": detect_xml_format_from_file(out_path),
            "objectCount": len(self._collect_live_st_objects(project)),
        }

    def _create_rolling_backup(self, project, label="sync", max_keep=10):
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        folder = os.path.join(self.backups_root, "{0}-{1}".format(stamp, label))
        os.makedirs(folder)

        if os.path.isfile(project.path):
            shutil.copy2(project.path, os.path.join(folder, os.path.basename(project.path)))

        live_export = os.path.join(folder, "live-before.export")
        try:
            project.export_native(project.get_children(False), live_export, recursive=True)
        except Exception:
            pass

        # Prune oldest backups beyond max_keep
        try:
            entries = sorted(
                os.path.join(self.backups_root, d)
                for d in os.listdir(self.backups_root)
                if os.path.isdir(os.path.join(self.backups_root, d))
            )
            while len(entries) > max_keep:
                oldest = entries.pop(0)
                shutil.rmtree(oldest, ignore_errors=True)
        except Exception:
            pass
        return folder

    def _index_objects_by_guid(self, project):
        by_guid = {}
        for obj in project.get_children(True):
            try:
                g = normalize_guid(obj.guid)
                if g and g != ZERO_GUID:
                    by_guid[g] = obj
            except Exception:
                continue
        return by_guid

    def _find_child_case_insensitive(self, parent, target_name):
        target_low = target_name.strip().lower()
        try:
            children = parent.get_children(False)
        except TypeError:
            children = parent.get_children()
        except Exception:
            children = []

        for ch in children:
            if _obj_name(ch).lower() == target_low:
                return ch
        for ch in children:
            if _obj_name(ch).lower() in TRANSPARENT_CONTAINERS:
                found = self._find_child_case_insensitive(ch, target_name)
                if found is not None:
                    return found
        return None

    def _resolve_or_create_container(self, project, container_path):
        clean = str(container_path or "").replace("\\", "/").strip("/")
        if not clean or clean == ".":
            app = self._safe_active_application(project)
            if app is not None:
                return app
            return project

        cur = project
        for part in [p for p in clean.split("/") if p]:
            found = self._find_child_case_insensitive(cur, part)
            if found is None:
                creator = getattr(cur, "create_folder", None)
                if hasattr(creator, "__call__"):
                    found = creator(part)
                    # Real CODESYS V3.5 SP15 create_folder() is void and returns None!
                    if found is None:
                        found = self._find_child_case_insensitive(cur, part)
                if found is None:
                    raise AgentError("CONTAINER_ERROR", "Cannot create folder '{0}' under '{1}'".format(part, _obj_name(cur)))
            cur = found
        return cur

    def _resolve_pou_type_enum(self):
        if self.pou_type_enum is not None:
            return self.pou_type_enum
        try:
            import __main__

            if hasattr(__main__, "PouType"):
                return __main__.PouType
        except Exception:
            pass
        try:
            from scriptengine import PouType

            return PouType
        except Exception:
            pass
        try:
            from ScriptEngine import PouType as SEPouType

            return SEPouType
        except Exception:
            pass
        return None

    def _create_single_st_object(self, project, spec, created_by_name):
        container = self._resolve_or_create_container(project, spec.get("containerPath", ""))
        parent_name = spec.get("parentName")
        if parent_name:
            parent_obj = created_by_name.get(parent_name.lower()) or self._find_child_case_insensitive(container, parent_name)
            if parent_obj is None:
                raise AgentError("PARENT_NOT_FOUND", "Parent POU '{0}' not found for '{1}'".format(parent_name, spec.get("name")))
            container = parent_obj

        name = spec["name"]
        kind = str(spec.get("kind", "PROGRAM")).upper()
        decl = spec.get("declaration", "")
        impl = spec.get("implementation", "")

        existing = self._find_child_case_insensitive(container, name)
        if existing is not None:
            obj = existing
        elif kind in ("PROGRAM", "FUNCTION_BLOCK", "FUNCTION"):
            pou_enum = self._resolve_pou_type_enum()
            if kind == "FUNCTION_BLOCK":
                pou_type = getattr(pou_enum, "FunctionBlock", None) or getattr(pou_enum, "Function_Block", "FUNCTION_BLOCK")
            elif kind == "FUNCTION":
                pou_type = getattr(pou_enum, "Function", "FUNCTION")
            else:
                pou_type = getattr(pou_enum, "Program", "PROGRAM")

            target = container
            while target is not None and not hasattr(target, "create_pou"):
                target = getattr(target, "parent", None)
            if target is None:
                raise AgentError("CREATE_UNSUPPORTED", "Container does not support create_pou for '{0}'".format(name))

            if kind == "FUNCTION":
                ret_type = spec.get("returnType") or _extract_function_return_type(decl) or "BOOL"
                try:
                    # Real CODESYS ScriptEngine signature: create_pou(name, type, language=None, return_type=...)
                    obj = target.create_pou(name, pou_type, return_type=ret_type)
                except TypeError:
                    obj = target.create_pou(name, pou_type, ret_type)
            else:
                obj = target.create_pou(name, pou_type)
            if obj is None:
                obj = self._find_child_case_insensitive(target, name)
        elif kind == "DUT":
            target = container
            while target is not None and not hasattr(target, "create_dut"):
                target = getattr(target, "parent", None)
            if target is None:
                raise AgentError("CREATE_UNSUPPORTED", "Container does not support create_dut for '{0}'".format(name))
            obj = target.create_dut(name)
            if obj is None:
                obj = self._find_child_case_insensitive(target, name)
        elif kind == "GVL":
            target = container
            while target is not None and not hasattr(target, "create_gvl"):
                target = getattr(target, "parent", None)
            if target is None:
                raise AgentError("CREATE_UNSUPPORTED", "Container does not support create_gvl for '{0}'".format(name))
            obj = target.create_gvl(name)
            if obj is None:
                obj = self._find_child_case_insensitive(target, name)
        elif kind == "ACTION":
            if not hasattr(container, "create_action"):
                raise AgentError("CREATE_UNSUPPORTED", "Parent '{0}' does not support create_action".format(_obj_name(container)))
            obj = container.create_action(name)
            if obj is None:
                obj = self._find_child_case_insensitive(container, name)
        elif kind == "METHOD":
            if not hasattr(container, "create_method"):
                raise AgentError("CREATE_UNSUPPORTED", "Parent '{0}' does not support create_method".format(_obj_name(container)))
            obj = container.create_method(name)
            if obj is None:
                obj = self._find_child_case_insensitive(container, name)
        else:
            raise AgentError("UNSUPPORTED_KIND", "Unsupported ST object creation kind: {0}".format(kind))

        if obj is None:
            raise AgentError("CREATE_FAILED", "CODESYS returned None when creating '{0}' ({1})".format(name, kind))

        if getattr(obj, "textual_declaration", None) is not None and kind != "ACTION":
            _replace_doc_text(obj.textual_declaration, decl)
            if canonical_section(obj.textual_declaration.text) != canonical_section(decl):
                raise AgentError("READBACK_MISMATCH", "Declaration read-back mismatch after creating '{0}'".format(name))

        if getattr(obj, "textual_implementation", None) is not None and kind not in ("DUT", "GVL"):
            _replace_doc_text(obj.textual_implementation, impl)
            if canonical_section(obj.textual_implementation.text) != canonical_section(impl):
                raise AgentError("READBACK_MISMATCH", "Implementation read-back mismatch after creating '{0}'".format(name))

        created_by_name[name.lower()] = obj
        parent_obj = getattr(obj, "parent", None)
        return {
            "relPath": spec["relPath"],
            "guid": normalize_guid(obj.guid),
            "parentGuid": normalize_guid(parent_obj.guid) if parent_obj is not None else ZERO_GUID,
            "typeGuid": _obj_type_guid(obj),
            "name": _obj_name(obj),
            "kind": kind,
            "parentName": parent_name,
            "containerPath": spec.get("containerPath", ""),
            "hasDeclaration": getattr(obj, "textual_declaration", None) is not None,
            "hasImplementation": getattr(obj, "textual_implementation", None) is not None,
            "declaration": canonical_section(obj.textual_declaration.text) if getattr(obj, "textual_declaration", None) is not None else "",
            "implementation": canonical_section(obj.textual_implementation.text) if getattr(obj, "textual_implementation", None) is not None else "",
        }

    def _handle_apply_changes(self, params):
        self._require_offline()
        project = self._require_open_project(params.get("expectedProjectPath"))

        tx_id = params.get("txId", "tx")
        updates = params.get("updates") or []
        creates = params.get("creates") or []
        deletes = params.get("deletes") or []

        backup_dir = None
        if params.get("createBackup", True) and (updates or creates or deletes):
            backup_dir = self._create_rolling_backup(project, tx_id)

        by_guid = self._index_objects_by_guid(project)
        rollback_log = []
        updated_guids = []
        created_objects = []
        deleted_guids = []

        try:
            # 1. Pre-check & apply textual updates on existing objects
            for item in updates:
                guid = normalize_guid(item["guid"])
                obj = by_guid.get(guid)
                if obj is None:
                    raise AgentError("OBJECT_NOT_FOUND", "GUID '{0}' ({1}) not found in CODESYS".format(guid, item.get("name")))

                expected_before = item.get("expectedBefore") or {}
                if "declaration" in expected_before and expected_before["declaration"] is not None:
                    doc = getattr(obj, "textual_declaration", None)
                    if doc is None:
                        raise AgentError("NO_DECLARATION", "Object '{0}' has no textual_declaration".format(item.get("name")))
                    if canonical_section(doc.text) != canonical_section(expected_before["declaration"]):
                        raise AgentError(
                            "PREIMAGE_MISMATCH",
                            "CODESYS declaration of '{0}' changed concurrently; refresh/merge required.".format(item.get("name")),
                        )

                if "implementation" in expected_before and expected_before["implementation"] is not None:
                    doc = getattr(obj, "textual_implementation", None)
                    if doc is None:
                        raise AgentError("NO_IMPLEMENTATION", "Object '{0}' has no textual_implementation".format(item.get("name")))
                    if canonical_section(doc.text) != canonical_section(expected_before["implementation"]):
                        raise AgentError(
                            "PREIMAGE_MISMATCH",
                            "CODESYS implementation of '{0}' changed concurrently; refresh/merge required.".format(item.get("name")),
                        )

                after = item.get("after") or {}
                if "declaration" in after and after["declaration"] is not None:
                    doc = getattr(obj, "textual_declaration", None)
                    if doc is not None:
                        rollback_log.append((doc, doc.text))
                        _replace_doc_text(doc, after["declaration"])
                        if canonical_section(doc.text) != canonical_section(after["declaration"]):
                            raise AgentError("READBACK_MISMATCH", "Read-back mismatch on declaration of '{0}'".format(item.get("name")))

                if "implementation" in after and after["implementation"] is not None:
                    doc = getattr(obj, "textual_implementation", None)
                    if doc is not None:
                        rollback_log.append((doc, doc.text))
                        _replace_doc_text(doc, after["implementation"])
                        if canonical_section(doc.text) != canonical_section(after["implementation"]):
                            raise AgentError("READBACK_MISMATCH", "Read-back mismatch on implementation of '{0}'".format(item.get("name")))

                updated_guids.append(guid)

            # 2. Create new ST objects (create parent POUs before child Actions!)
            ordered_creates = sorted(
                creates,
                key=lambda c: 1 if c.get("parentName") or str(c.get("kind", "")).upper() in ("ACTION", "METHOD", "PROPERTY") else 0,
            )
            created_by_name = {}
            for spec in ordered_creates:
                receipt = self._create_single_st_object(project, spec, created_by_name)
                created_objects.append(receipt)

            # 3. Delete removed ST objects
            by_guid = self._index_objects_by_guid(project)
            for del_item in deletes:
                guid = normalize_guid(del_item["guid"])
                obj = by_guid.get(guid)
                if obj is not None and hasattr(obj, "remove"):
                    for key, before in (del_item.get("expectedBefore") or {}).items():
                        if key in ("declaration", "implementation") and before is not None:
                            doc = getattr(obj, "textual_" + key, None)
                            if doc is None or canonical_section(doc.text) != canonical_section(before):
                                raise AgentError("PREIMAGE_MISMATCH", "Object changed before deletion")
                    obj.remove()
                    deleted_guids.append(guid)

            saved = False
            if params.get("saveProject", False):
                project.save()
                saved = True

            res = {
                "txId": tx_id,
                "updatedGuids": updated_guids,
                "createdObjects": created_objects,
                "deletedGuids": deleted_guids,
                "readBackVerified": True,
                "saved": saved,
                "projectDirty": self._project_dirty(project),
            }
            if backup_dir:
                res["backupDir"] = backup_dir
            return res

        except Exception:
            for doc, old_text in reversed(rollback_log):
                try:
                    _replace_doc_text(doc, old_text)
                except Exception:
                    pass
            raise

    def _handle_build(self, params):
        project = self._require_open_project(params.get("expectedProjectPath"))
        self._wait_background_libraries()
        category = _to_guid_arg(BUILD_CATEGORY_GUID)
        self.system.clear_messages(category)

        kind = self._project_kind(project)
        app = self._safe_active_application(project)
        if kind == "library" or (app is None and hasattr(project, "check_all_pool_objects")):
            project.check_all_pool_objects()
            mode = "check_all_pool_objects"
        else:
            if app is None:
                raise AgentError("NO_ACTIVE_APPLICATION", "No active application found in .project")
            self._require_offline()
            app.rebuild()
            mode = "rebuild"

        messages, errors, warnings = self._category_messages(category)
        return {
            "mode": mode,
            "projectPath": project.path,
            "errors": errors,
            "warnings": warnings,
            "messages": messages,
        }

    def _handle_read_messages(self, params):
        project = self._require_open_project(params.get("expectedProjectPath"))
        categories = []
        for category in self.system.get_message_categories():
            label = str(category)
            try:
                label = str(self.system.get_message_category_description(category) or category)
                messages, errors, warnings = self._category_messages(category)
                if errors or warnings:
                    categories.append(dict(category=label, errors=errors, warnings=warnings,
                                           messages=[m for m in messages if
                                                     "error" in m["severity"].lower() or
                                                     "warn" in m["severity"].lower()]))
            except Exception as err:
                categories.append(dict(category=label, issue=type(err).__name__, messages=[]))
        return dict(projectPath=project.path, categories=categories)

    def _category_messages(self, category):
        messages = []
        errors = 0
        warnings = 0
        for m in self.system.get_message_objects(category):
            sev = str(getattr(m, "severity", "Information"))
            sev_low = sev.lower()
            # Filter out pure build-banner progress lines (Severity.Text with no associated error/warning)
            if sev_low == "text":
                continue

            if sev in ("Error", "FatalError") or "error" in sev_low:
                errors += 1
            elif sev == "Warning" or "warn" in sev_low:
                warnings += 1

            raw_text = str(getattr(m, "text", "")).strip()
            dto = {
                "severity": sev,
                "text": raw_text,
            }

            # 1. Extract error code: mock/custom `m.code` OR real CODESYS `m.prefix` + `m.number` (e.g. 'C' + 46 -> 'C0046')
            explicit_code = getattr(m, "code", None)
            if explicit_code:
                dto["code"] = str(explicit_code)
            else:
                num = getattr(m, "number", None)
                if num is not None and str(num) != "None":
                    try:
                        prefix = str(getattr(m, "prefix", "") or "C").strip()
                        dto["code"] = "{0}{1:04d}".format(prefix, int(num))
                    except Exception:
                        pass

            # 2. Extract target ScriptObject identity: `m.object_guid` OR real CODESYS `m.object.guid` & `m.object.get_name()`
            obj_guid = getattr(m, "object_guid", None)
            obj_name = getattr(m, "object_name", None)
            m_obj = getattr(m, "object", None)
            if m_obj is not None and str(m_obj) != "None":
                if not obj_guid:
                    g_candidate = normalize_guid(getattr(m_obj, "guid", None))
                    if g_candidate and g_candidate != ZERO_GUID:
                        obj_guid = g_candidate
                if not obj_name:
                    obj_name = _obj_name(m_obj)

            if obj_guid:
                dto["objectGuid"] = normalize_guid(obj_guid)
            if obj_name:
                dto["objectName"] = str(obj_name)

            # 3. Extract section, 1-based line, and column: direct attrs OR real CODESYS `m.position_text` ('2行,1列 (Impl)')
            pos_parsed = _parse_codesys_position_text(getattr(m, "position_text", None))
            sec_val = getattr(m, "section", None) or pos_parsed.get("section")
            line_val = getattr(m, "line", None)
            if line_val is None:
                line_val = pos_parsed.get("line")
            col_val = getattr(m, "column", None)
            if col_val is None:
                col_val = pos_parsed.get("column")

            if sec_val is not None:
                dto["section"] = sec_val
            if line_val is not None:
                dto["line"] = int(line_val)
            if col_val is not None:
                dto["column"] = int(col_val)

            messages.append(dto)

        return messages, errors, warnings

    def _handle_save_project(self, params):
        self._require_offline()
        project = self._require_open_project(params.get("expectedProjectPath"))
        backup_dir = None
        if params.get("createBackup", True):
            backup_dir = self._create_rolling_backup(project, "manual-save")
        project.save()
        res = {"saved": True, "projectSaveStamp": self._save_stamp(project)}
        if backup_dir:
            res["backupDir"] = backup_dir
        return res
