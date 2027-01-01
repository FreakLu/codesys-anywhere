import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from codesys_anywhere_bridge.bridge_core import AgentError
from codesys_anywhere_bridge.watch_symbols import fields, parse_scalar, discover, POU


class TestWatchSymbols(unittest.TestCase):
    def test_struct_arrays_are_bounded_and_resolved_per_instance(self):
        from types import SimpleNamespace as Obj
        def node(name, source, kind=POU):
            return Obj(type=kind, guid=name, get_name=lambda: name, get_children=lambda deep: [],
                       textual_declaration=Obj(text=source))
        status = node("State", "TYPE State : STRUCT Run : BOOL; END_STRUCT END_TYPE",
                      "2db5746d-d284-4425-9f7f-2663a34b0ebc")
        axis = node("Axis", "FUNCTION_BLOCK Axis VAR status: State; END_VAR")
        main = node("Main", """PROGRAM Main VAR drives: ARRAY[1..2] OF Axis;
                    sensor: ARRAY[-1..0] OF INT; bad: ARRAY[0..9999999] OF BOOL;
                    uncertain: ARRAY[i..j] OF REAL; ptr: POINTER TO Axis; END_VAR""")
        found = discover(Obj(get_children=lambda deep: [main, axis, status]))
        self.assertEqual([s.name for s in found], ["Main.drives[1].status.Run", "Main.drives[2].status.Run",
                                                   "Main.sensor[-1]", "Main.sensor[0]"])
        self.assertEqual(found[0].chain, (main, axis, status))

    def test_direct_fields(self):
        text = """PROGRAM Pump
        VAR
          running, ready : BOOL := TRUE;
          (* fake : INT; *) rpm : DINT;
          tag : STRING := 'abc; notReal : INT;'; // x: REAL;
          address AT %IW0 : INT;
          feedback : ARRAY[1..10] OF REAL;
          drive : FB_Motor;
          ratio : LREAL := -1.25;
        END_VAR
        VAR_IN_OUT external : INT; END_VAR"""
        self.assertEqual(fields("Pump", POU, text), [
            ("Pump.running", "BOOL"), ("Pump.ready", "BOOL"),
            ("Pump.rpm", "DINT"), ("Pump.ratio", "LREAL")])
        gvl = "ffbfa93a-b94d-45fc-a329-229860183b1d"
        source = "{attribute 'qualified_only'}\nVAR_GLOBAL speed: REAL; END_VAR"
        self.assertEqual(fields("Values", gvl, source), [("Values.speed", "REAL")])

    def test_typed_literals_and_retained_variables_are_discovered_without_evaluation(self):
        from types import SimpleNamespace as Obj
        source = """PROGRAM Main
        VAR PERSISTENT RETAIN
          counter : UDINT := UDINT#12_345;
          mask : WORD := WORD#16#A5_00;
          scale : REAL := -1.5E+2;
          axes : ARRAY[-1..1] OF INT := [INT#1, -2, 3];
          expression : REAL := Other.value * 2;
          indirect : INT := ReadSpeed();
          invalid : UINT := DINT#-1;
          bad : ARRAY[1..2] OF INT := [1, Get()];
          over : ARRAY[0..0] OF INT := [1,2];
        END_VAR
        VAR RETAIN PERSISTENT count2 : INT; END_VAR"""
        main = Obj(type=POU, guid="main", get_name=lambda: "Main", get_children=lambda deep: [],
                   textual_declaration=Obj(text=source))
        names = [s.name for s in discover(Obj(get_children=lambda deep: [main]))]
        self.assertEqual(names, ["Main.axes[-1]", "Main.axes[0]", "Main.axes[1]", "Main.count2",
                                 "Main.counter", "Main.mask", "Main.scale"])

    def test_reject_uncertain_source(self):
        for text in ["PROPERTY Pump : INT", "FUNCTION_BLOCK Pump", "PROGRAM Other",
                     "PROGRAM Pump {IF FALSE}", "PROGRAM Pump (*"]:
            self.assertEqual(fields("Pump", POU, text + "\nVAR n:INT; END_VAR"), [])

    def test_shadowed_or_duplicate_member(self):
        class Node(object):
            type = POU
            guid = "11111111-2222-3333-4444-555555555555"
            text = "PROGRAM Main VAR a: DINT; B: BOOL; b: BOOL; ok: REAL; END_VAR"
            def __init__(self, name, children):
                self.name, self.children = name, children
                self.textual_declaration = self

            def get_children(self, recursive):
                return self.children

            def get_name(self):
                return self.name

        obj = Node("Main", [Node("A", [])])
        app = Node("app", [obj])
        self.assertEqual([s.name for s in discover(app)], ["Main.ok"])
        app.children.append(obj)
        self.assertEqual(discover(app), [])

    def test_nested_instances_keep_their_declaration_chain(self):
        from types import SimpleNamespace as Obj
        def node(name, source, children=()):
            return Obj(type=POU, guid=name, get_name=lambda: name, get_children=lambda deep: children,
                       textual_declaration=Obj(text=source))
        leaf = node("Drive", "FUNCTION_BLOCK Drive VAR_OUTPUT speed: REAL; END_VAR")
        motor = node("Motor", "FUNCTION_BLOCK Motor VAR axis: Drive; loop: Motor; END_VAR")
        main = node("Main", "PROGRAM Main VAR first, second: Motor; END_VAR")
        app = node("app", "", [main, motor, leaf])
        found = discover(app)
        self.assertEqual([s.name for s in found], ["Main.first.axis.speed", "Main.second.axis.speed"])
        self.assertEqual(found[0].chain, (main, motor, leaf))
        self.assertEqual(discover(node("app", "", [main, motor, leaf, leaf])), [])

    def test_signed_unsigned_and_invalid(self):
        self.assertEqual(parse_scalar("-123", "DINT"), -123)
        self.assertEqual(parse_scalar("WORD#16#FF_00", "WORD"), 65280)
        self.assertEqual(parse_scalar("4294967295", "UDINT"), 4294967295)
        self.assertEqual(parse_scalar("LREAL#-1E-3", "LREAL"), -0.001)
        for value, kind in [("-1", "UINT"), ("32768", "INT"), ("NaN", "REAL"),
                            ("REAL#2", "DINT"), ("16#FF", "BOOL")]:
            with self.assertRaises(AgentError):
                parse_scalar(value, kind)
