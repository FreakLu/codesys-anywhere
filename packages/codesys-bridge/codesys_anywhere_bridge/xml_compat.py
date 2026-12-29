# -*- coding: utf-8 -*-
"""
xml_compat.py - Cross-runtime XML & GUID utilities compatible with CODESYS IronPython 2.7 and Python 3.

Portions of _parse_with_dotnet adapt the .NET XmlReader TreeBuilder fallback from
ArthurkaX/cds-text-sync (MIT License, Copyright (c) 2026 Arthur) so CODESYS versions
shipping IronPython without pyexpat parse UTF-8 / non-Latin-1 identifiers cleanly.
"""
from __future__ import print_function

import io
import sys
import warnings

# IronPython falls back to xmllib. Scope the exception to this exact import.
with warnings.catch_warnings():
    warnings.filterwarnings("ignore", r"^The xmllib module is obsolete\.\s+Use xml\.sax instead\.$",
                            DeprecationWarning, r"^xmllib$")
    import xml.etree.ElementTree as ET

_XMLNS_URI = "http://www.w3.org/2000/xmlns/"
ZERO_GUID = "00000000-0000-0000-0000-000000000000"


def normalize_guid(value):
    if value is None:
        return ZERO_GUID
    cleaned = str(value).strip().strip("{}").lower()
    return cleaned if cleaned else ZERO_GUID


def normalize_newlines(text):
    if text is None:
        return ""
    return text.replace("\r\n", "\n").replace("\r", "\n")


def canonical_section(text):
    lf = normalize_newlines(text)
    lines = [line.rstrip(" \t") for line in lf.split("\n")]
    joined = "\n".join(lines).rstrip()
    return joined


def parse_xml_file(path):
    """Parse an XML file on disk under either IronPython (.NET XmlReader) or CPython."""
    if sys.platform == "cli":
        return _parse_with_dotnet(path)
    with io.open(path, "r", encoding="utf-8-sig") as handle:
        content = handle.read()
    if sys.version_info[0] < 3 and isinstance(content, unicode):  # noqa: F821
        content = content.encode("utf-8")
    root = ET.fromstring(content)
    return ET.ElementTree(root)


def _qualified(namespace, local_name):
    if namespace:
        return "{" + namespace + "}" + local_name
    return local_name


def _parse_with_dotnet(path):
    import clr

    clr.AddReference("System.Xml")
    from System.Xml import DtdProcessing, XmlNodeType, XmlReader, XmlReaderSettings

    settings = XmlReaderSettings()
    settings.DtdProcessing = DtdProcessing.Ignore
    settings.IgnoreComments = True
    settings.IgnoreProcessingInstructions = True
    settings.IgnoreWhitespace = False
    text_types = (
        XmlNodeType.Text,
        XmlNodeType.CDATA,
        XmlNodeType.Whitespace,
        XmlNodeType.SignificantWhitespace,
    )

    builder = ET.TreeBuilder()
    reader = XmlReader.Create(path, settings)
    try:
        while reader.Read():
            node_type = reader.NodeType
            if node_type == XmlNodeType.Element:
                tag = _qualified(reader.NamespaceURI, reader.LocalName)
                is_empty = reader.IsEmptyElement
                attrs = {}
                if reader.MoveToFirstAttribute():
                    while True:
                        if reader.NamespaceURI != _XMLNS_URI:
                            name = _qualified(reader.NamespaceURI, reader.LocalName)
                            attrs[name] = reader.Value
                        if not reader.MoveToNextAttribute():
                            break
                    reader.MoveToElement()
                builder.start(tag, attrs)
                if is_empty:
                    builder.end(tag)
            elif node_type == XmlNodeType.EndElement:
                builder.end(_qualified(reader.NamespaceURI, reader.LocalName))
            elif node_type in text_types:
                builder.data(reader.Value)
    finally:
        reader.Close()
    return ET.ElementTree(builder.close())


def detect_xml_format_from_file(path):
    try:
        tree = parse_xml_file(path)
        for elem in tree.getroot().iter():
            tag = str(elem.tag)
            name = elem.attrib.get("Name", "")
            if (tag == "Array" or tag.endswith("}Array")) and name == "TextLines":
                return "sp15_lines"
            if (tag == "Single" or tag.endswith("}Single")) and name == "TextBlobForSerialisation":
                return "sp16_blob"
    except Exception:
        pass
    return "sp15_lines"
