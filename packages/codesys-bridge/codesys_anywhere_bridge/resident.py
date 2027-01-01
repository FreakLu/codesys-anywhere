# -*- coding: utf-8 -*-
"""Read-only Watch for one verified IDE session. No project or control operations."""
import time
import uuid

from .bridge_core import AgentError, atomic_write_json
from .read_grant import ReadGrant, _require, _text
from .simulation import SimulationBridge, arm_simulation
from .sp15_reader import SimulationReader


SLOTS = 7200  # 30 minutes at 250 ms


class WatchTask(object):
    """One bounded copy of requested columns, independent of the client's lifetime."""
    def __init__(self, names, seconds, origin, shared):
        self.key = str(uuid.uuid4())
        self.names = tuple(names)
        self.shared = shared
        self.origin = origin
        self.duration = seconds * 1000
        self.until = origin + self.duration
        self.rows = [None] * (seconds * 4)
        self.last = -1
        self.count = 0
        self.state = "running"
        self.elapsed = 0

    def record(self, before, values):
        if self.state == "running" and self.origin <= before < self.until:
            slot = (before - self.origin) // 250
            self.rows[slot] = [before - self.origin] + [values[n] for n in self.names]
            self.last = slot
            self.count += 1

    def progress(self, now):
        elapsed = max(0, min(self.duration, now - self.origin)) if self.state == "running" else self.elapsed
        slots = max(self.last + 1, elapsed // 250)
        return dict(task=self.key, state=self.state, shared=self.shared, durationMs=self.duration,
                    elapsedMs=elapsed, slots=slots, received=self.count, missedSlots=slots-self.count,
                    names=list(self.names), latest=self.rows[self.last] if self.last >= 0 else None)


class ResidentJob(object):
    deadline = None  # Lifetime is bound to the pinned IDE login.
    task = None
    delivered = False
    job_id = None

    def __init__(self, reader, clock):
        self.reader, self.clock = reader, clock
        self.catalog = dict((i.name, i) for i in reader.catalog)
        self.owner_guids = {}
        self.arm = str(uuid.uuid4())
        self.armed_at = clock()
        self.next_check = self.armed_at
        self.failed_stream = self.failed_task = None
        self.grant = None
        self.background = None
        self.release()

    def release(self):
        if self.background and self.background.shared:
            self.background = None
        if self.grant:
            self.grant.revoke()
        self.grant = self.stream = None
        self.frames = []
        self.ring = None
        self.shared = False
        self.last = -1
        self.missing_since = None
        self.retry_at = 0

    def close(self):
        if not self.delivered:
            self.delivered = True
            self.arm = None
            self.background = None
            self.release()
            self.reader.close()

    def start_local(self):
        self.reader.open_handle()
        self.reader.check_session()

    def tick(self):
        now = self.clock()
        self.update_background(now)
        if self.stream and now >= self.lease:
            self.release()
        if not self.stream:
            if now >= self.next_check:
                self.reader.check_session()
                self.next_check = now + 1000
            return
        if now < self.retry_at or (now - self.origin) // 250 <= self.last:
            return
        observed = self.reader.observe()
        before = self.clock()
        _require(before < self.lease, "GRANT_EXPIRED")
        names = self.reader.names
        if not self.grant or before >= self.renew:
            if self.grant:
                self.grant.check(observed, names, "capture", before)
                self.grant.revoke()
            self.grant = ReadGrant(observed, names, "capture", before, 60000)
            self.renew = before + 50000
        self.grant.check(observed, names, "capture", before)
        try:
            values = self.reader.read(names)
        except AgentError as err:
            if err.code != "WATCH_VALUE_UNAVAILABLE":
                raise
            # Yield to the IDE between attempts. Keep servicing the queue and
            # recheck the original login, declarations and grant on every read.
            if self.missing_since is None:
                self.missing_since = before
                self.reader.bind([self.catalog[n] for n in names])
            if self.clock() - self.missing_since < 2000:
                self.retry_at = before + 250
                return
            # Revoke only the affected stream. Keep the timer alive to answer
            # the pending poll and allow a new selection without a second login.
            self.failed_stream = self.stream
            if self.background and self.background.state == "running":
                self.failed_task = self.background.key
                self.background = None
            self.release()
            return
        self.missing_since = None
        observed = self.reader.observe()
        after = self.clock()
        self.grant.check(observed, names, "capture", after)
        _require(after < self.lease and after - before < 1000, "READ_TIMEOUT")
        self.last = (before - self.origin) // 250
        if self.background:
            self.background.record(before, values)
        self.end = after - self.origin
        self.frames.append((self.last, before - self.origin, after - before, values))
        self.frames = self.frames[-40:]
        self.ring[self.last % SLOTS] = self.frames[-1]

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

    def history(self, params):
        # History IDs only identify a selection. They cannot renew the lease or change it.
        _require(self.stream and self.clock() < self.lease and
                 (self.shared or params.get("stream") == self.stream), "WATCH_HISTORY_PRIVATE")
        self.reader.observe()
        _require(self.last >= 0, "WATCH_HISTORY_EMPTY")
        seconds = params.get("seconds")
        _require(type(seconds) is int and 1 <= seconds <= 1800, "INVALID_WINDOW")
        end = params.get("end", self.last)
        _require(type(end) is int and 0 <= end <= self.last, "INVALID_WINDOW")
        first = max(0, end - seconds * 4 + 1)
        start = params.get("start", first)
        _require(type(start) is int and first <= start <= end and
                 start > self.last - SLOTS, "WATCH_HISTORY_EXPIRED")
        if "start" in params or "end" in params:
            _require(params.get("history") == self.history_id, "WATCH_SELECTION_CHANGED")
        # Copy oldest first so that a rolling window cannot replace unread pages.
        until = min(start + 600, end + 1)
        rows = []
        for slot in range(start, until):
            frame = self.ring[slot % SLOTS]
            if frame is None or frame[0] != slot:
                rows.append(None)
            else:
                rows.append([frame[1]] + [frame[3][n] for n in self.reader.names])
        return dict(history=self.history_id, start=start, end=end, rows=rows,
                    signals=[dict(name=n, kind=self.catalog[n].kind) for n in self.reader.names])

    def finish_background(self, now, state):
        job = self.background
        job.elapsed = max(0, min(job.duration, now - job.origin))
        job.state = state
        job.expires = now + 1800000
        if not job.shared:
            self.release()

    def update_background(self, now):
        job = self.background
        if not job:
            return
        if job.shared and (not self.shared or now >= self.lease):
            self.background = None
        elif job.state == "running":
            if now >= job.until:
                self.finish_background(now, "complete")
        elif now >= job.expires:
            self.background = None

    def shared_start_slot(self, now):
        # Use the subscription clock even when the last read was delayed.
        # Only the owner may renew, replace or release this stream.
        return (now - self.origin) // 250 + 1

    def background_request(self, action, params, now):
        self.reader.check_session()
        self.update_background(now)
        job = self.background
        if action == "watch_begin":
            _require(not job or job.state != "running", "WATCH_TASK_BUSY")
            seconds = params.get("seconds")
            _require(type(seconds) is int and 31 <= seconds <= 1800, "INVALID_WINDOW")
            names = self.selection(params)
            shared = bool(self.stream)
            if shared:
                _require(self.shared and now < self.lease, "WATCH_HISTORY_PRIVATE")
                _require(all(n in self.reader.names for n in names), "WATCH_BUSY")
                # Start at the next whole slot; never include a pre-request frame.
                origin = self.origin + self.shared_start_slot(now)*250
            else:
                self.subscribe(names)
                origin = self.origin
            job = self.background = WatchTask(names, seconds, origin, shared)
            if not shared:
                self.lease = job.until + 1000
        else:
            _require(job and params.get("task") == job.key, "WATCH_TASK_EXPIRED")
            if action == "watch_cancel" and job.state == "running":
                self.finish_background(now, "cancelled")
        report = job.progress(now)
        if action == "watch_rows":
            end = params.get("end", report["slots"]-1)
            start = params.get("start", 0)
            _require(type(start) is int and type(end) is int and
                     0 <= start <= end < report["slots"], "INVALID_WINDOW")
            return dict(history=job.key, start=start, end=end, rows=job.rows[start:min(end+1, start+600)],
                        signals=[dict(name=n, kind=self.catalog[n].kind) for n in job.names])
        return report

    def catalog_page(self, params):
        # The reader retains these objects until the session ends. Many array
        # elements and FB instances reference the same declaration objects.
        def guid(owner):
            if owner is None:
                return ""
            key = id(owner)
            if key not in self.owner_guids:
                self.owner_guids[key] = str(owner.guid).strip("{}").lower()
            return self.owner_guids[key]

        items = self.reader.catalog
        total = len(items)
        if "offset" in params or "limit" in params:
            offset, limit = params.get("offset"), params.get("limit")
            _require(type(offset) is int and type(limit) is int and 0 <= offset < total
                     and 1 <= limit <= 2048, "INVALID_CATALOG_PAGE")
            items = items[offset:offset + limit]
            result = dict(offset=offset, total=total)
        else:
            result = {}  # Legacy clients request the entire catalog.
        result["signals"] = [dict(name=i.name, kind=i.kind, ownerGuid=guid(getattr(i, "owner", None)),
                                  owners=[guid(o) for o in getattr(i, "chain", ())]) for i in items]
        return result

    def selection(self, params):
        names = params.get("names")
        _require(isinstance(names, list) and 1 <= len(names) <= 8 and
                 all(isinstance(n, _text) and n in self.catalog for n in names)
                 and len(set(names)) == len(names), "INVALID_SIGNALS")
        return names

    def subscribe(self, names):
        self.reader.bind([self.catalog[n] for n in names])
        self.history_id = str(uuid.uuid4())
        self.ring = [None] * SLOTS
        self.origin = self.clock()
        self.lease = self.origin + 4000
        self.stream = str(uuid.uuid4())

    def request(self, action, params):
        now = self.clock()
        _require(not self.delivered and isinstance(params, dict)
                 and params.get("session") == self.arm, "WATCH_SESSION_EXPIRED")
        if getattr(self.reader, "access", None) is not None:
            self.reader.check_session()
        if ((self.failed_stream and params.get("stream") == self.failed_stream) or
                (self.failed_task and params.get("task") == self.failed_task)):
            raise AgentError("WATCH_VALUE_UNAVAILABLE", "SP15 monitoring value unavailable")
        if action in ("watch_begin", "watch_progress", "watch_cancel", "watch_rows"):
            return self.background_request(action, params, now)
        if action == "watch_history":
            return self.history(params)
        if action == "watch_end":
            _require(not self.stream or params.get("stream") == self.stream, "WATCH_BUSY")
            self.close()
            return {}
        if action == "watch_catalog":
            self.reader.check_session()
            return self.catalog_page(params)
        if action == "watch_inline":
            # One visible editor batch. Never replace a Watch or an Agent subscription.
            _require(not self.stream, "WATCH_BUSY")
            names = self.selection(params)
            if tuple(names) != tuple(self.reader.names) or not getattr(self.reader, "selected", None):
                self.reader.bind([self.catalog[n] for n in names])
            observed = self.reader.observe()
            now = self.clock()
            grant = ReadGrant(observed, names, "snapshot", now, 1000)
            try:
                grant.check(observed, names, "snapshot", now)
                values = self.reader.read(names)
                grant.check(self.reader.observe(), names, "snapshot", self.clock())
                return dict(values=values)
            finally:
                grant.revoke()
        if action == "watch_subscribe":
            if self.stream and params.get("allowShared") is True and self.shared and now < self.lease:
                names = self.selection(params)
                _require(all(n in self.reader.names for n in names), "WATCH_BUSY")
                return dict(history=self.history_id, firstSlot=self.shared_start_slot(now))
            _require(not self.stream, "WATCH_BUSY")
            self.subscribe(self.selection(params))
            return dict(stream=self.stream)
        _require(self.stream and params.get("stream") == self.stream and now < self.lease,
                 "WATCH_STREAM_EXPIRED")
        if action == "watch_share":
            _require(type(params.get("enabled")) is bool, "INVALID_SHARING")
            self.shared = params["enabled"]
            self.update_background(now)
            return dict(shared=self.shared)
        if action == "watch_release":
            self.release()
            return {}
        _require(action == "watch_poll", "UNKNOWN_ACTION")
        self.lease = now + 4000
        return self.preview()


class ResidentBridge(SimulationBridge):
    def arm(self, clock, project_watch=False):
        _require((self._write_compatible() or getattr(self, "approved_reader", None) is not None) and
                 self.system.ui_present is True, "SP15_UI_REQUIRED")
        self.clock, self.next_beat = clock, 0
        reader = SimulationReader(self, resident=True)
        if getattr(self, "session_handle", None) is not None:
            reader.borrow_handle(self.session_handle)
        reader.check_session()
        self.job = ResidentJob(reader, clock)

    def write_heartbeat(self):
        if self.clock() >= self.next_beat:
            atomic_write_json(self.heartbeat_path, dict(timestamp=time.time(),
                              writeCompatible=False, watchSession=self.job.arm,
                              watchTarget="device" if self.approved_reader and self.approved_reader.device else "simulation"))
            self.next_beat = self.clock() + 1000


def start(folder, projects, system, online, session_handle=None, approved_reader=None):
    def make_bridge(*args):
        bridge = ResidentBridge(*args)
        bridge.session_handle = session_handle
        bridge.approved_reader = approved_reader
        return bridge
    return arm_simulation(folder, projects, system, online, bridge_type=make_bridge)
