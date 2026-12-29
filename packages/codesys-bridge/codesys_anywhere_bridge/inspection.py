# -*- coding: utf-8 -*-
"""Offline, allow-listed ScriptEngine getters only. No expression evaluation."""
import time

try:
    text = unicode
except NameError:
    text = str


class Section(object):
    def __init__(self, manual):
        self.manual = manual
        self.items = []
        self.issues = []
        self.available = False
        self.failed = False

    def issue(self, key, failed=False):
        self.failed |= failed
        if len(self.issues) < 32 and key not in self.issues:
            self.issues.append(key)

    def get(self, obj, key):
        try:
            val = getattr(obj, key)
            return val() if hasattr(val, "__call__") else val
        except AttributeError:
            self.issue(key + ": unavailable")
        except Exception:
            self.issue(key + ": failed", True)
        return None

    def values(self, obj, keys):
        result = {}
        for key in keys.split():
            val = self.get(obj, key)
            if val is not None:
                result[key] = text(val)
        return result

    def seq(self, values, key):
        if values is None:
            self.issue(key + ": unavailable")
            return []
        try:
            return list(values)
        except Exception:
            self.issue(key + ": failed", True)
            return []

    def report(self):
        if self.issues and self.items:
            status = "partial"
        elif self.failed:
            status = "error"
        elif self.issues or not self.available:
            status = "unavailable"
        else:
            status = "ok" if self.items else "empty"
        return dict(status=status, items=self.items, issues=self.issues, manual=self.manual, writable=False)


def read_libraries(node, path, section):
    refs = section.get(node, "references")
    if refs is None:
        refs = section.get(node, "get_libraries")
    for ref in section.seq(refs, "references"):
        row = section.values(ref, "name namespace is_placeholder")
        row["path"] = path
        placeholder = section.get(ref, "is_placeholder")
        lib = section.get(ref, "effective_resolution" if placeholder else "managed_library")
        if lib is None:
            section.issue(path + ": resolution unknown")
        else:
            row.update(section.values(lib, "title company version"))
        deps = section.get(ref, "get_dependencies")
        row["dependencies"] = [section.values(dep, "name") for dep in section.seq(deps, "dependencies")]
        section.items.append(row)


def read_task(node, path, section):
    row = section.values(node, "kind_of_task priority interval interval_unit")
    row["path"] = path
    row["calls"] = [text(p) for p in section.seq(section.get(node, "pous"), "pous")]
    wd = section.get(node, "watchdog")
    if wd is not None:
        row["watchdog"] = section.values(wd, "enabled time time_unit sensitivity")
    section.items.append(row)


def read_hardware(node, path, sections):
    devices = sections["devices"]
    buses = sections["buses"]
    params = sections["parameters"]
    io = sections["io"]
    ident = devices.get(node, "get_device_identification")
    row = devices.values(ident, "type id version")
    row["path"] = path
    devices.items.append(row)

    def elements(owner, values, depth=0):
        if values is None or depth > 12 or len(params.items) >= 4096:
            for sec in (params, io):
                sec.issue(owner + ": missing or limited parameter set")
            return
        for el in params.seq(values, "parameters"):
            if len(params.items) >= 4096:
                params.issue("4096 element limit")
                io.issue("4096 element limit")
                return
            data = params.values(el, "identifier visible_name bit_size")
            key = data.get("identifier", "?")
            address = owner + "/" + key
            data["path"] = address
            # Exclude arbitrary text values (credentials, scripts and other secrets).
            label = data.get("visible_name", "").lower().replace(" ", "")
            if label in ("baudrate", "bitrate", "nodeid", "stationaddress"):
                val = params.get(el, "value")
                if val is not None and text(val).isdigit():
                    data["value"] = text(val)
            params.items.append(data)
            if io.get(el, "is_mappable_io"):
                mapping = io.get(el, "io_mapping")
                entry = dict(path=address)
                if mapping is not None:
                    entry.update(io.values(mapping, "manual_iec_address automatic_iec_address variable"))
                else:
                    io.issue(address + ": mapping unavailable")
                io.items.append(entry)
            if params.get(el, "has_sub_elements"):
                elements(address, el, depth + 1)

    elements(path, params.get(node, "device_parameters"))
    connectors = buses.get(node, "connectors")
    for conn in buses.seq(connectors, "connectors"):
        bus = buses.values(conn, "connector_id interface_name module_type connector_role")
        bus["path"] = path
        buses.items.append(bus)
        elements(path + "/@" + bus.get("connector_id", "?"), params.get(conn, "host_parameters"))
    if buses.issues:
        params.issue("Incomplete connector scan")
    if buses.issues or params.issues:
        io.issue("Incomplete connector or parameter scan")


def inspect_project(project, name):
    sections = dict(project=Section("Project > Project Information / Project Settings > Compile options"),
                    libraries=Section("Library Manager > References and placeholder resolution"),
                    tasks=Section("Application > Task Configuration > Task / POU calls"))
    hardware = dict(devices="Device > Device identification", buses="Device tree > Connector / fieldbus settings",
                    parameters="Device > Parameters (values restricted to selected numeric bus settings)",
                    io="Device > I/O Mapping")
    sections.update((key, Section(hint)) for key, hint in hardware.items())
    info = sections["project"]
    info.available = True
    row = info.values(project, "path dirty library")
    settings = info.get(project, "project_settings")
    if settings is None:
        info.issue("Project settings unavailable")
    if settings is not None:
        row.update(info.values(settings, "get_compilerversion project_defines"))
        if "get_compilerversion" not in row:
            info.issue("Compiler version unavailable")
    if info.get(project, "has_project_info"):
        meta = info.get(project, "get_project_info")
        row.update(info.values(meta, "title company version"))
    info.items.append(row)

    def walk(parent, prefix, depth):
        try:
            if depth > 64:
                raise ValueError()
            try:
                children = parent.get_children(False)
            except TypeError:
                children = parent.get_children()
            for obj in children:
                path = prefix + text(name(obj))
                for marker, key, reader in readers:
                    sec = sections[key]
                    try:
                        flag = sec.get(obj, marker)
                        if flag is not None:
                            sec.available = True
                        if flag:
                            reader(obj, path, sec)
                    except Exception:
                        sec.issue(path + ": failed", True)
                try:
                    flag = sections["devices"].get(obj, "is_device")
                    if flag is not None:
                        for key in hardware:
                            sections[key].available = True
                    else:
                        for key in hardware:
                            sections[key].issue(path + ": device detection unavailable")
                    if flag:
                        read_hardware(obj, path, sections)
                except Exception:
                    for key in hardware:
                        sections[key].issue(path + ": failed", True)
                walk(obj, path + "/", depth + 1)
        except Exception:
            for key in sections:
                if key == "project":
                    continue
                sections[key].issue(prefix + "children: failed", True)

    readers = [("is_libman", "libraries", read_libraries), ("is_task", "tasks", read_task)]
    walk(project, "", 0)
    return dict(source="CODESYS ScriptEngine", capturedAt=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                projectPath=project.path, sections=dict((k, v.report()) for k, v in sections.items()))
