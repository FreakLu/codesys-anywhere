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

from codesys_anywhere_agent.agent_core import CodesysAnywhereAgent, FORBIDDEN_PLC_ACTIONS
from codesys_anywhere_agent.mock_runtime import MockCodesysRuntime
from codesys_anywhere_agent.xml_compat import detect_xml_format_from_file


class TestCodesysAnywhereAgent(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.mkdtemp(prefix="cds-agent-py-test-")
        self.runtime = MockCodesysRuntime(xml_format="sp15_lines")
        self.agent = CodesysAnywhereAgent(
            workspace_root=self.temp_dir,
            projects_api=self.runtime.projects,
            system_api=self.runtime.system,
            online_api=self.runtime.online,
            pou_type_enum=self.runtime.PouType,
        )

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


if __name__ == "__main__":
    unittest.main()
