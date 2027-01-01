import {
  DOMParser,
  XMLSerializer,
  type Document,
  type Element,
  type Node,
} from '@xmldom/xmldom';
import { StObjectKind, StObjectRecord, XmlTextFormat } from '../types';
import {
  DEFAULT_TYPE_GUID_BY_KIND,
  canonicalizeStSection,
  inferStObjectKind,
  normalizeGuid,
  normalizeLineEndings,
} from './stFileCodec';

const ZERO_GUID = '00000000-0000-0000-0000-000000000000';
const TEXT_LINE_SINGLE_TYPE = '{a5de0b0b-1cb5-4913-ac21-9d70293ec00d}';
const TEXT_DOC_SINGLE_TYPE = '{f3878285-8e4f-490b-bb1b-9acbb7eb04db}';
const ST_IMPL_OBJECT_TYPE = '{3b83b776-fb25-43b8-99f2-3c507c9143fc}';
const INTERFACE_OBJECT_TYPE = '{a9ed5b7e-75c5-4651-af16-d2c27e98cb94}';
const ENTRY_SINGLE_TYPE = '{6198ad31-4b98-445c-927f-3258a0e82fe3}';
const META_OBJECT_TYPE = '{81297157-7ec9-45ce-845e-84cab2b88ade}';
const TRANSPARENT_CONTAINERS = new Set(['plc logic', 'plc 逻辑', 'pous']);

function isElement(node: Node | null | undefined): node is Element {
  return Boolean(node && node.nodeType === 1);
}

function localTag(el: Element): string {
  const tag = el.tagName || el.nodeName || '';
  const idx = tag.indexOf(':');
  return idx === -1 ? tag : tag.slice(idx + 1);
}

function childElements(parent: Element | null | undefined): Element[] {
  if (!parent || !parent.childNodes) {
    return [];
  }
  const result: Element[] = [];
  for (let i = 0; i < parent.childNodes.length; i++) {
    const child = parent.childNodes[i];
    if (isElement(child)) {
      result.push(child);
    }
  }
  return result;
}

function namedChild(parent: Element | null | undefined, name: string, tag?: string): Element | null {
  for (const child of childElements(parent)) {
    if (child.getAttribute('Name') === name && (!tag || localTag(child) === tag)) {
      return child;
    }
  }
  return null;
}

function findDescendants(
  root: Element,
  predicate: (el: Element) => boolean
): Element[] {
  const matches: Element[] = [];
  const walk = (el: Element): void => {
    if (predicate(el)) {
      matches.push(el);
    }
    for (const child of childElements(el)) {
      walk(child);
    }
  };
  walk(root);
  return matches;
}

interface ExtractedSection {
  role: 'declaration' | 'implementation' | 'section';
  format: XmlTextFormat;
  text: string;
  element: Element;
}

function readTextLinesElement(arrayEl: Element): string {
  const lines: string[] = [];
  for (const row of childElements(arrayEl)) {
    const textSingle = namedChild(row, 'Text', 'Single');
    if (textSingle) {
      lines.push(textSingle.textContent ?? '');
    }
  }
  return lines.join('\n');
}

function writeTextLinesElement(doc: Document, arrayEl: Element, text: string): void {
  const existingRows = childElements(arrayEl);
  let rowType = TEXT_LINE_SINGLE_TYPE;
  if (existingRows.length > 0) {
    rowType = existingRows[0].getAttribute('Type') || TEXT_LINE_SINGLE_TYPE;
  }

  while (arrayEl.firstChild) {
    arrayEl.removeChild(arrayEl.firstChild);
  }

  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let lines = normalized.split('\n');
  if (normalized.endsWith('\n') && lines.length > 1 && lines[lines.length - 1] === '') {
    lines = lines.slice(0, -1);
  }
  if (lines.length === 0) {
    lines = [''];
  }

  lines.forEach((lineText, idx) => {
    const row = doc.createElement('Single');
    row.setAttribute('Type', rowType);
    row.setAttribute('Method', 'IArchivable');

    const idEl = doc.createElement('Single');
    idEl.setAttribute('Name', 'Id');
    idEl.setAttribute('Type', 'long');
    idEl.appendChild(doc.createTextNode(String(idx + 1)));

    const textEl = doc.createElement('Single');
    textEl.setAttribute('Name', 'Text');
    textEl.setAttribute('Type', 'string');
    if (lineText.length > 0) {
      textEl.appendChild(doc.createTextNode(lineText));
    }

    row.appendChild(idEl);
    row.appendChild(textEl);
    arrayEl.appendChild(row);
  });
}

function extractSectionsFromEntry(entryEl: Element): ExtractedSection[] {
  const sections: ExtractedSection[] = [];
  const walk = (el: Element, ancestorNames: string[]): void => {
    const currentName = el.getAttribute('Name');
    const nextAncestors = currentName ? [...ancestorNames, currentName] : ancestorNames;
    const tag = localTag(el);

    const isBlob = tag === 'Single' && currentName === 'TextBlobForSerialisation';
    const isLines = tag === 'Array' && currentName === 'TextLines';

    if (isBlob || isLines) {
      const lowered = ancestorNames.map((n) => n.toLowerCase());
      let role: ExtractedSection['role'] = 'section';
      if (lowered.includes('interface') || lowered.includes('declaration')) {
        role = 'declaration';
      } else if (lowered.includes('implementation')) {
        role = 'implementation';
      }
      const text = isLines ? readTextLinesElement(el) : (el.textContent ?? '');
      sections.push({
        role,
        format: isLines ? 'sp15_lines' : 'sp16_blob',
        text,
        element: el,
      });
      return;
    }

    for (const child of childElements(el)) {
      walk(child, nextAncestors);
    }
  };

  const objectEl = namedChild(entryEl, 'Object') || entryEl;
  walk(objectEl, []);
  return sections;
}

function sanitizePathSegment(segment: string): string {
  return segment.replace(/[<>:"/\\|?*]/g, '_').trim();
}

/** Decode once at the file boundary. Never guess an ambiguous legacy code page. */
export function decodeNativeXml(bytes: Uint8Array): string {
  const [a, b] = bytes;
  const utf16 = (a === 255 && b === 254) || (a === 60 && b === 0) ? 'utf-16le'
    : (a === 254 && b === 255) || (a === 0 && b === 60) ? 'utf-16be' : undefined;
  const bom = a === 239 && b === 187 && bytes[2] === 191;
  const declared = (header: string) =>
    /^<\?xml\s+[^?]*?\bencoding\s*=\s*["']([^"']+)["']/i.exec(header)?.[1].toLowerCase();
  if (utf16) {
    const text = new TextDecoder(utf16, { fatal: true }).decode(bytes);
    const label = declared(text);
    if (label && label !== 'utf-16' && label !== utf16) throw new Error('Conflicting XML encoding: ' + label);
    return text;
  }
  const label = declared(Buffer.from(bytes.subarray(bom ? 3 : 0, 1024)).toString('latin1')) ?? 'utf-8';
  if (!/^(utf-?8|gb2312|gbk|gb18030|big5)$/i.test(label) || (bom && !/^utf-?8$/.test(label))) {
    throw new Error('Unsupported or conflicting XML encoding: ' + label);
  }
  return new TextDecoder(label, { fatal: true }).decode(bytes);
}

// XML 1.0 treats NEL (U+0085) as data. Splitting it can turn a comment into ST code.
function parseNativeDocument(xmlContent: string): Document {
  return new DOMParser({ normalizeLineEndings }).parseFromString(xmlContent, 'text/xml');
}

export interface ParsedNativeSnapshot {
  format: XmlTextFormat;
  objects: StObjectRecord[];
  allEntriesCount: number;
}

export function parseNativeXmlSnapshot(xmlContent: string): ParsedNativeSnapshot {
  const doc = parseNativeDocument(xmlContent);
  const root = doc.documentElement;
  if (!root) {
    throw new Error('Invalid CODESYS native XML: missing root element');
  }

  const entryLists = findDescendants(
    root,
    (el) => localTag(el) === 'List2' && el.getAttribute('Name') === 'EntryList'
  );

  interface RawMetaNode {
    guid: string;
    parentGuid: string;
    parentSvNodeGuid: string;
    svPathSegments: string[];
    typeGuid: string;
    name: string;
    entryEl: Element;
    sections: ExtractedSection[];
  }

  const rawNodesByGuid = new Map<string, RawMetaNode>();
  let detectedFormat: XmlTextFormat | undefined;

  for (const listEl of entryLists) {
    for (const entryEl of childElements(listEl)) {
      if (localTag(entryEl) !== 'Single') {
        continue;
      }
      const metaEl = namedChild(entryEl, 'MetaObject', 'Single');
      if (!metaEl) {
        continue;
      }
      const guidText = namedChild(metaEl, 'Guid', 'Single')?.textContent;
      const nameText = namedChild(metaEl, 'Name', 'Single')?.textContent;
      if (!guidText || !nameText) {
        continue;
      }
      const guid = normalizeGuid(guidText);
      const parentGuid = normalizeGuid(
        namedChild(metaEl, 'ParentGuid', 'Single')?.textContent
      );
      const parentSvNodeGuid = normalizeGuid(
        namedChild(entryEl, 'ParentSVNodeGuid', 'Single')?.textContent
      );
      const pathArrayEl = namedChild(entryEl, 'Path', 'Array');
      const svPathSegments = pathArrayEl
        ? childElements(pathArrayEl)
            .map((el) => (el.textContent ?? '').trim())
            .filter(Boolean)
        : [];
      const typeGuid = normalizeGuid(
        namedChild(metaEl, 'TypeGuid', 'Single')?.textContent
      );

      if (rawNodesByGuid.has(guid)) {
        throw new Error(`Duplicate object GUID in CODESYS native XML: ${guid}`);
      }

      const sections = extractSectionsFromEntry(entryEl);
      if (!detectedFormat && sections.length > 0) {
        detectedFormat = sections[0].format;
      }

      rawNodesByGuid.set(guid, {
        guid,
        parentGuid,
        parentSvNodeGuid,
        svPathSegments,
        typeGuid,
        name: nameText.trim(),
        entryEl,
        sections,
      });
    }
  }

  const nextParentGuidOf = (n: RawMetaNode): string => {
    if (n.parentSvNodeGuid !== ZERO_GUID && rawNodesByGuid.has(n.parentSvNodeGuid)) {
      return n.parentSvNodeGuid;
    }
    return n.parentGuid;
  };

  const computeAncestry = (startNode: RawMetaNode): RawMetaNode[] => {
    const chain: RawMetaNode[] = [];
    const visited = new Set<string>([startNode.guid]);
    let curParentGuid = nextParentGuidOf(startNode);
    while (curParentGuid && curParentGuid !== ZERO_GUID) {
      if (visited.has(curParentGuid)) {
        break;
      }
      visited.add(curParentGuid);
      const parentNode = rawNodesByGuid.get(curParentGuid);
      if (!parentNode) {
        break;
      }
      chain.unshift(parentNode);
      curParentGuid = nextParentGuidOf(parentNode);
    }
    return chain;
  };

  const objects: StObjectRecord[] = [];
  const usedRelPaths = new Set<string>();

  for (const node of rawNodesByGuid.values()) {
    if (node.sections.length === 0) {
      continue;
    }

    const declSections = node.sections.filter((s) => s.role === 'declaration');
    const implSections = node.sections.filter((s) => s.role === 'implementation');
    if (declSections.length > 1 || implSections.length > 1) {
      continue;
    }

    let hasDeclaration = declSections.length === 1;
    let hasImplementation = implSections.length === 1;
    let declaration = hasDeclaration ? canonicalizeStSection(declSections[0].text) : '';
    let implementation = hasImplementation ? canonicalizeStSection(implSections[0].text) : '';

    if (!hasDeclaration && !hasImplementation && node.sections.length === 1) {
      hasDeclaration = true;
      declaration = canonicalizeStSection(node.sections[0].text);
    }

    const kind = inferStObjectKind(declaration, hasDeclaration, hasImplementation, node.typeGuid);
    const format = node.sections[0].format;
    const ancestry = computeAncestry(node);

    // Walk all trailing ST POU ancestors (supports 2-level FB.Method/Action and 3-level FB.Property.Get/Set)
    let splitIdx = ancestry.length;
    while (splitIdx > 0 && ancestry[splitIdx - 1].sections.length > 0) {
      splitIdx -= 1;
    }
    const containerAncestors = ancestry.slice(0, splitIdx);
    const pouAncestors = ancestry.slice(splitIdx);

    const rawSegments =
      ancestry.length > 0
        ? containerAncestors.map((a) => a.name)
        : node.svPathSegments;

    const containerSegments = rawSegments
      .filter((seg) => !TRANSPARENT_CONTAINERS.has(seg.toLowerCase()))
      .map(sanitizePathSegment)
      .filter(Boolean);

    const containerPath = containerSegments.join('/');
    const pouChainPrefix =
      pouAncestors.length > 0
        ? pouAncestors.map((p) => sanitizePathSegment(p.name)).join('.')
        : '';
    const baseFileName = pouChainPrefix
      ? `${pouChainPrefix}.${sanitizePathSegment(node.name)}.st`
      : `${sanitizePathSegment(node.name)}.st`;

    let relPath = containerPath ? `${containerPath}/${baseFileName}` : baseFileName;
    if (usedRelPaths.has(relPath.toLowerCase())) {
      const shortGuid = node.guid.slice(0, 8);
      const stem = relPath.slice(0, -3);
      relPath = `${stem}__${shortGuid}.st`;
    }
    usedRelPaths.add(relPath.toLowerCase());

    objects.push({
      guid: node.guid,
      parentGuid:
        node.parentSvNodeGuid !== ZERO_GUID && rawNodesByGuid.has(node.parentSvNodeGuid)
          ? node.parentSvNodeGuid
          : node.parentGuid,
      typeGuid: node.typeGuid,
      name: node.name,
      kind,
      relPath,
      parentName:
        pouAncestors.length > 0
          ? pouAncestors.map((p) => p.name).join('.')
          : undefined,
      containerPath,
      hasDeclaration,
      hasImplementation,
      declaration,
      implementation,
      format,
    });
  }

  objects.sort((a, b) => a.relPath.localeCompare(b.relPath));

  return {
    format: detectedFormat || 'sp15_lines',
    objects,
    allEntriesCount: rawNodesByGuid.size,
  };
}

export function updateNativeXmlSnapshot(
  xmlContent: string,
  updatesByGuid: Map<string, { declaration?: string; implementation?: string }>
): string {
  const doc = parseNativeDocument(xmlContent);
  const root = doc.documentElement;
  if (!root) {
    throw new Error('Invalid CODESYS native XML: missing root element');
  }

  const entryLists = findDescendants(
    root,
    (el) => localTag(el) === 'List2' && el.getAttribute('Name') === 'EntryList'
  );

  for (const listEl of entryLists) {
    for (const entryEl of childElements(listEl)) {
      const metaEl = namedChild(entryEl, 'MetaObject', 'Single');
      if (!metaEl) {
        continue;
      }
      const guidText = namedChild(metaEl, 'Guid', 'Single')?.textContent;
      if (!guidText) {
        continue;
      }
      const guid = normalizeGuid(guidText);
      const update = updatesByGuid.get(guid);
      if (!update) {
        continue;
      }

      const sections = extractSectionsFromEntry(entryEl);
      for (const sec of sections) {
        let nextValue: string | undefined;
        if (sec.role === 'declaration' && update.declaration !== undefined) {
          nextValue = update.declaration;
        } else if (sec.role === 'implementation' && update.implementation !== undefined) {
          nextValue = update.implementation;
        }
        if (nextValue === undefined) {
          continue;
        }
        const valueWithNewline = nextValue ? `${canonicalizeStSection(nextValue)}\n` : '';
        if (sec.format === 'sp15_lines') {
          writeTextLinesElement(doc, sec.element, valueWithNewline);
        } else {
          while (sec.element.firstChild) {
            sec.element.removeChild(sec.element.firstChild);
          }
          if (valueWithNewline) {
            sec.element.appendChild(doc.createTextNode(valueWithNewline));
          }
        }
      }
    }
  }

  return new XMLSerializer().serializeToString(doc);
}

function createTextDocXmlElement(
  doc: Document,
  format: XmlTextFormat,
  text: string
): Element {
  const textDoc = doc.createElement('Single');
  textDoc.setAttribute('Name', 'TextDocument');
  textDoc.setAttribute('Type', TEXT_DOC_SINGLE_TYPE);
  textDoc.setAttribute('Method', 'IArchivable');

  const valueWithNewline = text ? `${canonicalizeStSection(text)}\n` : '';
  if (format === 'sp15_lines') {
    const arr = doc.createElement('Array');
    arr.setAttribute('Name', 'TextLines');
    arr.setAttribute('Type', TEXT_LINE_SINGLE_TYPE);
    writeTextLinesElement(doc, arr, valueWithNewline);
    textDoc.appendChild(arr);
  } else {
    const blob = doc.createElement('Single');
    blob.setAttribute('Name', 'TextBlobForSerialisation');
    blob.setAttribute('Type', 'string');
    if (valueWithNewline) {
      blob.appendChild(doc.createTextNode(valueWithNewline));
    }
    textDoc.appendChild(blob);
  }
  return textDoc;
}

export interface SyntheticNativeObjectInput {
  guid: string;
  parentGuid?: string;
  typeGuid?: string;
  name: string;
  kind: StObjectKind;
  hasDeclaration?: boolean;
  hasImplementation?: boolean;
  declaration?: string;
  implementation?: string;
}

export function buildNativeXmlSnapshot(
  items: SyntheticNativeObjectInput[],
  format: XmlTextFormat = 'sp15_lines'
): string {
  const doc = new DOMParser().parseFromString(
    '<?xml version="1.0" encoding="utf-8"?><ExportFile><StructuredView Guid="{21af5390-2942-461a-bf89-951aaf6999f1}"><Single xml:space="preserve" Type="{3daac5e4-660e-42e4-9cea-3711b98bfb63}" Method="IArchivable"><Null Name="Profile" /><List2 Name="EntryList" /></Single></StructuredView></ExportFile>',
    'text/xml'
  );
  const entryList = findDescendants(
    doc.documentElement!,
    (el) => localTag(el) === 'List2' && el.getAttribute('Name') === 'EntryList'
  )[0];

  for (const item of items) {
    const guid = normalizeGuid(item.guid);
    const parentGuid = normalizeGuid(item.parentGuid);
    const typeGuid = normalizeGuid(
      item.typeGuid || DEFAULT_TYPE_GUID_BY_KIND[item.kind]
    );

    const entry = doc.createElement('Single');
    entry.setAttribute('Type', ENTRY_SINGLE_TYPE);
    entry.setAttribute('Method', 'IArchivable');

    const meta = doc.createElement('Single');
    meta.setAttribute('Name', 'MetaObject');
    meta.setAttribute('Type', META_OBJECT_TYPE);
    meta.setAttribute('Method', 'IArchivable');

    const addMetaField = (name: string, type: string, value: string): void => {
      const f = doc.createElement('Single');
      f.setAttribute('Name', name);
      f.setAttribute('Type', type);
      f.appendChild(doc.createTextNode(value));
      meta.appendChild(f);
    };

    addMetaField('Guid', 'System.Guid', guid);
    addMetaField('ParentGuid', 'System.Guid', parentGuid);
    addMetaField('Name', 'string', item.name);
    addMetaField('TypeGuid', 'System.Guid', typeGuid);

    const obj = doc.createElement('Single');
    obj.setAttribute('Name', 'Object');
    obj.setAttribute('Type', `{${typeGuid}}`);
    obj.setAttribute('Method', 'IArchivable');

    const hasDecl =
      item.hasDeclaration ??
      (item.kind !== 'FOLDER' && item.kind !== 'ACTION');
    const hasImpl =
      item.hasImplementation ??
      (item.kind === 'PROGRAM' ||
        item.kind === 'FUNCTION_BLOCK' ||
        item.kind === 'FUNCTION' ||
        item.kind === 'ACTION' ||
        item.kind === 'METHOD');

    if (hasImpl) {
      const implEl = doc.createElement('Single');
      implEl.setAttribute('Name', 'Implementation');
      implEl.setAttribute('Type', ST_IMPL_OBJECT_TYPE);
      implEl.setAttribute('Method', 'IArchivable');
      implEl.appendChild(
        createTextDocXmlElement(doc, format, item.implementation || '')
      );
      obj.appendChild(implEl);
    }

    if (hasDecl) {
      const ifaceEl = doc.createElement('Single');
      ifaceEl.setAttribute('Name', 'Interface');
      ifaceEl.setAttribute('Type', INTERFACE_OBJECT_TYPE);
      ifaceEl.setAttribute('Method', 'IArchivable');
      ifaceEl.appendChild(
        createTextDocXmlElement(doc, format, item.declaration || '')
      );
      obj.appendChild(ifaceEl);
    }

    entry.appendChild(meta);
    entry.appendChild(obj);
    entryList.appendChild(entry);
  }

  return new XMLSerializer().serializeToString(doc);
}
