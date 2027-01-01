# -*- coding: utf-8 -*-
"""SP15 UI-thread adapter. Support the fixed fixture or locally selected simulation data."""
import hashlib
import os
import uuid

from .watch_symbols import discover, parse_scalar
from .bridge_core import _bind_sp15_applications
from .read_grant import DeviceObservation, Identity, Observation, _require
from .xml_compat import normalize_guid

NAMES = ("Main.caSimEnable", "Main.caSimCounter", "Main.caSimWave",
         "Main.caSimFault", "Main.caSimOutput")
EXPECTED = ("6a63d68b3f0956735792bec964fcf75fca2936fdc22e50339ffdee305693db39",
            "f285d7b79dae4efca5f70da528e48f65b2e0c7fd25ca9a4ca7a8eeaf9fb039fe")


def _digest(text):
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    clean = u"\n".join(line.rstrip(" \t") for line in text.split("\n")).rstrip()
    return hashlib.sha256(clean.encode("utf-8")).hexdigest()


def _scalar(raw, index):
    number = parse_scalar(raw, ("BOOL", "DINT", "REAL", "BOOL", "BOOL")[index])
    _require(0 <= number <= (100 if index == 2 else 999999), "INVALID_SAMPLE")
    return number


class SimulationReader(object):
    def __init__(self, bridge, project_watch=False, resident=False):
        import System
        self.system = System
        self.bridge = bridge
        self.access = getattr(bridge, "approved_reader", None) if resident else None
        self.handle = None
        self.borrowed = False
        self.native = None
        self.generation = str(uuid.uuid4())
        self.query, self.contract = _bind_sp15_applications()
        self.device_type = self.contract.Assembly.GetType("_3S.CoDeSys.Core.Online.IOnlineDevice15")
        self.for_agent = False
        self.selected = None
        self.names = NAMES
        self.program = EXPECTED[1]
        if project_watch or resident:
            path = bridge._require_open_project().path
            _require(path and os.path.isabs(path) and path.lower().endswith(".project"), "PROJECT_REQUIRED")
            self.path = os.path.normcase(os.path.abspath(path))
        else:
            self.path = os.path.normcase(os.path.join(bridge.workspace_root, "WatchSimulation.project"))
        project = bridge._require_open_project(self.path)
        self.app = project.active_application
        self.active = normalize_guid(self.app.guid)
        devices = [d for d in project.get_children(False)
                   if any(normalize_guid(c.guid) == self.active for c in d.get_children(True))]
        _require(len(devices) == 1, "AMBIGUOUS_DEVICE")
        self.device = devices[0]
        if resident:
            self.check_session()
            self.catalog = discover(self.app)
            _require(self.catalog, "NO_SIMPLE_SIGNALS")
            return
        if project_watch:
            self._choose(project)
            return
        mains = [o for o in self.app.get_children(True) if o.get_name() == "Main"
                 and normalize_guid(o.type) == "6f9dac99-8de1-4efc-8465-68ac443b7d08"]
        _require(len(mains) == 1, "AMBIGUOUS_PROGRAM")
        self.main = mains[0]

    def _choose(self, project):
        from .watch_picker import pick_signals
        self._check_session()
        items = discover(self.app)
        _require(items, "NO_SIMPLE_SIGNALS")
        selected, self.for_agent = pick_signals(items, project.path, self.app.get_name(),
                                os.path.dirname(os.path.dirname(self.bridge.workspace_root)))
        _require(selected, "SELECTION_CANCELLED")
        self.bind(selected)

    def bind(self, selected):
        self._check_session()
        def signature(item):
            return item.kind, tuple(normalize_guid(o.guid) for o in item.chain)
        current = dict((i.name, i) for i in discover(self.app))
        _require(all(i.name in current and signature(current[i.name]) == signature(i)
                     for i in selected), "DECLARATION_CHANGED")
        self.selected = tuple(current[i.name] for i in selected)
        self.names = tuple(item.name for item in selected)
        self.owners = dict((normalize_guid(o.guid), o) for i in self.selected for o in i.chain)
        self.program = self._program_stamp()

    def _program_stamp(self):
        return _digest(u"\n".join(key + ":" + _digest(self.owners[key].textual_declaration.text)
                                  for key in sorted(self.owners)))

    def _check_session(self):
        project = self.bridge._require_open_project(self.path)
        _require(os.path.normcase(os.path.abspath(project.path)) == self.path and
                 normalize_guid(project.active_application.guid) == self.active and
                 project.dirty is False, "PROJECT_CHANGED")
        if self.access is not None:
            self.access.check_read()
            _require(self.access.key[2:] == (self.active, normalize_guid(self.device.guid)), "IDENTITY_CHANGED")
        else:
            _require(self.device.get_simulation_mode() is True, "SIMULATION_REQUIRED")
        apps = self.query()
        _require(apps.Length == 1, "LOGIN_NOT_UNIQUE")
        current = apps[0]

        def get(key):
            return self.contract.GetProperty(key).GetValue(current, None)

        _require(get("IsLoggedIn") is True and normalize_guid(get("ApplicationGuid")) == self.active,
                 "IDENTITY_UNVERIFIED")
        _require(self.app.is_uptodate is True and str(get("ApplicationState")).lower() == "run",
                 "PROGRAM_NOT_RUNNING_OR_STALE")
        device = get("OnlineDevice")
        _require(self.device_type.IsInstanceOfType(device), "MONITOR_STATE_UNKNOWN")
        suspended, interval = [self.device_type.GetProperty(k).GetValue(device, None)
                               for k in ("AreStatusAndMonitoringUpdatesSuspended", "MonitoringIntervalTicks")]
        _require(suspended is False, "MONITOR_SUSPENDED")
        # SP15 may reuse numeric IDs. Pin the actual login object as well.
        stamp = (int(get("ApplicationSessionId")), str(get("CodeId")), str(get("DataId")), interval)
        if self.native is None:
            self.native, self.stamp = current, stamp
        _require(self.system.Object.ReferenceEquals(self.native, current) and stamp == self.stamp,
                 "IDENTITY_CHANGED")

    def check_session(self):
        self._check_session()

    def borrow_handle(self, handle):
        self._check_session()
        _require(self.handle is None and handle.is_logged_in is True, "LOGIN_LOST")
        self.handle = handle
        self.borrowed = True
        self._spellings = {}
        self._resolved = set()

    def open_handle(self):
        self._check_session()
        if self.handle is None:
            self.handle = self.bridge.online.create_online_application(self.app)
        _require(self.handle.is_logged_in is True, "LOGIN_LOST")

    def observe(self):
        self._check_session()
        if self.selected is None:
            sections = (self.main.textual_declaration.text, self.main.textual_implementation.text)
            _require(tuple(_digest(t) for t in sections) == EXPECTED, "UNVERIFIED_PROGRAM")
        else:
            _require(self._program_stamp() == self.program, "DECLARATION_CHANGED")
        identity = Identity(self.path, normalize_guid(self.device.guid), self.active,
                            self.generation, self.program)
        # Indexed names can only originate in the bounded declaration expansion in bind().
        symbols = {n: "indexed-data" if self.selected is not None and "[" in n else "data" for n in self.names}
        if self.access is not None and self.access.device:
            return DeviceObservation(identity, False, True, 1, True, symbols)
        return Observation(identity, True, True, 1, True, symbols)

    def _monitor_paths(self, names):
        # A borrowed SP15 handle survives logout. Some old expression references
        # stay invalid while previously unread symbols on the same login work.
        # Try an equivalent spelling only on a subsequent, fully checked read.
        # The catalog and grant restrict each name to ASCII IEC identifiers and
        # literal indices. Keep those exact paths for grants and returned keys.
        attempts = getattr(self, "_spellings", {})
        return [self._monitor_path(name, attempts.get(name, 0)) for name in names]

    @staticmethod
    def _monitor_path(name, attempt):
        if not attempt:
            return name
        alternate = (name.lower(), name.upper(), name.swapcase())[attempt - 1]
        _require(alternate.lower() == name.lower(), "GRANT_SCOPE_MISMATCH")
        return alternate

    def _retry_unresolved(self, names):
        if not getattr(self, "borrowed", False):
            return
        resolved = getattr(self, "_resolved", set())
        for name in names:
            if name in resolved:
                continue
            attempt = self._spellings.get(name, 0)
            # Fall back to the canonical path after the three bounded alternatives.
            self._spellings[name] = (attempt + 1) % 4

    def read(self, names):
        _require(tuple(names) == self.names, "GRANT_SCOPE_MISMATCH")
        if self.handle is None:
            self.handle = self.bridge.online.create_online_application(self.app)
            self.observe()
        _require(self.handle.is_logged_in is True, "LOGIN_LOST")
        try:
            paths = self._monitor_paths(names)
            raw = list(self.handle.read_values(self.system.Array[self.system.String](paths)))
        except Exception as err:
            # SP15 can report RUN before monitoring has a value for this login.
            # Match the CLR type, never a translated message or an arbitrary read error.
            native = getattr(err, "clsException", err)
            missing = (type(native).__name__ == "NoMonitoringValueException" or
                       (hasattr(native, "GetType") and native.GetType().FullName ==
                        "_3S.CoDeSys.Core.Online.NoMonitoringValueException"))
            if not missing:
                raise
            self._retry_unresolved(names)
            _require(False, "WATCH_VALUE_UNAVAILABLE")
        _require(len(raw) == len(names), "INVALID_BATCH")
        if getattr(self, "borrowed", False):
            self._resolved.update(names)
        if self.selected is not None:
            return dict((s.name, parse_scalar(v, s.kind)) for s, v in zip(self.selected, raw))
        return dict((name, _scalar(raw[i], i)) for i, name in enumerate(names))

    def close(self):
        handle, self.handle = self.handle, None
        if self.borrowed:
            self.borrowed = False
            return
        if handle is not None:
            dispose = getattr(handle, "Dispose", None)
            if hasattr(dispose, "__call__"):
                dispose()
            else:
                self.system.IDisposable.Dispose(handle)
