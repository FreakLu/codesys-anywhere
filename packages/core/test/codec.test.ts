import { describe, expect, it } from 'vitest';
import {
  decodeNativeXml, previewStComments, readStProjectionBytes,
  IMPLEMENTATION_MARKER,
  buildNativeXmlSnapshot,
  formatStProjection,
  parseNativeXmlSnapshot,
  parseStProjection,
  updateNativeXmlSnapshot,
} from '../src';

describe('CODESYS Dual-Format XML & ST Codec (SP15 TextLines + SP16+ TextBlobForSerialisation)', () => {
  const sampleItems = [
    {
      guid: '10000000-0000-4000-8000-000000000001',
      parentGuid: '00000000-0000-0000-0000-000000000000',
      name: 'Application',
      kind: 'FOLDER' as const,
      hasDeclaration: false,
      hasImplementation: false,
    },
    {
      guid: '20000000-0000-4000-8000-000000000002',
      parentGuid: '10000000-0000-4000-8000-000000000001',
      name: 'PRG_Supervisor',
      kind: 'PROGRAM' as const,
      declaration: 'PROGRAM PRG_Supervisor\nVAR\n    CycleCount : DINT := 0;\nEND_VAR',
      implementation: 'CycleCount := CycleCount + 1;\nACT_SafetyCheck();',
    },
    {
      guid: '20000000-0000-4000-8000-000000000003',
      parentGuid: '20000000-0000-4000-8000-000000000002',
      name: 'ACT_SafetyCheck',
      kind: 'ACTION' as const,
      hasDeclaration: false,
      hasImplementation: true,
      implementation: 'IF CycleCount > 100000 THEN\n    CycleCount := 0;\nEND_IF',
    },
    {
      guid: '30000000-0000-4000-8000-000000000004',
      parentGuid: '10000000-0000-4000-8000-000000000001',
      name: 'DUT_AxisStatus',
      kind: 'DUT' as const,
      declaration: 'TYPE DUT_AxisStatus :\nSTRUCT\n    Enabled : BOOL;\n    VelocityRpm : REAL;\nEND_STRUCT\nEND_TYPE',
      hasDeclaration: true,
      hasImplementation: false,
    },
    {
      guid: '40000000-0000-4000-8000-000000000005',
      parentGuid: '10000000-0000-4000-8000-000000000001',
      name: 'GVL_System',
      kind: 'GVL' as const,
      declaration: "{attribute 'qualified_only'}\nVAR_GLOBAL\n    SystemReady : BOOL := FALSE;\nEND_VAR",
      hasDeclaration: true,
      hasImplementation: false,
    },
    {
      guid: '50000000-0000-4000-8000-000000000006',
      parentGuid: '10000000-0000-4000-8000-000000000001',
      name: 'FC_ClampSpeed',
      kind: 'FUNCTION' as const,
      declaration: 'FUNCTION FC_ClampSpeed : REAL\nVAR_INPUT\n    Value : REAL;\n    Limit : REAL;\nEND_VAR',
      implementation: 'IF Value > Limit THEN\n    FC_ClampSpeed := Limit;\nELSE\n    FC_ClampSpeed := Value;\nEND_IF',
    },
  ];

  it('previews only reversible Chinese comment text, preserving strings, pragmas and offsets', () => {
    const bad = Buffer.from('使能后延迟 500 ms 输出，故障期间阻断。').toString('latin1');
    const source = [
      "x := '$'// " + bad + "'; // " + bad,
      '{attribute "(* ' + bad + ' *)"}',
      '(* nested (* 注释 *)' + '\r\n' + bad + ' *) y := "' + bad + '";',
      '// 已经正常，café',
      '// \ufffd' + bad,
      '// ä¸­æ–‡',
    ].join('\r\n');
    const edits = previewStComments(source);
    expect(edits.map(e => e.text)).toEqual([
      ' 使能后延迟 500 ms 输出，故障期间阻断。', '使能后延迟 500 ms 输出，故障期间阻断。 ', ' 中文',
    ]);
    expect(edits[0].start).toBe(source.indexOf('; //') + 4);
    expect(source.slice(edits[1].start, edits[1].end)).toBe(bad + ' ');
    expect(previewStComments('// 中文 café')).toEqual([]);
  });

  it('decodes declared Chinese XML and UTF-16, refuses ambiguous bytes on write paths', () => {
    for (const [label, hex] of [['GBK','d6d0cec4'], ['gb18030','d6d0cec4'], ['Big5','a4a4a4e5']]) {
      const bytes = Buffer.concat([Buffer.from('<?xml version="1.0" encoding="' + label + '"?><a>'),
        Buffer.from(hex, 'hex'), Buffer.from('</a>')]);
      expect(decodeNativeXml(bytes)).toContain('<a>中文</a>');
    }
    const xml = '<a>中文</a>';
    expect(decodeNativeXml(Buffer.from('\ufeff' + xml, 'utf16le').swap16())).toBe(xml);
    expect(decodeNativeXml(Buffer.from(xml, 'utf16le'))).toBe(xml);
    expect(decodeNativeXml(Buffer.from('\ufeff' + xml))).toBe(xml);
    expect(() => decodeNativeXml(Buffer.from([0xff]))).toThrow();
    expect(() => readStProjectionBytes(Buffer.from('d6d0cec4','hex'), 'Main.st')).toThrow('Main.st');
    expect(readStProjectionBytes(Buffer.from('// 中文'), 'Main.st')).toBe('// 中文');
  });

  it.each(['sp15_lines', 'sp16_blob'] as const)('keeps U+0085 inside a single %s comment', format => {
    const implementation = '// ' + Buffer.from('光').toString('latin1') + '\nX := 1;';
    expect(implementation).toContain('\u0085');
    const xml = buildNativeXmlSnapshot([{...sampleItems[1], implementation}], format);
    const updated = updateNativeXmlSnapshot(xml, new Map());
    for (const snapshot of [xml, updated]) {
      const code = parseNativeXmlSnapshot(snapshot).objects[0].implementation!;
      expect(code).toBe(implementation);
      expect(previewStComments(code)[0].text).toBe(' 光');
    }
  });

  it.each(['sp15_lines', 'sp16_blob'] as const)(
    'round-trips %s XML <-> .st files losslessly across POUs, Actions, DUTs, and GVLs',
    (format) => {
      const xml = buildNativeXmlSnapshot(sampleItems, format);
      if (format === 'sp15_lines') {
        expect(xml).toContain('Name="TextLines"');
        expect(xml).not.toContain('TextBlobForSerialisation');
      } else {
        expect(xml).toContain('Name="TextBlobForSerialisation"');
      }

      const parsed = parseNativeXmlSnapshot(xml);
      expect(parsed.format).toBe(format);
      expect(parsed.objects).toHaveLength(5);

      const prg = parsed.objects.find((o) => o.name === 'PRG_Supervisor')!;
      expect(prg.kind).toBe('PROGRAM');
      expect(prg.relPath).toBe('Application/PRG_Supervisor.st');

      const action = parsed.objects.find((o) => o.name === 'ACT_SafetyCheck')!;
      expect(action.kind).toBe('ACTION');
      expect(action.parentName).toBe('PRG_Supervisor');
      expect(action.relPath).toBe('Application/PRG_Supervisor.ACT_SafetyCheck.st');

      const stAction = formatStProjection(action);
      expect(stAction).toContain('ACTION ACT_SafetyCheck');
      expect(stAction).toContain(IMPLEMENTATION_MARKER);
      const reparsedAction = parseStProjection(stAction);
      expect(reparsedAction.kind).toBe('ACTION');
      expect(reparsedAction.declaration).toBe('');
      expect(reparsedAction.implementation).toBe(action.implementation);

      // Update XML snapshot text and verify preservation of format
      const updatedXml = updateNativeXmlSnapshot(
        xml,
        new Map([
          [
            prg.guid,
            {
              declaration: prg.declaration,
              implementation: 'CycleCount := CycleCount + 2;',
            },
          ],
        ])
      );
      const reparsedSnapshot = parseNativeXmlSnapshot(updatedXml);
      expect(reparsedSnapshot.format).toBe(format);
      expect(
        reparsedSnapshot.objects.find((o) => o.guid === prg.guid)?.implementation
      ).toBe('CycleCount := CycleCount + 2;');
    }
  );

  it('parses handwritten AI-agent POU files even without explicit implementation marker', () => {
    const handwritten = [
      'FUNCTION FC_Add : DINT',
      'VAR_INPUT',
      '    A : DINT;',
      '    B : DINT;',
      'END_VAR',
      '',
      'FC_Add := A + B;',
      'END_FUNCTION',
    ].join('\n');

    const parsed = parseStProjection(handwritten);
    expect(parsed.kind).toBe('FUNCTION');
    expect(parsed.name).toBe('FC_Add');
    expect(parsed.returnType).toBe('DINT');
    expect(parsed.declaration).toContain('END_VAR');
    expect(parsed.implementation).toBe('FC_Add := A + B;');
    expect(parsed.implementationStartLine).toBe(7);
  });
});
