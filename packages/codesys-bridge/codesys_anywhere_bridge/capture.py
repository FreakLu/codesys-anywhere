# -*- coding: utf-8 -*-
"""Cooperative capture for an IDE timer. No I/O or thread is started here."""
from __future__ import division

import math
from .bridge_core import AgentError
from .read_grant import _finite_ms, _require, ReadGrant


try:
    _integers = (int, long)  # IronPython 2.7 may promote unsigned 32-bit samples.
except NameError:
    _integers = (int,)


class Capture(object):
    """Own one grant. The host supplies monotonic milliseconds and trusted callbacks.

    Each tick can make at most one bounded batch read. Only observations with
    valid identity on both sides of the read may leave the host.
    """

    def __init__(self, grant, names, duration_ms, interval_ms, clock, observe, read_batch):
        _require(isinstance(grant, ReadGrant), "GRANT_REQUIRED")
        _require(type(duration_ms) is int and type(interval_ms) is int and
                 0 < interval_ms <= duration_ms <= 60000, "INVALID_WINDOW")
        _require(duration_ms <= 1000 * interval_ms, "TOO_MANY_FRAMES")
        self._grant = grant
        self._names = tuple(names)
        self._clock = clock
        self._observe = observe
        self._read = read_batch
        self._start = self._clock()
        _require(_finite_ms(self._start), "INVALID_TIME")
        self._previous = self._start
        self._duration = duration_ms
        self._interval = interval_ms
        self._next = 0
        self._busy = False
        self._frames = []
        self.reason = None
        self.failure = None

    def _elapsed(self):
        now = self._clock()
        _require(_finite_ms(now) and now >= self._previous, "INVALID_TIME")
        self._previous = now
        return now - self._start

    def _check(self):
        identity = self._observe()
        elapsed = self._elapsed()
        self._grant.check(identity, self._names, "capture", self._previous)
        return elapsed

    def _finish(self, reason):
        if self.reason is None:
            self.reason = reason
            self._grant.revoke()

    def cancel(self):
        self._finish("cancelled")

    def tick(self):
        if self.reason is not None or self._busy:
            return
        self._busy = True
        stage = "verify_before"
        try:
            elapsed = self._elapsed()
            if elapsed >= self._duration:
                self._finish("complete")
                return
            if elapsed < self._next * self._interval:
                return
            before = self._check()
            if before >= self._duration:
                self._finish("complete")
                return
            stage = "batch"
            values = self._read(self._names)
            stage = "verify_after"
            after = self._check()
            if after >= self._duration:
                self._finish("read_timeout")
                return
            _require(isinstance(values, dict), "INVALID_BATCH")
            stage = "validate_values"
            row = {}
            for name in self._names:
                value = values.get(name)
                _require(value is None or type(value) is bool or
                         (type(value) in _integers and abs(value) <= 9007199254740991) or
                         (type(value) is float and not math.isnan(value) and not math.isinf(value)),
                         "INVALID_SAMPLE")
                row[name] = value
            # Drop late slots instead of queuing a burst of catch-up reads.
            slot = int(before // self._interval)
            self._frames.append({"timeMs": before, "readMs": after - before,
                                 "slot": slot, "values": row})
            self._next = int(after // self._interval) + 1
        except AgentError as err:
            self._finish(err.code)
        except Exception as exc:
            # Never send exception text, paths or raw signal values across the queue.
            self.failure = (stage, type(exc).__name__)
            self._finish("read_failed")
        finally:
            self._busy = False

    def result(self):
        _require(self.reason is not None, "CAPTURE_IN_PROGRESS")
        return self.preview()

    def preview(self):
        """Only completed, post-checked batches are visible between ticks."""
        elapsed = min(self._duration, self._previous - self._start)
        slots = int(math.ceil(elapsed / self._interval))
        if self._frames:
            slots = max(slots, self._frames[-1]["slot"] + 1)
        return {"durationMs": self._duration, "elapsedMs": elapsed,
                "intervalMs": self._interval, "endReason": self.reason or "running",
                "missedSlots": slots - len(self._frames), "frames": list(self._frames)}
