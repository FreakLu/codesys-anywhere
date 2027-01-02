import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { environmentFindings, DiagnosticMapper, ObjectMapEntry, PathMapper, formatStProjection } from '../src';

describe('PathMapper & DiagnosticMapper', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('maps macOS shared-folder paths <-> Windows drive paths bidirectionally', () => {
    const mapper = new PathMapper(
      '/Users/dev/projects/DemoController',
      'Z:\\projects\\DemoController'
    );

    expect(
      mapper.toWindowsPath('/Users/dev/projects/DemoController/project/Demo.project')
    ).toBe('Z:\\projects\\DemoController\\project\\Demo.project');

    expect(mapper.toWindowsPath('project/Demo.library')).toBe(
      'Z:\\projects\\DemoController\\project\\Demo.library'
    );

    expect(
      mapper.toHostPath('z:\\projects\\DemoController\\project\\Demo.project')
    ).toBe('/Users/dev/projects/DemoController/project/Demo.project');

    // Parallels UNC & C:\Mac\Home shared-home aliases
    expect(
      mapper.toHostPath('\\\\Mac\\Home\\projects\\DemoController\\project\\Demo.project')
    ).toBe('/Users/dev/projects/DemoController/project/Demo.project');
    expect(
      mapper.toHostPath('C:\\Mac\\Home\\projects\\DemoController\\project\\Demo.project')
    ).toBe('/Users/dev/projects/DemoController/project/Demo.project');
  });

  it('maps declaration and implementation compiler errors to exact 1-based .st line numbers', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-diag-test-'));
    tempDirs.push(ws);

    const stText = formatStProjection({
      name: 'FB_Drive',
      kind: 'FUNCTION_BLOCK',
      hasDeclaration: true,
      hasImplementation: true,
      declaration: [
        'FUNCTION_BLOCK FB_Drive',
        'VAR_INPUT',
        '    TargetRpm : REAL;',
        '    BrokenType : UNKNOWN_TYPE;', // line 4 of declaration -> line 4 of file
        'END_VAR',
      ].join('\n'),
      implementation: [
        '// Line 1 of implementation -> line 9 of file (5 decl + blank + marker + blank + 1)',
        'IF TargetRpm > 0.0 THEN',
        '    MissingVar := TargetRpm;', // line 3 of implementation -> line 11 of file!
        'END_IF',
      ].join('\n'),
    });

    const stDir = path.join(ws, 'src', 'Application');
    fs.mkdirSync(stDir, { recursive: true });
    const stFile = path.join(stDir, 'FB_Drive.st');
    fs.writeFileSync(stFile, stText, 'utf8');

    const guid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const objectsByGuid: Record<string, ObjectMapEntry> = {
      [guid]: {
        guid,
        parentGuid: '00000000-0000-0000-0000-000000000000',
        typeGuid: '6f9dac99-8de1-4efc-8465-68ac443b7d08',
        name: 'FB_Drive',
        kind: 'FUNCTION_BLOCK',
        relPath: 'Application/FB_Drive.st',
        hasDeclaration: true,
        hasImplementation: true,
        format: 'sp15_lines',
      },
    };

    const diagMapper = new DiagnosticMapper(ws, 'src');
    const mapped = diagMapper.mapMessages(
      [
        {
          severity: 'Error',
          text: "C0032: Unknown type 'UNKNOWN_TYPE' [FB_Drive, Line 4 (Decl)]",
        },
        {
          severity: 'Error',
          text: "C0046: Identifier 'MissingVar' not defined [Device.Application.FB_Drive, Line 3 (Impl)]",
        },
      ],
      objectsByGuid
    );

    expect(mapped).toHaveLength(2);
    expect(mapped[0].severity).toBe('error');
    expect(mapped[0].code).toBe('C0032');
    expect(mapped[0].line).toBe(4);
    expect(mapped[0].absPath).toBe(stFile);

    expect(mapped[1].code).toBe('C0046');
    expect(mapped[1].line).toBe(11);
    expect(mapped[1].relPath).toBe('src/Application/FB_Drive.st');
  });
});

describe('Imported project dependencies', () => {
  it('groups device and library evidence without treating downstream compiler errors as dependencies', () => {
    const result = environmentFindings([
      {category:'Devices', messages:[{message:"缺少'Device'的设备描述"}]},
      {category:'库管理器', messages:[{message:"不能打开库'#3SLicense'."}, {message:"不能打开库'#IoStandard'."}]},
      {category:'Build', messages:[{message:'C0046 Unknown identifier'}]},
    ]);
    expect(result.map(f => f.code)).toEqual(['DEVICE_DESCRIPTION_MISSING','LIBRARY_RESOLUTION_FAILED']);
    expect(result[1].evidence).toContain('IoStandard');
    expect(environmentFindings([{category:'Build',messages:[{message:'C0046 Unknown identifier'}]}])).toEqual([]);
  });

  it('prefers a live repository result over a historical warning', () => {
    const messages = [{category:'Devices', messages:[{message:'Missing device description for Device'}]}];
    const device = {path:'Device', version:'3.5.15.0', descriptionInstalled:true};
    const snapshot: import('../src/types').Inspection = {source:'IDE',capturedAt:'now',projectPath:'copy',
      sections:{devices:{items:[device],status:'ok',issues:[],manual:'',writable:false}}};
    expect(environmentFindings(messages)).toHaveLength(1);
    expect(environmentFindings(messages,snapshot)).toHaveLength(0);
    device.descriptionInstalled=false;
    expect(environmentFindings([],snapshot)[0].evidence).toContain('3.5.15.0');
  });
});
