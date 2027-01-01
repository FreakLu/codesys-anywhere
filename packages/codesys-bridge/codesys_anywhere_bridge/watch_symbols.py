# -*- coding: utf-8 -*-
"""Conservative, IDE-local discovery of simple data declarations, never expressions."""
import re
from collections import namedtuple

from .bridge_core import TYPE_GUID_TO_KIND
from .read_grant import _require, _text
from .xml_compat import normalize_guid, ZERO_GUID

POU = "6f9dac99-8de1-4efc-8465-68ac443b7d08"
Signal = namedtuple("Signal", "name kind owner")
LIMITS = {"SINT": (-128, 127), "INT": (-32768, 32767), "DINT": (-2147483648, 2147483647),
          "USINT": (0, 255), "UINT": (0, 65535), "UDINT": (0, 4294967295),
          "BYTE": (0, 255), "WORD": (0, 65535), "DWORD": (0, 4294967295)}
_IDENT = r"[a-zA-Z_][a-zA-Z_0-9]*"
_OWNER = re.compile(_IDENT + r"\Z")
_BLOCK = re.compile(r"\s*(VAR(?:_GLOBAL|_INPUT|_OUTPUT|_IN_OUT|_TEMP|_EXTERNAL|_STAT)?)\b"
                    r"(.*?)\bEND_VAR\b\s*;?", re.I | re.S)
_FIELD = re.compile(r"^\s*(" + _IDENT + r"(?:\s*,\s*" + _IDENT + r")*)\s*:\s*(" +
                    _IDENT + r")\s*(?::=\s*(?:TRUE|FALSE|[-+]?\d+(?:\.\d+)?))?\s*\Z", re.I)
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


def fields(owner, type_id, text):
    """Reject conditional or ambiguous sources. Only whole, direct declarations qualify."""
    if not _OWNER.match(owner) or len(text) > 256000:
        return []
    text = _clean(text)
    if type_id == POU:
        header = re.match(r"PROGRAM\s+(" + _IDENT + r")\b", text, re.I)
        if not header or header.group(1).lower() != owner.lower():
            return []
        text = text[header.end():].strip()
        allowed = ("VAR", "VAR_INPUT", "VAR_OUTPUT")
    elif TYPE_GUID_TO_KIND.get(type_id) == "GVL":
        allowed = ("VAR_GLOBAL",)
    else:
        return []
    offset, found = 0, []
    while offset < len(text):
        block = _BLOCK.match(text, offset)
        if not block:
            return []
        offset = block.end()
        if block.group(1).upper() not in allowed:
            continue
        body = re.sub(r"^\s*(?:RETAIN|PERSISTENT|NON_RETAIN|CONSTANT)\b", "", block.group(2), flags=re.I)
        for statement in body.split(";")[:-1]:
            field = _FIELD.match(statement)
            if not field:
                continue
            kind = field.group(2).upper()
            if kind in LIMITS or kind in ("BOOL", "REAL", "LREAL"):
                found.extend((owner + "." + n.strip(), kind) for n in field.group(1).split(","))
    return found


def discover(app):
    owners, signals = {}, {}
    for obj in app.get_children(True):
        type_id = normalize_guid(obj.type)
        if type_id != POU and TYPE_GUID_TO_KIND.get(type_id) != "GVL":
            continue
        name = obj.get_name()
        owners[name.lower()] = owners.get(name.lower(), 0) + 1
        if normalize_guid(obj.guid) == ZERO_GUID:
            continue
        members = fields(name, type_id, obj.textual_declaration.text)
        if not members:
            continue
        children = set(c.get_name().lower() for c in obj.get_children(False))
        for path, kind in members:
            key = path.lower()
            if len(path) <= 256 and key.split(".")[1] not in children:
                signals[key] = None if key in signals else Signal(path, kind, obj)
    return sorted((s for key, s in signals.items() if s and owners[key.split(".")[0]] == 1),
                  key=lambda s: s.name.lower())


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
