# -*- coding: utf-8 -*-
"""Locally enabled SP15 simulation Watch. No project or control operations."""
import time
import uuid

from .bridge_core import atomic_write_json
from .read_grant import ReadGrant, _require, _text
from .simulation import SimulationBridge, arm_simulation
from .sp15_reader import SimulationReader


class ResidentJob(object):
    task = None
    delivered = False
    job_id = None

    def __init__(self, reader, clock):
        self.reader, self.clock = reader, clock
        self.catalog = dict((i.name, i) for i in reader.catalog)
        self.arm = str(uuid.uuid4())
        self.armed_at = clock()
        self.deadline = self.armed_at + 1800000
        self.next_check = self.armed_at
        self.grant = None
        self.release()

    def release(self):
        if self.grant:
            self.grant.revoke()
        self.grant = self.stream = None
        self.frames = []
        self.last = -1

    def close(self):
        if not self.delivered:
            self.delivered = True
            self.arm = None
            self.release()
            self.reader.close()

    def start_local(self):
        self.reader.open_handle()
        self.reader.check_session()

    def tick(self):
        now = self.clock()
        if now >= self.deadline:
            self.close()
            return
        if self.stream and now >= self.lease:
            self.release()
        if not self.stream:
            if now >= self.next_check:
                self.reader.check_session()
                self.next_check = now + 1000
            return
        if (now - self.origin) // 250 <= self.last:
            return
        observed = self.reader.observe()
        before = self.clock()
        _require(before < min(self.lease, self.deadline), "GRANT_EXPIRED")
        names = self.reader.names
        if not self.grant or before >= self.renew:
            if self.grant:
                self.grant.check(observed, names, "capture", before)
                self.grant.revoke()
            self.grant = ReadGrant(observed, names, "capture", before, 60000)
            self.renew = before + 50000
        self.grant.check(observed, names, "capture", before)
        values = self.reader.read(names)
        observed = self.reader.observe()
        after = self.clock()
        self.grant.check(observed, names, "capture", after)
        _require(after < min(self.lease, self.deadline) and after - before < 1000, "READ_TIMEOUT")
        self.last = (before - self.origin) // 250
        self.end = after - self.origin
        self.frames.append((self.last, before - self.origin, after - before, values))
        self.frames = self.frames[-40:]

    def preview(self):
        if not self.frames:
            return {}
        base = max(0, self.end // 250 - 39)
        frames = [dict(slot=s-base, timeMs=t-base*250, readMs=d, values=v)
                  for s, t, d, v in self.frames if s >= base]
        elapsed = max(self.end, self.last*250+1) - base*250
        return dict(offset=base*250, capture=dict(durationMs=10000, intervalMs=250,
                    elapsedMs=elapsed, missedSlots=(elapsed+249)//250-len(frames),
                    frames=frames, endReason="running"))

    def request(self, action, params):
        now = self.clock()
        _require(not self.delivered and now < self.deadline and isinstance(params, dict)
                 and params.get("session") == self.arm, "WATCH_SESSION_EXPIRED")
        if action == "watch_catalog":
            self.reader.check_session()
            return dict(signals=[dict(name=i.name, kind=i.kind) for i in self.reader.catalog])
        if action == "watch_subscribe":
            _require(not self.stream, "WATCH_BUSY")
            names = params.get("names")
            _require(isinstance(names, list) and 1 <= len(names) <= 8 and
                     all(isinstance(n, _text) and n in self.catalog for n in names)
                     and len(set(names)) == len(names), "INVALID_SIGNALS")
            self.reader.bind([self.catalog[n] for n in names])
            self.origin = self.clock()
            self.lease = self.origin + 4000
            self.stream = str(uuid.uuid4())
            return dict(stream=self.stream)
        _require(self.stream and params.get("stream") == self.stream and now < self.lease,
                 "WATCH_STREAM_EXPIRED")
        if action == "watch_release":
            self.release()
            return {}
        _require(action == "watch_poll", "UNKNOWN_ACTION")
        self.lease = now + 4000
        return self.preview()


class ResidentBridge(SimulationBridge):
    def arm(self, clock, project_watch=False):
        _require(self._write_compatible() and self.system.ui_present is True, "SP15_UI_REQUIRED")
        self.clock, self.next_beat = clock, 0
        from System.Windows.Forms import MessageBox, MessageBoxButtons, DialogResult
        reader = SimulationReader(self, resident=True)
        prompt = u"Allow local workspace clients to monitor any of %d scalar signals for 30 minutes?\n%s\n%s\nSimulation only. Logout ends access." % (len(reader.catalog), reader.path, self.workspace_root)
        _require(MessageBox.Show(prompt, "Live Watch", MessageBoxButtons.YesNo) == DialogResult.Yes,
                 "SELECTION_CANCELLED")
        reader.check_session()
        self.job = ResidentJob(reader, clock)

    def write_heartbeat(self):
        if self.clock() >= self.next_beat:
            atomic_write_json(self.heartbeat_path, dict(timestamp=time.time(),
                              writeCompatible=False, watchSession=self.job.arm))
            self.next_beat = self.clock() + 1000


def start(folder, projects, system, online):
    arm_simulation(folder, projects, system, online, bridge_type=ResidentBridge)
