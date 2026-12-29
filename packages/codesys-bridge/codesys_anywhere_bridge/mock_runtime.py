# -*- coding: utf-8 -*-
"""
mock_runtime.py - High-fidelity offline CODESYS V3.5 (SP15 & SP16+) ScriptingEngine simulator.

Supports:
  - Empty-window startup (projects.primary is None) + projects.open(path) + project.close() + project.save()
  - Both .project (active_application.rebuild()) and .library (project.check_all_pool_objects())
  - Both SP15 Array[@Name="TextLines"] and SP16+ Single[@Name="TextBlobForSerialisation"] native XML export
  - Live textual_declaration / textual_implementation (.text and .replace(new_text=...))
  - ScriptingEngine object creation: create_folder, create_pou, create_dut, create_gvl, create_action, create_method, remove()
  - Simulated PLC online state (plc_online lock)
  - Realistic ST compiler diagnostic generation with exact declaration/implementation 1-based line numbers
"""
from __future__ import print_function

import io
import json
import os
import re
import uuid
import xml.sax.saxutils as saxutils

from .xml_compat import ZERO_GUID, canonical_section, normalize_guid, normalize_newlines

TYPE_GUID_BY_KIND = {
    "PROGRAM": "6f9dac99-8de1-4efc-8465-68ac443b7d08",
    "FUNCTION_BLOCK": "6f9dac99-8de1-4efc-8465-68ac443b7d08",
    "FUNCTION": "6f9dac99-8de1-4efc-8465-68ac443b7d08",
    "DUT": "2db5746d-d284-4425-9f7f-2663a34b0ebc",
    "GVL": "ffbfa93a-b94d-45fc-a329-229860183b1d",
    "ACTION": "8ac092e5-3128-4e26-9e7e-11016c6684f2",
    "METHOD": "f8a58466-d7f6-439f-bbb8-d4600e41d099",
    "PROPERTY": "5a3b8626-d3e9-4f37-98b5-66420063d91e",
    "FOLDER": "738bea1e-99bb-4f04-90bb-a7a567e74e3a",
    "APPLICATION": "639b491f-5557-464c-af91-1471bac9f549",
}


class MockPouType(object):
    Program = "PROGRAM"
    FunctionBlock = "FUNCTION_BLOCK"
    Function_Block = "FUNCTION_BLOCK"
    Function = "FUNCTION"


class MockTextDocument(object):
    def __init__(self, owner_project, initial_text=""):
        self._project = owner_project
        self._text = normalize_newlines(initial_text)

    @property
    def text(self):
        return self._text

    @text.setter
    def text(self, value):
        new_val = normalize_newlines(value)
        if new_val != self._text:
            self._text = new_val
            self._project.dirty = True

    def replace(self, new_text=None, *args):
        if new_text is None and args:
            new_text = args[0]
        self.text = new_text or ""


class MockScriptObject(object):
    def __init__(
        self,
        project,
        name,
        kind,
        guid=None,
        parent=None,
        declaration=None,
        implementation=None,
        type_guid=None,
    ):
        self._project = project
        self._name = name
        self.kind = kind
        self.guid = normalize_guid(guid or str(uuid.uuid4()))
        self.type = normalize_guid(type_guid or TYPE_GUID_BY_KIND.get(kind, ZERO_GUID))
        self.parent = parent
        self._children = []

        if declaration is not None:
            self.textual_declaration = MockTextDocument(project, declaration)
        else:
            self.textual_declaration = None

        if implementation is not None:
            self.textual_implementation = MockTextDocument(project, implementation)
        else:
            self.textual_implementation = None

    def get_name(self):
        return self._name

    @property
    def name(self):
        return self._name

    def get_children(self, recursive=False):
        if not recursive:
            return list(self._children)
        result = []
        for child in self._children:
            result.append(child)
            result.extend(child.get_children(recursive=True))
        return result

    def _add_child(self, obj):
        for existing in self._children:
            if existing.name.lower() == obj.name.lower():
                raise RuntimeError("Object '{0}' already exists under '{1}'".format(obj.name, self._name))
        obj.parent = self
        self._children.append(obj)
        self._project.dirty = True
        return obj

    def create_folder(self, name):
        folder = MockScriptObject(self._project, name, "FOLDER", parent=self)
        return self._add_child(folder)

    def create_pou(self, name, pou_type=MockPouType.Program, return_type=None):
        kind = str(pou_type or "PROGRAM").upper()
        if "BLOCK" in kind:
            kind = "FUNCTION_BLOCK"
            default_decl = "FUNCTION_BLOCK {0}\nVAR\nEND_VAR\n".format(name)
        elif "FUNCTION" in kind and kind != "FUNCTION_BLOCK":
            kind = "FUNCTION"
            if not return_type:
                raise RuntimeError("FUNCTION requires return_type")
            default_decl = "FUNCTION {0} : {1}\nVAR_INPUT\nEND_VAR\n".format(name, return_type)
        else:
            kind = "PROGRAM"
            default_decl = "PROGRAM {0}\nVAR\nEND_VAR\n".format(name)

        obj = MockScriptObject(
            self._project,
            name,
            kind,
            parent=self,
            declaration=default_decl,
            implementation="",
        )
        return self._add_child(obj)

    def create_dut(self, name):
        decl = "TYPE {0} :\nSTRUCT\nEND_STRUCT\nEND_TYPE\n".format(name)
        obj = MockScriptObject(
            self._project,
            name,
            "DUT",
            parent=self,
            declaration=decl,
            implementation=None,
        )
        return self._add_child(obj)

    def create_gvl(self, name):
        decl = "VAR_GLOBAL\nEND_VAR\n"
        obj = MockScriptObject(
            self._project,
            name,
            "GVL",
            parent=self,
            declaration=decl,
            implementation=None,
        )
        return self._add_child(obj)

    def create_action(self, name):
        obj = MockScriptObject(
            self._project,
            name,
            "ACTION",
            parent=self,
            declaration=None,
            implementation="",
        )
        return self._add_child(obj)

    def create_method(self, name, return_type=None):
        header = "METHOD {0}".format(name) + (" : {0}".format(return_type) if return_type else "")
        obj = MockScriptObject(
            self._project,
            name,
            "METHOD",
            parent=self,
            declaration="{0}\nVAR_INPUT\nEND_VAR\n".format(header),
            implementation="",
        )
        return self._add_child(obj)

    def remove(self):
        if self.parent is not None and self in self.parent._children:
            self.parent._children.remove(self)
            self.parent = None
            self._project.dirty = True

    def rebuild(self):
        self._project._run_compiler_diagnostics("rebuild")


class MockMessageObject(object):
    def __init__(self, severity, text, code=None, object_guid=None, object_name=None, section=None, line=1, column=1):
        self.severity = severity
        self.text = text
        self.code = code
        self.object_guid = object_guid
        self.object_name = object_name
        self.section = section
        self.line = line
        self.column = column


class MockSystem(object):
    def __init__(self):
        self._messages_by_cat = {}
        self.ui_present = False
        self.version = "3.5.15.40 (MockRuntime)"

    def get_message_categories(self):
        return list(self._messages_by_cat)

    def get_message_category_description(self, category):
        return str(category)

    def clear_messages(self, category):
        self._messages_by_cat[normalize_guid(category)] = []

    def add_message(self, category, msg_obj):
        key = normalize_guid(category)
        self._messages_by_cat.setdefault(key, []).append(msg_obj)

    def get_message_objects(self, category):
        return list(self._messages_by_cat.get(normalize_guid(category), []))


class MockProject(object):
    BUILD_CATEGORY = "97f48d64-a2a3-4856-b640-75c046e37ea9"

    def __init__(self, path, system, xml_format="sp15_lines"):
        self.path = os.path.abspath(path)
        self._system = system
        self.xml_format = xml_format
        self.dirty = False
        self._children = []
        self.injected_diagnostics = []
        self.active_application = None

    def get_children(self, recursive=False):
        if not recursive:
            return list(self._children)
        result = []
        for child in self._children:
            result.append(child)
            result.extend(child.get_children(recursive=True))
        return result

    def create_folder(self, name):
        for existing in self._children:
            if existing.name.lower() == name.lower():
                return existing
        folder = MockScriptObject(self, name, "FOLDER", parent=None)
        self._children.append(folder)
        self.dirty = True
        return folder

    def create_application(self, name="Application"):
        app = MockScriptObject(self, name, "APPLICATION", parent=None)
        self._children.append(app)
        self.active_application = app
        return app

    def check_all_pool_objects(self):
        self._run_compiler_diagnostics("check_all_pool_objects")

    def _run_compiler_diagnostics(self, _mode):
        for item in self.injected_diagnostics:
            self._system.add_message(
                self.BUILD_CATEGORY,
                MockMessageObject(
                    item.get("severity", "Error"),
                    item.get("text", "Simulated error"),
                    code=item.get("code"),
                    object_guid=item.get("objectGuid"),
                    object_name=item.get("objectName"),
                    section=item.get("section"),
                    line=item.get("line", 1),
                    column=item.get("column", 1),
                ),
            )

        # Built-in realistic ST lint markers for E2E compiler tests:
        #   - `@ERROR_C0046(Foo)` or `UNKNOWN_IDENTIFIER_` triggers an Error on that exact 1-based section line!
        #   - `@WARN_C0195(Bar)` triggers a Warning on that exact 1-based section line!
        err_re = re.compile(r"@ERROR_(C\d{4})\(([A-Za-z0-9_]+)\)")
        warn_re = re.compile(r"@WARN_(C\d{4})\(([A-Za-z0-9_]+)\)")

        for obj in self.get_children(recursive=True):
            for section_name, doc in (
                ("declaration", obj.textual_declaration),
                ("implementation", obj.textual_implementation),
            ):
                if doc is None:
                    continue
                lines = doc.text.split("\n")
                sec_tag = "Decl" if section_name == "declaration" else "Impl"
                obj_label = (
                    "{0}.{1}".format(obj.parent.name, obj.name)
                    if obj.parent is not None and obj.kind == "ACTION"
                    else obj.name
                )
                for idx, line_text in enumerate(lines):
                    line_no = idx + 1
                    m_err = err_re.search(line_text)
                    if m_err:
                        code = m_err.group(1)
                        ident = m_err.group(2)
                        text = "{0}: Identifier '{1}' not defined [{2}, Line {3} ({4})]".format(
                            code, ident, obj_label, line_no, sec_tag
                        )
                        self._system.add_message(
                            self.BUILD_CATEGORY,
                            MockMessageObject(
                                "Error",
                                text,
                                code=code,
                                object_guid=obj.guid,
                                object_name=obj_label,
                                section=section_name,
                                line=line_no,
                                column=max(1, line_text.find("@ERROR_") + 1),
                            ),
                        )
                    m_warn = warn_re.search(line_text)
                    if m_warn:
                        code = m_warn.group(1)
                        ident = m_warn.group(2)
                        text = "{0}: Implicit conversion on '{1}' [{2}, Line {3} ({4})]".format(
                            code, ident, obj_label, line_no, sec_tag
                        )
                        self._system.add_message(
                            self.BUILD_CATEGORY,
                            MockMessageObject(
                                "Warning",
                                text,
                                code=code,
                                object_guid=obj.guid,
                                object_name=obj_label,
                                section=section_name,
                                line=line_no,
                                column=max(1, line_text.find("@WARN_") + 1),
                            ),
                        )

    def export_native(self, objects, destination, recursive=True):
        entries = []
        queue = list(objects)
        seen = set()
        while queue:
            cur = queue.pop(0)
            if cur.guid in seen:
                continue
            seen.add(cur.guid)
            entries.append(cur)
            if recursive:
                queue.extend(cur.get_children(recursive=False))

        xml_lines = [
            '<?xml version="1.0" encoding="utf-8"?>',
            "<ExportFile>",
            '  <StructuredView Guid="{21af5390-2942-461a-bf89-951aaf6999f1}">',
            '    <Single xml:space="preserve" Type="{3daac5e4-660e-42e4-9cea-3711b98bfb63}" Method="IArchivable">',
            '      <Null Name="Profile" />',
            '      <List2 Name="EntryList">',
        ]

        for obj in entries:
            parent_guid = obj.parent.guid if obj.parent is not None else ZERO_GUID
            xml_lines.append('        <Single Type="{6198ad31-4b98-445c-927f-3258a0e82fe3}" Method="IArchivable">')
            xml_lines.append('          <Single Name="MetaObject" Type="{81297157-7ec9-45ce-845e-84cab2b88ade}" Method="IArchivable">')
            xml_lines.append('            <Single Name="Guid" Type="System.Guid">{0}</Single>'.format(obj.guid))
            xml_lines.append('            <Single Name="ParentGuid" Type="System.Guid">{0}</Single>'.format(parent_guid))
            xml_lines.append('            <Single Name="Name" Type="string">{0}</Single>'.format(saxutils.escape(obj.name)))
            xml_lines.append('            <Single Name="TypeGuid" Type="System.Guid">{0}</Single>'.format(obj.type))
            xml_lines.append("          </Single>")
            xml_lines.append('          <Single Name="Object" Type="{{{0}}}" Method="IArchivable">'.format(obj.type))

            if obj.textual_implementation is not None:
                xml_lines.extend(self._serialize_section("Implementation", "{3b83b776-fb25-43b8-99f2-3c507c9143fc}", obj.textual_implementation.text))
            if obj.textual_declaration is not None:
                xml_lines.extend(self._serialize_section("Interface", "{a9ed5b7e-75c5-4651-af16-d2c27e98cb94}", obj.textual_declaration.text))

            xml_lines.append("          </Single>")
            xml_lines.append("        </Single>")

        xml_lines.extend(
            [
                "      </List2>",
                "    </Single>",
                "  </StructuredView>",
                "</ExportFile>",
                "",
            ]
        )

        folder = os.path.dirname(os.path.abspath(destination))
        if folder and not os.path.isdir(folder):
            os.makedirs(folder)
        with io.open(destination, "w", encoding="utf-8") as handle:
            handle.write("\n".join(xml_lines))

    def _serialize_section(self, wrapper_name, wrapper_type, raw_text):
        text = canonical_section(raw_text)
        text_with_nl = (text + "\n") if text else ""
        out = [
            '            <Single Name="{0}" Type="{1}" Method="IArchivable">'.format(wrapper_name, wrapper_type),
            '              <Single Name="TextDocument" Type="{f3878285-8e4f-490b-bb1b-9acbb7eb04db}" Method="IArchivable">',
        ]
        if self.xml_format == "sp15_lines":
            out.append('                <Array Name="TextLines" Type="{a5de0b0b-1cb5-4913-ac21-9d70293ec00d}">')
            lines = text.split("\n") if text else [""]
            for idx, ln in enumerate(lines):
                out.append('                  <Single Type="{a5de0b0b-1cb5-4913-ac21-9d70293ec00d}" Method="IArchivable">')
                out.append('                    <Single Name="Id" Type="long">{0}</Single>'.format(idx + 1))
                out.append('                    <Single Name="Text" Type="string">{0}</Single>'.format(saxutils.escape(ln)))
                out.append("                  </Single>")
            out.append("                </Array>")
        else:
            out.append(
                '                <Single Name="TextBlobForSerialisation" Type="string">{0}</Single>'.format(
                    saxutils.escape(text_with_nl)
                )
            )
        out.append("              </Single>")
        out.append("            </Single>")
        return out

    def to_dict(self):
        def serialize_node(node):
            return {
                "name": node.name,
                "kind": node.kind,
                "guid": node.guid,
                "type": node.type,
                "declaration": node.textual_declaration.text if node.textual_declaration is not None else None,
                "implementation": node.textual_implementation.text if node.textual_implementation is not None else None,
                "children": [serialize_node(c) for c in node._children],
            }

        return {
            "mock_codesys_project": True,
            "xml_format": self.xml_format,
            "injected_diagnostics": self.injected_diagnostics,
            "children": [serialize_node(c) for c in self._children],
        }

    @classmethod
    def from_file(cls, path, system, default_xml_format="sp15_lines"):
        proj = cls(path, system, xml_format=default_xml_format)
        if os.path.isfile(path) and os.path.getsize(path) > 0:
            try:
                with io.open(path, "r", encoding="utf-8") as handle:
                    data = json.load(handle)
                if isinstance(data, dict) and data.get("mock_codesys_project"):
                    proj.xml_format = data.get("xml_format", default_xml_format)
                    proj.injected_diagnostics = list(data.get("injected_diagnostics", []))

                    def load_node(raw, parent):
                        node = MockScriptObject(
                            proj,
                            raw["name"],
                            raw["kind"],
                            guid=raw.get("guid"),
                            parent=parent,
                            declaration=raw.get("declaration"),
                            implementation=raw.get("implementation"),
                            type_guid=raw.get("type"),
                        )
                        for ch in raw.get("children", []):
                            child_obj = load_node(ch, node)
                            node._children.append(child_obj)
                        if node.kind == "APPLICATION" and proj.active_application is None:
                            proj.active_application = node
                        return node

                    for root_raw in data.get("children", []):
                        proj._children.append(load_node(root_raw, None))
                    proj.dirty = False
                    return proj
            except Exception:
                pass

        # Bootstrap a clean synthetic project/library skeleton if file was empty/placeholder
        is_lib = os.path.splitext(path)[1].lower() == ".library"
        root_container = proj.create_folder("LibraryPool") if is_lib else proj.create_application("Application")
        if is_lib:
            fn = root_container.create_pou("FC_LibVersion", MockPouType.Function, "INT")
            fn.textual_implementation.text = "FC_LibVersion := 1;"
        else:
            prg = root_container.create_pou("PLC_PRG", MockPouType.Program)
            prg.textual_declaration.text = "PROGRAM PLC_PRG\nVAR\n    Heartbeat : DINT := 0;\nEND_VAR"
            prg.textual_implementation.text = "Heartbeat := Heartbeat + 1;"
        proj.save()
        return proj

    def save(self):
        folder = os.path.dirname(self.path)
        if folder and not os.path.isdir(folder):
            os.makedirs(folder)
        payload = json.dumps(self.to_dict(), ensure_ascii=False, indent=2)
        with io.open(self.path, "w", encoding="utf-8") as handle:
            handle.write(payload)
        self.dirty = False

    def close(self):
        pass


class MockProjectsCatalog(object):
    def __init__(self, system, default_xml_format="sp15_lines"):
        self._system = system
        self.default_xml_format = default_xml_format
        self.primary = None

    def open(self, path):
        if not os.path.isfile(path):
            raise RuntimeError("Project file does not exist: {0}".format(path))
        if self.primary is not None:
            self.primary.close()
        self.primary = MockProject.from_file(
            path, self._system, default_xml_format=self.default_xml_format
        )
        return self.primary

    def close_primary(self):
        if self.primary is not None:
            self.primary.close()
            self.primary = None


class MockOnlineApp(object):
    def __init__(self, runtime):
        self._runtime = runtime

    @property
    def is_logged_in(self):
        return bool(self._runtime.plc_online)


class MockOnlineManager(object):
    def __init__(self, runtime):
        self._runtime = runtime

    def create_online_application(self, _app=None):
        return MockOnlineApp(self._runtime)


class MockCodesysRuntime(object):
    def __init__(self, xml_format="sp15_lines"):
        self.system = MockSystem()
        self.projects = MockProjectsCatalog(self.system, default_xml_format=xml_format)
        self.online = MockOnlineManager(self)
        self.PouType = MockPouType
        self.plc_online = False

    def seed_project_file(self, path, objects_spec, xml_format=None):
        """Helper for tests to write a clean-room synthetic .project or .library on disk."""
        fmt = xml_format or self.projects.default_xml_format
        proj = MockProject(path, self.system, xml_format=fmt)
        is_lib = os.path.splitext(path)[1].lower() == ".library"
        root = proj.create_folder("LibModules") if is_lib else proj.create_application("Application")

        by_name = {root.name: root}
        for spec in objects_spec:
            container_name = spec.get("container")
            target = root
            if container_name and container_name != root.name:
                if container_name not in by_name:
                    by_name[container_name] = root.create_folder(container_name)
                target = by_name[container_name]

            parent_pou_name = spec.get("parent_name")
            if parent_pou_name:
                target = by_name[parent_pou_name]

            kind = spec["kind"]
            name = spec["name"]
            if kind in ("PROGRAM", "FUNCTION_BLOCK", "FUNCTION"):
                obj = target.create_pou(name, kind, spec.get("return_type", "BOOL"))
            elif kind == "DUT":
                obj = target.create_dut(name)
            elif kind == "GVL":
                obj = target.create_gvl(name)
            elif kind == "ACTION":
                obj = target.create_action(name)
            elif kind == "METHOD":
                obj = target.create_method(name, spec.get("return_type"))
            else:
                obj = target.create_folder(name)

            if spec.get("guid"):
                obj.guid = normalize_guid(spec["guid"])
            if "declaration" in spec and obj.textual_declaration is not None:
                obj.textual_declaration.text = spec["declaration"]
            if "implementation" in spec and obj.textual_implementation is not None:
                obj.textual_implementation.text = spec["implementation"]
            by_name[name] = obj

        proj.save()
        return path
