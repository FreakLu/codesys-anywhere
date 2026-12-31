import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from codesys_anywhere_bridge.read_grant import Identity, Observation, ReadGrant
from codesys_anywhere_bridge.capture import Capture


class TestCapture(unittest.TestCase):
    def setUp(self):
        self.now = 0
        self.names = ("Main.Enable", "Main.Speed")
        self.obs = Observation(Identity("project", "device", "app", "epoch", "program"),
                               True, True, 1, True, dict.fromkeys(self.names, "data"))
        self.grant = ReadGrant(self.obs, self.names, "capture", 0, 20000)

    def task(self, read):
        return Capture(self.grant, self.names, 10000, 250,
                       lambda: self.now, lambda: self.obs, read)

    def test_regular_window_preserves_false_and_missing(self):
        job = self.task(lambda names: {names[0]: False, "extra": 123})
        for self.now in range(0, 10001, 50):
            job.tick()
        result = job.result()
        self.assertEqual(result["endReason"], "complete")
        self.assertEqual(len(result["frames"]), 40)
        self.assertEqual(result["missedSlots"], 0)
        self.assertEqual(result["frames"][0]["values"], {"Main.Enable": False, "Main.Speed": None})

    def test_slow_reads_skip_slots_and_ignore_nested_ticks(self):
        def read(names):
            job.tick()
            self.now += 510
            return dict.fromkeys(names, 0)
        job = self.task(read)
        job.tick()
        job.tick()
        self.now = 750
        job.tick()
        job.cancel()
        job.tick()
        result = job.result()
        self.assertEqual(result["endReason"], "cancelled")
        self.assertEqual([p["slot"] for p in result["frames"]], [0, 3])
        self.assertEqual(result["missedSlots"], 4)

    def test_invalidated_during_read_discards_only_inflight_frame(self):
        def read(names):
            if self.now:
                self.obs = self.obs._replace(logged_in=False)
            return dict.fromkeys(names, 1)
        job = self.task(read)
        job.tick()
        self.now = 250
        job.tick()
        self.assertEqual(job.reason, "LOGIN_NOT_UNIQUE")
        self.assertEqual(len(job.result()["frames"]), 1)

    def test_revocation_and_deadline(self):
        calls = []
        job = self.task(lambda names: calls.append(names))
        self.grant.revoke()
        job.tick()
        self.assertEqual(job.reason, "GRANT_REVOKED")
        self.assertFalse(calls)

    def test_read_past_end_is_discarded(self):
        def read(names):
            self.now = 10001
            return dict.fromkeys(names, True)
        job = self.task(read)
        job.tick()
        self.assertEqual(job.reason, "read_timeout")
        self.assertFalse(job.result()["frames"])
