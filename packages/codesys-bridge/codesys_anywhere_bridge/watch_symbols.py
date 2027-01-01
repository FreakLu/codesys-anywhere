# -*- coding: utf-8 -*-
"""Conservative, IDE-local discovery of simple data declarations, never expressions."""
import re
from collections import namedtuple

from .bridge_core import AgentError, TYPE_GUID_TO_KIND
from .read_grant import _require, _text
from .xml_compat import normalize_guid, ZERO_GUID

POU = "6f9dac99-8de1-4efc-8465-68ac443b7d08"
Signal = namedtuple("Signal", "name kind owner chain")
LIMITS = {"SINT": (-128, 127), "INT": (-32768, 32767), "DINT": (-2147483648, 2147483647),
          "USINT": (0, 255), "UINT": (0, 65535), "UDINT": (0, 4294967295),
          "BYTE": (0, 255), "WORD": (0, 65535), "DWORD": (0, 4294967295)}
_IDENT = r"[a-zA-Z_][a-zA-Z_0-9]*"
_OWNER = re.compile(_IDENT + r"\Z")
_BLOCK = re.compile(r"\s*(VAR(?:_GLOBAL|_INPUT|_OUTPUT|_IN_OUT|_TEMP|_EXTERNAL|_STAT)?)\b"
                    r"(.*?)\bEND_VAR\b\s*;?", re.I | re.S)
_FIELD = re.compile(r"^\s*(" + _IDENT + r"(?:\s*,\s*" + _IDENT + r")*)\s*:\s*"
                    r"(?:ARRAY\s*\[\s*(-?\d{1,10})\s*\.\.\s*(-?\d{1,10})\s*\]\s*OF\s+)?(" +
                    _IDENT + r")\s*\Z", re.I)
_STRUCT = re.compile(r"^TYPE\s+(" + _IDENT + r")\s*:\s*STRUCT\b(.*?)\bEND_STRUCT\s*;?\s*END_TYPE\s*;?\Z", re.I | re.S)
_TOKEN = re.compile(r"""//[^\r\n]*|\(\*.*?\*\)|'(?:\$[\s\S]|[^'$])*'|"(?:\$[\s\S]|[^"$])*"|['"]|\(\*""", re.S)


def _clean(text):
    def replace(match):
        token = match.group()
        if token.startswith("//"):
            return " "
        if token.startswith("(*"):
            return "!" if len(token) < 4 or "(*" in token[2:] else " "
        return "!" if len(token) == 1 else "?"
    text = re.sub(r"^\s*\{\s*attribute\s+'qualified_only'\s*\}", "", text, count=1, flags=re.I)
    clean = _TOKEN.sub(replace, text)
    if any(ch in clean for ch in ("!", "{", "}", "*)", "/*", "*/")):
        return ""
    return clean.strip()


def _literal_initializer(initial, kind, bounds):
    # Only recognize constants. The initializer is never sent to read_values.
    if not _scalar(kind):
        return False
    if bounds is None:
        values = [initial]
    else:
        if not (initial.startswith("[") and initial.endswith("]")):
            return False
        size = bounds[1] - bounds[0] + 1
        values = initial[1:-1].split(",", size)
        if len(values) > size:
            return False
    try:
        for value in values:
            parse_scalar(value, kind)
    except AgentError:
        return False
    return True


def _members(body):
    for statement in body.split(";")[:-1]:
        declaration, assigned, initial = statement.partition(":=")
        field = _FIELD.match(declaration)
        if not field:
            continue
        bounds = None
        if field.group(2) is not None:
            lo, hi = int(field.group(2)), int(field.group(3))
            # Bound both individual array expansion and total traversal below.
            if not (-2147483648 <= lo <= hi <= 2147483647 and hi-lo < 4096):
                continue
            bounds = (lo, hi)
        kind = field.group(4).upper()
        if assigned and not _literal_initializer(initial.strip(), kind, bounds):
            continue
        for name in field.group(1).split(","):
            yield name.strip(), kind, bounds


def _declarations(owner, type_id, text):
    """Only whole data declarations, never calls, properties or references."""
    if not _OWNER.match(owner) or len(text) > 256000:
        return None
    text = _clean(text)
    if not text:
        return None
    if TYPE_GUID_TO_KIND.get(type_id) == "DUT":
        match = _STRUCT.match(text)
        if not match or match.group(1).lower() != owner.lower():
            return None
        return "STRUCT", list(_members(match.group(2)))
    if type_id == POU:
        header = re.match(r"(PROGRAM|FUNCTION_BLOCK)\s+(" + _IDENT + r")\b", text, re.I)
        if not header or header.group(2).lower() != owner.lower():
            return None
        category = header.group(1).upper()
        text = text[header.end():].strip()
        allowed = ("VAR", "VAR_INPUT", "VAR_OUTPUT")
    elif TYPE_GUID_TO_KIND.get(type_id) == "GVL":
        category, allowed = "GVL", ("VAR_GLOBAL",)
    else:
        return None
    offset, found = 0, []
    while offset < len(text):
        block = _BLOCK.match(text, offset)
        if not block:
            return None
        offset = block.end()
        if block.group(1).upper() not in allowed:
            continue
        body = re.sub(r"^\s*(?:RETAIN(?:\s+PERSISTENT)?|PERSISTENT(?:\s+RETAIN)?|NON_RETAIN|CONSTANT)\b",
                      "", block.group(2), flags=re.I)
        found.extend(_members(body))
    return category, found


def _scalar(kind):
    return kind in LIMITS or kind in ("BOOL", "REAL", "LREAL")


def fields(owner, type_id, text):
    parsed = _declarations(owner, type_id, text)
    if not parsed or parsed[0] in ("FUNCTION_BLOCK", "STRUCT"):
        return []
    return [(owner + "." + n, kind) for n, kind, bounds in parsed[1] if bounds is None and _scalar(kind)]


def discover(app):
    # Resolve FB types from the active application only. Ambiguous owners,
    # shadowed children and unsupported declarations never become read paths.
    types = {}
    for obj in app.get_children(True):
        type_id = normalize_guid(obj.type)
        if type_id != POU and TYPE_GUID_TO_KIND.get(type_id) not in ("GVL", "DUT"):
            continue
        name = obj.get_name()
        key = name.upper()
        if key in types or normalize_guid(obj.guid) == ZERO_GUID:
            types[key] = None
            continue
        parsed = _declarations(name, type_id, obj.textual_declaration.text)
        if not parsed:
            types[key] = None
            continue
        blocked = set(c.get_name().upper() for c in obj.get_children(False))
        members = {}
        for field, kind, bounds in parsed[1]:
            token = field.upper()
            members[token] = None if token in members or token in blocked else (field, kind, bounds)
        types[key] = (obj, parsed[0], [m for m in members.values() if m])

    signals = []
    visits = [0]

    def expand(prefix, node, chain):
        obj, category, members = node
        chain = chain + (obj,)
        for field, kind, bounds in members:
            target = types.get(kind)
            indices = [None] if bounds is None else range(bounds[0], bounds[1]+1)
            for index in indices:
                visits[0] += 1
                _require(visits[0] <= 100000, "WATCH_CATALOG_LIMIT")
                path = prefix + "." + field + ("" if index is None else "[%d]" % index)
                if len(path) > 256:
                    continue
                if _scalar(kind):
                    signals.append(Signal(path, kind, obj, chain))
                elif (target and target[1] in ("FUNCTION_BLOCK", "STRUCT")
                      and len(chain) < 8 and target[0] not in chain):
                    expand(path, target, chain)

    for node in types.values():
        if node and node[1] in ("PROGRAM", "GVL"):
            expand(node[0].get_name(), node, ())
    return sorted(signals, key=lambda s: s.name.lower())


def parse_scalar(raw, kind):
    _require(isinstance(raw, _text), "INVALID_SAMPLE")
    value = raw.strip().upper()
    _require(0 < len(value) <= 96 and all(ord(ch) < 128 for ch in value), "NON_ASCII_SAMPLE")
    if value.startswith(kind + "#"):
        value = value[len(kind)+1:]
    if kind == "BOOL":
        _require(value in ("TRUE", "FALSE", "0", "1"), "INVALID_SAMPLE")
        return value in ("TRUE", "1")
    if kind in ("REAL", "LREAL"):
        _require(re.match(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?\Z", value), "INVALID_SAMPLE")
        number = float(value)
        _require(abs(number) < float("inf"), "INVALID_SAMPLE")
        return number
    _require(kind in LIMITS, "INVALID_SAMPLE")
    base = 10
    if "#" in value:
        prefix, value = value.split("#", 1)
        _require(prefix in ("2", "8", "16"), "INVALID_SAMPLE")
        base = int(prefix)
    _require(re.match(r"^[+-]?[0-9A-F]+(?:_[0-9A-F]+)*\Z", value), "INVALID_SAMPLE")
    try:
        number = int(value.replace("_", ""), base)
    except ValueError:
        _require(False, "INVALID_SAMPLE")
    low, high = LIMITS[kind]
    _require(low <= number <= high, "INVALID_SAMPLE")
    return number
