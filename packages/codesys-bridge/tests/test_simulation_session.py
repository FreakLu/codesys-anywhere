import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from types import SimpleNamespace as NS
from unittest.mock import Mock, patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from codesys_anywhere_bridge.bridge_core import AgentError, CodesysBridge
from codesys_anywhere_bridge.simulation_session import SimulationSession
from codesys_anywhere_bridge.daemon_runner import _accept_initial_open
from codesys_anywhere_bridge.sp15_reader import SimulationReader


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

    def test_daemon_reload_uses_selected_workspace_after_switching_back(self):
        entry = Path(__file__).resolve().parents[1] / "scripts" / "codesys_anywhere_daemon.py"
        host = NS(projects=object(), system=[])
        with patch.dict(sys.modules, scriptengine=host), patch.object(sys, "path", list(sys.path)):
            for name in ("A", "B", "A"):
                folder = Path(self.agent.workspace_root, name, ".codesys-anywhere", "bridge")
                module = folder / "codesys_anywhere_bridge"
                module.mkdir(parents=True, exist_ok=True)
                (module / "__init__.py").touch()
                (module / "daemon_runner.py").write_text(
                    "def start_codesys_ui_daemon(**kw): kw['system_api'].append(%r)" % name)
                script = folder / entry.name
                script.write_bytes(entry.read_bytes())
                runpy.run_path(str(script))
            self.assertEqual(host.system, ["A", "B", "A"])
            self.assertEqual(sys.path.count(str(folder)), 1)

    def test_connect_opens_before_prime_and_refreshes_heartbeat_before_reply(self):
        agent = self.agent
        project, agent.projects.primary = agent.projects.primary, None
        order = []
        def request(ms):
            with open(os.path.join(agent.requests_dir, "req-open.json"), "w") as f:
                json.dump(dict(id="open", action="open_project", params={"projectPath": project.path}), f)
        def opened(params):
            self.assertEqual(params["projectPath"], project.path)
            agent.projects.primary = project
            order.append("open")
            return {"projectOpen": True}
        agent.system.delay = request
        agent._handle_open_project = opened
        agent.write_heartbeat = lambda: order.append("beat")
        with patch("codesys_anywhere_bridge.bridge_core.atomic_write_json",
                   side_effect=lambda path, data: order.append("reply")):
            _accept_initial_open(agent)
        start = order.index("open")
        self.assertEqual(order[start:start+3], ["open", "beat", "reply"])
        self.session.prime()
        self.assertEqual(self.session.display_state(project, self.params["stamp"], False), "ready")
        self.handle.login.assert_not_called()

    def test_session_reply_follows_status_even_when_shared_folder_is_busy(self):
        agent = self.agent
        for fail_once in (False, True):
            order = []
            def beat():
                order.append("beat")
                if fail_once and order == ["beat", "execute", "beat"]:
                    raise IOError("busy")
            def execute(req):
                order.append("execute")
                return dict(ok=True, data=dict(success=True))
            agent.write_heartbeat = beat
            agent.dispatch_request = execute
            with open(os.path.join(agent.requests_dir, "req-session.json"), "w") as f:
                json.dump(dict(id="session", action="simulation_execute"), f)
            with patch("codesys_anywhere_bridge.bridge_core.atomic_write_json",
                       side_effect=lambda path, data: order.append("reply")):
                agent.process_pending_requests()
            self.assertEqual(order, ["beat", "execute", "beat", "reply", "beat"])

    def test_prepared_handle_is_required_and_pinned(self):
        self.sim = False
        with self.assertRaises(AgentError):
            self.session.prime()
        self.agent.online.create_online_application.assert_not_called()
        self.sim = True
        with self.assertRaisesRegex(AgentError, "SIMULATION_RELOAD_REQUIRED"):
            self.prepare("connect")
        self.session.prime()
        self.app.guid = "another"
        with self.assertRaisesRegex(AgentError, "SIMULATION_RELOAD_REQUIRED"):
            self.prepare("replace")
        self.handle.login.assert_not_called()

    def test_simulation_label_requires_the_bound_device_and_current_login(self):
        self.session.prime()
        project = self.agent.projects.primary
        def status(online):
            return self.session.display_state(project, self.agent._save_stamp(project), online)
        self.assertEqual(status(False), "ready")
        self.assertIsNone(status(True))
        self.handle.is_logged_in = True
        self.assertEqual(status(True), "stop")
        self.handle.application_state = "run"
        self.assertEqual(status(True), "run")
        self.sim = False
        self.assertIsNone(status(True))
        self.agent.system.background_loading_of_libraries_finished = False
        self.assertTrue(self.agent._loading_libraries())

    def test_no_device_or_replay(self):
        self.sim = False
        with self.assertRaises(AgentError):
            self.prepare("replace")
        self.sim = True
        self.session.prime()
        pending = self.prepare("replace")
        self.sim = False
        self.assertEqual(self.session.execute(pending)["code"], "SIMULATION_REQUIRED")
        self.sim = True
        with self.assertRaises(AgentError):
            self.session.execute(pending)
        self.handle.login.assert_not_called()
        self.assertEqual(self.agent.system.prompt_handling, 7)

    def test_keep_run_exit_and_explicit_replace(self):
        self.session.prime()
        self.agent.online.create_online_application.side_effect = SystemError("Stack empty")
        self.assertTrue(self.session.execute(self.prepare("connect"))["success"])
        self.handle.login.assert_called_once_with(3, False)
        self.handle.start.assert_called_once_with()
        with self.assertRaises(AgentError):
            self.prepare("replace")
        reader = SimulationReader.__new__(SimulationReader)
        reader.handle = None
        reader._check_session = Mock()
        reader.borrow_handle(self.session.watch_handle())
        reader.open_handle()
        reader.close()
        self.handle.Dispose.assert_not_called()
        self.assertTrue(self.session.execute(self.prepare("disconnect"))["success"])
        self.handle.logout.assert_called_once_with()
        self.assertTrue(self.session.execute(self.prepare("replace"))["success"])
        self.handle.login.assert_called_with(0, False)
        self.agent.online.create_online_application.assert_called_once_with(self.app)
        self.session.close()
        self.session.close()
        self.handle.Dispose.assert_called_once_with()
        self.assertEqual(self.agent.system.prompt_handling, 7)

    def test_no_download_fallback_and_diagnostics(self):
        self.session.prime()
        self.app.is_uptodate = False
        self.assertEqual(self.session.execute(self.prepare("connect"))["code"], "SIMULATION_DOWNLOAD_REQUIRED")
        self.handle.start.assert_not_called()
        self.handle.login.assert_called_once_with(3, False)
        self.handle.is_logged_in = False
        self.handle.login.side_effect = ValueError("download failed")
        report = self.session.execute(self.prepare("replace"))
        self.assertEqual((report["success"], report["stage"], report["detail"]), (False, "download", "download failed"))
        self.assertEqual(self.agent.system.prompt_handling, 7)
