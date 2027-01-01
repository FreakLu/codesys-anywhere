# -*- coding: utf-8 -*-
"""SP15 UI-thread adapter. Only the synthetic WatchSimulation fixture is supported."""
import hashlib
import os
import uuid

from .bridge_core import _bind_sp15_applications
from .read_grant import Identity, Observation, _require, _text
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
    # SP15 supplies Unicode strings. Never coerce localized diagnostics to
    # IronPython's default byte encoding or treat them as values.
    _require(isinstance(raw, _text), "INVALID_SAMPLE")
    value = raw.strip().upper()
    _require(all(ord(ch) < 128 for ch in value), "NON_ASCII_SAMPLE")
    expected = ("BOOL", "DINT", "REAL", "BOOL", "BOOL")[index]
    if "#" in value:
        prefix, value = value.split("#", 1)
        _require(prefix == expected, "INVALID_SAMPLE")
    if expected == "BOOL":
        _require(value in ("TRUE", "FALSE", "0", "1"), "INVALID_SAMPLE")
        return value in ("TRUE", "1")
    number = float(value) if expected == "REAL" else int(value)
    _require(0 <= number <= (100 if expected == "REAL" else 999999), "INVALID_SAMPLE")
    return number


class SimulationReader(object):
    def __init__(self, bridge):
        import System
        self.system = System
        self.bridge = bridge
        self.handle = None
        self.native = None
        self.generation = str(uuid.uuid4())
        self.query, self.contract = _bind_sp15_applications()
        self.device_type = self.contract.Assembly.GetType("_3S.CoDeSys.Core.Online.IOnlineDevice15")
        self.path = os.path.normcase(os.path.join(bridge.workspace_root, "WatchSimulation.project"))
        project = bridge._require_open_project(self.path)
        self.app = project.active_application
        self.active = normalize_guid(self.app.guid)
        devices = [d for d in project.get_children(False)
                   if any(normalize_guid(c.guid) == self.active for c in d.get_children(True))]
        _require(len(devices) == 1, "AMBIGUOUS_DEVICE")
        self.device = devices[0]
        mains = [o for o in self.app.get_children(True) if o.get_name() == "Main"
                 and normalize_guid(o.type) == "6f9dac99-8de1-4efc-8465-68ac443b7d08"]
        _require(len(mains) == 1, "AMBIGUOUS_PROGRAM")
        self.main = mains[0]

    def observe(self):
        project = self.bridge._require_open_project(self.path)
        _require(os.path.normcase(os.path.abspath(project.path)) == self.path and
                 normalize_guid(project.active_application.guid) == self.active and
                 project.dirty is False, "PROJECT_CHANGED")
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
        sections = (self.main.textual_declaration.text, self.main.textual_implementation.text)
        _require(tuple(_digest(t) for t in sections) == EXPECTED, "UNVERIFIED_PROGRAM")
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
        identity = Identity(self.path, normalize_guid(self.device.guid), self.active,
                            self.generation, EXPECTED[1])
        return Observation(identity, True, True, 1, True, dict.fromkeys(NAMES, "data"))

    def read(self, names):
        _require(tuple(names) == NAMES, "GRANT_SCOPE_MISMATCH")
        if self.handle is None:
            self.handle = self.bridge.online.create_online_application(self.app)
            self.observe()
        _require(self.handle.is_logged_in is True, "LOGIN_LOST")
        raw = list(self.handle.read_values(self.system.Array[self.system.String](names)))
        _require(len(raw) == len(names), "INVALID_BATCH")
        return dict((name, _scalar(raw[i], i)) for i, name in enumerate(names))

    def close(self):
        handle, self.handle = self.handle, None
        if handle is not None:
            dispose = getattr(handle, "Dispose", None)
            if hasattr(dispose, "__call__"):
                dispose()
            else:
                self.system.IDisposable.Dispose(handle)
