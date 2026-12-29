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
            return val() if callable(val) else val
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


def inspect_project(project, name):
    sections = dict(project=Section("Project > Project Information / Project Settings > Compile options"),
                    libraries=Section("Library Manager > References and placeholder resolution"),
                    tasks=Section("Application > Task Configuration > Task / POU calls"))
    info = sections["project"]
    info.available = True
    row = info.values(project, "path dirty library")
    settings = info.get(project, "project_settings")
    if settings is not None:
        row.update(info.values(settings, "get_compilerversion project_defines"))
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
                walk(obj, path + "/", depth + 1)
        except Exception:
            for _, key, _ in readers:
                sections[key].issue(prefix + "children: failed", True)

    readers = [("is_libman", "libraries", read_libraries), ("is_task", "tasks", read_task)]
    walk(project, "", 0)
    return dict(source="CODESYS ScriptEngine", capturedAt=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                projectPath=project.path, sections=dict((k, v.report()) for k, v in sections.items()))
