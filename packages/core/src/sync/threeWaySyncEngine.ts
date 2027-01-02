import {GitPaused, snapshot, fingerprint, hasMarkers, checkMarkers, worktreeIdentity} from '../git/worktreeGuard';
import { checkGitEnvironment, GitEnvironmentReport } from '../git/gitEnvironment';
import { evaluateHeartbeatProtocol, inspectBridgeStatus, InspectBridgeOptions } from '../config/bridgeManager';
import {linkInspection} from '../diagnostics/inspectionLinks';
import { diagnose, environmentFindings } from '../diagnostics/projectDiagnosis';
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
  readStProjectionBytes,
  canonicalizeStFile,
  canonicalizeStSection,
  formatStProjection,
  normalizeGuid,
  parseStProjection,
} from '../codec/stFileCodec';
import { decodeNativeXml, parseNativeXmlSnapshot } from '../codec/nativeXmlCodec';
import { GitBaselineStore } from '../git/gitBaselineStore';
import { AgentTransport, FileQueueTransport } from '../transport/fileQueueTransport';
import { excludeWorkspaceRuntime, localChild } from '../config/workspaceSetup';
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
        result.set(relPath, readStProjectionBytes(fs.readFileSync(fullPath), relPath));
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

/** The bound project opened, but the existing ST baseline must stay untouched. */
export class ReadOnlyReconnectError extends Error {}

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

  // Only a creation made explicitly through this engine, with its original text,
  // can skip the external structure review. Never trust a path alone.
  private readonly requestedCreates = new Map<string,string>();

  private capture(files = walkStFiles(this.getSourceRoot())) {
    return snapshot(this.workspaceRoot,files);
  }

  private recheck(start:string, afterApply=false) {
    try {
      if (this.capture() !== start) throw new GitPaused('changed');
    } catch (error) {
      if (afterApply) throw new GitPaused('interrupted');
      throw error;
    }
  }

  // The editor, MCP and CLI may share a folder, but must not write concurrently.
  // Never steal a slow writer's lock. A crash leaves a visible recovery marker.
  private async exclusive<T>(operation: () => Promise<T>, checkGit=true): Promise<T> {
    const lock = path.join(this.workspaceRoot, '.codesys-anywhere', 'operation.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    const deadline = Date.now() + 10000;
    for (;;) {
      try {
        fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, started: new Date().toISOString() }), { flag: 'wx' });
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        if (Date.now() >= deadline) throw new Error('Workspace busy. Wait for the other client. After a crash, check operation.lock.');
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    try {
      if (checkGit) this.capture();
      return await operation();
    } catch (error) {
      if (error instanceof GitPaused) {
        const state=this.getState();
        // Never turn an interrupted IDE transaction into an automatic retry.
        if (state.gitPause?.reason!=='interrupted' || error.reason==='review') {
          const gitPause={reason:error.reason,review:error.review};
          if (state.syncState!=='git_paused' || JSON.stringify(state.gitPause)!==JSON.stringify(gitPause))
            this.emitState({...state,syncState:'git_paused',gitPause,lastError:error.message});
        }
      }
      throw error;
    } finally {
      fs.unlinkSync(lock);
    }
  }

  public onStateChanged(listener: (state: EngineRuntimeState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private emitState(state: EngineRuntimeState): EngineRuntimeState {
    if (state.syncState!=='git_paused') delete state.gitPause;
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
    localChild(this.workspaceRoot, next.sourceDir);
    if (patch.sourceDir && patch.sourceDir !== this.getConfig().sourceDir && this.gitStore.hasBaseline()) {
      throw new Error('Changing source directory requires a separate workspace.');
    }
    saveWorkspaceConfig(this.workspaceRoot, next);
    return next;
  }

  public getState(): EngineRuntimeState {
    const state = loadRuntimeState(this.workspaceRoot);
    if (state.lastBuildAt && (!state.builtProjectPath || state.builtProjectPath !== state.activeProjectPath ||
        state.builtBaseCommitSha !== state.baseCommitSha)) {
      state.buildState = 'stale';
      state.diagnostics = [];
      state.buildErrors = state.buildWarnings = 0;
    }
    return state;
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
    return localChild(this.workspaceRoot, cfg.sourceDir);
  }

  public sameProject(a: string, b: string): boolean {
    const mapper = this.getPathMapper();
    const key = (s: string) => {
      const normalized = path.normalize(mapper.toHostPath(s));
      return /^[a-z]:|^\\\\/i.test(this.getConfig().windowsWorkspacePath) || process.platform === 'win32'
        ? normalized.toLowerCase() : normalized;
    };
    return !!a && !!b && key(a) === key(b);
  }

  private failClosed(reason: string): never {
    this.emitState({ ...this.getState(), syncState: 'error', lastError: reason,
      buildState: 'stale', diagnostics: [], buildWarnings: 0, buildErrors: 0 });
    throw new Error(reason);
  }

  public async readIdeMessages() {
    const config = this.getConfig();
    if (!this.capabilities().stRead) throw new Error('Open the matching project first.');
    const expectedProjectPath = this.getPathMapper().toWindowsPath(config.projectFile);
    type Category = {category:string; issue?:string; errors?:number; warnings?:number; messages:import('../types').RawCodesysMessage[]};
    const result = await this.transport.sendRequest<{projectPath:string; categories:Category[]}>('read_messages',{expectedProjectPath});
    if (!result.ok || !result.data || !this.sameProject(expectedProjectPath,result.data.projectPath))
      throw new Error(result.error || 'Unable to verify the CODESYS message source.');
    const map = this.getObjectMap();
    const entries = this.sameProject(config.projectFile,map.projectFile) ? map.objectsByGuid : {};
    const mapper = new DiagnosticMapper(this.workspaceRoot,config.sourceDir);
    return result.data.categories.map(({messages,...category})=>({
      ...category, messages:mapper.mapMessages(messages,entries),
    }));
  }

  public async diagnoseProject() {
    const config = this.getConfig();
    const target = config.projectFile || this.getState().activeProjectPath || '';
    if (!target) throw new Error('Select a working copy first.');
    const before = this.getState().baseCommitSha;
    const caps = this.capabilities();
    let snapshot;
    let gap = caps.online ? 'Check open project and workspace target' : 'Bridge offline';
    if (caps.stRead) {
      try { snapshot = await this.inspectProject(); }
      catch (err) { gap = String(err); }
    }
    const state = this.presentationState();
    if (state.baseCommitSha !== before || config.projectFile !== this.getConfig().projectFile ||
        (state.activeProjectPath && !this.sameProject(target, state.activeProjectPath))) {
      throw new Error('Workspace changed or target mismatch. Review the workspace before retrying.');
    }
    const report = diagnose(state, target, snapshot, gap);
    if (caps.git && !caps.git.available) {
      report.findings.push({
        code: 'GIT_ENVIRONMENT',
        severity: 'error',
        evidence: [caps.git.status, caps.git.detectedUnrefreshedPath, caps.git.message].filter(Boolean).join(' · '),
        manual: caps.git.nextStep,
      });
    }
    if (caps.bridgeStatus) {
      const b = caps.bridgeStatus;
      if (b.state === 'incompatible') {
        report.findings.push({
          code: 'BRIDGE_INCOMPATIBLE',
          severity: 'error',
          evidence: `Client ${b.clientVersion} · Deployed ${b.deployedVersion || '—'} · Running ${b.runningVersion || '—'} · ${b.compatibilityReasons.join(' ')}`,
          manual: b.nextStep,
        });
      } else if (b.state === 'restart_required') {
        report.findings.push({
          code: 'BRIDGE_RESTART_REQUIRED',
          severity: 'review',
          evidence: `Deployed ${b.deployedVersion || '—'} · Running ${b.runningVersion || '—'}`,
          manual: b.nextStep,
        });
      } else if (b.state === 'update_available') {
        report.findings.push({
          code: 'BRIDGE_UPDATE_AVAILABLE',
          severity: 'info',
          evidence: `Client ${b.clientVersion} · Deployed ${b.deployedVersion || '—'} · Running ${b.runningVersion || '—'}`,
          manual: b.nextStep,
        });
      } else if (b.state === 'not_deployed') {
        report.findings.push({
          code: 'BRIDGE_NOT_DEPLOYED',
          severity: 'review',
          evidence: b.targetBridgeDir,
          manual: b.nextStep,
        });
      }
    }
    if (caps.stRead) {
      try {
        const messages = await this.readIdeMessages();
        report.findings.unshift(...environmentFindings(messages, snapshot));
        for (const category of messages) {
          if (category.issue) {
            report.findings.push({code:'LIMITED_READ',severity:'review',evidence:category.category + ' ' + category.issue,manual:'Check the IDE Messages view.'});
            continue;
          }
          const groups = new Map<string,typeof category.messages>();
          for (const m of category.messages) {
            const key = [m.severity,m.code || '—',m.objectName || m.relPath || '—'].join(' · ');
            const rows = groups.get(key) ?? [];
            rows.push(m);
            groups.set(key,rows);
          }
          for (const [key,rows] of groups) {
            const examples = rows.slice(0,2).map(m => (m.relPath || m.objectName || '?') + ':' + m.line + ' ' + m.message);
            report.findings.push({code:'IDE_MESSAGES',severity:'review',
              evidence:[category.category + ' · ' + key + ' × ' + rows.length,...examples].join('\n'),
              manual:rows[0].code === 'C0046'
                ? 'Check declaration, GVL qualification and library resolution. Trace task calls before changing shared POUs.'
                : 'Check the IDE Messages view.'});
          }
        }
      } catch (err) {
        report.findings.unshift(...environmentFindings([], snapshot));
        report.findings.push({code:'LIMITED_READ',severity:'review',evidence:String(err),manual:'Check the IDE Messages view.'});
      }
    }
    return report;
  }

  public async inspectProject(section?: string, related = false, libraryDetails = false) {
    const target = this.getConfig().projectFile || this.getState().activeProjectPath;
    if (!target || !this.transport.getHeartbeat()?.projectOpen) throw new Error('Open the configured copy in CODESYS first.');
    const expectedProjectPath = this.getPathMapper().toWindowsPath(target);
    const result = await this.transport.sendRequest<import('../types').Inspection>('inspect_project', {expectedProjectPath, libraryDetails, ...(section==='tree' ? {treeOnly:true} : {})});
    if (!result.ok || !result.data) throw new Error(result.error || 'Restart the updated Bridge.');
    const report = result.data;
    if (!this.sameProject(expectedProjectPath, report.projectPath)) throw new Error('Unexpected project. Reconnect.');
    if (related) {
      const map = this.getObjectMap();
      linkInspection(report, this.sameProject(report.projectPath,map.projectFile)
        ? Object.values(map.objectsByGuid) : undefined);
    }
    if (section) {
      if (!Object.prototype.hasOwnProperty.call(report.sections, section)) throw new Error('Unknown inspection section');
      report.sections = {[section]: report.sections[section]};
    }
    return report;
  }

  private guardWriteVersion() {
    const hb = this.transport.getHeartbeat();
    if (hb) {
      const compat = evaluateHeartbeatProtocol(hb);
      if (!compat.protocolCompatible || hb.writeCompatible !== true) {
        throw new Error('Read-only IDE. Inspect the project or check the Bridge version before syncing.');
      }
    }
  }

  public capabilities(options?: InspectBridgeOptions & { git?: GitEnvironmentReport }) {
    const hb = options?.heartbeat !== undefined ? options.heartbeat : this.transport.getHeartbeat();
    const target = this.getConfig().projectFile;
    const bound = !!target && !!hb?.openProjectPath && this.sameProject(target, hb.openProjectPath);
    const bridgeStatus = inspectBridgeStatus(this.workspaceRoot, { ...options, heartbeat: hb });
    const git = options?.git ?? checkGitEnvironment({ workspaceRoot: this.workspaceRoot });
    const ready =
      bound &&
      !!hb?.projectOpen &&
      hb.plcOnline === false &&
      hb.writeCompatible === true &&
      bridgeStatus.protocolCompatible;
    return { online: !!hb, ide: hb?.codesysVersion, bridge: hb?.agentVersion,
      plcProbe: hb?.plcProbe, project: hb?.openProjectPath, targetMatches: bound, stRead: bound && !!hb?.projectOpen, stWriteEligible: ready,
      configurationWrite: false, physicalControl: false,
      bridgeStatus,
      git,
      manual: ready ? 'Check baseline and conflicts before writing. Edit configuration in CODESYS.'
        : !bridgeStatus.protocolCompatible && hb ? bridgeStatus.nextStep
        : !git.available ? git.nextStep
        : 'Check Bridge, SP15 build, open project and PLC logout in CODESYS. No automatic write authorization.' };
  }

  public async checkIntegrity() {
    return this.exclusive(async () => {
      const config = this.getConfig();
      const expectedProjectPath = this.boundProject();
      const res = await this.transport.sendRequest<ReadObjectsResponseData>('read_objects', {expectedProjectPath});
      if (!res.ok || !res.data?.projectOpen) throw new Error(res.error || 'Open the workspace project in CODESYS.');
      this.assertProject(expectedProjectPath, res.data.openProjectPath);
      const base = this.gitStore.readBaselineFiles();
      const entries = this.getObjectMap().objectsByGuid;
      const seen = new Set<string>();
      const ideChanges: string[] = [];
      for (const obj of res.data.objects) {
        const id = normalizeGuid(obj.guid);
        const entry = entries[id];
        if (seen.has(id) || !entry || entry.name !== obj.name || entry.kind !== obj.kind ||
            base.get(this.toBaselineGitPath(config, entry.relPath)) !== canonicalizeStFile(formatStProjection(obj))) {
          ideChanges.push(entry?.relPath || id);
        }
        seen.add(id);
      }
      for (const [id, entry] of Object.entries(entries)) if (!seen.has(id)) ideChanges.push(entry.relPath);
      const localChanges = this.computeLocalPendingRelPaths(config, base);
      const conflicts = Object.keys(this.getState().conflicts);
      const matches = seen.size > 0 && !ideChanges.length && !localChanges.length && !conflicts.length;
      return { matches, scope: 'Saved ST files, baseline and IDE text by GUID only', objects: seen.size,
        ideChanges, localChanges, conflicts, checkedAt: new Date().toISOString(),
        manual: matches ? 'Review configuration separately in CODESYS.' : 'Review differences before syncing. No repairs performed.' };
    }, false);
  }

  private boundProject(): string {
    const state = this.getState();
    const map = this.getObjectMap();
    const config = this.getConfig();
    const target = config.projectFile || map.projectFile;
    const sha = this.gitStore.getBaselineCommitSha();
    if (!sha || state.baseCommitSha !== sha || !state.activeProjectPath ||
        !this.sameProject(target, map.projectFile) || !this.sameProject(target, state.activeProjectPath) ||
        this.gitStore.readBaselineFiles().get(OBJECT_MAP_REL_PATH) !== JSON.stringify(map, null, 2) + '\n') {
      this.failClosed('BASELINE_MISMATCH: preserve local edits and import into a new workspace.');
    }
    return this.getPathMapper().toWindowsPath(target);
  }

  private assertProject(expected: string, actual: string): void {
    if (!this.sameProject(expected, actual)) {
      this.failClosed('PROJECT_MISMATCH: reconnect the workspace to the expected CODESYS project.');
    }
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
    const absPath = localChild(this.getSourceRoot(config), relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    this.echoGuard.recordDiskWrite(relPath, content);
    const tmpPath = `${absPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, absPath);
  }

  private deleteStFileFromDisk(config: WorkspaceConfig, relPath: string): void {
    const absPath = localChild(this.getSourceRoot(config), relPath);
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
   * Direct project open/switch via the CODESYS Bridge (`projects.open(...)`),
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
    return this.exclusive(() => this.openCurrent(projectFileOrPath, options));
  }

  private async openCurrent(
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

    if (!/\.(project|library)$/i.test(projectFileOrPath)) throw new Error('Choose a .project or .library file.');
    const local = path.relative(this.workspaceRoot, mapper.toHostPath(windowsProjectPath));
    if (local.startsWith('..') || path.isAbsolute(local)) {
      throw new Error('Import an external project with Get Started before opening it.');
    }
    localChild(this.workspaceRoot, local);
    const hasBase = this.gitStore.hasBaseline();
    if (!hasBase && (this.getState().baseCommitSha || this.getObjectMap().projectFile)) {
      this.failClosed('BASELINE_MISMATCH: missing Git reference. Import into a new workspace.');
    }
    const resume = hasBase && this.sameProject(this.boundProject(), windowsProjectPath);
    if (!resume && (this.computeLocalPendingRelPaths(config).length ||
        Object.keys(this.getState().conflicts).length)) {
      throw new Error('Unsynced ST files or conflicts. Sync them first or import into a new workspace.');
    }
    const res = await this.transport.sendRequest<OpenProjectResponseData, OpenProjectParams>(
      'open_project',
      {
        projectPath: windowsProjectPath,
        saveCurrentIfDirty: options?.saveCurrentIfDirty ?? false,
        forceCloseDirty: options?.forceCloseDirty ?? false,
      },
      options?.timeoutMs ?? 120000
    );

    if (!res.ok || !res.data) {
      const state = this.getState();
      state.syncState = 'error';
      state.lastError = res.error || 'Failed to open project in CODESYS';
      this.emitState(state);
      throw new Error(state.lastError);
    }

    this.assertProject(windowsProjectPath, res.data.openProjectPath);
    // Reconnecting must preserve offline edits, even when the bridge has restarted.
    if (resume) {
      const heartbeat=this.transport.getHeartbeat();
      if (heartbeat?.writeCompatible===false)
        throw new ReadOnlyReconnectError('Opened in read-only mode. Inspect configuration or check ST integrity. Automatic sync is disabled.');
      if (heartbeat?.writeCompatible!==true) throw new Error('Unable to confirm Bridge compatibility after opening the project.');
      const syncSummary = await this.syncCycle({ saveProject: false, buildAfterSync: false });
      return { openResult: res.data, syncSummary };
    }
    const relProject = local.replace(/\\/g, '/');
    const syncSummary = await this.initializeCurrent({
      projectFile: relProject,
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
   * from either a live CODESYS Bridge (`read_objects`) or an offline `.export` XML snapshot file.
   */
  public async initializeFromIde(options?: {
    projectFile?: string;
    snapshotXmlPath?: string;
    overwriteDisk?: boolean;
    cleanStaleDiskFiles?: boolean;
  }): Promise<SyncRunSummary> {
    return this.exclusive(() => this.initializeCurrent(options));
  }

  private async initializeCurrent(options?: {
    projectFile?: string;
    snapshotXmlPath?: string;
    overwriteDisk?: boolean;
    cleanStaleDiskFiles?: boolean;
  }): Promise<SyncRunSummary> {
    const config = this.getConfig();
    if (options?.projectFile) config.projectFile = options.projectFile;
    const sourceRoot = this.getSourceRoot(config);
    fs.mkdirSync(sourceRoot, { recursive: true });

    // Never discard a local file, deletion or unresolved conflict on export.
    const exportStart = this.capture();
    const previousSha = this.gitStore.getBaselineCommitSha();
    if (previousSha) this.boundProject();
    if (this.computeLocalPendingRelPaths(config).length || Object.keys(this.getState().conflicts).length) {
      throw new Error('Uncommitted ST differences. Sync or choose an empty workspace.');
    }

    let liveObjects: AgentLiveObjectDto[] = [];
    let xmlFormat = config.xmlFormatPreference;
    let projectDirty = false;
    let projectSaveStamp: string | undefined;
    let activeProjectPath = config.projectFile;

    if (options?.snapshotXmlPath) {
      const xmlText = decodeNativeXml(fs.readFileSync(options.snapshotXmlPath));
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
      const expected = config.projectFile ? this.getPathMapper(config).toWindowsPath(config.projectFile) : undefined;
      const readRes = await this.transport.sendRequest<ReadObjectsResponseData>('read_objects', { expectedProjectPath: expected });
      if (!readRes.ok || !readRes.data) {
        const state = this.getState();
        state.syncState = 'error';
        state.lastError = readRes.error || 'Unable to read objects from CODESYS Bridge';
        this.emitState(state);
        throw new Error(state.lastError);
      }
      if (!readRes.data.projectOpen) {
        throw new Error(
          'No project is currently open in CODESYS. Use openAndInitializeProject() or open a .project/.library first.'
        );
      }
      if (expected) this.assertProject(expected, readRes.data.openProjectPath);
      liveObjects = readRes.data.objects;
      xmlFormat = readRes.data.xmlFormat || xmlFormat;
      projectDirty = readRes.data.projectDirty;
      projectSaveStamp = readRes.data.projectSaveStamp ?? undefined;
      activeProjectPath = readRes.data.openProjectPath;
    }

    this.recheck(exportStart);
    if (this.gitStore.getBaselineCommitSha() !== previousSha || this.computeLocalPendingRelPaths(config).length) {
      throw new Error('Workspace changed during export. Stopped before replacing ST files.');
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

      const absPath = localChild(this.getSourceRoot(config), relPath);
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
    if (options?.projectFile) this.updateConfig({ projectFile: options.projectFile });
    saveObjectMap(this.workspaceRoot, manifest);
    baselineFiles.set(OBJECT_MAP_REL_PATH, `${JSON.stringify(manifest, null, 2)}\n`);

    const baseCommitSha = this.gitStore.writeFullBaseline(baselineFiles, {
      timestamp: new Date().toISOString(),
      projectFile: manifest.projectFile,
      objectCount: Object.keys(objectsByGuid).length,
      note: 'Initial CODESYS Anywhere baseline',
    });
    // An optional Git hygiene step must not interrupt a completed baseline transaction.
    try { excludeWorkspaceRuntime(this.workspaceRoot, manifest.projectFile, false); }
    catch { /* Read-only repositories and linked worktrees retain their own rules. */ }

    const nextState: EngineRuntimeState = {
      version: 1,
      buildState: 'never_built',
      diagnostics: [],
      buildErrors: 0,
      buildWarnings: 0,
      syncState: 'synced',
      projectSaveStamp,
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

  public building = false;

  private displayedBase?: {sha: string; files: Map<string,string>};

  public presentationState(hb = this.transport.getHeartbeat()): EngineRuntimeState {
    const state = this.getState();
    if (hb?.projectOpen && state.activeProjectPath &&
        this.sameProject(state.activeProjectPath, hb.openProjectPath)) {
      state.projectSaveState = hb.projectDirty ? 'unsaved_in_memory' : 'saved';
    }
    // A prior process may have stored "synced" during a Git merge.
    // Inspect without mutating the persisted pause or triggering Bridge writes.
    try {
      worktreeIdentity(this.workspaceRoot,true);
      const config = this.getConfig();
      const disk = walkStFiles(this.getSourceRoot(config));
      for (const text of disk.values()) checkMarkers(text);
      if (state.baseCommitSha) {
        if (this.displayedBase?.sha !== state.baseCommitSha) {
          const files = this.gitStore.readBaselineFiles();
          if (this.gitStore.getBaselineCommitSha() !== state.baseCommitSha) throw new Error('Baseline changed');
          this.displayedBase = {sha: state.baseCommitSha, files};
        }
        const base = this.displayedBase.files;
        state.queuedRelPaths = this.computeLocalPendingRelPaths(config, base, disk);
        if (this.hasMarkedBase(config,base)) throw new GitPaused('baseline');
      }
    } catch (error) {
      const pause = error instanceof GitPaused ? error : new GitPaused('unavailable');
      state.syncState = 'git_paused';
      state.gitPause = {reason:pause.reason};
      state.lastError = pause.message;
    }
    return state;
  }

  private hasMarkedBase(config:WorkspaceConfig, files:Map<string,string>) {
    for (const [name,text] of files)
      if (this.fromBaselineGitPath(config,name) && hasMarkers(text)) return true;
    return false;
  }

  private computeLocalPendingRelPaths(config: WorkspaceConfig, snapshot?: Map<string,string>,
      diskFiles = walkStFiles(this.getSourceRoot(config))): string[] {
    const baseRawFiles = snapshot ?? this.gitStore.readBaselineFiles();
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
    automatic?: boolean;
    reviewToken?: string;
    currentDirtyBuffers?: () => Set<string>;
    saveProject?: boolean;
    buildAfterSync?: boolean;
    timeoutMs?: number;
  }): Promise<SyncRunSummary> {
    // syncCycle takes its own snapshot before the asynchronous Bridge read.
    return this.exclusive(() => this.syncCycle(options),false);
  }

  private async syncCycle(options?: Parameters<ThreeWaySyncEngine['sync']>[0], explicitDelete?:string): Promise<SyncRunSummary> {
    this.guardWriteVersion();
    const config = this.getConfig();
    if (options?.automatic && this.getState().gitPause?.reason==='interrupted') throw new GitPaused('interrupted');
    const diskRawFiles = walkStFiles(this.getSourceRoot(config));
    const start = this.capture(diskRawFiles);
    // A reviewer is approving this particular plan, never a future sync
    // with a different checkout or a different IDE snapshot.
    if (options?.reviewToken && this.getState().gitPause?.review?.token!==options.reviewToken)
      throw new GitPaused('changed');
    if (!this.gitStore.hasBaseline()) {
      if (this.getState().baseCommitSha || this.getObjectMap().projectFile) {
        this.failClosed('BASELINE_MISMATCH: missing Git reference. Import into a new workspace.');
      }
      // Auto-bootstrap if no baseline exists yet and agent is reachable
      if (this.transport.isAgentOnline()) {
        if (!config.projectFile) throw new Error('Open a project before syncing.');
        await this.initializeCurrent({ overwriteDisk: false });
        return this.syncCycle(options);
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
        message: 'Bridge offline and workspace baseline not initialized yet.',
      };
    }

    const expectedProjectPath = this.boundProject();
    if (options?.reviewToken && !this.transport.isAgentOnline()) throw new GitPaused('changed');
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
        message: `CODESYS Bridge offline; ${queued.length} file(s) queued safely on disk.`,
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
      { expectedProjectPath },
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

    if (readRes.data.projectOpen) this.assertProject(expectedProjectPath, readRes.data.openProjectPath);
    if (readRes.data.plcOnline == null) this.failClosed('PLC_STATUS_UNKNOWN: cannot confirm offline status.');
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
    if (!fs.existsSync(this.getSourceRoot(config)) && Object.keys(objectMap.objectsByGuid).length)
      throw new GitPaused('unavailable');
    const baseRawFiles = this.gitStore.readBaselineFiles();
    const recovering = this.hasMarkedBase(config,baseRawFiles);
    if (recovering && options?.automatic) throw new GitPaused('baseline');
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

    for (const rel of diskRawFiles.keys()) {
      const guid=mappedRelPathsLower.get(rel.toLowerCase());
      if (guid && objectMap.objectsByGuid[guid].relPath!==rel) throw new GitPaused('ambiguous');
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
    const dirtyBuffers = options?.currentDirtyBuffers?.() ?? options?.dirtyBufferRelPaths ?? new Set<string>();
    // A push alone marks the IDE dirty. Only defer when the IDE actually diverged
    // from the last baseline. Never import unsaved IDE edits on an automatic pass.
    const protectIde = options?.automatic && readRes.data.projectDirty;
    const defer = (): SyncRunSummary => {
      const queued = this.computeLocalPendingRelPaths(config, baseRawFiles);
      this.emitState({ ...prevState, queuedRelPaths: queued,
        projectSaveState: readRes.data!.projectDirty ? 'unsaved_in_memory' : 'saved' });
      return { waitingForSave: true, status: prevState.syncState, pushed: [], pulled: [], merged: [], queued,
        createdInIde: [], createdOnDisk: [], deletedInIde: [], deletedOnDisk: [],
        conflicts: Object.values(prevState.conflicts), message: 'Waiting for unsaved edits.' };
    };
    if (options?.automatic && dirtyBuffers.size) return defer();
    if (protectIde && ideByGuid.size !== Object.keys(objectMap.objectsByGuid).length) return defer();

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

      // Only replace legacy markers if the IDE still matches that exact
      // baseline, or both sides already agree on the clean resolution.
      if (baseText !== undefined && hasMarkers(baseText)) {
        if (diskText === undefined || (ideText !== baseText && ideText !== diskText))
          throw new GitPaused('baseline');
      } else if (ideText !== undefined) checkMarkers(ideText);

      if (protectIde && ideText !== baseText) return defer();

      // Case 1: Deleted on Disk
      if (diskText === undefined && baseText !== undefined) {
        if (ideText === undefined) {
          // Deleted on both sides -> converge deletion
          delete nextObjectsByGuid[guid];
          baselineUpdates.set(baseGitPath, null);
          continue;
        }
        if (ideText === baseText) {
          deletesToIde.push({ guid, name: entry.name, expectedBefore:{
            declaration:entry.hasDeclaration ? ideObj?.declaration : undefined,
            implementation:entry.hasImplementation ? ideObj?.implementation : undefined,
          } });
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
    const additions = new Map<string,string>();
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

      checkMarkers(stContent);
      additions.set(relPath,stContent);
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

    // No changes on either side until the entire plan has passed review.
    this.recheck(start);
    if (dirtyBuffers.size || options?.currentDirtyBuffers?.().size) {
      if (options?.automatic) return defer();
      throw new GitPaused('changed');
    }
    const remove=deletesToIde.map(d=>objectMap.objectsByGuid[d.guid].relPath);
    const create=createsToIde.map(c=>c.relPath);
    const external=create.some(rel=>this.requestedCreates.get(rel)!==diskRawFiles.get(rel));
    // A rename becomes delete + create. Keep the existing GUID until review.
    // The token includes the full IDE read, even when other rows conflict.
    if (external || remove.some(rel=>rel!==explicitDelete)) {
      const token=fingerprint([start,prevState.baseCommitSha,expectedProjectPath,create,remove,
        [...ideByGuid.entries()].sort(([a],[b])=>a.localeCompare(b))]);
      if (options?.automatic || options?.reviewToken!==token)
        throw new GitPaused('review',{token,create,remove});
    } else if (options?.reviewToken) {
      throw new GitPaused('changed');
    }
    for (const update of updatesToIde) {
      checkMarkers(update.after.declaration||'');
      checkMarkers(update.after.implementation||'');
    }

    // 4. Send mutations to CODESYS Bridge if any updates/creates/deletes exist
    let projectDirtyAfterApply = readRes.data.projectDirty;
    let projectSavedAfterApply = !readRes.data.projectDirty;

    if (
      updatesToIde.length > 0 ||
      createsToIde.length > 0 ||
      deletesToIde.length > 0
    ) {
      const txId = `tx-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;


      const applyRes = await this.transport.sendRequest<
        ApplyChangesResponseData,
        ApplyChangesParams
      >(
        'apply_changes',
        {
          txId,
          expectedProjectPath,
          updates: updatesToIde,
          creates: createsToIde,
          deletes: deletesToIde,
          saveProject: false,
          createBackup: true,
        },
        options?.timeoutMs ?? 45000
      );

      this.recheck(start,true);
      if (options?.currentDirtyBuffers?.().size) throw new GitPaused('interrupted');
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

      if (!applyRes.data.readBackVerified || applyRes.data.txId !== txId) {
        this.failClosed('Bridge could not verify this transaction. Reconcile before retrying.');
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
        if (!create.includes(created.relPath) ||
            fs.readFileSync(localChild(this.getSourceRoot(config),created.relPath),'utf8')!==diskRawFiles.get(created.relPath))
          throw new GitPaused('interrupted');
        this.writeStFileToDisk(config, created.relPath, canonical);
        this.requestedCreates.delete(created.relPath);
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

    for (const [rel,content] of additions) {
      if (fs.existsSync(localChild(this.getSourceRoot(config),rel))) throw new GitPaused('interrupted');
      this.writeStFileToDisk(config,rel,content);
    }

    // 5. Apply pure pulls & disk deletions (verifying disk file wasn't edited mid-flight!)
    for (const [relPath, writeJob] of pendingDiskWrites.entries()) {
      if (writeJob.mode !== 'pull') {
        continue;
      }
      const absFile = localChild(this.getSourceRoot(config), relPath);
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
      const absFile = localChild(this.getSourceRoot(config), delRelPath);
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
    if ((hadCodeMutation || conflictList.length) && nextBuildState !== 'never_built') {
      nextBuildState = 'stale';
    }

    const nextState: EngineRuntimeState = {
      ...currentState,
      syncState: conflictList.length > 0 ? 'conflict' : 'synced',
      projectSaveStamp: readRes.data.projectSaveStamp ?? undefined,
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
    const finishState = nextState.syncState;
    const wantSave = options?.saveProject ?? (config.autoSaveProject && !projectSavedAfterApply);
    const wantBuild = options?.buildAfterSync ?? config.autoBuildOnSync;
    if (!conflictList.length && (wantSave || wantBuild)) nextState.syncState = 'syncing';
    this.emitState(nextState);
    if ((wantSave || wantBuild) && !conflictList.length && this.computeLocalPendingRelPaths(config).length) {
      this.failClosed('New changes during sync. Sync again before building or saving.');
    }

    let buildSummary: SyncRunSummary['buildResult'];
    if (
      wantBuild &&
      conflictList.length === 0
    ) {
      const buildOut = await this.buildCurrent();
      buildSummary = {
        errors: buildOut.errors,
        warnings: buildOut.warnings,
        diagnostics: buildOut.diagnostics,
      };
    }

    if (wantSave && !conflictList.length &&
        (!buildSummary || buildSummary.errors === 0)) {
      if (this.gitStore.getBaselineCommitSha() !== baseCommitSha ||
          this.computeLocalPendingRelPaths(config).length) {
        this.failClosed('Workspace changed during sync. Aborted save.');
      }
      await this.saveCurrent(true, true);
    }
    if (nextState.syncState === 'syncing') {
      this.emitState({ ...this.getState(), syncState: finishState });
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
    return this.exclusive(() => this.buildCurrent(timeoutMs));
  }

  private async buildCurrent(timeoutMs = 60000): Promise<{
    mode: 'rebuild' | 'check_all_pool_objects';
    errors: number;
    warnings: number;
    diagnostics: EngineRuntimeState['diagnostics'];
  }> {
    const config = this.getConfig();
    const hb = this.transport.getHeartbeat();
    if (hb && !evaluateHeartbeatProtocol(hb).protocolCompatible) {
      throw new Error('Read-only IDE. Inspect the project or check the Bridge version before building.');
    }
    const expectedProjectPath = this.boundProject();
    if (Object.keys(this.getState().conflicts).length || this.computeLocalPendingRelPaths(config).length) {
      throw new Error('Sync local changes and resolve conflicts before building.');
    }
    const base = this.getState().baseCommitSha;
    this.building = true;
    const res = await this.transport.sendRequest<BuildResponseData>(
      'build',
      { expectedProjectPath },
      timeoutMs
    ).finally(() => { this.building = false; });

    if (!res.ok || !res.data) {
      this.failClosed(res.error || 'CODESYS build request failed');
    }

    const objectMap = this.getObjectMap();
    this.assertProject(expectedProjectPath, res.data.projectPath);
    if (base !== this.getState().baseCommitSha || this.computeLocalPendingRelPaths(config).length) {
      this.failClosed('Workspace changed during build.');
    }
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
    state.builtProjectPath = state.activeProjectPath;
    state.builtBaseCommitSha = base;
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
    return this.exclusive(() => this.saveCurrent(createBackup));
  }

  private async saveCurrent(createBackup = true, synced = false): Promise<{ saved: boolean; backupDir?: string }> {
    const expectedProjectPath = this.boundProject();
    if (Object.keys(this.getState().conflicts).length || this.computeLocalPendingRelPaths(this.getConfig()).length) {
      throw new Error('Resolve conflicts and sync local changes before saving the CODESYS project.');
    }
    worktreeIdentity(this.workspaceRoot);
    const res = await this.transport.sendRequest<{ saved: boolean; backupDir?: string; projectSaveStamp?: string | null }>(
      'save_project',
      { createBackup, expectedProjectPath },
      30000
    );
    if (!res.ok || !res.data) {
      throw new Error(res.error || 'Failed to save CODESYS project');
    }
    const state = this.getState();
    // Only a save following a sync is known to match the ST baseline.
    if (synced && res.data.saved && res.data.projectSaveStamp) state.projectSaveStamp = res.data.projectSaveStamp;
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
    mergedText?: string,
    checkEditor?: (current: ConflictRecord) => void
  ): Promise<SyncRunSummary> {
    return this.exclusive(() => this.resolveCurrent(relPathOrGuid, strategy, mergedText, checkEditor));
  }

  private async resolveCurrent(
    relPathOrGuid: string,
    strategy: 'accept-local' | 'accept-remote' | 'merged-text',
    mergedText?: string,
    checkEditor?: (current: ConflictRecord) => void
  ): Promise<SyncRunSummary> {
    const config = this.getConfig();
    const state = this.getState();
    const objectMap = this.getObjectMap();

    const expectedProjectPath = this.boundProject();
    const conflict =
      state.conflicts[relPathOrGuid] ||
      Object.values(state.conflicts).find(
        (c) => c.guid === normalizeGuid(relPathOrGuid) || c.relPath === relPathOrGuid
      );

    if (!conflict) {
      throw new Error(`No active conflict found for "${relPathOrGuid}"`);
    }

    const entry = objectMap.objectsByGuid[conflict.guid];
    this.guardWriteVersion();
    const baseGitPath = this.toBaselineGitPath(config, conflict.relPath);

    if (!entry || entry.relPath !== conflict.relPath) throw new Error('Object mapping changed. Sync again.');
    const resolutionStart=this.capture();
    const checkLocal = (applied=false) => {
      this.recheck(resolutionStart,applied);
      checkEditor?.(conflict);
      const raw = walkStFiles(this.getSourceRoot(config)).get(conflict.relPath);
      if (conflict.reason === 'delete_modify' ? raw !== undefined :
          raw === undefined || canonicalizeStFile(raw) !== conflict.localContent) {
        throw new Error('Local source changed. Sync and review again.');
      }
    };
    checkLocal();
    const read = await this.transport.sendRequest<ReadObjectsResponseData>('read_objects', {expectedProjectPath});
    if (!read.ok || !read.data?.projectOpen || read.data.plcOnline !== false) {
      throw new Error(read.error || 'Cannot verify offline CODESYS project.');
    }
    this.assertProject(expectedProjectPath, read.data.openProjectPath);
    const live = read.data.objects.find(o => normalizeGuid(o.guid) === conflict.guid);
    if (conflict.reason === 'modify_delete' ? !!live :
        !live || canonicalizeStFile(formatStProjection(live)) !== conflict.remoteContent) {
      throw new Error('CODESYS source changed. Sync and review again.');
    }
    checkLocal();
    const expectedBefore = { declaration: live?.hasDeclaration ? live.declaration : undefined,
      implementation: live?.hasImplementation ? live.implementation : undefined };
    state.buildState = 'stale';
    state.diagnostics = [];
    if (strategy !== 'accept-remote') state.projectSaveState = 'unsaved_in_memory';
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

    checkMarkers(chosenContent);
    // Handle delete-modify / modify-delete resolution cleanly
    if (strategy === 'merged-text' && (!chosenContent.trim() || /^(?:<{7}|={7}|>{7}|\|{7})/m.test(chosenContent))) {
      throw new Error('Empty result or unresolved merge markers.');
    }
    if (!live && strategy !== 'accept-remote') {
      throw new Error('Object deleted in CODESYS. Preserve local text separately and recreate explicitly.');
    }
    if (!live || (conflict.reason === 'delete_modify' && strategy === 'accept-local')) {
      // Chosen resolution is deletion
      if (live) {
        const txId = 'resolve-del-' + Date.now();
        const delRes = await this.transport.sendRequest<ApplyChangesResponseData, ApplyChangesParams>(
          'apply_changes',
          {
            expectedProjectPath,
            txId,
            updates: [],
            creates: [],
            deletes: [{ guid: conflict.guid, name: conflict.name, expectedBefore }],
          }
        );
        if (!delRes.ok || !delRes.data?.readBackVerified || delRes.data.txId !== txId ||
            !delRes.data.deletedGuids.some(g => normalizeGuid(g) === conflict.guid)) {
          throw new Error(delRes.error || 'Failed deleting object in CODESYS during conflict resolution');
        }
      }
      checkLocal(!!live);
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
      return this.syncCycle();
    }

    // Chosen resolution keeps/updates content on both Disk and IDE


    if (strategy !== 'accept-remote' && entry) {
      const parsed = parseStProjection(chosenContent, {
        kind: entry.kind,
        name: entry.name,
        hasDeclaration: entry.hasDeclaration,
        hasImplementation: entry.hasImplementation,
      });
      const txId = 'resolve-' + Date.now();
      const applyRes = await this.transport.sendRequest<ApplyChangesResponseData, ApplyChangesParams>(
        'apply_changes',
        {
          expectedProjectPath,
          txId,
          updates: [
            {
              guid: conflict.guid,
              name: conflict.name,
              expectedBefore,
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
      if (!applyRes.ok || !applyRes.data?.readBackVerified || applyRes.data.txId !== txId ||
          !applyRes.data.updatedGuids.some(g => normalizeGuid(g) === conflict.guid)) {
        throw new Error(applyRes.error || 'Failed applying conflict resolution to CODESYS');
      }
    }

    checkLocal(strategy!=='accept-remote');
    this.writeStFileToDisk(config, conflict.relPath, chosenContent);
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
    return this.exclusive(() => this.createCurrent(params));
  }

  private async createCurrent(params: {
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
    this.guardWriteVersion();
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
    const absPath = localChild(this.getSourceRoot(config), relPath);

    if (fs.existsSync(absPath)) {
      throw new Error(`ST file already exists at "${relPath}"`);
    }

    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    checkMarkers(stContent);
    fs.writeFileSync(absPath, stContent, {encoding:'utf8',flag:'wx'});
    this.requestedCreates.set(relPath,stContent);

    let syncSummary: SyncRunSummary | undefined;
    if (params.syncImmediately !== false) {
      syncSummary = await this.syncCycle();
    }

    return { relPath, absPath, syncSummary };
  }

  public async deleteStObject(
    relPathOrGuid: string,
    syncImmediately = true
  ): Promise<{ deletedRelPath: string; syncSummary?: SyncRunSummary }> {
    return this.exclusive(() => this.deleteCurrent(relPathOrGuid, syncImmediately));
  }

  private async deleteCurrent(
    relPathOrGuid: string,
    syncImmediately = true
  ): Promise<{ deletedRelPath: string; syncSummary?: SyncRunSummary }> {
    this.guardWriteVersion();
    const config = this.getConfig();
    const objectMap = this.getObjectMap();
    const entry =
      objectMap.objectsByGuid[normalizeGuid(relPathOrGuid)] ||
      Object.values(objectMap.objectsByGuid).find((e) => e.relPath === relPathOrGuid);

    if (!entry) throw new Error('Only a mapped ST object can be deleted.');
    const relPath = entry.relPath;
    const absPath = localChild(this.getSourceRoot(config), relPath);
    if (fs.existsSync(absPath)) {
      fs.unlinkSync(absPath);
      removeEmptyParentDirs(absPath, this.getSourceRoot(config));
    }

    let syncSummary: SyncRunSummary | undefined;
    if (syncImmediately) {
      syncSummary = await this.syncCycle(undefined,relPath);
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
