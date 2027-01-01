import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from codesys_anywhere_bridge.bridge_core import AgentError
from codesys_anywhere_bridge.read_grant import Identity, Observation
from codesys_anywhere_bridge.simulation import SimulationJob
from codesys_anywhere_bridge.sp15_reader import NAMES, _scalar


class TestSimulation(unittest.TestCase):
    def setUp(self):
        self.now = self.released = self.reads = 0
        self.session = "first"
        self.job = SimulationJob(self, lambda: self.now)

    def observe(self):
        who = Identity("fixture", "dev", "app", self.session, "program")
        return Observation(who, True, True, 1, True, dict.fromkeys(NAMES, "data"))

    def read(self, names):
        self.reads += 1
        return dict(zip(names, [False, self.reads, 0.0, False, False]))

    def close(self):
        self.released += 1

    def start(self):
        return self.job.request("capture_simulation", {"arm": self.job.arm})

    def test_one_window(self):
        with self.assertRaises(AgentError):
            self.job.request("capture_simulation", {"arm": self.job.arm, "names": ["Other.X"]})
        token = self.start()
        for self.now in range(0, 10100, 50):
            self.job.tick()
        result = self.job.request("poll_simulation", token)["capture"]
        self.assertEqual((len(result["frames"]), result["missedSlots"], self.released), (40, 0, 1))
        with self.assertRaises(AgentError):
            self.start()

    def test_identity_loss_blocks_result(self):
        token = self.start()
        self.job.tick()
        self.session = "second"
        self.now = 250
        self.job.tick()
        self.assertEqual((self.reads, self.released), (1, 1))
        with self.assertRaises(AgentError):
            self.job.request("poll_simulation", token)

    def test_cancel_and_expiry(self):
        token = self.start()
        self.job.request("cancel_simulation", token)
        self.job.tick()
        self.assertEqual((self.reads, self.released), (0, 1))
        other = SimulationJob(self, lambda: self.now)
        self.now = 45000
        with self.assertRaises(AgentError):
            other.request("capture_simulation", {"arm": other.arm})

    def test_localized_message_is_not_a_sample(self):
        with self.assertRaises(AgentError) as error:
            _scalar(u"\u672a\u77e5", 2)
        self.assertEqual(error.exception.code, "NON_ASCII_SAMPLE")

    def test_scalar(self):
        self.assertIs(_scalar("BOOL#FALSE", 0), False)
        self.assertEqual(_scalar("REAL#1.5", 2), 1.5)
        for value in ("NaN", "INF", "BOOL#0"):
            with self.assertRaises(AgentError):
                _scalar(value, 2)
