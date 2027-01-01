import { StObjectKind } from '../types';

export const IMPLEMENTATION_MARKER = '// --- implementation ---';

export const KNOWN_CODESYS_TYPE_GUIDS: Record<string, StObjectKind> = {
  '6f9dac99-8de1-4efc-8465-68ac443b7d08': 'PROGRAM', // Standard POU TypeGuid (further disambiguated by declaration keyword)
  '2db5746d-d284-4425-9f7f-2663a34b0ebc': 'DUT',
  'ffbfa93a-b94d-45fc-a329-229860183b1d': 'GVL',
  '261bd6e6-249c-4232-bb6f-84c2fbeef430': 'GVL',
  '3183921b-cc91-4712-9781-c3b6555122b5': 'GVL',
  '8ac092e5-3128-4e26-9e7e-11016c6684f2': 'ACTION',
  'f8a58466-d7f6-439f-bbb8-d4600e41d099': 'METHOD',
  '5a3b8626-d3e9-4f37-98b5-66420063d91e': 'PROPERTY',
  '792f2eb6-721e-4e64-ba20-bc98351056db': 'PROPERTY', // Property Get accessor
  '28747452-a93d-4b34-8d05-d2c6018edd7d': 'PROPERTY', // Property Set accessor
  '738bea1e-99bb-4f04-90bb-a7a567e74e3a': 'FOLDER',
};

export const DEFAULT_TYPE_GUID_BY_KIND: Record<StObjectKind, string> = {
  PROGRAM: '6f9dac99-8de1-4efc-8465-68ac443b7d08',
  FUNCTION_BLOCK: '6f9dac99-8de1-4efc-8465-68ac443b7d08',
  FUNCTION: '6f9dac99-8de1-4efc-8465-68ac443b7d08',
  DUT: '2db5746d-d284-4425-9f7f-2663a34b0ebc',
  GVL: 'ffbfa93a-b94d-45fc-a329-229860183b1d',
  ACTION: '8ac092e5-3128-4e26-9e7e-11016c6684f2',
  METHOD: 'f8a58466-d7f6-439f-bbb8-d4600e41d099',
  PROPERTY: '5a3b8626-d3e9-4f37-98b5-66420063d91e',
  FOLDER: '738bea1e-99bb-4f04-90bb-a7a567e74e3a',
  UNKNOWN: '00000000-0000-0000-0000-000000000000',
};

export function normalizeGuid(guid: string | undefined | null): string {
  if (!guid) {
    return '00000000-0000-0000-0000-000000000000';
  }
  const cleaned = String(guid).trim().replace(/^\{/, '').replace(/\}$/, '').toLowerCase();
  return cleaned || '00000000-0000-0000-0000-000000000000';
}

export function normalizeLineEndings(text: string | undefined | null): string {
  if (!text) {
    return '';
  }
  return String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function canonicalizeStSection(text: string | undefined | null): string {
  const lf = normalizeLineEndings(text);
  const trimmedEnd = lf.replace(/[ \t]+\n/g, '\n').replace(/\s+$/, '');
  return trimmedEnd;
}

export function canonicalizeStFile(text: string | undefined | null): string {
  const lf = normalizeLineEndings(text).replace(/[ \t]+\n/g, '\n').replace(/\s+$/, '');
  return lf ? `${lf}\n` : '';
}

/** A display-only replacement, with UTF-16 offsets in the original ST document. */
export interface StCommentPreview {
  start: number;
  end: number;
  text: string;
}

const utf8Strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const cp1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

function readableComment(raw: string): string {
  if (raw.includes('\ufffd')) return raw;
  // Rebuild the original bytes only for reversible Latin-1 / Windows-1252 runs.
  return raw.replace(/[\u0080-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]{3,}/g, run => {
    const bytes = Buffer.from(Array.from(run, c =>
      c.charCodeAt(0) <= 255 ? c.charCodeAt(0) : 128 + cp1252.indexOf(c)));
    try {
      const decoded = utf8Strict.decode(bytes);
      return /\p{Script=Han}/u.test(decoded) && !/[\p{C}\p{Zl}\p{Zp}\ufffd]/u.test(decoded)
        && Buffer.from(decoded, 'utf8').equals(bytes) ? decoded : run;
    } catch {
      return run;
    }
  });
}

/** Skip IEC strings and pragmas. Never use the result as a synchronization input. */
export function previewStComments(source: string): StCommentPreview[] {
  const result: StCommentPreview[] = [];
  if (!/[\u00e3-\u00ef]/.test(source)) return result;
  const emit = (start: number, end: number) => {
    const raw = source.slice(start, end);
    const text = readableComment(raw);
    if (text !== raw) result.push({ start, end, text });
  };
  let quote = '', pragma = false, block = '', depth = 0, start = -1;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\r' || c === '\n') {
      if (start >= 0) emit(start, i);
      start = depth ? i + 1 : -1;
      quote = '';
    } else if (depth) {
      if (source.startsWith(block, i)) {
        depth++;
        i++;
      } else if (source.startsWith(block === '(*' ? '*)' : '*/', i)) {
        if (--depth === 0) {
          emit(start, i);
          start = -1;
        }
        i++;
      }
    } else if (start >= 0) {
      continue;
    } else if (quote) {
      if (c === '$' && !/[\r\n]/.test(source[i+1])) i++;
      else if (c === quote) quote = '';
    } else if (c === "'" || c === '"') quote = c;
    else if (c === '{') pragma = true;
    else if (c === '}') pragma = false;
    else if (!pragma && source.startsWith('//', i)) {
      start = i + 2;
      i++;
    } else if (!pragma && (source.startsWith('(*', i) || source.startsWith('/*', i))) {
      block = source.slice(i, i + 2);
      depth = 1;
      start = i + 2;
      i++;
    }
  }
  if (start >= 0) emit(start, source.length);
  return result;
}

/** A writable ST projection must stay UTF-8. Keep a pre-existing BOM for comparison. */
export function readStProjectionBytes(bytes: Uint8Array, relPath: string): string {
  try {
    const text = utf8Strict.decode(bytes);
    if (!text.includes('\0')) return text;
  } catch {
    // Never let replacement characters become part of the baseline.
  }
  throw new Error('ST requires UTF-8 for sync. Use Preview ST Comments and Encoding: ' + relPath);
}

function stripLeadingPragmasAndComments(text: string): string {
  let remaining = normalizeLineEndings(text).trimStart();
  let changed = true;
  while (changed && remaining.length > 0) {
    changed = false;
    if (remaining.startsWith('//')) {
      const nl = remaining.indexOf('\n');
      remaining = nl === -1 ? '' : remaining.slice(nl + 1).trimStart();
      changed = true;
    } else if (remaining.startsWith('(*')) {
      const end = remaining.indexOf('*)');
      remaining = end === -1 ? '' : remaining.slice(end + 2).trimStart();
      changed = true;
    } else if (remaining.startsWith('{')) {
      const end = remaining.indexOf('}');
      remaining = end === -1 ? '' : remaining.slice(end + 1).trimStart();
      changed = true;
    }
  }
  return remaining;
}

export function inferStObjectKind(
  declaration: string,
  hasDeclaration: boolean,
  hasImplementation: boolean,
  typeGuid?: string
): StObjectKind {
  const stripped = stripLeadingPragmasAndComments(declaration);
  const firstLine = (stripped.split('\n')[0] || '').trim().toUpperCase();

  if (/^FUNCTION_BLOCK\b/.test(firstLine)) {
    return 'FUNCTION_BLOCK';
  }
  if (/^FUNCTION\b/.test(firstLine)) {
    return 'FUNCTION';
  }
  if (/^PROGRAM\b/.test(firstLine)) {
    return 'PROGRAM';
  }
  if (/^METHOD\b/.test(firstLine)) {
    return 'METHOD';
  }
  if (/^PROPERTY\b/.test(firstLine)) {
    return 'PROPERTY';
  }
  if (/^TYPE\b/.test(firstLine)) {
    return 'DUT';
  }
  if (/^VAR_GLOBAL\b/.test(firstLine) || /^VAR_CONFIG\b/.test(firstLine)) {
    return 'GVL';
  }
  if (/^ACTION\b/.test(firstLine)) {
    return 'ACTION';
  }

  const normalizedType = normalizeGuid(typeGuid);
  if (KNOWN_CODESYS_TYPE_GUIDS[normalizedType]) {
    const mapped = KNOWN_CODESYS_TYPE_GUIDS[normalizedType];
    if (mapped !== 'PROGRAM' || hasImplementation) {
      return mapped;
    }
  }

  if (!hasDeclaration && hasImplementation) {
    return 'ACTION';
  }
  if (hasDeclaration && !hasImplementation) {
    return 'GVL';
  }
  return 'PROGRAM';
}

export function extractHeaderInfo(declarationOrFile: string): {
  kind?: StObjectKind;
  name?: string;
  returnType?: string;
} {
  const stripped = stripLeadingPragmasAndComments(declarationOrFile);
  const firstLine = (stripped.split('\n')[0] || '').trim();
  if (!firstLine) {
    return {};
  }

  const fnMatch = firstLine.match(/^FUNCTION\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+?)\s*$/i);
  if (fnMatch) {
    let returnType = fnMatch[2].trim();
    for (const marker of ['//', '(*']) {
      const idx = returnType.indexOf(marker);
      if (idx !== -1) {
        returnType = returnType.slice(0, idx).trim();
      }
    }
    return { kind: 'FUNCTION', name: fnMatch[1], returnType };
  }

  const fbMatch = firstLine.match(/^FUNCTION_BLOCK\s+(?:FINAL\s+|ABSTRACT\s+)?([A-Za-z_][A-Za-z0-9_]*)/i);
  if (fbMatch) {
    return { kind: 'FUNCTION_BLOCK', name: fbMatch[1] };
  }

  const prgMatch = firstLine.match(/^PROGRAM\s+([A-Za-z_][A-Za-z0-9_]*)/i);
  if (prgMatch) {
    return { kind: 'PROGRAM', name: prgMatch[1] };
  }

  const dutMatch = firstLine.match(/^TYPE\s+([A-Za-z_][A-Za-z0-9_]*)\s*:/i);
  if (dutMatch) {
    return { kind: 'DUT', name: dutMatch[1] };
  }

  const actionMatch = firstLine.match(/^ACTION\s+([A-Za-z_][A-Za-z0-9_]*)\s*:?\s*$/i);
  if (actionMatch) {
    return { kind: 'ACTION', name: actionMatch[1] };
  }

  const methodMatch = firstLine.match(/^METHOD\s+(?:PUBLIC\s+|PRIVATE\s+|PROTECTED\s+|INTERNAL\s+)?([A-Za-z_][A-Za-z0-9_]*)/i);
  if (methodMatch) {
    return { kind: 'METHOD', name: methodMatch[1] };
  }

  if (/^VAR_GLOBAL\b/i.test(firstLine)) {
    return { kind: 'GVL' };
  }

  return {};
}

export interface StProjectionInput {
  name: string;
  kind: StObjectKind;
  hasDeclaration: boolean;
  hasImplementation: boolean;
  declaration: string;
  implementation: string;
}

export function formatStProjection(input: StProjectionInput): string {
  const decl = canonicalizeStSection(input.declaration);
  const impl = canonicalizeStSection(input.implementation);

  if (!input.hasDeclaration && input.hasImplementation) {
    // ACTION or pure-implementation node: synthesize self-describing ACTION header
    const body = impl ? `\n\n${impl}\n` : '\n';
    return `ACTION ${input.name}\n\n${IMPLEMENTATION_MARKER}${body}`;
  }

  if (input.hasDeclaration && !input.hasImplementation) {
    // DUT or GVL
    return decl ? `${decl}\n` : '';
  }

  // Standard POU (PROGRAM, FUNCTION_BLOCK, FUNCTION, METHOD) with both sections
  if (!impl) {
    return `${decl}\n\n${IMPLEMENTATION_MARKER}\n`;
  }
  return `${decl}\n\n${IMPLEMENTATION_MARKER}\n\n${impl}\n`;
}

export interface ParsedStProjection {
  kind: StObjectKind;
  name?: string;
  returnType?: string;
  hasDeclaration: boolean;
  hasImplementation: boolean;
  declaration: string;
  implementation: string;
  /** 1-based line number in the .st file where line 1 of declaration begins */
  declarationStartLine: number;
  /** 1-based line number in the .st file where line 1 of implementation begins */
  implementationStartLine: number;
}

export function parseStProjection(
  stContent: string,
  hint?: {
    kind?: StObjectKind;
    name?: string;
    hasDeclaration?: boolean;
    hasImplementation?: boolean;
  }
): ParsedStProjection {
  const normalized = normalizeLineEndings(stContent);
  const lines = normalized.split('\n');

  const markerLineIdx = lines.findIndex((line) => line.trim() === IMPLEMENTATION_MARKER);
  const header = extractHeaderInfo(normalized);

  if (markerLineIdx !== -1) {
    const beforeLines = lines.slice(0, markerLineIdx);
    const afterLines = lines.slice(markerLineIdx + 1);

    // Find how many blank lines immediately follow the marker so we know exact line offset!
    let leadingBlankAfterMarker = 0;
    while (
      leadingBlankAfterMarker < afterLines.length &&
      afterLines[leadingBlankAfterMarker].trim() === ''
    ) {
      leadingBlankAfterMarker++;
    }
    const implementationStartLine =
      afterLines.length === 0 || leadingBlankAfterMarker === afterLines.length
        ? markerLineIdx + 2
        : markerLineIdx + 1 + leadingBlankAfterMarker + 1;

    const rawBefore = beforeLines.join('\n');
    const rawAfter = afterLines.slice(leadingBlankAfterMarker).join('\n');

    const isAction =
      header.kind === 'ACTION' ||
      hint?.kind === 'ACTION' ||
      (hint?.hasDeclaration === false && hint?.hasImplementation === true);

    if (isAction) {
      let cleanedImpl = canonicalizeStSection(rawAfter);
      // Drop optional trailing END_ACTION if handwritten by user/agent
      cleanedImpl = cleanedImpl.replace(/\nEND_ACTION\s*$/i, '').replace(/^END_ACTION\s*$/i, '');
      return {
        kind: 'ACTION',
        name: header.name || hint?.name,
        hasDeclaration: false,
        hasImplementation: true,
        declaration: '',
        implementation: canonicalizeStSection(cleanedImpl),
        declarationStartLine: 1,
        implementationStartLine,
      };
    }

    const kind =
      header.kind ||
      hint?.kind ||
      inferStObjectKind(rawBefore, true, true);

    return {
      kind,
      name: header.name || hint?.name,
      returnType: header.returnType,
      hasDeclaration: true,
      hasImplementation: true,
      declaration: canonicalizeStSection(rawBefore),
      implementation: canonicalizeStSection(rawAfter),
      declarationStartLine: 1,
      implementationStartLine,
    };
  }

  // No '// --- implementation ---' marker present:
  // Could be a DUT, GVL, ACTION without marker, or a newly authored full POU (PROGRAM ... END_VAR ... END_PROGRAM).
  const detectedKind =
    header.kind ||
    hint?.kind ||
    inferStObjectKind(
      normalized,
      hint?.hasDeclaration ?? true,
      hint?.hasImplementation ?? false
    );

  if (detectedKind === 'DUT' || detectedKind === 'GVL') {
    return {
      kind: detectedKind,
      name: header.name || hint?.name,
      hasDeclaration: true,
      hasImplementation: false,
      declaration: canonicalizeStSection(normalized),
      implementation: '',
      declarationStartLine: 1,
      implementationStartLine: 1,
    };
  }

  if (detectedKind === 'ACTION') {
    let bodyLines = [...lines];
    let implStart = 1;
    if (bodyLines.length > 0 && /^\s*ACTION\b/i.test(bodyLines[0])) {
      bodyLines.shift();
      implStart++;
      while (bodyLines.length > 0 && bodyLines[0].trim() === '') {
        bodyLines.shift();
        implStart++;
      }
    }
    if (bodyLines.length > 0 && /^\s*END_ACTION\s*$/i.test(bodyLines[bodyLines.length - 1])) {
      bodyLines.pop();
    }
    return {
      kind: 'ACTION',
      name: header.name || hint?.name,
      hasDeclaration: false,
      hasImplementation: true,
      declaration: '',
      implementation: canonicalizeStSection(bodyLines.join('\n')),
      declarationStartLine: 1,
      implementationStartLine: implStart,
    };
  }

  // Full POU fallback (e.g., handwritten by AI Agent with END_VAR + body + optional END_PROGRAM/END_FUNCTION_BLOCK/END_FUNCTION)
  const endKeywords: Partial<Record<StObjectKind, string>> = {
    PROGRAM: 'END_PROGRAM',
    FUNCTION_BLOCK: 'END_FUNCTION_BLOCK',
    FUNCTION: 'END_FUNCTION',
    METHOD: 'END_METHOD',
  };
  let lastEndVarIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().toUpperCase() === 'END_VAR') {
      lastEndVarIdx = i;
    }
  }
  if (lastEndVarIdx !== -1) {
    const declPart = lines.slice(0, lastEndVarIdx + 1).join('\n');
    const tailLines = lines.slice(lastEndVarIdx + 1);
    const expectedEnd = endKeywords[detectedKind];
    while (tailLines.length > 0 && tailLines[tailLines.length - 1].trim() === '') {
      tailLines.pop();
    }
    if (
      expectedEnd &&
      tailLines.length > 0 &&
      tailLines[tailLines.length - 1].trim().toUpperCase() === expectedEnd
    ) {
      tailLines.pop();
    }
    let skipBlank = 0;
    while (skipBlank < tailLines.length && tailLines[skipBlank].trim() === '') {
      skipBlank++;
    }
    const implStart = lastEndVarIdx + 2 + skipBlank;
    return {
      kind: detectedKind,
      name: header.name || hint?.name,
      returnType: header.returnType,
      hasDeclaration: true,
      hasImplementation: true,
      declaration: canonicalizeStSection(declPart),
      implementation: canonicalizeStSection(tailLines.slice(skipBlank).join('\n')),
      declarationStartLine: 1,
      implementationStartLine: implStart,
    };
  }

  return {
    kind: detectedKind,
    name: header.name || hint?.name,
    returnType: header.returnType,
    hasDeclaration: true,
    hasImplementation: hint?.hasImplementation ?? true,
    declaration: canonicalizeStSection(normalized),
    implementation: '',
    declarationStartLine: 1,
    implementationStartLine: lines.length + 1,
  };
}
