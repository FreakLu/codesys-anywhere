import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from codesys_anywhere_bridge.bridge_core import AgentError
from codesys_anywhere_bridge.read_grant import Identity, Observation
from codesys_anywhere_bridge.simulation import SimulationJob
from codesys_anywhere_bridge.sp15_reader import NAMES, _scalar


class TestSimulation(unittest.TestCase):
    names = NAMES
    selected = None
    for_agent = False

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
        self.job.start_local()
        return self.job.request("capture_simulation", {"arm": self.job.arm})

    def test_one_window(self):
        with self.assertRaises(AgentError):
            self.job.request("capture_simulation", {"arm": self.job.arm})
        self.job.start_local()
        with self.assertRaises(AgentError):
            self.job.request("capture_simulation", {"arm": self.job.arm, "names": ["Other.X"]})
        token = self.job.request("capture_simulation", {"arm": self.job.arm})
        partial = self.job.request("poll_simulation", token)["capture"]
        self.assertEqual(partial["endReason"], "running")
        for self.now in range(0, 10100, 50):
            self.job.tick()
        result = self.job.request("poll_simulation", token)["capture"]
        self.assertEqual((len(result["frames"]), result["missedSlots"], self.released), (40, 0, 1))
        with self.assertRaises(AgentError):
            self.job.request("capture_simulation", {"arm": self.job.arm})
        self.assertEqual(len(partial["frames"]), 1)

    def test_late_claim_never_restarts_capture(self):
        self.job.start_local()
        self.now = 10000
        self.job.tick()
        token = self.job.request("capture_simulation", {"arm": self.job.arm})
        result = self.job.request("poll_simulation", token)
        self.assertEqual((result["state"], self.reads), ("finished", 1))

    def test_only_manual_agent_selection_can_be_claimed_by_agent(self):
        self.job.start_local()
        with self.assertRaises(AgentError):
            self.job.request("capture_simulation", {"arm": self.job.arm, "consumer": "agent"})
        self.for_agent = True
        agent = SimulationJob(self, lambda: self.now)
        agent.start_local()
        with self.assertRaises(AgentError):
            agent.request("capture_simulation", {"arm": agent.arm})
        self.assertIn("jobId", agent.request("capture_simulation", {"arm": agent.arm, "consumer": "agent"}))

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
        self.assertEqual((self.reads, self.released), (1, 1))
        other = SimulationJob(self, lambda: self.now)
        other.start_local()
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
