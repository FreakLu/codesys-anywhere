import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  AgentLiveObjectDto,
  ApplyChangesParams,
  ApplyChangesResponseData,
  ApplyCreateItem,
  ApplyDeleteItem,
  ApplyUpdateItem,
  BuildResponseData,
  ConflictRecord,
  EngineRuntimeState,
  ObjectMapEntry,
  ObjectMapManifest,
  OpenProjectParams,
  OpenProjectResponseData,
  ReadObjectsResponseData,
  StObjectKind,
  SyncRunSummary,
  WorkspaceConfig,
} from '../types';
import {
  canonicalizeStFile,
  canonicalizeStSection,
  formatStProjection,
  normalizeGuid,
  parseStProjection,
} from '../codec/stFileCodec';
import { parseNativeXmlSnapshot } from '../codec/nativeXmlCodec';
import { GitBaselineStore } from '../git/gitBaselineStore';
import { AgentTransport, FileQueueTransport } from '../transport/fileQueueTransport';
import { PathMapper } from '../transport/pathMapper';
import { DiagnosticMapper } from '../diagnostics/diagnosticMapper';
import { WriteEchoGuard } from './writeEchoGuard';
import {
  OBJECT_MAP_REL_PATH,
  loadObjectMap,
  loadRuntimeState,
  loadWorkspaceConfig,
  saveObjectMap,
  saveRuntimeState,
  saveWorkspaceConfig,
} from '../config/workspaceConfig';

function walkStFiles(dirPath: string): Map<string, string> {
  const result = new Map<string, string>();
  if (!fs.existsSync(dirPath)) {
    return result;
  }
  const ignoredDirs = new Set(['.git', '.codesys-anywhere', '.vscode', 'node_modules', '__pycache__']);

  const visit = (currentDir: string): void => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!ignoredDirs.has(entry.name)) {
          visit(path.join(currentDir, entry.name));
        }
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.st')) {
        const fullPath = path.join(currentDir, entry.name);
        const relPath = path.relative(dirPath, fullPath).replace(/\\/g, '/');
        result.set(relPath, fs.readFileSync(fullPath, 'utf8'));
      }
    }
  };

  visit(dirPath);
  return result;
}

function removeEmptyParentDirs(filePath: string, stopAtDir: string): void {
  const resolvedStop = path.resolve(stopAtDir);
  let cur = path.dirname(path.resolve(filePath));
  while (cur.startsWith(resolvedStop) && cur !== resolvedStop) {
    try {
      const items = fs.readdirSync(cur);
      if (items.length === 0) {
        fs.rmdirSync(cur);
        cur = path.dirname(cur);
      } else {
        break;
      }
    } catch {
      break;
    }
  }
}

export class ThreeWaySyncEngine {
  public readonly gitStore: GitBaselineStore;
  public readonly echoGuard: WriteEchoGuard;
  public readonly transport: AgentTransport;
  private stateListeners = new Set<(state: EngineRuntimeState) => void>();

  constructor(
    public readonly workspaceRoot: string,
    options?: {
      transport?: AgentTransport;
      echoGuard?: WriteEchoGuard;
    }
  ) {
    this.gitStore = new GitBaselineStore(workspaceRoot);
    this.echoGuard = options?.echoGuard ?? new WriteEchoGuard();
    this.transport =
      options?.transport ?? new FileQueueTransport(workspaceRoot);
  }

  public onStateChanged(listener: (state: EngineRuntimeState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private emitState(state: EngineRuntimeState): EngineRuntimeState {
    saveRuntimeState(this.workspaceRoot, state);
    for (const listener of this.stateListeners) {
      try {
        listener(state);
      } catch {
        // ignore listener failure
      }
    }
    return state;
  }

  public getConfig(): WorkspaceConfig {
    return loadWorkspaceConfig(this.workspaceRoot);
  }

  public updateConfig(patch: Partial<WorkspaceConfig>): WorkspaceConfig {
    const next = {
      ...this.getConfig(),
      ...patch,
    };
    saveWorkspaceConfig(this.workspaceRoot, next);
    return next;
  }

  public getState(): EngineRuntimeState {
    return loadRuntimeState(this.workspaceRoot);
  }

  public getObjectMap(): ObjectMapManifest {
    return loadObjectMap(this.workspaceRoot);
  }

  public getPathMapper(config?: WorkspaceConfig): PathMapper {
    const cfg = config ?? this.getConfig();
    return new PathMapper(cfg.macWorkspacePath, cfg.windowsWorkspacePath);
  }

  public getSourceRoot(config?: WorkspaceConfig): string {
    const cfg = config ?? this.getConfig();
    return path.join(this.workspaceRoot, cfg.sourceDir);
  }

  private toBaselineGitPath(config: WorkspaceConfig, relPathUnderSource: string): string {
    return path.posix.join(
      config.sourceDir.replace(/\\/g, '/').replace(/\/+$/, ''),
      relPathUnderSource.replace(/\\/g, '/')
    );
  }

  private fromBaselineGitPath(config: WorkspaceConfig, gitPath: string): string | null {
    const prefix = `${config.sourceDir.replace(/\\/g, '/').replace(/\/+$/, '')}/`;
    if (!gitPath.startsWith(prefix)) {
      return null;
    }
    return gitPath.slice(prefix.length);
  }

  private writeStFileToDisk(
    config: WorkspaceConfig,
    relPath: string,
    content: string
  ): void {
    const absPath = path.join(this.getSourceRoot(config), relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    this.echoGuard.recordDiskWrite(relPath, content);
    const tmpPath = `${absPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, absPath);
  }

  private deleteStFileFromDisk(config: WorkspaceConfig, relPath: string): void {
    const absPath = path.join(this.getSourceRoot(config), relPath);
    if (fs.existsSync(absPath)) {
      this.echoGuard.recordDiskWrite(relPath, '');
      fs.unlinkSync(absPath);
      removeEmptyParentDirs(absPath, this.getSourceRoot(config));
    }
  }

  private computeRelPathForIdeObject(
    obj: AgentLiveObjectDto,
    usedLowerPaths: Set<string>
  ): string {
    const cleanContainer = (obj.containerPath || '')
      .replace(/\\/g, '/')
      .split('/')
      .map((s) => s.trim())
      .filter((s) => s && !['plc logic', 'plc 逻辑', 'pous'].includes(s.toLowerCase()))
      .join('/');

    const baseName = obj.parentName
      ? `${obj.parentName}.${obj.name}.st`
      : `${obj.name}.st`;

    let candidate = cleanContainer ? `${cleanContainer}/${baseName}` : baseName;
    if (usedLowerPaths.has(candidate.toLowerCase())) {
      candidate = `${candidate.slice(0, -3)}__${obj.guid.slice(0, 8)}.st`;
    }
    usedLowerPaths.add(candidate.toLowerCase());
    return candidate;
  }

  /**
   * Direct project open/switch via the CODESYS daemon (`projects.open(...)`),
   * followed automatically by initial snapshot export and baseline initialization!
   */
  public async openAndInitializeProject(
    projectFileOrPath: string,
    options?: {
      saveCurrentIfDirty?: boolean;
      forceCloseDirty?: boolean;
      timeoutMs?: number;
    }
  ): Promise<{
    openResult: OpenProjectResponseData;
    syncSummary: SyncRunSummary;
  }> {
    const config = this.getConfig();
    const mapper = this.getPathMapper(config);
    const windowsProjectPath = mapper.toWindowsPath(projectFileOrPath);

    const res = await this.transport.sendRequest<OpenProjectResponseData, OpenProjectParams>(
      'open_project',
      {
        projectPath: windowsProjectPath,
        saveCurrentIfDirty: options?.saveCurrentIfDirty ?? true,
        forceCloseDirty: options?.forceCloseDirty ?? false,
      },
      options?.timeoutMs ?? 45000
    );

    if (!res.ok || !res.data) {
      const state = this.getState();
      state.syncState = 'error';
      state.lastError = res.error || 'Failed to open project in CODESYS';
      this.emitState(state);
      throw new Error(state.lastError);
    }

    const hostPath = mapper.toHostPath(res.data.openProjectPath);
    const relProject = hostPath.startsWith(`${this.workspaceRoot}/`)
      ? path.relative(this.workspaceRoot, hostPath).replace(/\\/g, '/')
      : projectFileOrPath;

    this.updateConfig({ projectFile: relProject });
    const syncSummary = await this.initializeFromIde({
      overwriteDisk: true,
      cleanStaleDiskFiles: true,
    });

    return {
      openResult: res.data,
      syncSummary,
    };
  }

  /**
   * Bootstraps workspace `.st` files, `object-map.json`, and `refs/codesys-anywhere/base`
   * from either a live CODESYS agent (`read_objects`) or an offline `.export` XML snapshot file.
   */
  public async initializeFromIde(options?: {
    snapshotXmlPath?: string;
    overwriteDisk?: boolean;
    cleanStaleDiskFiles?: boolean;
  }): Promise<SyncRunSummary> {
    const config = this.getConfig();
    const sourceRoot = this.getSourceRoot(config);
    fs.mkdirSync(sourceRoot, { recursive: true });

    // If switching/re-initializing with cleanStaleDiskFiles, archive any dirty local .st edits first so user work is never lost!
    if (options?.cleanStaleDiskFiles && this.gitStore.hasBaseline()) {
      const existingDisk = walkStFiles(sourceRoot);
      const oldBaseRaw = this.gitStore.readBaselineFiles();
      const dirtyFiles: Array<{ relPath: string; content: string }> = [];
      for (const [relPath, diskContent] of existingDisk.entries()) {
        const baseGitKey = this.toBaselineGitPath(config, relPath);
        const oldBase = oldBaseRaw.get(baseGitKey);
        if (
          oldBase === undefined ||
          canonicalizeStFile(oldBase) !== canonicalizeStFile(diskContent)
        ) {
          dirtyFiles.push({ relPath, content: diskContent });
        }
      }
      if (dirtyFiles.length > 0) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupDir = path.join(
          this.workspaceRoot,
          '.codesys-anywhere',
          'backups',
          `${stamp}-pre-switch-src`
        );
        for (const df of dirtyFiles) {
          const dst = path.join(backupDir, df.relPath);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.writeFileSync(dst, df.content, 'utf8');
        }
      }
    }

    let liveObjects: AgentLiveObjectDto[] = [];
    let xmlFormat = config.xmlFormatPreference;
    let projectDirty = false;
    let activeProjectPath = config.projectFile;

    if (options?.snapshotXmlPath) {
      const xmlText = fs.readFileSync(options.snapshotXmlPath, 'utf8');
      const parsed = parseNativeXmlSnapshot(xmlText);
      xmlFormat = parsed.format;
      liveObjects = parsed.objects.map((o) => ({
        guid: o.guid,
        parentGuid: o.parentGuid,
        typeGuid: o.typeGuid,
        name: o.name,
        kind: o.kind,
        parentName: o.parentName,
        containerPath: o.containerPath || '',
        hasDeclaration: o.hasDeclaration,
        hasImplementation: o.hasImplementation,
        declaration: o.declaration,
        implementation: o.implementation,
      }));
    } else {
      const readRes = await this.transport.sendRequest<ReadObjectsResponseData>('read_objects', {});
      if (!readRes.ok || !readRes.data) {
        const state = this.getState();
        state.syncState = 'error';
        state.lastError = readRes.error || 'Unable to read objects from CODESYS agent';
        this.emitState(state);
        throw new Error(state.lastError);
      }
      if (!readRes.data.projectOpen) {
        throw new Error(
          'No project is currently open in CODESYS. Use openAndInitializeProject() or open a .project/.library first.'
        );
      }
      liveObjects = readRes.data.objects;
      xmlFormat = readRes.data.xmlFormat || xmlFormat;
      projectDirty = readRes.data.projectDirty;
      activeProjectPath = readRes.data.openProjectPath;
    }

    const objectsByGuid: Record<string, ObjectMapEntry> = {};
    const baselineFiles = new Map<string, string>();
    const usedPaths = new Set<string>();
    const createdOnDisk: string[] = [];
    const deletedOnDisk: string[] = [];

    const sortedObjects = [...liveObjects].sort((a, b) =>
      `${a.containerPath}/${a.parentName || ''}/${a.name}`.localeCompare(
        `${b.containerPath}/${b.parentName || ''}/${b.name}`
      )
    );

    for (const obj of sortedObjects) {
      const guid = normalizeGuid(obj.guid);
      const relPath = this.computeRelPathForIdeObject(obj, usedPaths);
      const stContent = formatStProjection({
        name: obj.name,
        kind: obj.kind,
        hasDeclaration: obj.hasDeclaration,
        hasImplementation: obj.hasImplementation,
        declaration: obj.declaration,
        implementation: obj.implementation,
      });

      const absPath = path.join(this.getSourceRoot(config), relPath);
      if (options?.overwriteDisk !== false || !fs.existsSync(absPath)) {
        this.writeStFileToDisk(config, relPath, stContent);
        createdOnDisk.push(relPath);
      }

      objectsByGuid[guid] = {
        guid,
        parentGuid: normalizeGuid(obj.parentGuid),
        typeGuid: normalizeGuid(obj.typeGuid),
        name: obj.name,
        kind: obj.kind,
        relPath,
        parentName: obj.parentName,
        containerPath: obj.containerPath,
        hasDeclaration: obj.hasDeclaration,
        hasImplementation: obj.hasImplementation,
        format: xmlFormat,
      };

      baselineFiles.set(this.toBaselineGitPath(config, relPath), canonicalizeStFile(stContent));
    }

    if (options?.cleanStaleDiskFiles) {
      const currentDiskFiles = walkStFiles(sourceRoot);
      for (const existingRelPath of currentDiskFiles.keys()) {
        if (!usedPaths.has(existingRelPath.toLowerCase())) {
          this.deleteStFileFromDisk(config, existingRelPath);
          deletedOnDisk.push(existingRelPath);
        }
      }
    }

    const manifest: ObjectMapManifest = {
      version: 1,
      projectFile: config.projectFile || activeProjectPath,
      objectsByGuid,
    };
    saveObjectMap(this.workspaceRoot, manifest);
    baselineFiles.set(OBJECT_MAP_REL_PATH, `${JSON.stringify(manifest, null, 2)}\n`);

    const baseCommitSha = this.gitStore.writeFullBaseline(baselineFiles, {
      timestamp: new Date().toISOString(),
      projectFile: manifest.projectFile,
      objectCount: Object.keys(objectsByGuid).length,
      note: 'Initial CODESYS Anywhere baseline',
    });

    const nextState: EngineRuntimeState = {
      ...this.getState(),
      syncState: 'synced',
      projectSaveState: projectDirty ? 'unsaved_in_memory' : 'saved',
      activeProjectPath,
      baseCommitSha,
      lastSyncAt: new Date().toISOString(),
      lastError: undefined,
      queuedRelPaths: [],
      conflicts: {},
    };
    this.emitState(nextState);

    return {
      status: 'synced',
      pushed: [],
      pulled: [],
      merged: [],
      createdInIde: [],
      createdOnDisk,
      deletedInIde: [],
      deletedOnDisk,
      conflicts: [],
      queued: [],
      baseCommitSha,
    };
  }

  private computeLocalPendingRelPaths(config: WorkspaceConfig): string[] {
    const diskFiles = walkStFiles(this.getSourceRoot(config));
    const baseRawFiles = this.gitStore.readBaselineFiles();
    const baseStFiles = new Map<string, string>();

    for (const [gitPath, content] of baseRawFiles.entries()) {
      const rel = this.fromBaselineGitPath(config, gitPath);
      if (rel) {
        baseStFiles.set(rel, canonicalizeStFile(content));
      }
    }

    const pending = new Set<string>();
    for (const [relPath, content] of diskFiles.entries()) {
      const baseContent = baseStFiles.get(relPath);
      if (baseContent === undefined || baseContent !== canonicalizeStFile(content)) {
        pending.add(relPath);
      }
    }
    for (const relPath of baseStFiles.keys()) {
      if (!diskFiles.has(relPath)) {
        pending.add(relPath);
      }
    }

    return Array.from(pending).sort();
  }

  /**
   * Executes a full per-object three-way synchronization cycle (`Base` vs `Disk` vs `CODESYS IDE`).
   */
  public async sync(options?: {
    dirtyBufferRelPaths?: Set<string>;
    saveProject?: boolean;
    buildAfterSync?: boolean;
    timeoutMs?: number;
  }): Promise<SyncRunSummary> {
    const config = this.getConfig();
    if (!this.gitStore.hasBaseline()) {
      // Auto-bootstrap if no baseline exists yet and agent is reachable
      if (this.transport.isAgentOnline()) {
        return this.initializeFromIde({ overwriteDisk: false });
      }
      const queued = this.computeLocalPendingRelPaths(config);
      const state = this.getState();
      state.syncState = 'queued_offline';
      state.queuedRelPaths = queued;
      this.emitState(state);
      return {
        status: 'queued_offline',
        pushed: [],
        pulled: [],
        merged: [],
        createdInIde: [],
        createdOnDisk: [],
        deletedInIde: [],
        deletedOnDisk: [],
        conflicts: [],
        queued,
        message: 'Agent offline and workspace baseline not initialized yet.',
      };
    }

    // 1. Check heartbeat / live status
    if (!this.transport.isAgentOnline()) {
      const queued = this.computeLocalPendingRelPaths(config);
      const state = this.getState();
      state.syncState = 'queued_offline';
      state.queuedRelPaths = queued;
      this.emitState(state);
      return {
        status: 'queued_offline',
        pushed: [],
        pulled: [],
        merged: [],
        createdInIde: [],
        createdOnDisk: [],
        deletedInIde: [],
        deletedOnDisk: [],
        conflicts: Object.values(state.conflicts),
        queued,
        baseCommitSha: state.baseCommitSha,
        message: `CODESYS agent offline; ${queued.length} file(s) queued safely on disk.`,
      };
    }

    const prevState = this.getState();
    this.emitState({
      ...prevState,
      syncState: 'syncing',
      lastError: undefined,
    });

    const readRes = await this.transport.sendRequest<ReadObjectsResponseData>(
      'read_objects',
      {},
      options?.timeoutMs ?? 20000
    );

    if (!readRes.ok || !readRes.data) {
      const queued = this.computeLocalPendingRelPaths(config);
      const nextState: EngineRuntimeState = {
        ...this.getState(),
        syncState: readRes.code === 'AGENT_TIMEOUT' ? 'queued_offline' : 'error',
        queuedRelPaths: queued,
        lastError: readRes.error || 'Failed reading CODESYS objects',
      };
      this.emitState(nextState);
      return {
        status: nextState.syncState,
        pushed: [],
        pulled: [],
        merged: [],
        createdInIde: [],
        createdOnDisk: [],
        deletedInIde: [],
        deletedOnDisk: [],
        conflicts: Object.values(nextState.conflicts),
        queued,
        baseCommitSha: nextState.baseCommitSha,
        message: nextState.lastError,
      };
    }

    if (readRes.data.plcOnline) {
      const queued = this.computeLocalPendingRelPaths(config);
      const nextState: EngineRuntimeState = {
        ...this.getState(),
        syncState: 'queued_plc_online',
        queuedRelPaths: queued,
        activeProjectPath: readRes.data.openProjectPath,
      };
      this.emitState(nextState);
      return {
        status: 'queued_plc_online',
        pushed: [],
        pulled: [],
        merged: [],
        createdInIde: [],
        createdOnDisk: [],
        deletedInIde: [],
        deletedOnDisk: [],
        conflicts: Object.values(nextState.conflicts),
        queued,
        baseCommitSha: nextState.baseCommitSha,
        message: 'PLC is currently Online in CODESYS; mutations paused and queued safely.',
      };
    }

    if (!readRes.data.projectOpen) {
      const nextState: EngineRuntimeState = {
        ...this.getState(),
        syncState: 'error',
        lastError: 'No project is open in CODESYS.',
      };
      this.emitState(nextState);
      return {
        status: 'error',
        pushed: [],
        pulled: [],
        merged: [],
        createdInIde: [],
        createdOnDisk: [],
        deletedInIde: [],
        deletedOnDisk: [],
        conflicts: Object.values(nextState.conflicts),
        queued: [],
        message: nextState.lastError,
      };
    }

    // 2. Gather Base (B), Disk (D), and IDE (I) snapshots
    const objectMap = this.getObjectMap();
    const baseRawFiles = this.gitStore.readBaselineFiles();
    const diskRawFiles = walkStFiles(this.getSourceRoot(config));
    const diskStartShaByRelPath = new Map<string, string>();
    for (const [relPath, content] of diskRawFiles.entries()) {
      diskStartShaByRelPath.set(relPath, WriteEchoGuard.sha256(content));
    }

    const ideByGuid = new Map<string, AgentLiveObjectDto>();
    for (const item of readRes.data.objects) {
      ideByGuid.set(normalizeGuid(item.guid), item);
    }

    const mappedRelPathsLower = new Map<string, string>(); // lowerRelPath -> guid
    for (const [guid, entry] of Object.entries(objectMap.objectsByGuid)) {
      mappedRelPathsLower.set(entry.relPath.toLowerCase(), guid);
    }

    const updatesToIde: ApplyUpdateItem[] = [];
    const createsToIde: ApplyCreateItem[] = [];
    const deletesToIde: ApplyDeleteItem[] = [];

    const pendingDiskWrites = new Map<string, { content: string; mode: 'pull' | 'merge' }>();
    const pendingDiskDeletes: string[] = [];
    const baselineUpdates = new Map<string, string | null>();
    const nextObjectsByGuid: Record<string, ObjectMapEntry> = {
      ...objectMap.objectsByGuid,
    };
    const nextConflicts: Record<string, ConflictRecord> = {};

    const pushed: string[] = [];
    const pulled: string[] = [];
    const merged: string[] = [];
    const createdInIde: string[] = [];
    const createdOnDisk: string[] = [];
    const deletedInIde: string[] = [];
    const deletedOnDisk: string[] = [];
    const dirtyBuffers = options?.dirtyBufferRelPaths ?? new Set<string>();

    // Pending baseline updates gated on IDE apply_changes succeeding
    const ideGatedBaseline = new Map<string, { relPath: string; canonicalContent: string }>();

    // 3A. Evaluate all tracked objects in object-map.json
    for (const [guid, entry] of Object.entries(objectMap.objectsByGuid)) {
      const baseGitPath = this.toBaselineGitPath(config, entry.relPath);
      const baseRaw = baseRawFiles.get(baseGitPath);
      const baseText = baseRaw !== undefined ? canonicalizeStFile(baseRaw) : undefined;

      const diskRaw = diskRawFiles.get(entry.relPath);
      const diskText = diskRaw !== undefined ? canonicalizeStFile(diskRaw) : undefined;

      const ideObj = ideByGuid.get(guid);
      const ideText = ideObj
        ? canonicalizeStFile(
            formatStProjection({
              name: ideObj.name,
              kind: ideObj.kind,
              hasDeclaration: ideObj.hasDeclaration,
              hasImplementation: ideObj.hasImplementation,
              declaration: ideObj.declaration,
              implementation: ideObj.implementation,
            })
          )
        : undefined;

      // Case 1: Deleted on Disk
      if (diskText === undefined && baseText !== undefined) {
        if (ideText === undefined) {
          // Deleted on both sides -> converge deletion
          delete nextObjectsByGuid[guid];
          baselineUpdates.set(baseGitPath, null);
          continue;
        }
        if (ideText === baseText) {
          deletesToIde.push({ guid, name: entry.name });
          continue;
        }
        // Disk deleted, IDE modified -> conflict!
        nextConflicts[entry.relPath] = {
          guid,
          relPath: entry.relPath,
          name: entry.name,
          kind: entry.kind,
          reason: 'delete_modify',
          baseContent: baseText,
          localContent: '',
          remoteContent: ideText,
          detectedAt: new Date().toISOString(),
        };
        continue;
      }

      // Case 2: Deleted in IDE
      if (ideText === undefined && baseText !== undefined) {
        if (diskText === baseText && !dirtyBuffers.has(entry.relPath)) {
          pendingDiskDeletes.push(entry.relPath);
          delete nextObjectsByGuid[guid];
          baselineUpdates.set(baseGitPath, null);
          deletedOnDisk.push(entry.relPath);
          continue;
        }
        // IDE deleted, Disk modified -> conflict!
        nextConflicts[entry.relPath] = {
          guid,
          relPath: entry.relPath,
          name: entry.name,
          kind: entry.kind,
          reason: 'modify_delete',
          baseContent: baseText,
          localContent: diskText ?? '',
          remoteContent: '',
          detectedAt: new Date().toISOString(),
        };
        continue;
      }

      if (diskText === undefined || ideText === undefined || !ideObj) {
        continue;
      }

      const effectiveBase = baseText ?? ideText;

      // Case 3: Unchanged (D == B && I == B)
      if (diskText === effectiveBase && ideText === effectiveBase) {
        continue;
      }

      // Case 4: Converged (D != B && I != B && D == I)
      if (diskText === ideText) {
        baselineUpdates.set(baseGitPath, diskText);
        continue;
      }

      // Case 5: Local Edit Only (D != B && I == B) -> Push D -> IDE
      if (diskText !== effectiveBase && ideText === effectiveBase) {
        const parsedDisk = parseStProjection(diskRaw!, {
          kind: entry.kind,
          name: entry.name,
          hasDeclaration: entry.hasDeclaration,
          hasImplementation: entry.hasImplementation,
        });
        updatesToIde.push({
          guid,
          name: entry.name,
          expectedBefore: {
            declaration: entry.hasDeclaration ? ideObj.declaration : undefined,
            implementation: entry.hasImplementation ? ideObj.implementation : undefined,
          },
          after: {
            declaration: entry.hasDeclaration ? parsedDisk.declaration : undefined,
            implementation: entry.hasImplementation ? parsedDisk.implementation : undefined,
          },
        });
        ideGatedBaseline.set(guid, {
          relPath: entry.relPath,
          canonicalContent: diskText,
        });
        pushed.push(entry.relPath);
        continue;
      }

      // Case 6: Remote IDE Edit Only (D == B && I != B) -> Pull I -> Disk
      if (diskText === effectiveBase && ideText !== effectiveBase) {
        if (dirtyBuffers.has(entry.relPath)) {
          nextConflicts[entry.relPath] = {
            guid,
            relPath: entry.relPath,
            name: entry.name,
            kind: entry.kind,
            reason: 'dirty_editor_buffer',
            baseContent: effectiveBase,
            localContent: diskText,
            remoteContent: ideText,
            detectedAt: new Date().toISOString(),
          };
          continue;
        }
        pendingDiskWrites.set(entry.relPath, { content: ideText, mode: 'pull' });
        continue;
      }

      // Case 7: Both Modified Differently (D != B && I != B && D != I) -> 3-Way git merge-file!
      if (dirtyBuffers.has(entry.relPath)) {
        nextConflicts[entry.relPath] = {
          guid,
          relPath: entry.relPath,
          name: entry.name,
          kind: entry.kind,
          reason: 'dirty_editor_buffer',
          baseContent: effectiveBase,
          localContent: diskText,
          remoteContent: ideText,
          detectedAt: new Date().toISOString(),
        };
        continue;
      }

      const mergeOutcome = GitBaselineStore.threeWayMergeText(
        diskText,
        effectiveBase,
        ideText
      );

      if (mergeOutcome.clean) {
        const canonicalMerged = canonicalizeStFile(mergeOutcome.mergedText);
        const parsedMerged = parseStProjection(canonicalMerged, {
          kind: entry.kind,
          name: entry.name,
          hasDeclaration: entry.hasDeclaration,
          hasImplementation: entry.hasImplementation,
        });

        updatesToIde.push({
          guid,
          name: entry.name,
          expectedBefore: {
            declaration: entry.hasDeclaration ? ideObj.declaration : undefined,
            implementation: entry.hasImplementation ? ideObj.implementation : undefined,
          },
          after: {
            declaration: entry.hasDeclaration ? parsedMerged.declaration : undefined,
            implementation: entry.hasImplementation ? parsedMerged.implementation : undefined,
          },
        });
        pendingDiskWrites.set(entry.relPath, {
          content: canonicalMerged,
          mode: 'merge',
        });
        ideGatedBaseline.set(guid, {
          relPath: entry.relPath,
          canonicalContent: canonicalMerged,
        });
        merged.push(entry.relPath);
      } else {
        nextConflicts[entry.relPath] = {
          guid,
          relPath: entry.relPath,
          name: entry.name,
          kind: entry.kind,
          reason: 'content_overlap',
          baseContent: effectiveBase,
          localContent: diskText,
          remoteContent: ideText,
          previewDiff: mergeOutcome.mergedText,
          detectedAt: new Date().toISOString(),
        };
      }
    }

    // 3B. Detect brand-new .st files created on Disk (not in object-map.json)
    for (const [relPath, rawContent] of diskRawFiles.entries()) {
      if (mappedRelPathsLower.has(relPath.toLowerCase())) {
        continue;
      }
      const fileStem = path.posix.basename(relPath, '.st');
      const dirPart = path.posix.dirname(relPath);
      const containerPath = dirPart === '.' ? '' : dirPart;

      let parentName: string | undefined;
      let inferredName = fileStem;
      if (fileStem.includes('.')) {
        const dotIdx = fileStem.lastIndexOf('.');
        parentName = fileStem.slice(0, dotIdx);
        inferredName = fileStem.slice(dotIdx + 1);
      }

      const parsed = parseStProjection(rawContent, {
        name: inferredName,
        kind: parentName ? 'ACTION' : undefined,
      });

      const objName = parsed.name || inferredName;
      const kind: StObjectKind =
        parentName && parsed.kind !== 'METHOD' && parsed.kind !== 'PROPERTY'
          ? 'ACTION'
          : parsed.kind;

      createsToIde.push({
        relPath,
        containerPath,
        parentName,
        name: objName,
        kind,
        returnType: parsed.returnType,
        declaration: parsed.declaration,
        implementation: parsed.implementation,
      });
    }

    // 3C. Detect brand-new ST objects created inside CODESYS IDE (not in object-map.json)
    const usedLowerPaths = new Set<string>(
      Object.values(nextObjectsByGuid).map((e) => e.relPath.toLowerCase())
    );
    for (const relPath of diskRawFiles.keys()) {
      usedLowerPaths.add(relPath.toLowerCase());
    }

    for (const [guid, ideObj] of ideByGuid.entries()) {
      if (objectMap.objectsByGuid[guid]) {
        continue;
      }
      const relPath = this.computeRelPathForIdeObject(ideObj, usedLowerPaths);
      const stContent = canonicalizeStFile(
        formatStProjection({
          name: ideObj.name,
          kind: ideObj.kind,
          hasDeclaration: ideObj.hasDeclaration,
          hasImplementation: ideObj.hasImplementation,
          declaration: ideObj.declaration,
          implementation: ideObj.implementation,
        })
      );

      this.writeStFileToDisk(config, relPath, stContent);
      nextObjectsByGuid[guid] = {
        guid,
        parentGuid: normalizeGuid(ideObj.parentGuid),
        typeGuid: normalizeGuid(ideObj.typeGuid),
        name: ideObj.name,
        kind: ideObj.kind,
        relPath,
        parentName: ideObj.parentName,
        containerPath: ideObj.containerPath,
        hasDeclaration: ideObj.hasDeclaration,
        hasImplementation: ideObj.hasImplementation,
        format: readRes.data.xmlFormat || config.xmlFormatPreference,
      };
      baselineUpdates.set(this.toBaselineGitPath(config, relPath), stContent);
      createdOnDisk.push(relPath);
    }

    // 4. Send mutations to CODESYS Agent if any updates/creates/deletes exist
    let projectDirtyAfterApply = readRes.data.projectDirty;
    let projectSavedAfterApply = !readRes.data.projectDirty;

    if (
      updatesToIde.length > 0 ||
      createsToIde.length > 0 ||
      deletesToIde.length > 0
    ) {
      const txId = `tx-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
      const shouldSave = options?.saveProject ?? config.autoSaveProject;

      const applyRes = await this.transport.sendRequest<
        ApplyChangesResponseData,
        ApplyChangesParams
      >(
        'apply_changes',
        {
          txId,
          updates: updatesToIde,
          creates: createsToIde,
          deletes: deletesToIde,
          saveProject: shouldSave,
          createBackup: true,
        },
        options?.timeoutMs ?? 45000
      );

      if (!applyRes.ok || !applyRes.data) {
        const nextState: EngineRuntimeState = {
          ...this.getState(),
          syncState: applyRes.code === 'PLC_ONLINE' ? 'queued_plc_online' : 'error',
          lastError: applyRes.error || 'CODESYS failed applying sync batch',
          queuedRelPaths: this.computeLocalPendingRelPaths(config),
          conflicts: nextConflicts,
        };
        this.emitState(nextState);
        return {
          status: nextState.syncState,
          pushed: [],
          pulled: [],
          merged: [],
          createdInIde: [],
          createdOnDisk,
          deletedInIde: [],
          deletedOnDisk,
          conflicts: Object.values(nextConflicts),
          queued: nextState.queuedRelPaths,
          baseCommitSha: nextState.baseCommitSha,
          message: nextState.lastError,
        };
      }

      projectDirtyAfterApply = applyRes.data.projectDirty;
      projectSavedAfterApply = applyRes.data.saved || !applyRes.data.projectDirty;

      // Advance baseline ONLY for read-back verified updates whose local disk file wasn't edited mid-flight
      for (const updatedGuid of applyRes.data.updatedGuids) {
        const normGuid = normalizeGuid(updatedGuid);
        const gated = ideGatedBaseline.get(normGuid);
        if (!gated) {
          continue;
        }
        const absFile = path.join(this.getSourceRoot(config), gated.relPath);
        const currentDiskSha = fs.existsSync(absFile)
          ? WriteEchoGuard.sha256(fs.readFileSync(absFile, 'utf8'))
          : '';
        const expectedStartSha = diskStartShaByRelPath.get(gated.relPath);

        // If merged, write merged text to disk if disk didn't change mid-flight
        const pendingWrite = pendingDiskWrites.get(gated.relPath);
        if (pendingWrite && pendingWrite.mode === 'merge') {
          if (currentDiskSha === expectedStartSha) {
            this.writeStFileToDisk(config, gated.relPath, pendingWrite.content);
            baselineUpdates.set(
              this.toBaselineGitPath(config, gated.relPath),
              gated.canonicalContent
            );
          }
          pendingDiskWrites.delete(gated.relPath);
        } else if (currentDiskSha === expectedStartSha) {
          baselineUpdates.set(
            this.toBaselineGitPath(config, gated.relPath),
            gated.canonicalContent
          );
        }
      }

      // Register newly created objects returned by CODESYS with their real GUIDs!
      for (const created of applyRes.data.createdObjects) {
        const guid = normalizeGuid(created.guid);
        const canonical = canonicalizeStFile(
          formatStProjection({
            name: created.name,
            kind: created.kind,
            hasDeclaration: created.hasDeclaration,
            hasImplementation: created.hasImplementation,
            declaration: created.declaration,
            implementation: created.implementation,
          })
        );
        this.writeStFileToDisk(config, created.relPath, canonical);
        nextObjectsByGuid[guid] = {
          guid,
          parentGuid: normalizeGuid(created.parentGuid),
          typeGuid: normalizeGuid(created.typeGuid),
          name: created.name,
          kind: created.kind,
          relPath: created.relPath,
          parentName: created.parentName,
          containerPath: created.containerPath,
          hasDeclaration: created.hasDeclaration,
          hasImplementation: created.hasImplementation,
          format: readRes.data.xmlFormat || config.xmlFormatPreference,
        };
        baselineUpdates.set(
          this.toBaselineGitPath(config, created.relPath),
          canonical
        );
        createdInIde.push(created.relPath);
      }

      // Finalize deletions confirmed in IDE
      for (const delGuidRaw of applyRes.data.deletedGuids) {
        const delGuid = normalizeGuid(delGuidRaw);
        const oldEntry = objectMap.objectsByGuid[delGuid];
        if (oldEntry) {
          delete nextObjectsByGuid[delGuid];
          baselineUpdates.set(this.toBaselineGitPath(config, oldEntry.relPath), null);
          deletedInIde.push(oldEntry.relPath);
        }
      }
    }

    // 5. Apply pure pulls & disk deletions (verifying disk file wasn't edited mid-flight!)
    for (const [relPath, writeJob] of pendingDiskWrites.entries()) {
      if (writeJob.mode !== 'pull') {
        continue;
      }
      const absFile = path.join(this.getSourceRoot(config), relPath);
      const currentDiskSha = fs.existsSync(absFile)
        ? WriteEchoGuard.sha256(fs.readFileSync(absFile, 'utf8'))
        : '';
      if (currentDiskSha === diskStartShaByRelPath.get(relPath)) {
        this.writeStFileToDisk(config, relPath, writeJob.content);
        baselineUpdates.set(this.toBaselineGitPath(config, relPath), writeJob.content);
        pulled.push(relPath);
      }
    }

    for (const delRelPath of pendingDiskDeletes) {
      const absFile = path.join(this.getSourceRoot(config), delRelPath);
      const currentDiskSha = fs.existsSync(absFile)
        ? WriteEchoGuard.sha256(fs.readFileSync(absFile, 'utf8'))
        : '';
      if (currentDiskSha === diskStartShaByRelPath.get(delRelPath)) {
        this.deleteStFileFromDisk(config, delRelPath);
      }
    }

    // 6. Persist updated object-map.json and advance partial Git baseline
    const nextManifest: ObjectMapManifest = {
      version: 1,
      projectFile: config.projectFile || readRes.data.openProjectPath,
      objectsByGuid: nextObjectsByGuid,
    };
    saveObjectMap(this.workspaceRoot, nextManifest);

    let baseCommitSha = this.gitStore.getBaselineCommitSha();
    const mapSerialized = `${JSON.stringify(nextManifest, null, 2)}\n`;
    if (
      baselineUpdates.size > 0 ||
      baseRawFiles.get(OBJECT_MAP_REL_PATH) !== mapSerialized
    ) {
      baselineUpdates.set(OBJECT_MAP_REL_PATH, mapSerialized);
      baseCommitSha = this.gitStore.updatePartialBaseline(baselineUpdates, {
        timestamp: new Date().toISOString(),
        projectFile: nextManifest.projectFile,
        objectCount: Object.keys(nextObjectsByGuid).length,
        note: `Sync +${pushed.length}↑ +${pulled.length}↓ +${merged.length}⇄`,
      });
    }

    const hadCodeMutation =
      pushed.length > 0 ||
      pulled.length > 0 ||
      merged.length > 0 ||
      createdInIde.length > 0 ||
      createdOnDisk.length > 0 ||
      deletedInIde.length > 0 ||
      deletedOnDisk.length > 0;

    const conflictList = Object.values(nextConflicts);
    const currentState = this.getState();
    let nextBuildState = currentState.buildState;
    if (hadCodeMutation && nextBuildState !== 'never_built') {
      nextBuildState = 'stale';
    }

    const nextState: EngineRuntimeState = {
      ...currentState,
      syncState: conflictList.length > 0 ? 'conflict' : 'synced',
      projectSaveState: projectSavedAfterApply
        ? 'saved'
        : projectDirtyAfterApply
          ? 'unsaved_in_memory'
          : 'unknown',
      buildState: nextBuildState,
      activeProjectPath: readRes.data.openProjectPath,
      baseCommitSha,
      lastSyncAt: new Date().toISOString(),
      lastError: undefined,
      queuedRelPaths: [],
      conflicts: nextConflicts,
    };
    this.emitState(nextState);

    let buildSummary: SyncRunSummary['buildResult'];
    if (
      (options?.buildAfterSync ?? config.autoBuildOnSync) &&
      conflictList.length === 0
    ) {
      const buildOut = await this.build();
      buildSummary = {
        errors: buildOut.errors,
        warnings: buildOut.warnings,
        diagnostics: buildOut.diagnostics,
      };
    }

    return {
      status: this.getState().syncState,
      pushed,
      pulled,
      merged,
      createdInIde,
      createdOnDisk,
      deletedInIde,
      deletedOnDisk,
      conflicts: conflictList,
      queued: [],
      baseCommitSha,
      buildResult: buildSummary,
    };
  }

  /**
   * Triggers a real CODESYS build (`rebuild()` for `.project`, `check_all_pool_objects()` for `.library`)
   * and maps compiler errors/warnings to exact `.st` file lines.
   */
  public async build(timeoutMs = 60000): Promise<{
    mode: 'rebuild' | 'check_all_pool_objects';
    errors: number;
    warnings: number;
    diagnostics: EngineRuntimeState['diagnostics'];
  }> {
    const config = this.getConfig();
    const res = await this.transport.sendRequest<BuildResponseData>(
      'build',
      {},
      timeoutMs
    );

    if (!res.ok || !res.data) {
      const state = this.getState();
      state.lastError = res.error || 'CODESYS build request failed';
      this.emitState(state);
      throw new Error(state.lastError);
    }

    const objectMap = this.getObjectMap();
    const mapper = new DiagnosticMapper(this.workspaceRoot, config.sourceDir);
    const diagnostics = mapper.mapMessages(
      res.data.messages,
      objectMap.objectsByGuid
    );

    const state = this.getState();
    state.buildState = res.data.errors === 0 ? 'passed' : 'failed';
    state.buildErrors = res.data.errors;
    state.buildWarnings = res.data.warnings;
    state.diagnostics = diagnostics;
    state.lastBuildAt = new Date().toISOString();
    state.lastError = undefined;
    this.emitState(state);

    return {
      mode: res.data.mode,
      errors: res.data.errors,
      warnings: res.data.warnings,
      diagnostics,
    };
  }

  public async saveProject(createBackup = true): Promise<{ saved: boolean; backupDir?: string }> {
    const res = await this.transport.sendRequest<{ saved: boolean; backupDir?: string }>(
      'save_project',
      { createBackup },
      30000
    );
    if (!res.ok || !res.data) {
      throw new Error(res.error || 'Failed to save CODESYS project');
    }
    const state = this.getState();
    state.projectSaveState = res.data.saved ? 'saved' : state.projectSaveState;
    this.emitState(state);
    return res.data;
  }

  /**
   * Resolves a tracked 3-way conflict for a specific `.st` object (`accept-local`, `accept-remote`, or `merged-text`).
   */
  public async resolveConflict(
    relPathOrGuid: string,
    strategy: 'accept-local' | 'accept-remote' | 'merged-text',
    mergedText?: string
  ): Promise<SyncRunSummary> {
    const config = this.getConfig();
    const state = this.getState();
    const objectMap = this.getObjectMap();

    const conflict =
      state.conflicts[relPathOrGuid] ||
      Object.values(state.conflicts).find(
        (c) => c.guid === normalizeGuid(relPathOrGuid) || c.relPath === relPathOrGuid
      );

    if (!conflict) {
      throw new Error(`No active conflict found for "${relPathOrGuid}"`);
    }

    const entry = objectMap.objectsByGuid[conflict.guid];
    const baseGitPath = this.toBaselineGitPath(config, conflict.relPath);

    let chosenContent: string;
    if (strategy === 'accept-local') {
      chosenContent = conflict.localContent;
    } else if (strategy === 'accept-remote') {
      chosenContent = conflict.remoteContent;
    } else {
      if (mergedText === undefined) {
        throw new Error('mergedText is required when strategy is "merged-text"');
      }
      chosenContent = canonicalizeStFile(mergedText);
    }

    // Handle delete-modify / modify-delete resolution cleanly
    if (!chosenContent) {
      // Chosen resolution is deletion
      if (conflict.remoteContent && entry) {
        const delRes = await this.transport.sendRequest<ApplyChangesResponseData, ApplyChangesParams>(
          'apply_changes',
          {
            txId: `resolve-del-${Date.now()}`,
            updates: [],
            creates: [],
            deletes: [{ guid: conflict.guid, name: conflict.name }],
          }
        );
        if (!delRes.ok) {
          throw new Error(delRes.error || 'Failed deleting object in CODESYS during conflict resolution');
        }
      }
      this.deleteStFileFromDisk(config, conflict.relPath);
      delete objectMap.objectsByGuid[conflict.guid];
      saveObjectMap(this.workspaceRoot, objectMap);

      const updates = new Map<string, string | null>([
        [baseGitPath, null],
        [OBJECT_MAP_REL_PATH, `${JSON.stringify(objectMap, null, 2)}\n`],
      ]);
      const sha = this.gitStore.updatePartialBaseline(updates, {
        timestamp: new Date().toISOString(),
        note: `Resolved conflict (delete) ${conflict.relPath}`,
      });
      delete state.conflicts[conflict.relPath];
      state.baseCommitSha = sha;
      state.syncState = Object.keys(state.conflicts).length > 0 ? 'conflict' : 'synced';
      this.emitState(state);
      return this.sync();
    }

    // Chosen resolution keeps/updates content on both Disk and IDE
    this.writeStFileToDisk(config, conflict.relPath, chosenContent);

    if (strategy !== 'accept-remote' && entry) {
      const parsed = parseStProjection(chosenContent, {
        kind: entry.kind,
        name: entry.name,
        hasDeclaration: entry.hasDeclaration,
        hasImplementation: entry.hasImplementation,
      });
      const applyRes = await this.transport.sendRequest<ApplyChangesResponseData, ApplyChangesParams>(
        'apply_changes',
        {
          txId: `resolve-${Date.now()}`,
          updates: [
            {
              guid: conflict.guid,
              name: conflict.name,
              after: {
                declaration: entry.hasDeclaration ? parsed.declaration : undefined,
                implementation: entry.hasImplementation ? parsed.implementation : undefined,
              },
            },
          ],
          creates: [],
          deletes: [],
        }
      );
      if (!applyRes.ok) {
        throw new Error(applyRes.error || 'Failed applying conflict resolution to CODESYS');
      }
    }

    const updates = new Map<string, string | null>([[baseGitPath, chosenContent]]);
    const sha = this.gitStore.updatePartialBaseline(updates, {
      timestamp: new Date().toISOString(),
      note: `Resolved conflict (${strategy}) ${conflict.relPath}`,
    });

    delete state.conflicts[conflict.relPath];
    state.baseCommitSha = sha;
    state.syncState = Object.keys(state.conflicts).length > 0 ? 'conflict' : 'synced';
    this.emitState(state);

    return {
      status: state.syncState,
      pushed: strategy !== 'accept-remote' ? [conflict.relPath] : [],
      pulled: strategy === 'accept-remote' ? [conflict.relPath] : [],
      merged: strategy === 'merged-text' ? [conflict.relPath] : [],
      createdInIde: [],
      createdOnDisk: [],
      deletedInIde: [],
      deletedOnDisk: [],
      conflicts: Object.values(state.conflicts),
      queued: [],
      baseCommitSha: sha,
    };
  }

  /**
   * Scaffolds a new `.st` file on disk using standard IEC 61131-3 templates and optionally immediately syncs it into CODESYS.
   */
  public async createStObject(params: {
    name: string;
    kind: StObjectKind;
    containerPath?: string;
    parentName?: string;
    returnType?: string;
    declaration?: string;
    implementation?: string;
    syncImmediately?: boolean;
  }): Promise<{ relPath: string; absPath: string; syncSummary?: SyncRunSummary }> {
    const config = this.getConfig();
    const cleanContainer = (params.containerPath || '')
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '');

    const defaultTemplates = buildDefaultStTemplate(params);
    const hasDeclaration = params.kind !== 'ACTION';
    const hasImplementation =
      params.kind === 'PROGRAM' ||
      params.kind === 'FUNCTION_BLOCK' ||
      params.kind === 'FUNCTION' ||
      params.kind === 'ACTION' ||
      params.kind === 'METHOD';

    const stContent = formatStProjection({
      name: params.name,
      kind: params.kind,
      hasDeclaration,
      hasImplementation,
      declaration: params.declaration ?? defaultTemplates.declaration,
      implementation: params.implementation ?? defaultTemplates.implementation,
    });

    const fileName =
      params.kind === 'ACTION' && params.parentName
        ? `${params.parentName}.${params.name}.st`
        : `${params.name}.st`;

    const relPath = cleanContainer ? `${cleanContainer}/${fileName}` : fileName;
    const absPath = path.join(this.getSourceRoot(config), relPath);

    if (fs.existsSync(absPath)) {
      throw new Error(`ST file already exists at "${relPath}"`);
    }

    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, stContent, 'utf8');

    let syncSummary: SyncRunSummary | undefined;
    if (params.syncImmediately !== false) {
      syncSummary = await this.sync();
    }

    return { relPath, absPath, syncSummary };
  }

  public async deleteStObject(
    relPathOrGuid: string,
    syncImmediately = true
  ): Promise<{ deletedRelPath: string; syncSummary?: SyncRunSummary }> {
    const config = this.getConfig();
    const objectMap = this.getObjectMap();
    const entry =
      objectMap.objectsByGuid[normalizeGuid(relPathOrGuid)] ||
      Object.values(objectMap.objectsByGuid).find((e) => e.relPath === relPathOrGuid);

    const relPath = entry ? entry.relPath : relPathOrGuid;
    const absPath = path.join(this.getSourceRoot(config), relPath);
    if (fs.existsSync(absPath)) {
      fs.unlinkSync(absPath);
      removeEmptyParentDirs(absPath, this.getSourceRoot(config));
    }

    let syncSummary: SyncRunSummary | undefined;
    if (syncImmediately) {
      syncSummary = await this.sync();
    }

    return { deletedRelPath: relPath, syncSummary };
  }
}

function defaultReturnAssignmentForType(fnName: string, returnType: string): string {
  const upper = returnType.trim().toUpperCase();
  if (upper === 'BOOL') {
    return `${fnName} := FALSE;`;
  }
  if (upper === 'REAL' || upper === 'LREAL') {
    return `${fnName} := 0.0;`;
  }
  if (
    [
      'SINT',
      'INT',
      'DINT',
      'LINT',
      'USINT',
      'UINT',
      'UDINT',
      'ULINT',
      'BYTE',
      'WORD',
      'DWORD',
      'LWORD',
    ].includes(upper)
  ) {
    return `${fnName} := 0;`;
  }
  if (upper.startsWith('STRING')) {
    return `${fnName} := '';`;
  }
  if (upper.startsWith('WSTRING')) {
    return `${fnName} := "";`;
  }
  if (upper === 'TIME' || upper === 'LTIME') {
    return `${fnName} := T#0MS;`;
  }
  return `// Assign ${fnName} return value`;
}

function buildDefaultStTemplate(params: {
  name: string;
  kind: StObjectKind;
  returnType?: string;
}): { declaration: string; implementation: string } {
  switch (params.kind) {
    case 'PROGRAM':
      return {
        declaration: `PROGRAM ${params.name}\nVAR\nEND_VAR`,
        implementation: '',
      };
    case 'FUNCTION_BLOCK':
      return {
        declaration: `FUNCTION_BLOCK ${params.name}\nVAR_INPUT\nEND_VAR\nVAR_OUTPUT\nEND_VAR\nVAR\nEND_VAR`,
        implementation: '',
      };
    case 'FUNCTION': {
      const ret = params.returnType || 'BOOL';
      return {
        declaration: `FUNCTION ${params.name} : ${ret}\nVAR_INPUT\nEND_VAR\nVAR\nEND_VAR`,
        implementation: defaultReturnAssignmentForType(params.name, ret),
      };
    }
    case 'DUT':
      return {
        declaration: `TYPE ${params.name} :\nSTRUCT\n    Placeholder : INT;\nEND_STRUCT\nEND_TYPE`,
        implementation: '',
      };
    case 'GVL':
      return {
        declaration: `{attribute 'qualified_only'}\nVAR_GLOBAL\nEND_VAR`,
        implementation: '',
      };
    case 'ACTION':
      return {
        declaration: '',
        implementation: '// Action body',
      };
    default:
      return {
        declaration: `PROGRAM ${params.name}\nVAR\nEND_VAR`,
        implementation: '',
      };
  }
}
