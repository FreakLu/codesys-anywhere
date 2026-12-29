import { AutoSyncScheduler } from '../src';
import { ChildProcess, execFileSync, spawn } from 'node:child_process';
import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FileQueueTransport,
  ThreeWaySyncEngine,
  deployCodesysBridgeToWorkspace,
  writeJsonAtomic,
} from '../src';

describe('Cross-Process E2E: TypeScript Core <-> Shared-Folder FileQueueTransport <-> Python CODESYS Bridge', () => {
  const tempDirs: string[] = [];
  const daemons: ChildProcess[] = [];

  async function waitForHeartbeat(transport: FileQueueTransport, timeoutMs = 8000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (transport.isAgentOnline()) {
        return;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error('Timed out waiting for Python CODESYS Bridge heartbeat');
  }

  afterEach(async () => {
    for (const proc of daemons.splice(0)) {
      if (!proc.killed) {
        proc.kill('SIGTERM');
      }
    }
    await new Promise((r) => setTimeout(r, 80));
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('executes empty-window boot -> open_project -> auto-sync -> compile diagnostics & fix -> object CRUD -> library switch -> PLC-online guard', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-cross-e2e-'));
    tempDirs.push(ws);

    // 1. Deploy bundled Python bridge scripts into workspace
    const deployed = deployCodesysBridgeToWorkspace(ws);
    expect(fs.existsSync(deployed.daemonScriptPath)).toBe(true);
    expect(fs.existsSync(deployed.windowsLauncherPath)).toBe(true);

    // 2. Seed clean-room synthetic .project and .library files using Python MockCodesysRuntime
    const seedScript = [
      'import os, sys',
      `sys.path.insert(0, ${JSON.stringify(deployed.targetBridgeDir)})`,
      'from codesys_anywhere_bridge.mock_runtime import MockCodesysRuntime',
      'rt = MockCodesysRuntime(xml_format="sp15_lines")',
      `rt.seed_project_file(${JSON.stringify(path.join(ws, 'project', 'DriveCtrl.project'))}, [`,
      '  {"kind": "PROGRAM", "name": "PRG_Supervisor", "declaration": "PROGRAM PRG_Supervisor\\nVAR\\n    Step : INT := 0;\\nEND_VAR", "implementation": "Step := Step + 1;"},',
      '  {"kind": "GVL", "name": "GVL_Config", "declaration": "{attribute \'qualified_only\'}\\nVAR_GLOBAL\\n    MaxSpeedRpm : REAL := 1500.0;\\nEND_VAR"}',
      '])',
      `rt.seed_project_file(${JSON.stringify(path.join(ws, 'project', 'DriveMath.library'))}, [`,
      '  {"kind": "FUNCTION", "name": "FC_Clamp", "return_type": "REAL", "declaration": "FUNCTION FC_Clamp : REAL\\nVAR_INPUT\\n    Val : REAL;\\nEND_VAR", "implementation": "FC_Clamp := Val;"}',
      '])',
    ].join('\n');
    execFileSync('python3', ['-c', seedScript], { cwd: ws });

    // 3. Start Python daemon in EMPTY-WINDOW mode (no project open yet!)
    const proc = spawn(
      'python3',
      ['-m', 'codesys_anywhere_bridge.daemon_runner', '--workspace', ws, '--poll-ms', '25'],
      {
        cwd: deployed.targetBridgeDir,
        stdio: 'pipe',
      }
    );
    daemons.push(proc);

    const transport = new FileQueueTransport(ws, { pollIntervalMs: 25 });
    await waitForHeartbeat(transport);
    expect(transport.getHeartbeat()?.projectOpen).toBe(false);

    const engine = new ThreeWaySyncEngine(ws, { transport });

    // 4. Directly open DriveCtrl.project from Mac side without human clicking CODESYS menus!
    const opened = await engine.openAndInitializeProject('project/DriveCtrl.project');
    expect(opened.openResult.projectKind).toBe('project');
    expect(opened.openResult.objectCount).toBe(2);

    const prgPath = path.join(ws, 'src', 'Application', 'PRG_Supervisor.st');
    expect(fs.existsSync(prgPath)).toBe(true);

    const inspection = await engine.inspectProject('project');
    expect(inspection.projectPath).toContain('DriveCtrl.project');
    expect(inspection.sections.project.writable).toBe(false);
    expect((await engine.checkIntegrity()).matches).toBe(true);
    expect(engine.capabilities().stWriteEligible).toBe(true);

    // 5. Edit PRG_Supervisor.st with a simulated compiler error, sync, run CODESYS build, verify exact .st line number!
    const brokenSt = fs
      .readFileSync(prgPath, 'utf8')
      .replace('Step := Step + 1;', 'Step := Step + 1;\n@ERROR_C0046(UndeclaredSensor);');
    fs.writeFileSync(prgPath, brokenSt, 'utf8');
    expect((await engine.checkIntegrity()).localChanges).toContain('Application/PRG_Supervisor.st');

    const before = fs.readFileSync(path.join(ws, 'project/DriveCtrl.project'));
    await expect(engine.openAndInitializeProject('project/DriveMath.library')).rejects.toThrow(/Unsynced/);
    const syncWithErr = await engine.sync({ buildAfterSync: true, saveProject: true });
    expect(fs.readFileSync(path.join(ws, 'project/DriveCtrl.project'))).toEqual(before);
    expect(engine.getState().projectSaveState).toBe('unsaved_in_memory');
    expect(syncWithErr.status).toBe('synced'); // Decoupled sync vs build: WIP code still syncs safely!
    expect(syncWithErr.buildResult?.errors).toBe(1);
    const diag = syncWithErr.buildResult!.diagnostics[0];
    expect(diag.code).toBe('C0046');
    expect(diag.absPath).toBe(prgPath);
    // Verify exact line in PRG_Supervisor.st matches '@ERROR_C0046(UndeclaredSensor);'!
    const fileLines = fs.readFileSync(prgPath, 'utf8').split('\n');
    expect(fileLines[diag.line - 1]).toContain('@ERROR_C0046(UndeclaredSensor)');

    // 6. Fix the compiler error, create a new FUNCTION_BLOCK + ACTION, sync & rebuild -> 0 errors!
    fs.writeFileSync(
      prgPath,
      brokenSt.replace('@ERROR_C0046(UndeclaredSensor);', 'Step := Step + 2;'),
      'utf8'
    );
    await engine.createStObject({
      name: 'FB_WheelModule',
      kind: 'FUNCTION_BLOCK',
      containerPath: 'Application',
      declaration: 'FUNCTION_BLOCK FB_WheelModule\nVAR_INPUT\n    CmdRpm : REAL;\nEND_VAR\nVAR_OUTPUT\n    ActRpm : REAL;\nEND_VAR',
      implementation: 'ActRpm := CmdRpm;\nACT_Monitor();',
      syncImmediately: false,
    });
    await engine.createStObject({
      name: 'ACT_Monitor',
      kind: 'ACTION',
      parentName: 'FB_WheelModule',
      containerPath: 'Application',
      implementation: 'IF ActRpm > 1500.0 THEN\n    ActRpm := 1500.0;\nEND_IF',
      syncImmediately: false,
    });

    const fixedSync = await engine.sync({ saveProject: true, buildAfterSync: true });
    expect(fixedSync.status).toBe('synced');
    expect(fixedSync.createdInIde).toHaveLength(2);
    expect(fixedSync.buildResult?.errors).toBe(0);
    expect(engine.getState().projectSaveState).toBe('saved');

    // 7. Toggle simulated PLC Online state -> verify physical safety firewall queues edits without mutating IDE!
    const ctlPath = path.join(ws, '.codesys-anywhere', 'transport', 'mock-control.json');
    writeJsonAtomic(ctlPath, { plcOnline: true });
    await new Promise((r) => setTimeout(r, 90));

    fs.writeFileSync(
      prgPath,
      fs.readFileSync(prgPath, 'utf8').replace('Step := Step + 2;', 'Step := Step + 3;'),
      'utf8'
    );
    const lockedSync = await engine.sync();
    expect(lockedSync.status).toBe('queued_plc_online');
    expect(lockedSync.queued).toContain('Application/PRG_Supervisor.st');

    // Return PLC offline -> queued edit flushes cleanly!
    writeJsonAtomic(ctlPath, { plcOnline: false });
    await new Promise((r) => setTimeout(r, 90));
    const reconnect = await engine.openAndInitializeProject('project/DriveCtrl.project');
    const unlockedSync = reconnect.syncSummary;
    expect(fs.readFileSync(prgPath, 'utf8')).toContain('Step := Step + 3;');
    expect(engine.getState().projectSaveState).toBe('unsaved_in_memory');
    const scheduler = new AutoSyncScheduler(engine);
    scheduler.scheduleDebounced(1000);
    const saveOnly = await scheduler.verifyAndSave();
    scheduler.dispose();
    expect(saveOnly.buildResult?.errors).toBe(0);
    expect(saveOnly.pushed).toHaveLength(0);
    expect(engine.getState().projectSaveState).toBe('saved');
    expect(unlockedSync.status).toBe('synced');
    expect(unlockedSync.pushed).toContain('Application/PRG_Supervisor.st');

    // 8. Switch active target directly to DriveMath.library, verify stale .st cleanup + zero-diff sync + check_all_pool_objects!
    const previous = fs.readFileSync(prgPath, 'utf8');
    const previousIds = Object.keys(engine.getObjectMap().objectsByGuid).sort();
    const switchedLib = await engine.openAndInitializeProject('project/DriveMath.library');
    expect(engine.getState()).toMatchObject({ buildState: 'never_built', diagnostics: [], buildWarnings: 0, buildErrors: 0 });
    expect(engine.getState().lastBuildAt).toBeUndefined();
    expect(switchedLib.openResult.projectKind).toBe('library');
    expect(fs.existsSync(prgPath)).toBe(false);
    const libZeroSync = await engine.sync();
    expect(libZeroSync.status).toBe('synced');
    expect(libZeroSync.createdInIde).toEqual([]);
    const libBuild = await engine.build();
    expect(libBuild.mode).toBe('check_all_pool_objects');
    expect(libBuild.errors).toBe(0);
    await engine.openAndInitializeProject('project/DriveCtrl.project');
    expect(fs.readFileSync(prgPath, 'utf8')).toBe(previous);
    expect(Object.keys(engine.getObjectMap().objectsByGuid).sort()).toEqual(previousIds);
    expect((await engine.checkIntegrity()).matches).toBe(true);
    const hb = transport.getHeartbeat()!;
    const spy = vi.spyOn(transport, 'getHeartbeat').mockReturnValue({...hb, writeCompatible:false});
    try {
      await expect(engine.deleteStObject('Application/PRG_Supervisor.st')).rejects.toThrow(/Read-only/);
      await expect(engine.sync()).rejects.toThrow(/Read-only/);
      expect(fs.readFileSync(prgPath,'utf8')).toBe(previous);
    } finally { spy.mockRestore(); }
  });
});
