# -*- coding: utf-8 -*-
import os
import sys
import unittest
import tempfile
from collections import namedtuple

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from unittest.mock import Mock, patch
from types import SimpleNamespace as NS
from codesys_anywhere_bridge.sp15_reader import SimulationReader
from codesys_anywhere_bridge.resident import ResidentBridge, ResidentJob
from codesys_anywhere_bridge.bridge_core import AgentError, CodesysBridge
from codesys_anywhere_bridge.read_grant import Identity, Observation


class Reader:
    catalog = [namedtuple("Item", "name kind")("Main.x", "INT")]
    names = ("Main.x",)

    def bind(self, items):
        pass

    def observe(self):
        return Observation(Identity("p", "d", "a", "g", "s"), True, True, 1, True, {"Main.x": "data"})

    def read(self, names):
        return {"Main.x": 1}

    def check_session(self):
        pass

    def close(self):
        pass


class ResidentTest(unittest.TestCase):
    def test_watch_launcher_requires_interactive_registration_and_one_use_ticket(self):
        with tempfile.TemporaryDirectory() as root:
            project = type("Projects", (), {"primary": object()})
            bridge = CodesysBridge(root, project, None)
            def request(**params):
                return bridge.dispatch_request({"action": "prepare_watch", "params": params})
            self.assertEqual(request(ticket="first")["code"], "UNKNOWN_ACTION")
            bridge.watch_launcher = lambda: {"session": "local"}
            bridge.watch_ticket = "first"
            self.assertEqual(request(ticket="first", script="any")["code"], "WATCH_REQUEST_EXPIRED")
            self.assertEqual(request(ticket="first")["data"], {"session": "local"})
            self.assertEqual(request(ticket="first")["code"], "WATCH_REQUEST_EXPIRED")
            self.assertEqual(bridge.dispatch_request({"action": "login"})["code"], "FORBIDDEN_BY_SAFETY_FIREWALL")

    def test_resident_needs_no_dialog_and_rechecks_session(self):
        with tempfile.TemporaryDirectory() as root:
            system = type("System", (), {"ui_present": True, "version": "3.5.15.0"})
            bridge = ResidentBridge(root, None, system)
            with patch("codesys_anywhere_bridge.resident.SimulationReader") as make_reader:
                reader = make_reader.return_value
                reader.catalog = Reader.catalog
                bridge.arm(lambda: 0)
                make_reader.assert_called_once_with(bridge, resident=True)
                reader.check_session.assert_called_once_with()
                reader.read.assert_not_called()
                reader.check_session.side_effect = AgentError("SIMULATION_REQUIRED", "refused")
                with self.assertRaises(AgentError):
                    bridge.arm(lambda: 0)

    def test_launch_failure_keeps_reason_without_private_details(self):
        with tempfile.TemporaryDirectory() as root:
            bridge = CodesysBridge(root, type("Projects", (), {"primary": object()}), None)
            def fail():
                raise ValueError("private project path")
            bridge.watch_launcher = fail
            bridge.watch_ticket = "once"
            result = bridge.dispatch_request({"action": "prepare_watch", "params": {"ticket": "once"}})
            self.assertEqual(result["code"], "WATCH_INITIALIZATION_FAILED")
            self.assertIn("ValueError", result["error"])
            self.assertNotIn("private", result["error"])
            self.assertEqual(bridge.watch_issue, result["error"])

    def test_relogin_rebinds_only_missing_paths_on_next_guarded_read(self):
        class NoMonitoringValueException(Exception):
            pass
        reader = SimulationReader.__new__(SimulationReader)
        reader.handle = None
        reader._check_session = Mock()
        reader.system = NS(Array={str: list}, String=str)
        handle = Mock(is_logged_in=True)
        reader.borrow_handle(handle)
        good, stale = "Main.Motor2.Speed", "Main.Sensors[1]"
        reader.names = (good,)
        reader.selected = [NS(name=good, kind="DINT")]
        handle.read_values.side_effect = [["10"], NoMonitoringValueException(), ["11", "17"], ["12", "18"]]
        self.assertEqual(reader.read(reader.names), {good: 10})
        reader.names = (good, stale)
        reader.selected.append(NS(name=stale, kind="DINT"))
        with self.assertRaisesRegex(AgentError, "WATCH_VALUE_UNAVAILABLE"):
            reader.read(reader.names)
        self.assertEqual(handle.read_values.call_count, 2)
        with self.assertRaisesRegex(AgentError, "GRANT_SCOPE_MISMATCH"):
            reader.read([good, stale.lower()])
        self.assertEqual(reader.read(reader.names), {good: 11, stale: 17})
        self.assertEqual(reader.read(reader.names), {good: 12, stale: 18})
        self.assertEqual([call.args[0] for call in handle.read_values.call_args_list],
                         [[good], [good, stale], [good, stale.lower()], [good, stale.lower()]])
        reader.close()
        handle.Dispose.assert_not_called()
        reader.borrow_handle(handle)
        self.assertEqual(reader._monitor_paths(reader.names), [good, stale])

    def test_missing_monitoring_values_retry_without_reusing_samples(self):
        class NoMonitoringValueException(Exception):
            pass
        now = 0
        reader = Reader()
        adapter = SimulationReader.__new__(SimulationReader)
        adapter.names, adapter.selected = reader.names, reader.catalog
        adapter.system = NS(Array={str: list}, String=str)
        adapter.handle = Mock(is_logged_in=True)
        read = adapter.handle.read_values
        read.side_effect = [NoMonitoringValueException("localized"), ["2"]]
        reader.read = adapter.read
        reader.bind = Mock()
        job = ResidentJob(reader, lambda: now)
        client = dict(session=job.arm, names=list(reader.names))
        owner = dict(client, **job.request("watch_subscribe", client))
        job.tick()
        now = 100
        job.tick()
        self.assertEqual(read.call_count, 1)
        self.assertEqual(job.request("watch_poll", owner), {})
        now = 250
        job.tick()
        capture = job.request("watch_poll", owner)["capture"]
        self.assertEqual(capture["missedSlots"], 1)
        self.assertEqual(capture["frames"][0]["values"], {"Main.x": 2})
        self.assertEqual(reader.bind.call_count, 2)
        read.side_effect = ValueError("different failure")
        now = 500
        with self.assertRaises(ValueError):
            job.tick()

    def test_unavailable_stream_replies_to_watch_and_agent_then_allows_resubscribe(self):
        now = 0
        reader = Reader()
        job = ResidentJob(reader, lambda: now)
        client = dict(session=job.arm, names=list(reader.names))
        owner = dict(client, **job.request("watch_subscribe", client))
        job.request("watch_share", dict(owner, enabled=True))
        task = job.request("watch_begin", dict(client, seconds=31))
        with patch.object(reader, "read", side_effect=AgentError("WATCH_VALUE_UNAVAILABLE", "SP15")):
            for now in range(0, 2001, 250):
                job.tick()
        self.assertIsNone(job.grant)
        self.assertIsNone(job.stream)
        for action, params in [("watch_poll", owner), ("watch_progress", dict(client, task=task["task"]))]:
            with self.assertRaises(AgentError) as result:
                job.request(action, params)
            self.assertEqual(result.exception.code, "WATCH_VALUE_UNAVAILABLE")
        fresh = dict(client, **job.request("watch_subscribe", client))
        job.tick()
        self.assertEqual(len(job.request("watch_poll", fresh)["capture"]["frames"]), 1)

    def test_editor_batch_never_replaces_stream_or_accepts_expressions(self):
        job = ResidentJob(Reader(), lambda: 5)
        client = dict(session=job.arm, names=["Main.x"])
        with self.assertRaises(AgentError):
            job.request("watch_inline", dict(client, names=["Main.x()"]))
        self.assertEqual(job.request("watch_inline", client)["values"], {"Main.x": 1})
        self.assertIsNone(job.stream)
        task = job.request("watch_begin", dict(client, seconds=31))
        with self.assertRaises(AgentError):
            job.request("watch_inline", client)
        self.assertEqual(job.background.key, task["task"])

    def test_catalog_pages_are_bounded_and_reuse_declaration_guids(self):
        class Declaration(object):
            calls = 0
            @property
            def guid(self):
                self.calls += 1
                return "{ABC}"
        owner, reader = Declaration(), Reader()
        reader.catalog = [NS(name="Main.a[%d]" % i, kind="INT", owner=owner, chain=(owner,))
                          for i in range(2050)]
        job = ResidentJob(reader, lambda: 0)
        def page(offset, limit):
            return job.request("watch_catalog", dict(session=job.arm, offset=offset, limit=limit))
        first = page(0, 2048)
        last = page(2048, 2048)
        self.assertEqual((first["total"], len(first["signals"]), len(last["signals"])), (2050, 2048, 2))
        self.assertEqual(last["signals"][1], dict(name="Main.a[2049]", kind="INT", ownerGuid="abc", owners=["abc"]))
        self.assertEqual(owner.calls, 1)
        for offset, limit in [(-1, 10), (0, 2049), (2050, 1), (True, 1)]:
            with self.assertRaisesRegex(AgentError, "INVALID_CATALOG_PAGE"):
                page(offset, limit)
        self.assertEqual(len(job.request("watch_catalog", dict(session=job.arm))["signals"]), 2050)

    def test_background_full_window_without_heartbeat(self):
        now = 0
        job = ResidentJob(Reader(), lambda: now)
        client = dict(session=job.arm)
        start = dict(client, names=["Main.x"], seconds=1800)
        result = job.request("watch_begin", start)
        task = dict(client, task=result["task"])
        with self.assertRaises(AgentError):
            job.request("watch_begin", start)
        for now in range(0, 1800001, 250):
            if now != 500:
                job.tick()
            if now == 750:
                self.assertEqual(job.request("watch_progress", task)["received"], 3)
        self.assertIsNone(job.stream)
        report = job.request("watch_progress", task)
        self.assertEqual((report["state"], report["received"], report["missedSlots"]), ("complete", 7199, 1))
        self.assertIsNone(job.request("watch_rows", task)["rows"][2])
        self.assertEqual(job.request("watch_rows", dict(task, start=7199))["rows"], [[1799750, 1]])
        now += 1800000
        with self.assertRaises(AgentError):
            job.request("watch_progress", task)

    def test_short_sample_pins_shared_selection_before_first_frame_and_during_gaps(self):
        now = 0
        job = ResidentJob(Reader(), lambda: now)
        client = dict(session=job.arm, names=["Main.x"])
        owner = dict(client, **job.request("watch_subscribe", client))
        agent = dict(client, allowShared=True)
        with self.assertRaisesRegex(AgentError, "WATCH_BUSY"):
            job.request("watch_subscribe", agent)
        job.request("watch_share", dict(owner, enabled=True))
        self.assertEqual(job.request("watch_subscribe", agent), dict(history=job.history_id, firstSlot=1))
        job.tick()
        now = 1500
        self.assertEqual(job.request("watch_subscribe", agent), dict(history=job.history_id, firstSlot=7))
        self.assertEqual((job.stream, job.lease), (owner["stream"], 4000))
        with self.assertRaisesRegex(AgentError, "WATCH_BUSY"):
            job.request("watch_subscribe", client)
        job.request("watch_share", dict(owner, enabled=False))
        with self.assertRaisesRegex(AgentError, "PRIVATE"):
            job.request("watch_history", dict(client, history=job.history_id, seconds=1))

    def test_background_sharing_and_cancellation(self):
        now = 0
        job = ResidentJob(Reader(), lambda: now)
        client = dict(session=job.arm)
        start = dict(client, names=["Main.x"], seconds=31)
        with self.assertRaises(AgentError):
            job.request("watch_begin", dict(start, seconds=1801))
        owner = dict(client, **job.request("watch_subscribe", dict(client, names=["Main.x"])))
        with self.assertRaises(AgentError):
            job.request("watch_begin", start)
        job.request("watch_share", dict(owner, enabled=True))
        task = dict(client, task=job.request("watch_begin", start)["task"])
        now = 250
        job.tick()
        self.assertEqual(job.request("watch_cancel", task)["state"], "cancelled")
        self.assertEqual(job.stream, owner["stream"])
        self.assertEqual(job.lease, 4000)
        job.request("watch_share", dict(owner, enabled=False))
        with self.assertRaises(AgentError):
            job.request("watch_rows", task)
        job.request("watch_release", owner)
        task = dict(client, task=job.request("watch_begin", start)["task"])
        job.request("watch_cancel", task)
        self.assertIsNone(job.stream)

    def test_rollover_and_private_history(self):
        now = 0
        job = ResidentJob(Reader(), lambda: now)
        client = dict(session=job.arm)
        owner = dict(client, **job.request("watch_subscribe", dict(client, names=["Main.x"])))
        for now in range(0, 1800500, 250):
            if now != 750:
                job.tick()
            if now % 2000 == 0:
                job.request("watch_poll", owner)
        query = dict(client, seconds=1800)
        with self.assertRaises(AgentError):
            job.request("watch_history", query)
        job.request("watch_share", dict(owner, enabled=True))
        page = job.request("watch_history", query)
        self.assertEqual((page["start"], page["end"]), (2, 7201))
        self.assertEqual(page["rows"][:3], [[500, 1], None, [1000, 1]])
        self.assertEqual(len(page["rows"]), 600)
        job.request("watch_share", dict(owner, enabled=False))
        with self.assertRaises(AgentError):
            job.request("watch_history", query)
        job.request("watch_share", dict(owner, enabled=True))
        now += 4100
        job.tick()
        self.assertIsNone(job.ring)
        self.assertFalse(job.shared)
        job.request("watch_end", client)
        self.assertTrue(job.delivered)
