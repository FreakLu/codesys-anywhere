import json
import os
import sys
import tempfile
import unittest
from types import SimpleNamespace as NS
from unittest.mock import Mock, patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from codesys_anywhere_bridge.bridge_core import AgentError, CodesysBridge
from codesys_anywhere_bridge.simulation_session import SimulationSession


class TestSimulationSession(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        path = os.path.join(root.name, "Demo.project")
        with open(path, "w") as f:
            f.write("fixture")
        self.app = NS(guid="app", is_uptodate=True)
        self.sim = True
        device = NS(guid="device", get_children=lambda deep: [self.app], get_simulation_mode=lambda: self.sim)
        project = NS(path=path, active_application=self.app, dirty=False, get_children=lambda deep: [device])
        self.handle = Mock(is_logged_in=False, application_state="stop")
        self.handle.login.side_effect = lambda *args: setattr(self.handle, "is_logged_in", True)
        self.handle.logout.side_effect = lambda: setattr(self.handle, "is_logged_in", False)
        self.handle.start.side_effect = lambda: setattr(self.handle, "application_state", "run")
        self.agent = CodesysBridge(root.name, NS(primary=project), NS(prompt_handling=7),
                                   NS(create_online_application=Mock(return_value=self.handle)))
        with open(os.path.join(self.agent.meta_dir, "config.json"), "w") as f:
            json.dump(dict(projectFile="Demo.project"), f)
        self.session = SimulationSession(self.agent, {})
        self.params = dict(project=path, stamp=self.agent._save_stamp(project))
        se = NS(OnlineChangeOption=NS(Keep=3, Never=0), PromptHandling=NS(LogSimplePrompts=2))
        for ctx in [patch.dict(sys.modules, scriptengine=se),
                    patch("codesys_anywhere_bridge.simulation_session._login_id",
                          side_effect=lambda active: 1 if self.handle.is_logged_in else None)]:
            ctx.start()
            self.addCleanup(ctx.stop)

    def prepare(self, mode):
        return self.session.prepare(dict(self.params, mode=mode))

    def test_no_device_or_replay(self):
        self.sim = False
        with self.assertRaises(AgentError):
            self.prepare("replace")
        self.sim = True
        pending = self.prepare("replace")
        self.sim = False
        self.assertEqual(self.session.execute(pending)["code"], "SIMULATION_REQUIRED")
        self.sim = True
        with self.assertRaises(AgentError):
            self.session.execute(pending)
        self.agent.online.create_online_application.assert_not_called()
        self.assertEqual(self.agent.system.prompt_handling, 7)

    def test_keep_run_exit_and_explicit_replace(self):
        self.assertTrue(self.session.execute(self.prepare("connect"))["success"])
        self.handle.login.assert_called_once_with(3, False)
        self.handle.start.assert_called_once_with()
        with self.assertRaises(AgentError):
            self.prepare("replace")
        self.assertTrue(self.session.execute(self.prepare("disconnect"))["success"])
        self.handle.logout.assert_called_once_with()
        self.assertTrue(self.session.execute(self.prepare("replace"))["success"])
        self.handle.login.assert_called_with(0, False)
        self.assertEqual(self.agent.system.prompt_handling, 7)

    def test_no_download_fallback_and_diagnostics(self):
        self.app.is_uptodate = False
        self.assertEqual(self.session.execute(self.prepare("connect"))["code"], "SIMULATION_DOWNLOAD_REQUIRED")
        self.handle.start.assert_not_called()
        self.handle.login.assert_called_once_with(3, False)
        self.handle.is_logged_in = False
        self.handle.login.side_effect = ValueError("download failed")
        report = self.session.execute(self.prepare("replace"))
        self.assertEqual((report["success"], report["stage"], report["detail"]), (False, "download", "download failed"))
        self.assertEqual(self.agent.system.prompt_handling, 7)
