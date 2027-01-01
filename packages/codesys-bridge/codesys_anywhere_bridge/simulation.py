# -*- coding: utf-8 -*-
"""A separate, locally armed, single-use queue for the SP15 simulation fixture."""
import re
import time
import uuid

from .bridge_core import AgentError, CodesysBridge, atomic_write_json
from .capture import Capture
from .read_grant import ReadGrant, _require
from .sp15_reader import SimulationReader


class SimulationJob(object):
    def __init__(self, reader, clock):
        self.reader = reader
        self.names = reader.names
        self.consumer = "agent" if reader.for_agent else "watch" if reader.selected is not None else "fixture"
        self.clock = clock
        self.arm = str(uuid.uuid4())
        self.job_id = None
        self.task = None
        self.error = None
        self.closed = False
        self.delivered = False
        observed = reader.observe()
        self.armed_at = clock()
        self.grant = ReadGrant(observed, self.names, "capture", self.armed_at, 60000)

    def close(self):
        if self.closed:
            return
        self.closed = True
        self.grant.revoke()
        if self.task is not None and not self.task.reason:
            self.task.cancel()
        try:
            self.reader.close()
            self.reader.observe()
        except Exception:
            self.error = "SESSION_RECHECK_FAILED"

    def start_local(self):
        """Only the IDE entry point can start sampling. Prime inside ScriptEngine."""
        _require(not self.closed and self.task is None, "GRANT_UNAVAILABLE")
        self.task = Capture(self.grant, self.names, 10000, 250, self.clock,
                            self.reader.observe, self.reader.read)
        self.tick()

    def tick(self):
        if not self.closed and self.task is not None:
            self.task.tick()
            if self.task.reason:
                self.close()

    def request(self, action, params):
        if action == "capture_simulation":
            _require(self.task is not None and not self.job_id, "GRANT_UNAVAILABLE")
            expected = {"arm": self.arm}
            if self.consumer == "agent":
                expected["consumer"] = self.consumer
            _require(params == expected, "GRANT_SCOPE_MISMATCH")
            _require(0 <= self.clock() - self.armed_at < 45000, "GRANT_EXPIRED")
            self.job_id = str(uuid.uuid4())
            response = {"jobId": self.job_id}
            if self.reader.selected is not None:
                response["signals"] = [{"name": i.name, "kind": i.kind} for i in self.reader.selected]
            return response
        _require(action in ("poll_simulation", "cancel_simulation"), "UNKNOWN_ACTION")
        _require(self.task is not None and params == {"jobId": self.job_id}, "UNKNOWN_CAPTURE")
        if action == "cancel_simulation":
            self.close()
        if not self.closed:
            return {"state": "running", "capture": self.task.preview()}
        self.delivered = True
        _require(self.task.reason in ("complete", "cancelled", "read_timeout"), self.task.reason)
        _require(not self.error, self.error)
        return {"state": "finished", "capture": self.task.result()}


class SimulationBridge(CodesysBridge):
    """No normal project actions, automatic login or project switches on this queue."""

    def arm(self, clock, project_watch=False):
        _require(self._write_compatible() and self.system.ui_present is True, "SP15_UI_REQUIRED")
        self.job = SimulationJob(SimulationReader(self, project_watch), clock)
        self.next_beat = 0
        self.clock = clock

    def write_heartbeat(self):
        now = self.clock()
        if now < self.next_beat:
            return
        atomic_write_json(self.heartbeat_path, {
            "timestamp": time.time(), "writeCompatible": False,
            "simulationConsumer": self.job.consumer,
            "simulationArm": None if self.job.job_id or now - self.job.armed_at >= 45000 else self.job.arm,
        })
        self.next_beat = now + 1000

    def dispatch_request(self, req):
        rid = req.get("id")
        _require(re.match(r"^[a-zA-Z0-9_-]{1,100}\Z", str(rid)), "INVALID_REQUEST")
        try:
            data = self.job.request(req.get("action"), req.get("params"))
            return {"id": rid, "ok": True, "data": data, "timestamp": int(time.time() * 1000)}
        except AgentError as err:
            code = err.code
        except Exception:
            self.job.close()
            code = "CAPTURE_FAILED"
        task = self.job.task
        if code == "read_failed" and task is not None and task.failure:
            code = "read_failed:%s:%s" % task.failure
        return {"id": rid, "ok": False, "code": code, "error": code,
                "timestamp": int(time.time() * 1000)}


def arm_simulation(folder, projects, system, online, project_watch=False, bridge_type=SimulationBridge):
    """Run a local IDE timer for a single capture or an explicitly enabled resident session."""
    import clr
    import System
    clr.AddReference("System.Windows.Forms")
    from System.Windows.Forms import Timer
    from System.Diagnostics import Stopwatch

    domain = System.AppDomain.CurrentDomain
    slot = "codesys-anywhere.simulation.timer"
    _require(domain.GetData(slot) is None, "SIMULATION_BUSY")
    watch = Stopwatch.StartNew()

    def clock():
        return int(watch.ElapsedMilliseconds)

    bridge = bridge_type(folder, projects, system, online)
    bridge.arm(clock, project_watch)
    timer = Timer()
    timer.Interval = 50
    state = {"busy": False, "stop": getattr(bridge.job, "deadline", bridge.job.armed_at + 45000)}

    def stop():
        if state.get("stopped"):
            return
        state["stopped"] = True
        bridge.next_beat = 0
        bridge.job.arm = None
        timer.Stop()
        try:
            bridge.job.close()
        finally:
            timer.Dispose()
            domain.SetData(slot, None)
            bridge.write_heartbeat()

    def tick(sender, args):
        if state["busy"] or state.get("stopped"):
            return
        state["busy"] = True
        try:
            if state["stop"] is not None and clock() >= state["stop"]:
                stop()
                return
            bridge.job.tick()
            if not bridge.job.delivered:
                bridge.process_pending_requests(max_requests=1)
            if bridge.job.delivered:
                stop()
                return
            if bridge.job.job_id and not state.get("claimed"):
                state["claimed"] = True
                state["stop"] = clock() + 20000
                bridge.next_beat = 0
        except Exception as err:
            # Never let a failed read escape the WinForms callback into the IDE.
            try:
                stop()
            except Exception as cleanup:
                print("[CODESYS Anywhere] Watch cleanup: " + type(cleanup).__name__)
            print("[CODESYS Anywhere] Watch stopped: " + getattr(err, "code", type(err).__name__))
        finally:
            state["busy"] = False

    timer.Tick += tick
    domain.SetData(slot, timer)
    try:
        bridge.job.start_local()
        bridge.write_heartbeat()
        timer.Start()
        return bridge.job.arm, stop
    except Exception:
        stop()
        raise
