import { describe, expect, it } from 'vitest';
import {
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
