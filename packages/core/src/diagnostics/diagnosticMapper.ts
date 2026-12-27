import fs from 'node:fs';
import path from 'node:path';
import {
  MappedDiagnostic,
  ObjectMapEntry,
  RawCodesysMessage,
} from '../types';
import { normalizeGuid, parseStProjection } from '../codec/stFileCodec';

function mapSeverity(raw: string): 'error' | 'warning' | 'info' {
  const lowered = (raw || '').toLowerCase();
  if (lowered.includes('error') || lowered.includes('fatal')) {
    return 'error';
  }
  if (lowered.includes('warn')) {
    return 'warning';
  }
  return 'info';
}

interface ParsedMessageHints {
  code?: string;
  objectName?: string;
  section?: 'declaration' | 'implementation';
  line?: number;
  column?: number;
  cleanMessage: string;
}

function parseCodesysDiagnosticText(rawText: string): ParsedMessageHints {
  const text = (rawText || '').trim();
  let code: string | undefined;
  const codeMatch = text.match(/\b(C\d{4})\b/i);
  if (codeMatch) {
    code = codeMatch[1].toUpperCase();
  }

  let section: 'declaration' | 'implementation' | undefined;
  if (/\((?:impl|implementation)\)/i.test(text) || /\bimplementation\b/i.test(text)) {
    section = 'implementation';
  } else if (/\((?:decl|declaration)\)/i.test(text) || /\bdeclaration\b/i.test(text)) {
    section = 'declaration';
  }

  // Format A: "... [PRG_Main, Line 12 (Impl)]" or "[Device.Application.PRG_Main: 12]"
  const bracketMatch = text.match(
    /\[([A-Za-z0-9_.\u4e00-\u9fa5]+)\s*,\s*(?:Line|行)\s*(\d+)(?:\s*,\s*(?:Col(?:umn)?|列)\s*(\d+))?(?:\s*\((Impl|Implementation|Decl|Declaration)\))?\]/i
  );
  if (bracketMatch) {
    const secStr = (bracketMatch[4] || '').toLowerCase();
    if (secStr.startsWith('impl')) {
      section = 'implementation';
    } else if (secStr.startsWith('decl')) {
      section = 'declaration';
    }
    return {
      code,
      objectName: bracketMatch[1],
      section,
      line: Number(bracketMatch[2]),
      column: bracketMatch[3] ? Number(bracketMatch[3]) : 1,
      cleanMessage: text.replace(bracketMatch[0], '').trim(),
    };
  }

  // Format B: "PRG_Main (14, 5): error C0046: Identifier 'x' not defined" or "PRG_Main(14): ..."
  const prefixParenMatch = text.match(
    /^([A-Za-z_][A-Za-z0-9_.]*)\s*\(\s*(\d+)(?:\s*,\s*(\d+))?\s*\)\s*:\s*(.+)$/
  );
  if (prefixParenMatch) {
    return {
      code,
      objectName: prefixParenMatch[1],
      section,
      line: Number(prefixParenMatch[2]),
      column: prefixParenMatch[3] ? Number(prefixParenMatch[3]) : 1,
      cleanMessage: prefixParenMatch[4].trim(),
    };
  }

  // Format C: "Device.Application.PRG_Main, line 6, column 3 (Declaration): C0138: ..."
  const inlineMatch = text.match(
    /^([A-Za-z_][A-Za-z0-9_.]*)\s*[,:]\s*(?:line|行)\s*(\d+)(?:\s*,\s*(?:column|col|列)\s*(\d+))?(?:\s*\((Impl|Implementation|Decl|Declaration)\))?\s*:\s*(.+)$/i
  );
  if (inlineMatch) {
    const secStr = (inlineMatch[4] || '').toLowerCase();
    if (secStr.startsWith('impl')) {
      section = 'implementation';
    } else if (secStr.startsWith('decl')) {
      section = 'declaration';
    }
    return {
      code,
      objectName: inlineMatch[1],
      section,
      line: Number(inlineMatch[2]),
      column: inlineMatch[3] ? Number(inlineMatch[3]) : 1,
      cleanMessage: inlineMatch[5].trim(),
    };
  }

  // Format D: Localized position_text / inline Chinese '2行,1列 (Impl): ...'
  const cnPosMatch = text.match(
    /^(?:([A-Za-z_][A-Za-z0-9_.]*)\s*[,:]\s*)?(\d+)\s*行\s*[,，]\s*(\d+)\s*列(?:\s*\((Impl|Implementation|Decl|Declaration)\))?(?:\s*:\s*(.+))?$/i
  );
  if (cnPosMatch) {
    const secStr = (cnPosMatch[4] || '').toLowerCase();
    if (secStr.startsWith('impl')) {
      section = 'implementation';
    } else if (secStr.startsWith('decl')) {
      section = 'declaration';
    }
    return {
      code,
      objectName: cnPosMatch[1] || undefined,
      section,
      line: Number(cnPosMatch[2]),
      column: Number(cnPosMatch[3]),
      cleanMessage: (cnPosMatch[5] || text).trim(),
    };
  }

  return {
    code,
    section,
    cleanMessage: text,
  };
}

export class DiagnosticMapper {
  constructor(
    private readonly workspaceRoot: string,
    private readonly sourceDir: string
  ) {}

  public mapMessages(
    rawMessages: RawCodesysMessage[],
    objectsByGuid: Record<string, ObjectMapEntry>
  ): MappedDiagnostic[] {
    const entries = Object.values(objectsByGuid);

    return rawMessages.map((raw): MappedDiagnostic => {
      const parsed = parseCodesysDiagnosticText(raw.text);
      const severity = mapSeverity(raw.severity);
      const code = raw.code || parsed.code;
      const section = raw.section || parsed.section || 'implementation';
      const sectionLine = Math.max(1, raw.line ?? parsed.line ?? 1);
      const column = Math.max(1, raw.column ?? parsed.column ?? 1);

      let matchedEntry: ObjectMapEntry | undefined;
      if (raw.objectGuid) {
        matchedEntry = objectsByGuid[normalizeGuid(raw.objectGuid)];
      }

      const candidateName = raw.objectName || parsed.objectName;
      if (!matchedEntry && candidateName) {
        const lowerFull = candidateName.toLowerCase();
        const parts = candidateName.split('.');
        const tailOne = parts[parts.length - 1].toLowerCase();
        const tailTwo =
          parts.length >= 2
            ? `${parts[parts.length - 2]}.${parts[parts.length - 1]}`.toLowerCase()
            : '';

        matchedEntry =
          entries.find(
            (e) =>
              e.parentName &&
              `${e.parentName}.${e.name}`.toLowerCase() === tailTwo
          ) ||
          entries.find((e) => e.name.toLowerCase() === lowerFull) ||
          entries.find((e) => e.name.toLowerCase() === tailOne);
      }

      if (!matchedEntry) {
        return {
          severity,
          code,
          message: parsed.cleanMessage || raw.text,
          rawText: raw.text,
          objectName: candidateName,
          line: sectionLine,
          column,
        };
      }

      const absPath = path.join(
        this.workspaceRoot,
        this.sourceDir,
        matchedEntry.relPath
      );

      let mappedLine = sectionLine;
      if (fs.existsSync(absPath)) {
        try {
          const stContent = fs.readFileSync(absPath, 'utf8');
          const projection = parseStProjection(stContent, {
            kind: matchedEntry.kind,
            name: matchedEntry.name,
            hasDeclaration: matchedEntry.hasDeclaration,
            hasImplementation: matchedEntry.hasImplementation,
          });
          if (section === 'implementation' && matchedEntry.hasImplementation) {
            mappedLine = projection.implementationStartLine + sectionLine - 1;
          } else {
            mappedLine = projection.declarationStartLine + sectionLine - 1;
          }
        } catch {
          mappedLine = sectionLine;
        }
      }

      return {
        severity,
        code,
        message: parsed.cleanMessage || raw.text,
        rawText: raw.text,
        relPath: path.posix.join(
          this.sourceDir.replace(/\\/g, '/'),
          matchedEntry.relPath
        ),
        absPath,
        objectGuid: matchedEntry.guid,
        objectName: matchedEntry.name,
        line: Math.max(1, mappedLine),
        column,
      };
    });
  }
}
