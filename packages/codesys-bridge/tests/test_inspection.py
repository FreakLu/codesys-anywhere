import unittest
from types import SimpleNamespace as Obj
from codesys_anywhere_bridge.inspection import inspect_project, inspect_tree


def fixture():
    lib = Obj(name="L", namespace="N", is_placeholder=True,
              effective_resolution=Obj(title="Math", company="Test", version="1"),
              get_dependencies=lambda: [Obj(name="Base")])
    channel = Obj(identifier="7", visible_name="Input", bit_size=1, has_sub_elements=False,
                  is_mappable_io=True, io_mapping=Obj(variable="GVL.B", manual_iec_address="%IX1.0",
                                                     automatic_iec_address=False))
    secret = Obj(identifier="8", visible_name="Password", value="NEVER_PRINT", bit_size=32,
                 has_sub_elements=False, is_mappable_io=False)
    conn = Obj(connector_id=2, interface_name="CAN", module_type=7, connector_role="parent",
               host_parameters=[channel])
    node = Obj(name="Demo", is_task=True, kind_of_task="Cyclic", priority=1, interval=10,
               interval_unit="ms", pous=["Main"], watchdog=Obj(enabled=False,time=10,time_unit="ms",sensitivity=1),
               is_libman=True, references=[lib], is_device=True, connectors=[conn], device_parameters=[secret],
               get_device_identification=lambda: Obj(type=1,id="A",version="1"), get_children=lambda _: [])
    project = Obj(path="sample.project", dirty=False, library=False, has_project_info=False,
                  project_settings=Obj(get_compilerversion=lambda: "3.5", project_defines=""),
                  get_children=lambda _: [node])
    return project, node


class InspectionTest(unittest.TestCase):
    def test_tree_only_preserves_renamed_device_and_shared_objects(self):
        project, device = fixture()
        task = Obj(name="Fast", is_task=True, pous=["Main"])
        device.get_children = lambda _: [task]
        project.get_children = lambda _: [device, Obj(name="Common", guid="{ABC}")]
        report = inspect_tree(project, lambda o: o.name)["sections"]["tree"]
        self.assertFalse(report["writable"])
        self.assertEqual([(r["kind"], r["parent"]) for r in report["items"]],
                         [("device", -1), ("task", 0), ("object", -1)])
        self.assertEqual(report["items"][1]["calls"], ["Main"])
        self.assertEqual(report["items"][2]["guid"], "abc")
        self.assertNotIn("GVL.B", str(report))

    def test_device_repository_distinguishes_missing_from_unknown(self):
        from unittest.mock import patch
        import sys
        project, node = fixture()
        def device():
            return inspect_project(project, lambda o: o.name)["sections"]["devices"]["items"][0]
        repo = Obj(get_device=lambda ident: None)
        with patch.dict(sys.modules, {"scriptengine": Obj(device_repository=repo)}):
            self.assertIs(device()["descriptionInstalled"], False)
            repo.get_device = lambda ident: Obj()
            self.assertIs(device()["descriptionInstalled"], True)
            repo.get_device = lambda ident: 1 / 0
            self.assertNotIn("descriptionInstalled", device())

    def test_sections(self):
        project, node = fixture()
        result = inspect_project(project, lambda o: o.name)["sections"]
        self.assertTrue(all(s["status"] == "ok" and not s["writable"] for s in result.values()))
        self.assertEqual(result["libraries"]["items"][0]["dependencies"][0]["name"], "Base")
        self.assertEqual(result["tasks"]["items"][0]["calls"], ["Main"])
        self.assertEqual(result["io"]["items"][0]["variable"], "GVL.B")
        self.assertEqual(result["buses"]["items"][0]["interface_name"], "CAN")
        self.assertNotIn("NEVER_PRINT", str(result))

    def test_unknown_empty_partial_and_error_are_distinct(self):
        project, node = fixture()
        del node.is_task
        node.references = []
        del node.connectors
        data = inspect_project(project, lambda o: o.name)["sections"]
        self.assertEqual(data["tasks"]["status"], "unavailable")
        self.assertEqual(data["libraries"]["status"], "empty")
        self.assertEqual(data["io"]["status"], "unavailable")
        node.is_task = lambda: 1 / 0
        del node.priority
        del node.device_parameters[0].visible_name
        data = inspect_project(project, lambda o: o.name)["sections"]
        self.assertEqual(data["tasks"]["status"], "error")
        self.assertEqual(data["parameters"]["status"], "partial")

    def test_nested_library_evidence_is_bounded(self):
        project, node = fixture()
        root = node.references[0]
        root.parameters = {"Channels": 6, "Password": 12345, "Text": "private"}
        dep = Obj(name="Nested", namespace="B", is_placeholder=False,
                  managed_library=Obj(title="Math", company="Test", version="2"),
                  parameters={"Channels": 3}, get_dependencies=lambda: [root])
        root.get_dependencies = lambda: [dep]
        result = inspect_project(project, lambda o: o.name, True)["sections"]["libraries"]
        first, second, cycle = result["items"]
        self.assertEqual(first["parameters"][0]["referenceValue"], "6")
        self.assertEqual(second["chain"], ["L", "Nested"])
        self.assertEqual(second["parameters"][0]["referenceValue"], "3")
        self.assertIsNone(second["parameters"][0]["compiledValue"])
        self.assertTrue(cycle["truncated"])
        self.assertNotIn("12345", str(result))
        self.assertNotIn("private", str(result))
        self.assertEqual(result["status"], "partial")

    def test_deep_first_reference_cannot_hide_later_parameter(self):
        project, node = fixture()
        def make(name, params):
            return Obj(name=name, namespace=name, is_placeholder=False,
                       managed_library=Obj(title=name, company="Test", version="1"),
                       parameters=params, get_dependencies=lambda: [])
        first = make("Wide", {})
        first.get_dependencies = lambda: [make(str(n), {}) for n in range(300)]
        node.references = [first, make("Selectable", {"Ports": 6})]
        s = inspect_project(project, lambda o: o.name, True)["sections"]["libraries"]
        self.assertEqual(len(s["items"]), 256)
        self.assertEqual(s["items"][1]["parameters"][0]["referenceValue"], "6")
        self.assertIn("Dependency traversal limit", s["issues"])
