# -*- coding: utf-8 -*-
"""Explicit interactive SP15 simulation commands. No target, credentials or code from callers."""
import os
import time
import uuid

from .bridge_core import AgentError, _bind_sp15_applications, read_json_file
from .read_grant import _require
from .xml_compat import normalize_guid, ZERO_GUID


def _active_device(project, app, active, bound):
    roots = list(project.get_children(False))
    if bound is not None:
        # The initial full lookup already proved uniqueness. On a saved project
        # follow the current app's parent chain instead of revisiting every POU.
        # ScriptObject equality checks both the GUID and the project handle.
        current = app
        for _ in range(64):
            current = getattr(current, "parent", None)
            if current is None:
                break
            if current == bound:
                matches = [root for root in roots if normalize_guid(root.guid) == normalize_guid(bound.guid)]
                _require(len(matches) == 1 and matches[0] == bound, "ONLINE_TARGET_CHANGED")
                return matches[0]
    # Older hosts may not supply parent objects. Retain the original full lookup.
    devices = [d for d in roots if any(normalize_guid(c.guid) == active for c in d.get_children(True))]
    _require(len(devices) == 1, "AMBIGUOUS_DEVICE")
    _require(bound is None or devices[0] == bound, "ONLINE_TARGET_CHANGED")
    return devices[0]


def _target(agent, allow_device=False, bound_device=None, inspect_only=False):
    project = agent._require_open_project()
    path = os.path.normcase(os.path.abspath(project.path or ""))
    root = os.path.normcase(os.path.abspath(agent.workspace_root)) + os.sep
    mismatch = "PROJECT_MISMATCH" if allow_device else "SIMULATION_WORKSPACE_REQUIRED"
    _require(path.startswith(root) and path.endswith(".project") and os.path.isfile(path),
             mismatch)
    config = os.path.join(agent.meta_dir, "config.json")
    _require(os.path.isfile(config), mismatch)
    bound = read_json_file(config).get("projectFile")
    _require(bound and os.path.normcase(os.path.abspath(os.path.join(root, bound))) == path,
             mismatch)
    stamp = agent._save_stamp(project)
    _require(stamp and ((inspect_only and allow_device) or agent._project_dirty(project) is False), "SAVE_PROJECT_FIRST" if allow_device else "SAVE_SIMULATION_FIRST")
    app = project.active_application
    _require(app is not None, "NO_ACTIVE_APPLICATION")
    active = normalize_guid(app.guid)
    _require(active != ZERO_GUID, "IDENTITY_UNVERIFIED")
    device = _active_device(project, app, active, bound_device)
    device_id = normalize_guid(device.guid)
    mode = device.get_simulation_mode()
    _require(device_id != ZERO_GUID and (mode is True or (allow_device and mode is False)),
             "SIMULATION_REQUIRED")
    return app, (path, stamp, active, device_id), device


def _login_id(active):
    query, contract = _bind_sp15_applications()
    apps = query()
    if apps.Length == 0:
        return None
    _require(apps.Length == 1, "LOGIN_NOT_UNIQUE")
    def field(key):
        return contract.GetProperty(key).GetValue(apps[0], None)
    _require(field("IsLoggedIn") is True and normalize_guid(field("ApplicationGuid")) == active,
             "IDENTITY_UNVERIFIED")
    return int(field("ApplicationSessionId"))


def _messages(agent):
    try:
        return [m for group in agent._handle_read_messages({})["categories"]
                for m in group["messages"] if m.get("text")]
    except Exception:
        return []


class SimulationSession(object):
    """Bind an explicit operation to one saved project, device, app and login for five seconds."""
    def __init__(self, agent, state):
        self.agent = agent
        self.state = state
        self.pending = None
        self.handle = None
        self.bound_key = None
        self.device = None

    def prime(self):
        # SP15 requires a live ScriptEngine stack for this factory. A WinForms
        # callback can reuse its result, but cannot create a new application.
        _require(self.handle is None, "SIMULATION_ALREADY_PREPARED")
        app, key, device = _target(self.agent)
        _login_id(key[2])
        self.handle = self.agent.online.create_online_application(app)
        self.bound_key = key
        self.device = device

    def display_state(self, project, stamp, online):
        # A login count alone cannot identify simulation. Never authorize from this hint.
        try:
            if not project or self.handle is None or online is None:
                return None
            path, saved, active, device = self.bound_key
            if (stamp != saved or os.path.normcase(os.path.abspath(project.path)) != path or
                    normalize_guid(project.active_application.guid) != active or
                    normalize_guid(self.device.guid) != device or self.device.get_simulation_mode() is not True or
                    self.handle.is_logged_in is not online):
                return None
            if not online:
                return "ready"
            state = str(self.handle.application_state).lower()
            return state if state in ("run", "stop") else "online"
        except Exception:
            return None

    def bound_handle(self, key):
        _require(self.handle is not None and self.bound_key == key, "SIMULATION_RELOAD_REQUIRED")
        return self.handle

    def watch_handle(self):
        _, key, _ = _target(self.agent)
        _require(_login_id(key[2]) is not None, "SIMULATION_NOT_CONNECTED")
        return self.bound_handle(key)

    def close(self):
        handle, self.handle = self.handle, None
        self.pending = self.bound_key = self.device = None
        if handle is not None:
            dispose = getattr(handle, "Dispose", None)
            if hasattr(dispose, "__call__"):
                dispose()
            else:
                import System
                System.IDisposable.Dispose(handle)

    def prepare(self, params):
        self.pending = None
        mode = params.get("mode")
        _require(mode in ("connect", "replace", "disconnect"), "INVALID_SIMULATION_COMMAND")
        _, key, _ = _target(self.agent)
        _require(params.get("project") == self.agent.projects.primary.path,
                 "PROJECT_CHANGED")
        _require(params.get("stamp") == key[1], "PROJECT_CHANGED")
        login_id = _login_id(key[2])
        if mode == "disconnect":
            _require(login_id is not None, "SIMULATION_NOT_CONNECTED")
        else:
            _require(login_id is None, "SIMULATION_ALREADY_CONNECTED")
        self.bound_handle(key)
        token = str(uuid.uuid4())
        self.pending = (token, time.time(), mode, key, login_id)
        return dict(ticket=token)

    def execute(self, params):
        pending, self.pending = self.pending, None
        _require(pending and params == {"ticket": pending[0]} and
                 0 <= time.time()-pending[1] <= 5, "SIMULATION_REQUEST_EXPIRED")
        _, _, mode, key, login_id = pending
        from scriptengine import OnlineChangeOption, PromptHandling
        system = self.agent.system
        previous = system.prompt_handling
        before = _messages(self.agent)
        self.stage = "prompt"
        try:
            # SP15 uses the legacy flags. Never set a global Yes or alter stored answers.
            system.prompt_handling = PromptHandling.LogSimplePrompts
            self.stage = "verify"
            self._run(mode, key, login_id, OnlineChangeOption)
            report = dict(success=True)
        except AgentError as err:
            report = dict(success=False, code=err.code)
        except Exception as err:
            report = dict(success=False, code=type(err).__name__, detail=str(err)[:1000])
        finally:
            system.prompt_handling = previous
        report["stage"] = self.stage
        after = _messages(self.agent)
        report["messages"] = after[len(before):] if after[:len(before)] == before else after
        return report

    def _run(self, mode, key, login_id, options):
        agent = self.agent

        def verify(expected):
            app, current, _ = _target(agent)
            _require(current == key and _login_id(key[2]) == expected, "IDENTITY_CHANGED")
            return app

        verify(login_id)
        self.stage = "handle"
        handle = self.bound_handle(key)
        if mode == "disconnect":
            stop = self.state.pop("stop_watch", None)
            if stop:
                stop()
            self.stage = "logout"
            _require(handle.is_logged_in is True, "IDENTITY_UNVERIFIED")
            verify(login_id)
            handle.logout()
            _require(handle.is_logged_in is False and _login_id(key[2]) is None, "LOGOUT_UNVERIFIED")
            return
        self.stage = "download" if mode == "replace" else "login"
        option = options.Never if mode == "replace" else options.Keep
        _require(handle.is_logged_in is False, "SIMULATION_ALREADY_CONNECTED")
        verify(None)
        handle.login(option, False)
        _require(handle.is_logged_in is True, "SIMULATION_LOGIN_FAILED")
        current = _login_id(key[2])
        _require(current is not None, "IDENTITY_UNVERIFIED")
        app = verify(current)
        _require(app.is_uptodate is True, "SIMULATION_DOWNLOAD_REQUIRED")
        self.stage = "run"
        if str(handle.application_state).lower() == "stop":
            verify(current)
            handle.start()
        verify(current)
        _require(str(handle.application_state).lower() == "run", "SIMULATION_RUN_UNVERIFIED")
