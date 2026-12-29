import unittest
from types import SimpleNamespace as Obj
from codesys_anywhere_bridge.inspection import inspect_project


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
