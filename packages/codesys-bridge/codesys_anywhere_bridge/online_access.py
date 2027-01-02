# -*- coding: utf-8 -*-
"""Editor sessions do not grant unattended login permission to MCP clients."""
from __future__ import unicode_literals

import hashlib
import json
import os
import re
import time
import uuid

from .bridge_core import AgentError, _bind_sp15_applications, atomic_write_json, read_json_file
from .read_grant import _require
from .simulation_session import _target
from .xml_compat import normalize_guid, ZERO_GUID

try:
    text = unicode
except NameError:
    text = str


def supported_version(version):
    # The version is only a candidate. Required runtime contracts are checked below.
    return bool(re.match(r"^(?:CODESYS\s+)?V?3\.5\.(?:1[0-9]|2[0-2])\.\d+$", version.strip(), re.I))


def _digest(data):
    return hashlib.sha256(json.dumps(data, ensure_ascii=True, sort_keys=True).encode("ascii")).hexdigest()


def _monitor_contract(application):
    # These are the same properties the resident reader needs on every batch.
    # Reject an incomplete IDE before a login, even if its version looks familiar.
    device = application.Assembly.GetType("_3S.CoDeSys.Core.Online.IOnlineDevice15")
    for contract, names in (
            (application, ("ApplicationGuid", "IsLoggedIn", "ApplicationState", "ApplicationSessionId",
                           "CodeId", "DataId", "OnlineDevice")),
            (device, ("AreStatusAndMonitoringUpdatesSuspended", "MonitoringIntervalTicks"))):
        _require(contract is not None, "MONITOR_API_UNAVAILABLE")
        for name in names:
            prop = contract.GetProperty(name)
            _require(prop is not None and prop.CanRead and not prop.GetIndexParameters().Length,
                     "MONITOR_API_UNAVAILABLE")


def _route(device, inspect_only=False):
    simulation = device.get_simulation_mode()
    _require(type(simulation) is bool, "TARGET_MODE_UNKNOWN")
    if simulation:
        return ("simulation", "", "")
    # ScriptDeviceObject exposes the configured route directly and through
    # ScriptCommunicationSettings. Never mix halves of two different routes.
    get_settings = getattr(device, "get_device_communication_settings", None)
    settings = get_settings() if hasattr(get_settings, "__call__") else None
    get_gateway = getattr(device, "get_gateway", None)
    get_address = getattr(device, "get_address", None)
    direct = hasattr(get_gateway, "__call__") and hasattr(get_address, "__call__")
    configured_gateway = getattr(settings, "gateway_guid", None)
    configured_address = getattr(settings, "device_address", None)
    # Only a passive report may describe name tracking before an address is known.
    # Approval, login and monitoring always require the complete route.
    mode = getattr(settings, "TrackingMode", None)
    named = inspect_only and mode is not None and int(mode) == 0
    configured = configured_gateway is not None and (configured_address is not None or named)
    _require(direct or configured, "DEVICE_ROUTE_UNVERIFIED")
    gateway = normalize_guid(get_gateway() if hasattr(get_gateway, "__call__") else configured_gateway)
    address = text((get_address() if hasattr(get_address, "__call__") else configured_address) or "").strip()
    if configured_gateway is not None:
        _require(normalize_guid(configured_gateway) == gateway, "DEVICE_ROUTE_UNVERIFIED")
    if configured_address is not None:
        _require(text(configured_address).strip() == address, "DEVICE_ROUTE_UNVERIFIED")
    _require(gateway != ZERO_GUID and re.match(r"^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$", gateway, re.I) and
             (address or named) and len(address) <= 256 and not any(ord(c) < 32 for c in address),
             "DEVICE_ROUTE_UNVERIFIED")
    if mode is None:
        return ("device", gateway, address)
    # A saved SP18 project can retain a gateway and address even when the IDE
    # has no tracked target. Never promote a placeholder to SystemAddress.
    tracking = {0: "Name", 1: "SystemAddress", 2: "IPAddressUdp", 3: "IPAddressTcp", 6: "DNS"}.get(int(mode))
    if inspect_only and int(mode) == 5:
        tracking = "Dummy"
    name = text(getattr(settings, "device_name", "") or "").strip()
    _require(tracking and (tracking != "Name" or name) and len(name) <= 256 and
             not any(ord(c) < 32 for c in name), "DEVICE_ROUTE_UNVERIFIED")
    return ("device", gateway, address, tracking, name)


def _local_directory():
    from System import Environment
    home = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
    _require(home and os.path.isabs(home), "LOCAL_PROFILE_REQUIRED")
    return os.path.join(home, "CODESYS Anywhere", "online-access")


class OnlineAccess(object):
    """One saved application and route per IDE Bridge. Never accept a caller-supplied target."""

    def __init__(self, agent, state, prepare_device=False):
        self.agent, self.state = agent, state
        self.form = self.owner = self.watch = None
        self.editor_owner = False
        self.revoked_session = None
        self.tickets = {}
        self.pending_until = self.retry_after = 0
        self.query, self.contract = _bind_sp15_applications()
        _monitor_contract(self.contract)
        self.query()  # resolve the manager now, on the ScriptEngine stack
        # SP18 may only construct the application handle on the startup script
        # stack. Preparing a handle does not establish a route or grant access.
        self.staged = self.selection = self.prompt = None
        self.credential_error = False
        prepare = prepare_device and supported_version(agent._ide_version())
        self.can_select = prepare
        app, self.key, device = _target(agent, allow_device=True, inspect_only=prepare)
        self.bound_device = device
        try:
            self.route = _route(device)
        except AgentError as err:
            if not prepare or err.code != "DEVICE_ROUTE_UNVERIFIED" or device.get_simulation_mode() is not False:
                raise
            self.route = ("device", "", "")
        self.device = self.route[0] == "device"
        self.title = text(device.get_name()) + " / " + text(app.get_name())
        self.binding = dict(version=1, workspace=os.path.normcase(agent.workspace_root),
                            project=self.key[0], application=self.key[2], device=self.key[3],
                            route=list(self.route), ide=agent._ide_version())
        self.file = os.path.join(_local_directory(), _digest(self.binding["workspace"]) + ".json")
        session = agent.simulation_session
        self.shared = bool(session and session.handle is not None and not self.device)
        self.handle = session.bound_handle(self.key) if self.shared else agent.online.create_online_application(app)
        self.approval_error = None
        if not all(hasattr(getattr(self.handle, name, None), "__call__") for name in ("read_values", "login", "logout")):
            self.close()
            raise AgentError("MONITOR_API_UNAVAILABLE", "Missing ScriptOnlineApplication operations")

    @classmethod
    def from_idle(cls, prior, agent, state):
        # The native handle must survive the WinForms handover. A previous
        # build's __dict__ does not include fields added by newer constructors.
        _require(getattr(prior, "prompt", None) is None and prior.form is None, "DEVICE_BUSY")
        access = cls.__new__(cls)
        access.__dict__.update(prior.__dict__)
        access.agent, access.state, access.tickets = agent, state, {}
        access.form = access.owner = access.watch = access.prompt = None
        access.editor_owner = False
        access.credential_error = getattr(prior, "credential_error", False)
        access.staged = access.selection = None
        access.binding = dict(prior.binding)
        if "selected" in access.binding:
            # A scan proof belongs to the prior daemon, not the replacement.
            access.binding.pop("selected")
            access.binding.pop("gateway", None)
            access.route = ("device", "", "")
            access.binding["route"] = list(access.route)
        return access

    def stage_selection(self, device, snapshot, gateway, row, proof):
        # Only called after an explicit fresh scan, unique match, operator
        # confirmation, scan verification and independent route readback.
        key = snapshot[0]
        _require(self.device and device == self.bound_device and key[0] == self.key[0]
                 and key[2:] == self.key[2:] and not self.watch and not self.owner
                 and not self.form, "ONLINE_TARGET_CHANGED")
        route = _route(device, inspect_only=True)
        _require(route[1:3] == (gateway["guid"], row["address"]) and
                 len(route) == 5 and (route[3] == "SystemAddress" or
                 (route[3] == "Dummy" and route[4] == row["name"] and proof is not None
                  and proof is getattr(self.agent, "device_scan", None) and row in proof["verified"])),
                 "DEVICE_ROUTE_UNVERIFIED")
        _require(row["name"] and row["model"] and row["vendor"] and
                 (not route[4] or route[4] == row["name"]), "DEVICE_ROUTE_UNVERIFIED")
        self.tickets.clear()
        self.staged = (route, dict(gateway), dict(row), proof, time.time())

    def verify(self):
        app, key, device = _target(self.agent, allow_device=True, bound_device=self.bound_device)
        if self.staged:
            route, gateway, row, proof, issued = self.staged
            self.staged = None
            _require(0 <= time.time() - issued <= 120 and key[0] == self.key[0] and key[2:] == self.key[2:]
                     and _route(device, inspect_only=True) == route, "ONLINE_TARGET_CHANGED")
            self.tickets.clear()
            self.key, self.route = key, route
            self.selection = (gateway, row, proof)
            self.selected_at = issued
            self.binding.update(route=list(route), gateway=gateway, selected=row)
        if self.selection:
            _require(key == self.key and _route(device, inspect_only=True) == self.route, "ONLINE_TARGET_CHANGED")
        else:
            _require(key == self.key and _route(device) == self.route, "ONLINE_TARGET_CHANGED")
        return app

    def _check_selection(self, continuing=False):
        if not self.selection:
            return
        from .device_editor import _gateways, _check_scan
        gateway, row, proof = self.selection
        actual = _gateways(self.agent).get(gateway["guid"])
        _require(actual and actual[1] == gateway, "GATEWAY_CHANGED")
        if self.route[3] == "Dummy" and not continuing:
            _require(proof is not None and proof is getattr(self.agent, "device_scan", None), "SCAN_CHANGED")
            _require(0 <= time.time() - proof["issued"] <= 120, "SELECTION_EXPIRED")
        _check_scan(self.agent, actual[0], row, proof, continuing)

    def approved(self):
        try:
            return os.path.isfile(self.file) and read_json_file(self.file) == self.binding
        except Exception:
            return False

    def _native(self):
        apps = self.query()
        if apps.Length == 0:
            _require(self.handle.is_logged_in is False, "ONLINE_STATE_UNKNOWN")
            return None
        _require(apps.Length == 1 and self.handle.is_logged_in is True, "LOGIN_NOT_UNIQUE")
        current = apps[0]
        def get(name):
            return self.contract.GetProperty(name).GetValue(current, None)
        _require(get("IsLoggedIn") is True and normalize_guid(get("ApplicationGuid")) == self.key[2],
                 "IDENTITY_UNVERIFIED")
        return current, int(get("ApplicationSessionId"))

    @staticmethod
    def _same_login(current, pinned):
        if not current or not pinned:
            return False
        from System import Object
        return Object.ReferenceEquals(current[0], pinned[0]) and current[1] == pinned[1]

    def _owned(self, current):
        return self._same_login(current, self.owner)

    def _session_read(self, current):
        # The native login, never a saved workspace flag, authorizes observation.
        # Revocation invalidates this session, not a later manual reconnection.
        return bool(current and not self._same_login(current, self.revoked_session)
                    and (not self._owned(current) or self.editor_owner))

    def summary(self):
        app = self.verify()
        current = self._native()
        if not self._owned(current):
            self.owner = None
        # External logout and relogin may fit between two heartbeats. A
        # recycled numeric session ID does not make the old reader current.
        if self.watch and not self._same_login(current, self.watch):
            self._stop_reader()
        approved = self.approved()
        session_read = self._session_read(current)
        status = "offline"
        if current:
            status = str(self.handle.application_state).lower()
            if status not in ("run", "stop"):
                status = "online"
        matched = bool(current and app.is_uptodate is True)
        result = dict(target=self.route[0], label=self.title, approved=approved,
                      pending=self.form is not None, state=status, programMatches=matched,
                      sessionRead=session_read, editorOwned=bool(self.owner and self.editor_owner),
                      readable=bool((approved or session_read) and matched and status == "run"), owned=bool(self.owner))
        if self.selection and self.route[3] == "Dummy" and not current:
            proof = self.selection[2]
            if (not proof or proof is not getattr(self.agent, "device_scan", None)
                    or not 0 <= time.time() - proof["issued"] <= 120):
                result["issue"] = "SELECTION_EXPIRED"
        if self.credential_error:
            result["issue"] = "CREDENTIAL_CLEAR_FAILED"
        elif self.approval_error and not current:
            result["issue"] = self.approval_error
        elif current and not matched:
            result["issue"] = "PROGRAM_MISMATCH"
        elif current and status != "run":
            result["issue"] = "PROGRAM_NOT_RUNNING"
        return result

    def heartbeat(self):
        try:
            if self.prompt:
                if self.prompt.expired():
                    self._close_prompt()
                else:
                    # Drain the client's single write while VS Code waits for its sender.
                    try:
                        self.prompt.pump()
                    except Exception:
                        self._close_prompt()
            if self.form is not None and time.time() > self.pending_until:
                self.form.Close()
            return self.summary()
        except AgentError as err:
            return dict(readable=False, issue=err.code)
        except Exception:
            return dict(readable=False, issue="ONLINE_STATE_UNKNOWN")

    def check_read(self):
        app = self.verify()
        current = self._native()
        _require(self._session_read(current) or self.approved(), "LOCAL_APPROVAL_REQUIRED")
        _require(current and app.is_uptodate is True and
                 str(self.handle.application_state).lower() == "run", "PROGRAM_NOT_RUNNING_OR_STALE")
        return current

    def launch_device_watch(self, launch):
        current = self.check_read()
        result = launch()
        try:
            _require(self._same_login(self.check_read(), current), "IDENTITY_CHANGED")
            self.watch = (current[0], current[1], result["session"])
        except Exception:
            self._stop_reader()
            raise
        return result

    def watch_session(self, logged_in, status):
        if self.watch and (logged_in is not True or not status.get("readable")):
            self._stop_reader()
        return self.watch[2] if self.watch else None

    def _request(self):
        if self.approved() or self.form is not None:
            return
        _require(time.time() >= self.retry_after, "APPROVAL_COOLDOWN")
        # Modeless, with an explicit negative default. The Bridge must keep pumping heartbeats.
        from System.Windows.Forms import Form, Button, TextBox, ScrollBars, FormStartPosition
        form = Form()
        form.Text = "CODESYS Anywhere | Agent login / 智能体登录"
        form.Width, form.Height = 560, 355
        form.StartPosition = FormStartPosition.CenterScreen
        body = TextBox()
        body.Multiline, body.ReadOnly, body.ScrollBars = True, True, ScrollBars.Vertical
        body.SetBounds(12, 12, 515, 235)
        body.Text = "\r\n".join([
            "Allow local agents to log in to this target without operator interaction?",
            "允许本工作区的智能体自主登录并读取以下目标？",
            "No download, start, writes or forcing. / 不下载、不启动、不写值、不强制。",
            "Experimental / 实验性功能", self.route[0], self.key[0], self.title,
            "Gateway: " + self.route[1], "Address: " + self.route[2],
            " / ".join(self.route[3:]),
            " / ".join(self.selection[1][k] for k in ("name", "model", "vendor")) if self.selection else "",
            "Applies to this Windows user until revoked. / 当前用户有效，直到撤销。"])
        yes, no = Button(), Button()
        yes.Text, no.Text = "Allow / 允许", "Cancel / 取消"
        yes.SetBounds(265, 258, 125, 34)
        no.SetBounds(399, 258, 125, 34)
        form.Controls.Add(body)
        form.Controls.Add(yes)
        form.Controls.Add(no)
        form.CancelButton = no
        form.AcceptButton = no

        def accept(sender, event):
            try:
                _require(self.form is form and time.time() <= self.pending_until, "APPROVAL_EXPIRED")
                self.verify()
                if not os.path.isdir(os.path.dirname(self.file)):
                    os.makedirs(os.path.dirname(self.file))
                atomic_write_json(self.file, self.binding)
            except Exception:
                self.approval_error = "APPROVAL_NOT_SAVED"
            finally:
                form.Close()

        def closed(sender, event):
            self.form = None
            self.retry_after = time.time() + 30
        yes.Click += accept
        no.Click += lambda sender, event: form.Close()
        form.FormClosed += closed
        self.approval_error = None
        self.pending_until = time.time() + 120
        self.form = form
        try:
            form.Show()
        except Exception:
            self.form = None
            form.Dispose()
            raise

    def _stop_reader(self):
        self.watch = None
        stop = self.state.pop("stop_watch", None)
        if stop:
            stop()

    def _close_prompt(self):
        prompt, self.prompt = self.prompt, None
        if prompt:
            prompt.close()

    def _try_session(self, editor, operation):
        # Connect only the bound device, with interactive credential sources
        # disabled. An application login is never retried on connection errors.
        online = self.agent.online
        saved = getattr(online, "auth_fallback_modes", None)
        if saved is None or not hasattr(getattr(online, "create_online_device", None), "__call__"):
            return None, False
        from System import Enum
        try:
            kind = saved.GetType()
            modes = list(kind.GetEnumNames())
            online.auth_fallback_modes = (Enum.Parse(kind, "CurrentProjectSession")
                                          if "CurrentProjectSession" in modes and
                                          (int(saved) & int(Enum.Parse(kind, "CurrentProjectSession")))
                                          else Enum.ToObject(kind, 0))
            with online.create_online_device(self.bound_device) as connection:
                _require(connection.device == self.bound_device, "ONLINE_TARGET_CHANGED")
                try:
                    connection.connect()
                    connected = connection.connected is True
                except Exception as exc:
                    if type(exc).__name__ in ("TimeoutException", "SocketException", "IOException"):
                        raise AgentError("DEVICE_UNREACHABLE", "Cannot reach the device.")
                    connected = False
                self.verify()
                self._check_selection()
                self.agent._require_offline()
                _require(not self._native(), "ALREADY_LOGGED_IN")
                if not connected:
                    # A failed connection does not prove that setup is needed.
                    can_setup = (self.selection is not None and 0 <= time.time() - self.selected_at <= 120 and
                                 hasattr(getattr(connection, "set_credentials_for_initial_user", None), "__call__"))
                    return None, can_setup
                try:
                    return (self._login(editor) if operation == "login" else self.summary()), False
                except AgentError:
                    raise
                except Exception:
                    raise AgentError("ONLINE_LOGIN_FAILED", "Check the application in CODESYS.")
        finally:
            try:
                online.auth_fallback_modes = saved
            except Exception:
                self.credential_error = True

    def _initial_user(self, fields, prompt, editor):
        # This branch is reachable only through a confirmation delivered on
        # the local one-shot pipe. Queue requests cannot supply that decision.
        from .credential_prompt import strong_initial_password
        _require(prompt.can_setup and self.selection is not None, "SETUP_UNAVAILABLE")
        _require(0 <= time.time() - self.selected_at <= 120, "SELECTION_EXPIRED")
        _require(strong_initial_password(fields[0], fields[1]), "SETUP_WEAK_PASSWORD")
        with self.agent.online.create_online_device(self.bound_device) as connection:
            _require(connection.device == self.bound_device and connection.connected is False
                     and connection.shared_connected is False, "SETUP_UNAVAILABLE")
            self.verify()
            self._check_selection()
            self.agent._require_offline()
            try:
                connection.set_credentials_for_initial_user(fields[0], fields[1], True, False)
                connection.connect()
                _require(connection.connected is True, "SETUP_NOT_CONFIRMED")
            except Exception:
                raise AgentError("SETUP_NOT_CONFIRMED", "Check device user management before retrying.")
            self.verify()
            self._check_selection(continuing=True)
            try:
                return self._login(editor) if prompt.operation == "login" else self.summary()
            except Exception:
                raise AgentError("SETUP_APPLICATION_FAILED", "Check the device login before retrying.")

    def _begin_prompt(self, editor, channel, operation):
        from .credential_prompt import CredentialPrompt
        _require(self.device and (editor or self.approved()), "LOCAL_APPROVAL_REQUIRED")
        _require(channel == "terminal" or (editor and channel == "editor"), "INVALID_REQUEST")
        auto = operation in ("auto_login", "auto_authenticate")
        if auto:
            operation = operation[5:]
        _require(operation == "login" or (editor and operation == "authenticate"), "INVALID_REQUEST")
        _require(not self.prompt and not self.form and not self._native(), "DEVICE_BUSY")
        self.agent._require_offline()
        can_setup = False
        if auto:
            ready, can_setup = self._try_session(editor, operation)
            if ready is not None:
                if self.credential_error:
                    ready["issue"] = "CREDENTIAL_CLEAR_FAILED"
                return ready
            _require(not self.credential_error, "CREDENTIAL_CLEAR_FAILED")
        _require(hasattr(getattr(self.agent.online, "set_specific_credentials", None), "__call__"),
                 "PROMPT_UNAVAILABLE")
        label = self.title + " | " + (self.route[4] if len(self.route) >= 5 else "") + " [" + self.route[2] + "]"
        if can_setup:
            gateway, row, _ = self.selection
            label = self.title + " | " + (gateway.get("name") or gateway["guid"]) + " | " + row["name"] + " [" + row["address"] + "]"
        _require(len(label) <= 1024 and not any(ord(c) < 32 or 127 <= ord(c) <= 159 for c in label),
                 "DEVICE_ROUTE_UNVERIFIED")
        try:
            prompt = CredentialPrompt(channel == "terminal", label, can_setup)
        except Exception:
            raise AgentError("PROMPT_UNAVAILABLE", "Local credential prompt unavailable.")
        prompt.binding = _digest(self.binding)
        prompt.editor = editor
        prompt.operation = operation
        prompt.can_setup = can_setup
        self.prompt = prompt
        result = dict(prompt=prompt.token, waiting=True, label=label, canSetup=can_setup)
        if channel == "editor":
            result["pipe"] = prompt.pipe_id
        return result

    def _finish_prompt(self, params, editor):
        prompt = self.prompt
        _require(set(params) == {"mode", "prompt"} and prompt and prompt.editor == editor
                 and prompt.token == params["prompt"], "PROMPT_EXPIRED")
        if params["mode"] == "cancel":
            self._close_prompt()
            return dict(cancelled=True)
        try:
            _require(not prompt.expired(), "PROMPT_EXPIRED")
            fields = prompt.take()
        except AgentError:
            self._close_prompt()
            raise
        except Exception:
            self._close_prompt()
            raise AgentError("PROMPT_INVALID", "Local credential channel failed.")
        if fields is None:
            return dict(prompt=prompt.token, waiting=True)
        try:
            self._close_prompt()
            return self._submit_prompt(prompt, fields, editor)
        finally:
            fields[:] = []

    def _submit_prompt(self, prompt, fields, editor):
        self.verify()
        self._check_selection()
        _require(_digest(self.binding) == prompt.binding, "ONLINE_TARGET_CHANGED")
        _require(editor or self.approved(), "LOCAL_APPROVAL_REQUIRED")
        self.agent._require_offline()
        _require(not self._native(), "ALREADY_LOGGED_IN")
        online = self.agent.online
        target = self.bound_device
        setup = len(fields) == 3
        _require(not setup or (prompt.can_setup and fields[2] == "initial-confirmed"), "SETUP_UNAVAILABLE")
        fallback = None
        try:
            try:
                # Keep a bad or missing password from opening a second native
                # login dialog. Restore the script-wide policy immediately.
                fallback = getattr(online, "auth_fallback_modes", None)
                if fallback is not None:
                    from System import Enum
                    online.auth_fallback_modes = Enum.ToObject(fallback.GetType(), 0)
                if not setup:
                    online.set_specific_credentials(target, fields[0], fields[1])
            except Exception:
                raise AgentError("PROMPT_UNAVAILABLE", "The IDE did not accept script credentials.")
            if setup:
                _require(fallback is not None, "SETUP_UNAVAILABLE")
                return self._initial_user(fields, prompt, editor)
            try:
                return self._login(editor) if prompt.operation == "login" else self._authenticate()
            except AgentError:
                raise
            except Exception:
                raise AgentError("DEVICE_LOGIN_FAILED", "Check device authentication and application compatibility.")
        finally:
            try:
                if not setup:
                    online.set_specific_credentials(target, None)
            except Exception:
                self.credential_error = True
            if fallback is not None:
                try:
                    online.auth_fallback_modes = fallback
                except Exception:
                    self.credential_error = True

    def _authenticate(self):
        self.agent._require_offline()
        with self.agent.online.create_online_device() as connection:
            connection.connect()
            _require(connection.connected is True, "DEVICE_AUTH_FAILED")
            self.verify()
        return self.summary()

    def _login(self, editor=False):
        from scriptengine import OnlineChangeOption
        self.verify()
        _require(editor or self.approved(), "LOCAL_APPROVAL_REQUIRED")
        if self._native():
            return self.summary()  # never take ownership of a manual login
        _require(int(OnlineChangeOption.Keep) == 3, "KEEP_UNAVAILABLE")
        self.owner = None
        self.handle.login(OnlineChangeOption.Keep, False)
        self._check_selection(continuing=True)
        self.verify()
        current = self._native()
        _require(current is not None, "ONLINE_LOGIN_FAILED")
        token = str(uuid.uuid4())
        self.owner = (current[0], current[1], token)
        self.editor_owner = editor
        result = self.summary()
        _require(result["owned"], "IDENTITY_CHANGED")
        result["lease"] = token
        return result

    def _logout(self, lease):
        _require(self._owned(self._native()) and lease == self.owner[2], "SESSION_NOT_OWNED")
        self._stop_reader()
        self.verify()
        _require(self._owned(self._native()), "IDENTITY_CHANGED")
        self.handle.logout()
        self.owner = None
        _require(self._native() is None, "LOGOUT_UNVERIFIED")
        return self.summary()

    def request(self, params, editor=False):
        try:
            return self._request_checked(params, editor)
        except AgentError:
            raise
        except Exception:
            raise AgentError("ONLINE_OPERATION_FAILED", "Check CODESYS authentication and the active target.")

    def _access_status(self):
        # A dirty project or an ambiguous IDE session must not prevent the
        # operator from withdrawing the grant for the original binding.
        result = self.heartbeat()
        if "target" not in result:
            result.update(target=self.route[0], label=self.title, approved=self.approved(),
                          pending=self.form is not None, state="unknown", programMatches=False, owned=False)
        return result

    def _request_checked(self, params, editor):
        _require(isinstance(params, dict), "INVALID_REQUEST")
        mode = params.get("mode")
        if editor:
            _require(mode in ("status", "login", "logout", "authenticate", "prompt", "finish", "cancel"), "INVALID_REQUEST")
        if mode in ("finish", "cancel"):
            return self._finish_prompt(params, editor)
        if params == {"mode": "status"}:
            result = self._access_status()
            # Status polling by another MCP client must not invalidate a VS Code action.
            now = time.time()
            self.tickets = dict((key, entry) for key, entry in self.tickets.items() if 0 <= now - entry[0] <= 8)
            if len(self.tickets) >= 32:
                del self.tickets[min(self.tickets, key=lambda k: self.tickets[k][0])]
            result["ticket"] = str(uuid.uuid4())
            blocked = result["issue"] if result["state"] == "unknown" else None
            self.tickets[result["ticket"]] = (now, blocked, editor)
            return result
        issued, blocked, source = self.tickets.pop(params.get("ticket"), (None, None, None))
        _require(source == editor and issued is not None and 0 <= time.time() - issued <= 8, "ONLINE_REQUEST_EXPIRED")
        keys = {"mode", "ticket", "lease"} if mode == "logout" else {"mode", "ticket"}
        if mode == "prompt":
            keys = {"mode", "ticket", "channel", "operation"}
        _require(set(params) == keys, "INVALID_REQUEST")
        if mode == "revoke":
            self._close_prompt()
            self.tickets.clear()
            if self.form is not None:
                self.form.Close()
            # A profile read failure is not evidence that a grant was removed.
            if os.path.isfile(self.file) and read_json_file(self.file) == self.binding:
                os.remove(self.file)
            try:
                self.revoked_session = self._native()
            except Exception:
                # A failed probe cannot prevent withdrawing unattended access.
                self.revoked_session = self.watch or self.owner
            self._stop_reader()
            return self._access_status()
        _require(blocked is None, blocked)
        self.verify()
        self._check_selection(continuing=mode == "logout")
        if mode != "logout":
            _require(not self.credential_error, "CREDENTIAL_CLEAR_FAILED")
            _require(not self.prompt, "DEVICE_BUSY")
        if mode == "prompt":
            return self._begin_prompt(editor, params["channel"], params["operation"])
        if mode == "request":
            self._request()
            return self.summary()
        if mode == "authenticate":
            _require(self.device and (editor or self.approved()), "LOCAL_APPROVAL_REQUIRED")
            return self._authenticate()
        if mode == "login":
            if editor or not self.device or self._native():
                return self._login(editor)
            _require(self.approved(), "LOCAL_APPROVAL_REQUIRED")
            # An unattended MCP call cannot answer a native credential prompt.
            fallback = getattr(self.agent.online, "auth_fallback_modes", None)
            if fallback is None:
                return self._login(editor)
            try:
                from System import Enum
                self.agent.online.auth_fallback_modes = Enum.ToObject(fallback.GetType(), 0)
                return self._login(editor)
            except AgentError:
                raise
            except Exception:
                raise AgentError("DEVICE_LOGIN_FAILED", "Check application status or use online-login-prompt.")
            finally:
                self.agent.online.auth_fallback_modes = fallback
        if mode == "logout":
            _require(self.editor_owner == editor, "SESSION_NOT_OWNED")
            return self._logout(params["lease"])
        raise AgentError("INVALID_REQUEST", "Unsupported access operation")

    def close(self):
        self._close_prompt()
        if self.form is not None:
            self.form.Close()
        if not self.shared and self.handle is not None:
            handle, self.handle = self.handle, None
            dispose = getattr(handle, "Dispose", None)
            if hasattr(dispose, "__call__"):
                dispose()
            else:
                from System import IDisposable
                IDisposable.Dispose(handle)
