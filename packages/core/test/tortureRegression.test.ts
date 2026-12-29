import { ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AutoSyncScheduler,
  FileQueueTransport,
  ThreeWaySyncEngine,
  deployCodesysBridgeToWorkspace,
} from '../src';

describe('Torture Regression Suite: SP16+ Blob Mode, Rapid Burst Saves, Offline Reconnect & Unsaved-Crash Detection', () => {
  const tempDirs: string[] = [];
  const daemons: ChildProcess[] = [];

  afterEach(async () => {
    for (const p of daemons.splice(0)) {
      if (!p.killed) p.kill('SIGTERM');
    }
    await new Promise((r) => setTimeout(r, 80));
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('survives 15 rapid burst saves, offline reconnect auto-flush, and detects unsaved CODESYS crash rollback in SP16+ mode', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-torture-'));
    tempDirs.push(ws);

    const deployed = deployCodesysBridgeToWorkspace(ws);
    const projPath = path.join(ws, 'project', 'HighFreqSP16.project');

    const seedPy = [
      'import sys',
      `sys.path.insert(0, ${JSON.stringify(deployed.targetBridgeDir)})`,
      'from codesys_anywhere_bridge.mock_runtime import MockCodesysRuntime',
      'rt = MockCodesysRuntime(xml_format="sp16_blob")',
      `rt.seed_project_file(${JSON.stringify(projPath)}, [`,
      '  {"kind": "PROGRAM", "name": "PRG_FastLoop", "declaration": "PROGRAM PRG_FastLoop\\nVAR\\n    Iter : DINT := 0;\\nEND_VAR", "implementation": "Iter := 0;"}',
      '], xml_format="sp16_blob")',
    ].join('\n');
    execFileSync('python3', ['-c', seedPy]);

    const startDaemon = (): ChildProcess => {
      const p = spawn(
        'python3',
        [
          '-m',
          'codesys_anywhere_bridge.daemon_runner',
          '--workspace',
          ws,
          '--project',
          projPath,
          '--format',
          'sp16_blob',
          '--poll-ms',
          '20',
        ],
        { cwd: deployed.targetBridgeDir, stdio: 'pipe' }
      );
      daemons.push(p);
      return p;
    };

    let daemon = startDaemon();
    const transport = new FileQueueTransport(ws, {
      pollIntervalMs: 20,
      heartbeatMaxAgeMs: 400,
    });
    const deadline = Date.now() + 6000;
    while (!transport.isAgentOnline() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(transport.getHeartbeat()?.xmlFormat).toBe('sp16_blob');

    const engine = new ThreeWaySyncEngine(ws, { transport });
    engine.updateConfig({ autoSaveProject: true });
    await engine.initializeFromIde();

    const stFile = path.join(ws, 'src', 'Application', 'PRG_FastLoop.st');
    let completed = 0;
    const scheduler = new AutoSyncScheduler(engine, {
      onSyncCompleted: () => { completed++; },
      debounceMs: 35,
      reconnectPollMs: 120,
    });
    scheduler.startReconnectMonitor();

    // 1. 15 rapid burst edits on disk -> coalesced and persisted cleanly
    for (let i = 1; i <= 15; i++) {
      fs.writeFileSync(
        stFile,
        fs.readFileSync(stFile, 'utf8').replace(/Iter := \d+;/, `Iter := ${i};`),
        'utf8'
      );
      scheduler.notifyFileSavedOrChanged('Application/PRG_FastLoop.st');
    }
    const initialDeadline = Date.now() + 6000;
    while (!completed && Date.now() < initialDeadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(completed).toBe(1);
    expect(engine.getState().projectSaveState).toBe('saved');
    expect(engine.getState().syncState).toBe('synced');

    // 2. Stop daemon (simulate VM suspend/close after saved state), edit while offline
    daemon.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 500));
    expect(transport.isAgentOnline()).toBe(false);

    fs.writeFileSync(
      stFile,
      fs.readFileSync(stFile, 'utf8').replace('Iter := 15;', 'Iter := 999;'),
      'utf8'
    );
    const offlineRun = await scheduler.triggerNow();
    expect(offlineRun.status).toBe('queued_offline');
    expect(offlineRun.queued).toContain('Application/PRG_FastLoop.st');

    // 3. Respawn daemon -> AutoSyncScheduler reconnect monitor automatically flushes queued edit!
    daemon = startDaemon();
    const flushDeadline = Date.now() + 6000;
    while (engine.getState().syncState !== 'synced' && Date.now() < flushDeadline) {
      await new Promise((r) => setTimeout(r, 60));
    }
    expect(engine.getState().syncState).toBe('synced');

    const readCheck = await transport.sendRequest<{ objects: Array<{ implementation: string }> }>(
      'read_objects',
      {}
    );
    expect(readCheck.data?.objects[0].implementation).toContain('Iter := 999;');

    // 4. Unsaved CODESYS crash safety: disable autoSaveProject, sync Iter := 1000 to IDE memory only,
    // crash CODESYS (reverting IDE on disk to 999) while editing Disk to 2000 -> engine isolates conflict!
    scheduler.dispose();
    engine.updateConfig({ autoSaveProject: false });
    fs.writeFileSync(
      stFile,
      fs.readFileSync(stFile, 'utf8').replace('Iter := 999;', 'Iter := 1000;'),
      'utf8'
    );
    await engine.sync({ saveProject: false });

    daemon.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 500));
    fs.writeFileSync(
      stFile,
      fs.readFileSync(stFile, 'utf8').replace('Iter := 1000;', 'Iter := 2000;'),
      'utf8'
    );

    daemon = startDaemon();
    const wait2 = Date.now() + 6000;
    while (!transport.isAgentOnline() && Date.now() < wait2) {
      await new Promise((r) => setTimeout(r, 30));
    }

    const crashDivergence = await engine.sync();
    expect(crashDivergence.status).toBe('conflict');
    expect(crashDivergence.conflicts[0].reason).toBe('content_overlap');
  });
});
