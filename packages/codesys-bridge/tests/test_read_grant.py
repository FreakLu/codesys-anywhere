import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from codesys_anywhere_bridge.bridge_core import AgentError
from codesys_anywhere_bridge.read_grant import Identity, Observation, ReadGrant

NAMES = ("Main.Enabled",)
IDENTITY = Identity("fixture", "device", "application", "generation-1", "compiled-a")
OBSERVED = Observation(IDENTITY, True, True, 1, True, {"Main.Enabled": "data"})


class ReadGrantTest(unittest.TestCase):
    def test_rejects_missing_or_ambiguous_evidence(self):
        for change in (dict(simulation=False), dict(logged_in=False), dict(login_count=2),
                       dict(login_count=True), dict(program_verified=False),
                       dict(identity=IDENTITY._replace(program="")), dict(symbols={}),
                       dict(symbols={"Main.Enabled": "property"})):
            with self.assertRaises(AgentError):
                ReadGrant(OBSERVED._replace(**change), NAMES, "capture", 0, 1000)

    def test_rejects_expressions_even_when_listed(self):
        for name in ("Main.F()", "Main.X[0]", "Main.X + 1", "Main.X\n"):
            with self.assertRaises(AgentError):
                ReadGrant(OBSERVED._replace(symbols={name: "data"}), [name], "snapshot", 0, 1000)

    def test_fixed_index_requires_declaration_evidence(self):
        name = "Main.Drives[-1].Enabled"
        ReadGrant(OBSERVED._replace(symbols={name: "indexed-data"}), [name], "snapshot", 0, 1000)
        for name in ("Main.X[i]", "Main.X[2+1]", "Main.X[1]()"):
            with self.assertRaises(AgentError):
                ReadGrant(OBSERVED._replace(symbols={name: "indexed-data"}), [name], "snapshot", 0, 1000)

    def test_invalidated_grant_cannot_be_reused(self):
        for args in ((OBSERVED, NAMES, "capture", 1000), (OBSERVED, NAMES, "capture", 3),
                     (OBSERVED, NAMES, "snapshot", 6), (OBSERVED, ["Main.X"], "capture", 6),
                     (OBSERVED._replace(simulation=None), NAMES, "capture", 6),
                     (OBSERVED._replace(identity=IDENTITY._replace(generation="new")), NAMES, "capture", 6)):
            grant = ReadGrant(OBSERVED, NAMES, "capture", 0, 1000)
            grant.check(OBSERVED, NAMES, "capture", 5)
            with self.assertRaises(AgentError):
                grant.check(*args)
            with self.assertRaises(AgentError) as caught:
                grant.check(OBSERVED, NAMES, "capture", 7)
            self.assertEqual(caught.exception.code, "GRANT_REVOKED")
