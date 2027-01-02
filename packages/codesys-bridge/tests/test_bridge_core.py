# -*- coding: utf-8 -*-
from __future__ import print_function

import os
import shutil
import sys
import tempfile
import unittest

AGENT_PKG_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if AGENT_PKG_ROOT not in sys.path:
    sys.path.insert(0, AGENT_PKG_ROOT)

from codesys_anywhere_bridge.bridge_core import CodesysBridge, FORBIDDEN_PLC_ACTIONS
from codesys_anywhere_bridge.mock_runtime import MockCodesysRuntime
from codesys_anywhere_bridge.xml_compat import detect_xml_format_from_file


class TestCodesysBridge(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.mkdtemp(prefix="cds-agent-py-test-")
        self.runtime = MockCodesysRuntime(xml_format="sp15_lines")
        self.agent = CodesysBridge(
            workspace_root=self.temp_dir,
            projects_api=self.runtime.projects,
            system_api=self.runtime.system,
            online_api=self.runtime.online,
            pou_type_enum=self.runtime.PouType,
        )

    def test_unknown_version_is_read_only(self):
        self.runtime.system.version = "3.5.15.0"
        payload = self.agent.build_status_payload()
        self.assertTrue(payload["writeCompatible"])
        self.assertEqual(payload["protocolVersion"], 1)
        self.assertIn("sync_v1", payload["capabilities"])
        self.assertIn("write_guard", payload["capabilities"])
        self.assertIn("library_details", payload["capabilities"])
        self.runtime.system.version = ""
        self.assertFalse(self.agent.build_status_payload()["writeCompatible"])
        self.runtime.system.version = "3.5.15.01"
        self.assertFalse(self.agent.build_status_payload()["writeCompatible"])
        for action in ("apply_changes", "save_project"):
            self.assertEqual(self.agent.dispatch_request({"action": action})["code"], "READ_ONLY")

    def test_precompile_snapshot_preserves_messages(self):
        from codesys_anywhere_bridge.mock_runtime import MockMessageObject
        target = os.path.join(self.temp_dir, "ReadOnly.project")
        self.runtime.seed_project_file(target, [])
        self.runtime.projects.open(target)
        self.runtime.system.add_message("precompile", MockMessageObject("Error", "unknown identifier", code="C0046"))
        for _ in range(2):
            data = self.agent.dispatch_request(dict(action="read_messages", params=dict(expectedProjectPath=target)))
            group = data["data"]["categories"][0]
            self.assertEqual(group["errors"], 1)
            self.assertEqual(group["messages"][0]["code"], "C0046")

    def test_script_api_heartbeat_and_disposal(self):
        from types import SimpleNamespace
        target = os.path.join(self.temp_dir, "Status.project")
        self.runtime.seed_project_file(target, [])
        self.runtime.projects.open(target)
        disposed = []
        self.agent.online = SimpleNamespace(create_online_application=lambda app:
            SimpleNamespace(is_logged_in=False, Dispose=lambda: disposed.append(1)))
        self.agent.write_heartbeat()
        self.assertEqual(disposed, [1])
        self.assertEqual(self.agent.plc_probe, "verified")
        self.agent.online = SimpleNamespace(create_online_application=lambda app: 1 / 0)
        self.assertIsNone(self.agent.is_plc_online())
        self.assertIn("create_online_application", self.agent.plc_probe)

    def test_sp15_gui_rechecks_logins_and_never_falls_back_on_errors(self):
        target = os.path.join(self.temp_dir, "Status.project")
        self.runtime.seed_project_file(target, [])
        self.runtime.projects.open(target)
        self.agent.use_sp15_manager = True
        counts = iter([0, 1, 2, None, -1, False])
        self.agent._login_count = lambda: next(counts)
        self.assertIs(self.agent.write_heartbeat()["plcOnline"], False)
        for action in ("apply_changes", "save_project"):
            self.assertEqual(self.agent.dispatch_request(dict(action=action))["code"], "PLC_ONLINE")
        # Invalid results and an exhausted iterator must all lock out writes.
        for action in ("apply_changes", "save_project", "build", "open_project"):
            self.assertEqual(self.agent.dispatch_request(dict(action=action))["code"], "PLC_STATUS_UNKNOWN")

    def test_dialog_worker_is_scoped_to_the_ide_and_cleaned_up(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        from codesys_anywhere_bridge.dialog_worker import start
        info = SimpleNamespace(EnvironmentVariables={})
        child = Mock(HasExited=False)
        api = Mock()
        api.Start.return_value = child
        modules = {
            "System": SimpleNamespace(Environment=SimpleNamespace(SystemDirectory="System32")),
            "System.Diagnostics": SimpleNamespace(Process=api, ProcessStartInfo=lambda exe: info),
            "System.IO": SimpleNamespace(File=SimpleNamespace(GetAttributes=lambda name: 0,
                ReadAllText=lambda name: 'test'), FileAttributes=SimpleNamespace(ReparsePoint=1024))
        }
        with patch.dict(sys.modules, modules):
            stop = start(self.agent)
            session = info.EnvironmentVariables['CA_DIALOG_SESSION']
            self.assertEqual(self.agent.build_status_payload()['dialogSession'], session)
            self.assertEqual(info.EnvironmentVariables['CA_DIALOG_PID'], str(os.getpid()))
            self.assertNotIn(self.temp_dir, info.Arguments)
            self.assertTrue(info.CreateNoWindow)
            self.assertFalse(info.UseShellExecute)
            stop()
            child.Kill.assert_called_once()
            self.assertIsNone(self.agent.dialog_session)

    def test_reload_refuses_watch_changed_project_and_unsigned_files(self):
        import json
        import time
        from unittest.mock import Mock, patch
        from codesys_anywhere_bridge import daemon_runner as runner
        agent = self.agent
        agent.reload_status = dict(instance="a"*32, key="b"*64, phase="idle")
        agent.reload_key = "test"
        state = {"stop_watch": Mock()}
        lock = os.path.join(agent.meta_dir, "operation.lock")

        def prepare(n):
            owner = "123-" + str(n)*36
            with open(lock, "w") as f:
                json.dump(dict(instance="a"*32, owner=owner, operation="bridge_upgrade",
                               expires=int(time.time())+30), f)
            with open(os.path.join(agent.transport_dir, "bridge-reload-" + owner + ".json"), "w") as f:
                json.dump(dict(owner=owner, body="{}", signature="invalid"), f)

        prepare(1)
        self.assertFalse(runner._reload_tick(agent, state, 120))
        self.assertEqual("busy", agent.reload_status["phase"])
        state.pop("stop_watch").assert_not_called()
        with patch.object(runner, "_verify_signature", return_value=False) as verify, patch.object(
                runner, "_swap_package") as swap:
            prepare(2)
            self.assertTrue(runner._reload_tick(agent, state, 120))
            self.assertEqual("failed", agent.reload_status["phase"])
            verify.assert_called_once()
            prepare(3)
            with patch.object(runner, "_idle_identity", side_effect=[("a",), ("b",)]):
                runner._reload_tick(agent, state, 120)
            self.assertEqual("failed", agent.reload_status["phase"])
            verify.assert_called_once()
            swap.assert_not_called()
        os.unlink(lock)
        self.assertFalse(runner._reload_tick(agent, state, 120))
        self.assertEqual("idle", agent.reload_status["phase"])

    def test_reload_reimports_package_keeps_handle_and_confirms_only_from_new_timer(self):
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        from codesys_anywhere_bridge import daemon_runner as runner
        from codesys_anywhere_bridge.simulation_session import SimulationSession
        a = self.agent
        root = os.path.join(a.meta_dir, "bridge")
        shutil.copytree(os.path.join(AGENT_PKG_ROOT, "codesys_anywhere_bridge"),
                        os.path.join(root, "codesys_anywhere_bridge"), ignore=shutil.ignore_patterns("__pycache__"))
        a.reload_key = "test"
        a.reload_status = dict(instance="a"*32, key="b"*64, phase="ready")
        state = dict(agent=a, running=True, generation=1, timer=Mock())
        a.simulation_session = SimulationSession(a, state)
        handle = a.simulation_session.handle = Mock()
        a.reload_identity = runner._idle_identity(a, state)
        old_timer = state["timer"]
        timer = Mock()
        timer.Tick.__iadd__ = Mock(return_value=timer.Tick)
        modules = {"clr": Mock(), "System.Windows.Forms": SimpleNamespace(Timer=lambda: timer)}
        with patch.dict(sys.modules, modules):
            version = a.build_status_payload()["agentVersion"]
            timer.Start.side_effect = RuntimeError("activation failed")
            with self.assertRaises(RuntimeError):
                runner._swap_package(a, state, 120, version, "transaction")
            self.assertIs(sys.modules[runner.__name__], runner)
            self.assertIs(state["agent"], a)
            old_timer.Stop.assert_not_called()
            timer.Start.side_effect = None
            runner._swap_package(a, state, 120, version, "transaction")
            new = state["agent"]
            old_timer.Dispose.assert_called_once()
            self.assertIsNot(type(a), type(new))
            self.assertIs(new.simulation_session.handle, handle)
            self.assertIs(new.projects, a.projects)
            self.assertEqual(new.reload_status["phase"], "starting")
            timer.Tick.__iadd__.call_args[0][0](None, None)
            self.assertEqual(new.reload_status["phase"], "active")
            self.assertEqual(new.reload_status["owner"], "transaction")
            self.assertNotEqual(new.reload_status["instance"], a.reload_status["instance"])
            handle.Dispose.assert_not_called()

    def test_sp15_gui_returns_and_stops_timer(self):
        from codesys_anywhere_bridge import daemon_runner as runner
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        state = {}
        timer = Mock()
        timer.Tick = Mock()
        timer.Tick.__iadd__ = Mock(return_value=timer.Tick)
        modules = {"clr": Mock(), "System.Windows.Forms": SimpleNamespace(Timer=lambda: timer)}
        self.runtime.system.version = "3.5.15.0"
        self.runtime.system.ui_present = True
        with patch.object(runner, "_get_anchor_dict", return_value=state), patch.dict(
                sys.modules, modules), patch.object(sys, "platform", "cli"):
            agent = runner.start_codesys_ui_daemon(self.temp_dir, self.runtime.projects, self.runtime.system)
            self.assertTrue(agent.use_sp15_manager)
            timer.Start.assert_called_once()
            tick = timer.Tick.__iadd__.call_args[0][0]
            with open(os.path.join(agent.transport_dir, "daemon-control.json"), "w") as f:
                f.write('{"shutdown":true}')
            tick(None, None)
            timer.Dispose.assert_called_once()
            self.assertFalse(state["running"])

    def test_sp18_manager_survives_unsaved_conversion_and_reports_reload(self):
        from codesys_anywhere_bridge import daemon_runner as runner
        from types import SimpleNamespace
        from unittest.mock import Mock, patch
        target = os.path.join(self.temp_dir, "Converted.project")
        self.runtime.seed_project_file(target, [])
        self.runtime.projects.open(target)
        self.runtime.system.version = "3.5.18.60"
        self.runtime.system.ui_present = True
        project = self.runtime.projects.primary
        project.dirty = True
        online = Mock()
        timer = Mock()
        timer.Tick.__iadd__ = Mock(return_value=timer.Tick)
        modules = {"clr": Mock(), "System.Windows.Forms": SimpleNamespace(Timer=lambda: timer)}
        with patch.object(runner, "_get_anchor_dict", return_value={}), patch.dict(
                sys.modules, modules), patch.object(sys, "platform", "cli"), patch(
                "codesys_anywhere_bridge.online_access.OnlineAccess",
                side_effect=runner.AgentError("SAVE_PROJECT_FIRST", "dirty")), patch(
                "codesys_anywhere_bridge.bridge_core._bind_sp15_login_query", return_value=lambda: 0):
            agent = runner.start_codesys_ui_daemon(self.temp_dir, self.runtime.projects, self.runtime.system, online)
            self.assertEqual(agent.build_status_payload()["onlineIssue"], "SAVE_PROJECT_FIRST")
            project.dirty = False
            beat = agent.build_status_payload()
            self.assertEqual(beat["onlineIssue"], "ONLINE_RELOAD_REQUIRED")
            self.assertIs(beat["plcOnline"], False)
            self.assertTrue(beat["writeCompatible"])
            self.assertNotIn("simulation_session_v1", beat["capabilities"])
            self.runtime.system.version = "3.5.18.61"
            self.assertFalse(agent._write_compatible())
            self.runtime.system.version = "3.5.18.60"
            self.assertIsNone(beat["onlineAccess"])
            agent._login_count = lambda: None
            self.assertIsNone(agent.is_plc_online())
            online.create_online_application.assert_not_called()

    def test_save_stamp_tracks_disk_without_export(self):
        target = os.path.join(self.temp_dir, "Saved.project")
        self.runtime.seed_project_file(target, [])
        self.runtime.projects.open(target)
        stamp = self.agent.write_heartbeat()["projectSaveStamp"]
        self.assertTrue(stamp)
        self.assertEqual(stamp, self.agent._handle_read_objects({})["projectSaveStamp"])
        with open(target, "ab") as stream:
            stream.write(b" ")
        self.assertNotEqual(stamp, self.agent.write_heartbeat()["projectSaveStamp"])
        saved = self.agent._handle_save_project({"createBackup": False})
        self.assertEqual(saved["projectSaveStamp"], self.agent.write_heartbeat()["projectSaveStamp"])

    def tearDown(self):
        shutil.rmtree(self.temp_dir, ignore_errors=True)

    def test_empty_window_boot_and_direct_open_and_switch_projects(self):
        status = self.agent.dispatch_request({"id": "1", "action": "get_status", "params": {}})
        self.assertTrue(status["ok"])
        self.assertFalse(status["data"]["projectOpen"])

        proj_a = os.path.join(self.temp_dir, "ControllerA.project")
        lib_b = os.path.join(self.temp_dir, "SharedLib.library")
        self.runtime.seed_project_file(
            proj_a,
            [
                {
                    "kind": "PROGRAM",
                    "name": "PRG_Chassis",
                    "declaration": "PROGRAM PRG_Chassis\nVAR\n    Speed : REAL := 0.0;\nEND_VAR",
                    "implementation": "Speed := 1.5;",
                }
            ],
        )
        self.runtime.seed_project_file(
            lib_b,
            [
                {
                    "kind": "FUNCTION",
                    "name": "FC_Clamp",
                    "return_type": "REAL",
                    "declaration": "FUNCTION FC_Clamp : REAL\nVAR_INPUT\n    X : REAL;\nEND_VAR",
                    "implementation": "FC_Clamp := X;",
                }
            ],
        )

        open_a = self.agent.dispatch_request(
            {"id": "2", "action": "open_project", "params": {"projectPath": proj_a}}
        )
        self.assertTrue(open_a["ok"])
        self.assertEqual(open_a["data"]["projectKind"], "project")
        self.assertEqual(open_a["data"]["objectCount"], 1)

        # Switch directly from .project to .library and run check_all_pool_objects!
        open_b = self.agent.dispatch_request(
            {"id": "3", "action": "open_project", "params": {"projectPath": lib_b}}
        )
        self.assertTrue(open_b["ok"])
        self.assertEqual(open_b["data"]["projectKind"], "library")
        self.assertIn("ControllerA.project", open_b["data"]["switchedFrom"])

        build_b = self.agent.dispatch_request({"id": "4", "action": "build", "params": {}})
        self.assertTrue(build_b["ok"])
        self.assertEqual(build_b["data"]["mode"], "check_all_pool_objects")
        self.assertEqual(build_b["data"]["errors"], 0)

    def test_sp15_and_sp16_native_export_crud_and_compiler_diagnostics(self):
        for fmt in ("sp15_lines", "sp16_blob"):
            proj_path = os.path.join(self.temp_dir, "Test_{0}.project".format(fmt))
            self.runtime.seed_project_file(
                proj_path,
                [
                    {
                        "kind": "PROGRAM",
                        "name": "PRG_Main",
                        "declaration": "PROGRAM PRG_Main\nVAR\n    N : INT := 0;\nEND_VAR",
                        "implementation": "N := N + 1;",
                    }
                ],
                xml_format=fmt,
            )
            self.agent.dispatch_request(
                {"id": "open", "action": "open_project", "params": {"projectPath": proj_path}}
            )

            snap = self.agent.dispatch_request(
                {
                    "id": "exp",
                    "action": "export_snapshot",
                    "params": {"outputPath": os.path.join(self.temp_dir, "{0}.export".format(fmt))},
                }
            )
            self.assertTrue(snap["ok"])
            self.assertEqual(detect_xml_format_from_file(snap["data"]["snapshotPath"]), fmt)

            # Create FB + Action + GVL + DUT in one batch
            apply_res = self.agent.dispatch_request(
                {
                    "id": "crud",
                    "action": "apply_changes",
                    "params": {
                        "txId": "tx-crud",
                        "updates": [],
                        "creates": [
                            {
                                "relPath": "Application/FB_Motor.st",
                                "containerPath": "Application",
                                "name": "FB_Motor",
                                "kind": "FUNCTION_BLOCK",
                                "declaration": "FUNCTION_BLOCK FB_Motor\nVAR\n    Rpm : REAL;\nEND_VAR",
                                "implementation": "Rpm := 100.0;\n@ERROR_C0046(BadSymbol)",
                            },
                            {
                                "relPath": "Application/FB_Motor.ACT_Stop.st",
                                "containerPath": "Application",
                                "parentName": "FB_Motor",
                                "name": "ACT_Stop",
                                "kind": "ACTION",
                                "declaration": "",
                                "implementation": "Rpm := 0.0;",
                            },
                            {
                                "relPath": "Application/GVL_Bus.st",
                                "containerPath": "Application",
                                "name": "GVL_Bus",
                                "kind": "GVL",
                                "declaration": "VAR_GLOBAL\n    BusOk : BOOL := TRUE;\nEND_VAR",
                                "implementation": "",
                            },
                        ],
                        "deletes": [],
                        "saveProject": True,
                    },
                }
            )
            self.assertTrue(apply_res["ok"], apply_res.get("error"))
            self.assertEqual(len(apply_res["data"]["createdObjects"]), 3)
            self.assertTrue(apply_res["data"]["saved"])

            # Build and verify C0046 error on line 2 of FB_Motor implementation
            bld = self.agent.dispatch_request({"id": "bld", "action": "build", "params": {}})
            self.assertTrue(bld["ok"])
            self.assertEqual(bld["data"]["errors"], 1)
            self.assertEqual(bld["data"]["messages"][0]["code"], "C0046")
            self.assertEqual(bld["data"]["messages"][0]["line"], 2)

    def test_physical_safety_firewall_and_plc_online_guard(self):
        for forbidden in FORBIDDEN_PLC_ACTIONS:
            res = self.agent.dispatch_request({"id": "f", "action": forbidden, "params": {}})
            self.assertFalse(res["ok"])
            self.assertEqual(res["code"], "FORBIDDEN_BY_SAFETY_FIREWALL")

        proj_path = os.path.join(self.temp_dir, "Safety.project")
        self.runtime.seed_project_file(proj_path, [])
        self.agent.dispatch_request({"id": "o", "action": "open_project", "params": {"projectPath": proj_path}})

        self.runtime.plc_online = True
        mut = self.agent.dispatch_request(
            {
                "id": "m",
                "action": "apply_changes",
                "params": {"txId": "tx1", "updates": [], "creates": [], "deletes": []},
            }
        )
        self.assertFalse(mut["ok"])
        self.assertEqual(mut["code"], "PLC_ONLINE")

    def test_unknown_online_status_and_wrong_project_block_changes(self):
        target = os.path.join(self.temp_dir, "Demo.project")
        self.runtime.seed_project_file(target, [])
        self.runtime.projects.open(target)
        for action in ("read_objects", "save_project", "apply_changes", "build"):
            res = self.agent.dispatch_request({"action": action, "params": {"expectedProjectPath": target + ".other"}})
            self.assertEqual(res.get("code"), "PROJECT_MISMATCH")
        for api in (None, object()):
            self.agent.online = api
            self.assertIsNone(self.agent.build_status_payload()["plcOnline"])
            for action in ("apply_changes", "save_project", "build", "open_project"):
                res = self.agent.dispatch_request({"action": action, "params": {}})
                self.assertEqual(res.get("code"), "PLC_STATUS_UNKNOWN")

    def test_real_sp15_void_create_folder_localized_diagnostics_and_vm_paths(self):
        from codesys_anywhere_bridge.bridge_core import (
            _parse_codesys_position_text,
            _paths_equivalent_on_windows_vm,
        )

        # 1. Parallels shared folder path equivalence (Z:\ <-> \\Mac\Home\ <-> C:\Mac\Home\)
        self.assertTrue(
            _paths_equivalent_on_windows_vm(
                r"Z:\projects\Demo\project\A.project",
                r"\\Mac\Home\projects\Demo\project\A.project",
            )
        )
        self.assertTrue(
            _paths_equivalent_on_windows_vm(
                r"C:\Mac\Home\projects\Demo\project\A.project",
                r"Y:\projects\Demo\project\A.project",
            )
        )

        # 2. Real Chinese & English CODESYS SP15 position_text parsing
        cn_pos = _parse_codesys_position_text("2行,1列 (Impl)")
        self.assertEqual(cn_pos, {"section": "implementation", "line": 2, "column": 1})
        en_pos = _parse_codesys_position_text("Line 7, Column 4 (Decl)")
        self.assertEqual(en_pos, {"section": "declaration", "line": 7, "column": 4})

        # 3. Simulate real SP15 create_folder returning None + real IScriptMessageObject attributes
        proj_path = os.path.join(self.temp_dir, "RealSp15Quirks.project")
        self.runtime.seed_project_file(proj_path, [])
        self.agent.dispatch_request(
            {"id": "o", "action": "open_project", "params": {"projectPath": proj_path}}
        )

        live_proj = self.runtime.projects.primary
        orig_create_folder = live_proj.create_folder

        def void_create_folder(folder_name):
            orig_create_folder(folder_name)
            return None  # Real CODESYS V3.5 SP15 create_folder returns None!

        live_proj.create_folder = void_create_folder

        create_res = self.agent.dispatch_request(
            {
                "id": "c1",
                "action": "apply_changes",
                "params": {
                    "txId": "tx-void-folder",
                    "updates": [],
                    "creates": [
                        {
                            "relPath": "Motion/FC_RealTest.st",
                            "containerPath": "Motion",
                            "name": "FC_RealTest",
                            "kind": "FUNCTION",
                            "returnType": "DINT",
                            "declaration": "FUNCTION FC_RealTest : DINT\nVAR_INPUT\n    V : DINT;\nEND_VAR",
                            "implementation": "FC_RealTest := V + 1;",
                        }
                    ],
                    "deletes": [],
                },
            }
        )
        self.assertTrue(create_res["ok"], create_res.get("error"))
        created_guid = create_res["data"]["createdObjects"][0]["guid"]

        # Simulate real CODESYS system.get_message_objects returning Severity.Text banner + prefix/number/object/position_text
        class RealSp15Msg(object):
            def __init__(self, severity, text, prefix="C", number=None, obj=None, pos_text=None):
                self.severity = severity
                self.text = text
                self.prefix = prefix
                self.number = number
                self.object = obj
                self.position_text = pos_text

        # Simulate real CODESYS project.active_application throwing ValueError when no Application exists!
        class DevicelessProjectProxy(object):
            def __init__(self, inner):
                self._inner = inner

            @property
            def active_application(self):
                raise ValueError("脚本对象需要一个非空的Guid!")

            def check_all_pool_objects(self):
                return self._inner.active_application.rebuild()

            def __getattr__(self, item):
                return getattr(self._inner, item)

        self.runtime.projects.primary = DevicelessProjectProxy(live_proj)

        fc_obj = [o for o in live_proj.get_children(True) if o.get_name() == "FC_RealTest"][0]
        orig_get_msgs = self.runtime.system.get_message_objects
        self.runtime.system.get_message_objects = lambda _cat: [
            RealSp15Msg("Text", "------ 开始构建应用程序 -------"),
            RealSp15Msg("Error", "没有定义标识符'BadVar'", "C", 46, fc_obj, "2行,1列 (Impl)"),
            RealSp15Msg("Text", "完整编译 -- 1 错误, 0 警告"),
        ]
        try:
            b_res = self.agent.dispatch_request({"id": "b1", "action": "build", "params": {}})
            self.assertTrue(b_res["ok"], b_res.get("error"))
            self.assertEqual(b_res["data"]["mode"], "check_all_pool_objects")
            self.assertEqual(b_res["data"]["errors"], 1)
            self.assertEqual(len(b_res["data"]["messages"]), 1)
            msg0 = b_res["data"]["messages"][0]
            self.assertEqual(msg0["code"], "C0046")
            self.assertEqual(msg0["objectGuid"], created_guid)
            self.assertEqual(msg0["objectName"], "FC_RealTest")
            self.assertEqual(msg0["section"], "implementation")
            self.assertEqual(msg0["line"], 2)
            self.assertEqual(msg0["column"], 1)
        finally:
            self.runtime.system.get_message_objects = orig_get_msgs


if __name__ == "__main__":
    unittest.main()
