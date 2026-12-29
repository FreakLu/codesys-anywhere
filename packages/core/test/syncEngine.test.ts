import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AgentAction,
  AgentHeartbeat,
  AgentLiveObjectDto,
  AgentResponse,
  AgentTransport,
  ApplyChangesParams,
  ApplyChangesResponseData,
  AutoSyncScheduler,
  BuildResponseData,
  DEFAULT_TYPE_GUID_BY_KIND,
  ReadObjectsResponseData,
  ThreeWaySyncEngine,
} from '../src';

class InMemoryMockAgentTransport implements AgentTransport {
  public readonly transportRoot = '/tmp/mock-transport';
  public online = true;
  public plcOnline = false;
  public projectOpen = true;
  public projectDirty = false;
  public projectSaveStamp = '1';
  public openProjectPath = 'Z:\\Demo\\Demo.project';
  public objects = new Map<string, AgentLiveObjectDto>();
  public buildMessages: BuildResponseData['messages'] = [];

  public addObject(obj: Omit<AgentLiveObjectDto, 'guid' | 'typeGuid'> & { guid?: string }): string {
    const guid = obj.guid || crypto.randomUUID().toLowerCase();
    this.objects.set(guid, {
      ...obj,
      guid,
      typeGuid: DEFAULT_TYPE_GUID_BY_KIND[obj.kind],
    });
    return guid;
  }

  public getHeartbeat(): AgentHeartbeat | null {
    if (!this.online) {
      return null;
    }
    return {
      pid: 1234,
      timestamp: Date.now() / 1000,
      isoTime: new Date().toISOString(),
      agentVersion: '0.1.0',
      codesysVersion: '3.5.15.40', writeCompatible: true,
      xmlFormat: 'sp15_lines',
      projectOpen: this.projectOpen,
      openProjectPath: this.openProjectPath,
      projectKind: 'project',
      projectDirty: this.projectDirty,
      projectSaveStamp: this.projectSaveStamp,
      plcOnline: this.plcOnline,
      safetyFirewall: 'offline_only_no_plc_execution',
    };
  }

  public isAgentOnline(): boolean {
    return this.online;
  }

  public async sendRequest<TData = unknown, TParams = Record<string, unknown>>(
    action: AgentAction,
    params?: TParams
  ): Promise<AgentResponse<TData>> {
    if (!this.online) {
      return { id: 'offline', ok: false, code: 'AGENT_TIMEOUT', error: 'Offline', timestamp: Date.now() };
    }

    if (action === 'read_objects') {
      const data: ReadObjectsResponseData = {
        projectOpen: this.projectOpen,
        openProjectPath: this.openProjectPath,
        projectKind: 'project',
        projectDirty: this.projectDirty,
        projectSaveStamp: this.projectSaveStamp,
        plcOnline: this.plcOnline,
        xmlFormat: 'sp15_lines',
        objects: Array.from(this.objects.values()).map((o) => ({ ...o })),
      };
      return { id: '1', ok: true, data: data as unknown as TData, timestamp: Date.now() };
    }

    if (action === 'apply_changes') {
      if (this.plcOnline) {
        return { id: '2', ok: false, code: 'PLC_ONLINE', error: 'PLC is online', timestamp: Date.now() };
      }
      const p = params as unknown as ApplyChangesParams;
      const updatedGuids: string[] = [];
      for (const u of p.updates) {
        const obj = this.objects.get(u.guid);
        if (obj) {
          if (u.after.declaration !== undefined) obj.declaration = u.after.declaration;
          if (u.after.implementation !== undefined) obj.implementation = u.after.implementation;
          updatedGuids.push(u.guid);
        }
      }
      const createdObjects: ApplyChangesResponseData['createdObjects'] = [];
      for (const c of p.creates) {
        const guid = crypto.randomUUID().toLowerCase();
        const hasDeclaration = c.kind !== 'ACTION';
        const hasImplementation = ['PROGRAM', 'FUNCTION_BLOCK', 'FUNCTION', 'ACTION', 'METHOD'].includes(c.kind);
        const dto: AgentLiveObjectDto = {
          guid,
          parentGuid: '00000000-0000-0000-0000-000000000000',
          typeGuid: DEFAULT_TYPE_GUID_BY_KIND[c.kind],
          name: c.name,
          kind: c.kind,
          parentName: c.parentName,
          containerPath: c.containerPath,
          hasDeclaration,
          hasImplementation,
          declaration: c.declaration,
          implementation: c.implementation,
        };
        this.objects.set(guid, dto);
        createdObjects.push({
          relPath: c.relPath,
          ...dto,
        });
      }
      const deletedGuids: string[] = [];
      for (const d of p.deletes) {
        if (this.objects.delete(d.guid)) {
          deletedGuids.push(d.guid);
        }
      }
      this.projectDirty = !p.saveProject;
      const res: ApplyChangesResponseData = {
        txId: p.txId,
        updatedGuids,
        createdObjects,
        deletedGuids,
        readBackVerified: true,
        saved: Boolean(p.saveProject),
        projectDirty: this.projectDirty,
      };
      return { id: '3', ok: true, data: res as unknown as TData, timestamp: Date.now() };
    }

    if (action === 'save_project') {
      this.projectDirty = false;
      this.projectSaveStamp = String(Number(this.projectSaveStamp) + 1);
      return { id: 'save', ok: true, timestamp: Date.now(),
        data: { saved: true, projectSaveStamp: this.projectSaveStamp } as TData };
    }

    if (action === 'build') {
      const data: BuildResponseData = {
        mode: 'rebuild',
        projectPath: this.openProjectPath,
        errors: this.buildMessages.filter((m) => m.severity === 'Error').length,
        warnings: this.buildMessages.filter((m) => m.severity === 'Warning').length,
        messages: this.buildMessages,
      };
      return { id: '4', ok: true, data: data as unknown as TData, timestamp: Date.now() };
    }

    return { id: '5', ok: false, error: `Unhandled action ${action}`, timestamp: Date.now() };
  }
}

describe('ThreeWaySyncEngine & AutoSyncScheduler', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('blocks a manually switched IDE and a stale workspace baseline before applying changes', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-identity-'));
    tempDirs.push(ws);
    const transport = new InMemoryMockAgentTransport();
    const engine = new ThreeWaySyncEngine(ws, { transport });
    await engine.initializeFromIde();
    const original = transport.openProjectPath;
    transport.openProjectPath = 'Z:\\Other\\Demo.project';
    await expect(engine.sync()).rejects.toThrow(/PROJECT_MISMATCH/);
    transport.openProjectPath = original;
    engine.gitStore.writeFullBaseline(new Map(), { timestamp: new Date().toISOString() });
    await expect(engine.sync()).rejects.toThrow(/BASELINE_MISMATCH/);
    await expect(engine.saveProject()).rejects.toThrow(/BASELINE_MISMATCH/);
  });

  it('serializes overlapping editor and CLI cycles and releases the workspace on failure', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-lock-'));
    tempDirs.push(ws);
    const transport = new InMemoryMockAgentTransport();
    const editor = new ThreeWaySyncEngine(ws, { transport });
    const cli = new ThreeWaySyncEngine(ws, { transport });
    await editor.initializeFromIde();
    const order: string[] = [];
    editor.onStateChanged(s => order.push('editor-' + s.syncState));
    cli.onStateChanged(s => order.push('cli-' + s.syncState));
    await Promise.all([editor.sync(), cli.sync()]);
    expect(order).toEqual(['editor-syncing', 'editor-synced', 'cli-syncing', 'cli-synced']);
    await expect(cli.deleteStObject('nonexistent.st')).rejects.toThrow(/mapped/);
    expect(fs.existsSync(path.join(ws, '.codesys-anywhere/operation.lock'))).toBe(false);
  });

  it('pulls once per IDE save, including quick saves, and protects both editors', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-save-'));
    tempDirs.push(ws);
    const transport = new InMemoryMockAgentTransport();
    const id = transport.addObject({ parentGuid: '', name: 'Main', kind: 'PROGRAM',
      containerPath: 'App', hasDeclaration: true, hasImplementation: true,
      declaration: 'PROGRAM Main\nVAR\nEND_VAR', implementation: '// original' });
    const obj = transport.objects.get(id)!;
    const engine = new ThreeWaySyncEngine(ws, { transport });
    await engine.initializeFromIde();
    const file = path.join(ws, 'src/App/Main.st');
    const read = () => fs.readFileSync(file, 'utf8');
    const dirty = new Set<string>();
    let runs = 0;
    const scheduler = new AutoSyncScheduler(engine, { getDirtyBufferRelPaths: () => dirty,
      onSyncCompleted: () => { runs++; } });
    await scheduler.poll();
    expect(runs).toBe(0);
    obj.implementation = '// saved in IDE';
    transport.projectSaveStamp = '2';
    dirty.add('App/Main.st');
    await scheduler.poll();
    expect(read()).toContain('// original');
    dirty.clear();
    transport.plcOnline = true;
    await scheduler.poll();
    transport.plcOnline = false;
    const target = transport.openProjectPath;
    transport.openProjectPath = 'Z:\\Other.project';
    await scheduler.poll();
    transport.openProjectPath = target;
    engine.updateConfig({autoSyncOnSave: false});
    await scheduler.poll();
    expect(runs).toBe(0);
    engine.updateConfig({autoSyncOnSave: true});
    await scheduler.poll();
    await scheduler.poll();
    expect(runs).toBe(1);
    expect(read()).toContain('// saved in IDE');
    transport.projectDirty = true;
    obj.implementation = '// editing';
    expect(engine.presentationState().projectSaveState).toBe('unsaved_in_memory');
    await scheduler.poll();
    expect((await scheduler.triggerNow(false, true)).waitingForSave).toBe(true);
    expect(read()).not.toContain('// editing');
    transport.projectDirty = false; // dirty transition even on a coarse filesystem
    await scheduler.poll();
    expect(read()).toContain('// editing');
    expect(runs).toBe(2);
    for (const label of ['one', 'two']) {
      fs.writeFileSync(file, read().replace(/\/\/ (editing|one)/, '// ' + label));
      await scheduler.triggerNow(false, true);
      expect(obj.implementation).toContain(label);
    }
    await scheduler.poll();
    await engine.sync({saveProject:true});
    expect(engine.getState().projectSaveStamp).toBe('3');
    await scheduler.poll();
    expect(runs).toBe(4);
    scheduler.dispose();
  });

  it('handles full lifecycle: init -> push -> pull -> 3-way auto-merge -> conflict & resolve -> offline/PLC-online queue -> object CRUD', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-engine-test-'));
    tempDirs.push(ws);

    const mockAgent = new InMemoryMockAgentTransport();
    const mainGuid = mockAgent.addObject({
      parentGuid: '00000000-0000-0000-0000-000000000000',
      name: 'PRG_Main',
      kind: 'PROGRAM',
      containerPath: 'Application',
      hasDeclaration: true,
      hasImplementation: true,
      declaration: 'PROGRAM PRG_Main\nVAR\n    Counter : DINT := 0;\n    Mode : INT := 1;\nEND_VAR',
      implementation: 'Counter := Counter + 1;\nMode := Mode;',
    });

    const engine = new ThreeWaySyncEngine(ws, { transport: mockAgent });
    const initSummary = await engine.initializeFromIde();
    expect(initSummary.status).toBe('synced');
    expect(initSummary.createdOnDisk).toEqual(['Application/PRG_Main.st']);

    const mainFile = path.join(ws, 'src', 'Application', 'PRG_Main.st');
    expect(fs.existsSync(mainFile)).toBe(true);

    // 1. Local Edit Push
    const localEdit1 = fs
      .readFileSync(mainFile, 'utf8')
      .replace('Counter := Counter + 1;', 'Counter := Counter + 2;');
    fs.writeFileSync(mainFile, localEdit1, 'utf8');

    const pushSummary = await engine.sync();
    expect(pushSummary.pushed).toEqual(['Application/PRG_Main.st']);
    expect(mockAgent.objects.get(mainGuid)?.implementation).toContain('Counter := Counter + 2;');

    // 2. Remote IDE Edit Pull
    mockAgent.objects.get(mainGuid)!.implementation = 'Counter := Counter + 2;\nMode := 2;';
    const pullSummary = await engine.sync();
    expect(pullSummary.pulled).toEqual(['Application/PRG_Main.st']);
    expect(fs.readFileSync(mainFile, 'utf8')).toContain('Mode := 2;');

    // 3. Non-overlapping 3-Way Auto-Merge (Local edits declaration, IDE edits implementation)
    const diskForMerge = fs
      .readFileSync(mainFile, 'utf8')
      .replace('Counter : DINT := 0;', 'Counter : DINT := 100;');
    fs.writeFileSync(mainFile, diskForMerge, 'utf8');
    mockAgent.objects.get(mainGuid)!.implementation = 'Counter := Counter + 2;\nMode := 5;';

    const mergeSummary = await engine.sync();
    expect(mergeSummary.status).toBe('synced');
    expect(mergeSummary.merged).toEqual(['Application/PRG_Main.st']);
    expect(fs.readFileSync(mainFile, 'utf8')).toContain('Counter : DINT := 100;');
    expect(fs.readFileSync(mainFile, 'utf8')).toContain('Mode := 5;');
    expect(mockAgent.objects.get(mainGuid)!.declaration).toContain('Counter : DINT := 100;');

    // 4. Overlapping Conflict & Resolution
    const diskConflict = fs
      .readFileSync(mainFile, 'utf8')
      .replace('Mode := 5;', 'Mode := 77;');
    fs.writeFileSync(mainFile, diskConflict, 'utf8');
    mockAgent.objects.get(mainGuid)!.implementation = 'Counter := Counter + 2;\nMode := 88;';

    const conflictSummary = await engine.sync();
    expect(conflictSummary.status).toBe('conflict');
    expect(conflictSummary.conflicts).toHaveLength(1);

    const resolve = (value: string) => engine.resolveConflict('Application/PRG_Main.st', 'merged-text', value);
    await expect(resolve('<<<<<<< unresolved')).rejects.toThrow(/markers/);
    fs.writeFileSync(mainFile, diskConflict + '// newer');
    await expect(resolve(diskConflict)).rejects.toThrow(/Local source changed/);
    fs.writeFileSync(mainFile, diskConflict);
    const remote = mockAgent.objects.get(mainGuid)!;
    const previous = remote.implementation;
    remote.implementation += '// newer';
    await expect(resolve(diskConflict)).rejects.toThrow(/CODESYS source changed/);
    remote.implementation = previous;
    const resolveSummary = await engine.resolveConflict(
      'Application/PRG_Main.st',
      'merged-text', diskConflict
    );
    expect(resolveSummary.status).toBe('synced');
    expect(mockAgent.objects.get(mainGuid)!.implementation).toContain('Mode := 77;');

    // 5. Offline Queue & PLC-Online Guard
    mockAgent.online = false;
    fs.writeFileSync(
      mainFile,
      fs.readFileSync(mainFile, 'utf8').replace('Mode := 77;', 'Mode := 99;'),
      'utf8'
    );
    const offlineSummary = await engine.sync();
    expect(offlineSummary.status).toBe('queued_offline');
    expect(offlineSummary.queued).toEqual(['Application/PRG_Main.st']);

    mockAgent.online = true;
    mockAgent.plcOnline = true;
    const plcOnlineSummary = await engine.sync();
    expect(plcOnlineSummary.status).toBe('queued_plc_online');

    mockAgent.plcOnline = false;
    const flushedSummary = await engine.sync();
    expect(flushedSummary.status).toBe('synced');
    expect(flushedSummary.pushed).toEqual(['Application/PRG_Main.st']);
    expect(mockAgent.objects.get(mainGuid)!.implementation).toContain('Mode := 99;');

    // 6. Create & Delete new POU from VS Code / Agent
    const created = await engine.createStObject({
      name: 'FC_Scale',
      kind: 'FUNCTION',
      returnType: 'REAL',
      containerPath: 'Application',
      implementation: 'FC_Scale := 42.0;',
    });
    expect(created.syncSummary?.createdInIde).toEqual(['Application/FC_Scale.st']);
    expect(mockAgent.objects.size).toBe(2);

    const deleted = await engine.deleteStObject('Application/FC_Scale.st');
    expect(deleted.syncSummary?.deletedInIde).toEqual(['Application/FC_Scale.st']);
    expect(mockAgent.objects.size).toBe(1);

    // 7. Debounced burst saves coalesce cleanly via AutoSyncScheduler
    let syncCount = 0;
    const scheduler = new AutoSyncScheduler(engine, {
      debounceMs: 40,
      onSyncCompleted: () => {
        syncCount += 1;
      },
    });
    for (let i = 1; i <= 5; i++) {
      fs.writeFileSync(
        mainFile,
        fs.readFileSync(mainFile, 'utf8').replace(/Mode := \d+;/, `Mode := ${100 + i};`),
        'utf8'
      );
      scheduler.notifyFileSavedOrChanged('Application/PRG_Main.st');
    }
    await new Promise((r) => setTimeout(r, 140));
    scheduler.dispose();
    expect(syncCount).toBe(1);
    expect(mockAgent.objects.get(mainGuid)!.implementation).toContain('Mode := 105;');
  });
});
