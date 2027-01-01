import fs from 'node:fs';
import path from 'node:path';
import {
  BRIDGE_SUPPORTED_PROTOCOL_MAX,
  BRIDGE_SUPPORTED_PROTOCOL_MIN,
  StObjectKind,
  ThreeWaySyncEngine,
  WorkspaceConfig,
  checkGitEnvironment,
  excludeWorkspaceRuntime,
  inspectBridgeStatus,
  launchWindowsCodesysDaemon,
  localChild,
  safeFile, safeSourceRoot, normalizeGuid,
  parseStProjection,
  upgradeCodesysBridge,
} from '@codesys-anywhere/core';
import { AGENT_TOOLS_VERSION } from './version';

export class CodesysAgentToolService {
  constructor(private readonly defaultWorkspaceRoot = process.cwd()) {}

  public resolveWorkspace(workspace?: string): string {
    return path.resolve(workspace || this.defaultWorkspaceRoot);
  }

  private getEngine(workspace?: string): ThreeWaySyncEngine {
    return new ThreeWaySyncEngine(this.resolveWorkspace(workspace));
  }

  public async messages(workspace?: string, code?: string, offset = 0) {
    const categories = await this.getEngine(workspace).readIdeMessages();
    const entries = categories.flatMap(({category,messages}) => messages
      .filter(m => !code || m.code?.toUpperCase() === code.toUpperCase())
      .map(({absPath,rawText,...m}) => ({category,...m})));
    return {scope:'IDE message store, possibly historical. Not a new build.',
      categories:categories.map(({messages,...meta})=>meta),total:entries.length,
      offset, nextOffset:offset+30<entries.length ? offset+30 : null, messages:entries.slice(offset,offset+30)};
  }

  public diagnose(workspace?: string) { return this.getEngine(workspace).diagnoseProject(); }

  public async inspect(workspace?: string, section?: string, options: {
    related?:boolean; query?:string; offset?:number; limit?:number
  } = {}) {
    const {related,query,offset=0,limit=30}=options;
    const paged=query!==undefined || options.offset!==undefined || options.limit!==undefined;
    if (paged && !section) throw new Error('Choose one section for search or pagination.');
    if (!Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(limit) || limit<1 || limit>100)
      throw new Error('Use a nonnegative offset and a limit between 1 and 100.');
    const report=await this.getEngine(workspace).inspectProject(section,related);
    if (!paged || !section) return report;
    const part=report.sections[section];
    const needle=query?.trim().toLowerCase() || '';
    const rows=part.items.filter(item=>JSON.stringify(item).toLowerCase().includes(needle));
    const page={section,offset,limit,available:part.items.length,matched:rows.length,
      nextOffset:offset+limit<rows.length?offset+limit:null};
    part.items=rows.slice(offset,offset+limit);
    return {...report,page};
  }

  public capabilities(workspace?: string) {
    return this.getEngine(workspace).capabilities({ clientVersion: AGENT_TOOLS_VERSION });
  }
  public async integrity(workspace?: string) { return this.getEngine(workspace).checkIntegrity(); }

  public getVersionInfo(workspace?: string) {
    const ws = this.resolveWorkspace(workspace);
    const bridge = inspectBridgeStatus(ws, { clientVersion: AGENT_TOOLS_VERSION });
    return {
      clientVersion: AGENT_TOOLS_VERSION,
      bundledBridgeVersion: bridge.bundledVersion,
      supportedProtocolRange: [BRIDGE_SUPPORTED_PROTOCOL_MIN, BRIDGE_SUPPORTED_PROTOCOL_MAX] as [number, number],
    };
  }

  public getBridgeStatus(args?: { workspace?: string }) {
    const ws = this.resolveWorkspace(args?.workspace);
    const bridge = inspectBridgeStatus(ws, { clientVersion: AGENT_TOOLS_VERSION });
    const git = checkGitEnvironment({ workspaceRoot: ws });
    const nextSteps: string[] = [];
    if (!git.available) {
      nextSteps.push(git.nextStep);
    }
    if (bridge.state !== 'up_to_date') {
      nextSteps.push(bridge.nextStep);
    }
    return {
      clientVersion: AGENT_TOOLS_VERSION,
      workspaceRoot: ws,
      readOnly: true,
      bridge,
      git,
      nextSteps,
    };
  }

  public upgradeBridge(args?: { workspace?: string }) {
    const ws = this.resolveWorkspace(args?.workspace);
    return upgradeCodesysBridge(ws, { clientVersion: AGENT_TOOLS_VERSION });
  }

  public checkGit(args?: { workspace?: string }) {
    const ws = this.resolveWorkspace(args?.workspace);
    const git = checkGitEnvironment({ workspaceRoot: ws });
    return {
      clientVersion: AGENT_TOOLS_VERSION,
      workspaceRoot: ws,
      readOnly: true,
      git,
    };
  }

  public async initWorkspace(args: {
    workspace?: string;
    sourceDir?: string;
    projectFile?: string;
    macWorkspacePath?: string;
    windowsWorkspacePath?: string;
    autoSyncOnSave?: boolean;
    autoSaveProject?: boolean;
    autoBuildOnSync?: boolean;
  }) {
    const ws = this.resolveWorkspace(args.workspace);
    const engine = new ThreeWaySyncEngine(ws);
    const patch: Partial<WorkspaceConfig> = {};
    if (args.sourceDir !== undefined) patch.sourceDir = args.sourceDir;
    if (args.projectFile !== undefined) patch.projectFile = args.projectFile;
    if (args.macWorkspacePath !== undefined) patch.macWorkspacePath = args.macWorkspacePath;
    if (args.windowsWorkspacePath !== undefined) patch.windowsWorkspacePath = args.windowsWorkspacePath;
    if (args.autoSyncOnSave !== undefined) patch.autoSyncOnSave = args.autoSyncOnSave;
    if (args.autoSaveProject !== undefined) patch.autoSaveProject = args.autoSaveProject;
    if (args.autoBuildOnSync !== undefined) patch.autoBuildOnSync = args.autoBuildOnSync;

    // Validate requested sourceDir BEFORE mutating workspace files or config.
    const existingConfig = engine.getConfig();
    const targetSourceDir = patch.sourceDir ?? existingConfig.sourceDir;
    localChild(ws, targetSourceDir);
    if (
      patch.sourceDir !== undefined &&
      patch.sourceDir !== existingConfig.sourceDir &&
      fs.existsSync(path.join(ws, '.git')) &&
      engine.gitStore.hasBaseline()
    ) {
      throw new Error('Changing source directory requires a separate workspace.');
    }

    const fresh = !fs.existsSync(path.join(ws, '.git'));
    if (!fs.existsSync(ws)) {
      fs.mkdirSync(ws, { recursive: true });
    }

    // Deploy/upgrade Bridge FIRST so any rejection (newer Bridge, operation.lock, Git conflict, PLC online,
    // permission error) leaves existing config.json and Git state completely untouched!
    const deployed = upgradeCodesysBridge(ws, { clientVersion: AGENT_TOOLS_VERSION });

    engine.gitStore.ensureGitRepo();
    if (fresh || fs.lstatSync(path.join(ws,'.git')).isDirectory()) {
      excludeWorkspaceRuntime(ws, args.projectFile ?? existingConfig.projectFile, fresh);
    }
    const config = engine.updateConfig(patch);
    const refreshedStatus = inspectBridgeStatus(ws, { clientVersion: AGENT_TOOLS_VERSION });
    const bridgeDeployment = {
      ...deployed,
      windowsDaemonScriptPath: refreshedStatus.windowsDaemonScriptPath,
      windowsLauncherDisplayPath: refreshedStatus.windowsLauncherPath,
      reloadSteps: refreshedStatus.reloadSteps,
      statusAfter: refreshedStatus,
    };

    return {
      workspaceRoot: ws,
      config,
      bridgeDeployment,
      agentDeployment: { ...bridgeDeployment, targetAgentDir: bridgeDeployment.targetBridgeDir }, // legacy CLI key
    };
  }

  public async getStatus(args?: { workspace?: string }) {
    const ws = this.resolveWorkspace(args?.workspace);
    const engine = new ThreeWaySyncEngine(ws);
    const config = engine.getConfig();
    const heartbeat = engine.transport.getHeartbeat();
    const state = engine.presentationState(heartbeat);
    const objectMap = engine.getObjectMap();
    const bridgeStatus = inspectBridgeStatus(ws, { clientVersion: AGENT_TOOLS_VERSION, heartbeat });
    const git = checkGitEnvironment({ workspaceRoot: ws });

    return {
      clientVersion: AGENT_TOOLS_VERSION,
      workspaceRoot: ws,
      bridgeOnline: heartbeat !== null,
      agentOnline: heartbeat !== null, // legacy CLI key
      heartbeat,
      bridgeStatus,
      git,
      syncState: state.syncState,
      gitPause: state.gitPause,
      lastError: state.lastError,
      projectSaveState: state.projectSaveState,
      buildState: state.buildState,
      activeProjectPath: heartbeat?.openProjectPath || state.activeProjectPath || config.projectFile,
      baseCommitSha: engine.gitStore.getBaselineCommitSha() || state.baseCommitSha,
      trackedObjectCount: Object.keys(objectMap.objectsByGuid).length,
      queuedRelPaths: state.queuedRelPaths,
      conflictCount: Object.keys(state.conflicts).length,
      conflicts: Object.values(state.conflicts).map((c) => ({
        guid: c.guid,
        relPath: c.relPath,
        name: c.name,
        reason: c.reason,
      })),
      buildErrors: state.buildErrors,
      buildWarnings: state.buildWarnings,
      safetyFirewall: heartbeat?.safetyFirewall ?? 'offline_only_no_plc_execution',
      config,
    };
  }

  public async openProject(args: {
    workspace?: string;
    projectPath: string;
    saveCurrentIfDirty?: boolean;
    forceCloseDirty?: boolean;
  }) {
    const engine = this.getEngine(args.workspace);
    return engine.openAndInitializeProject(args.projectPath, {
      saveCurrentIfDirty: args.saveCurrentIfDirty,
      forceCloseDirty: args.forceCloseDirty,
    });
  }

  public async listObjects(args?: {
    workspace?: string;
    kind?: StObjectKind;
    query?: string;
  }) {
    const engine = this.getEngine(args?.workspace);
    const map = engine.getObjectMap();
    const q = (args?.query || '').trim().toLowerCase();

    const objects = Object.values(map.objectsByGuid)
      .filter((entry) => {
        if (args?.kind && entry.kind !== args.kind) {
          return false;
        }
        if (q) {
          const hay = `${entry.name} ${entry.relPath} ${entry.kind} ${entry.parentName || ''}`.toLowerCase();
          return hay.includes(q);
        }
        return true;
      })
      .sort((a, b) => a.relPath.localeCompare(b.relPath));

    return {
      projectFile: map.projectFile,
      total: objects.length,
      objects,
    };
  }

  public async readObject(args: {
    workspace?: string;
    target: string;
  }) {
    const engine = this.getEngine(args.workspace);
    const config = engine.getConfig();
    const map = engine.getObjectMap();
    const targetNorm = args.target.trim();
    const targetLower = targetNorm.toLowerCase();

    const entry =
      map.objectsByGuid[normalizeGuid(targetNorm)] ||
      Object.values(map.objectsByGuid).find(
        (e) =>
          e.relPath.toLowerCase() === targetLower ||
          e.name.toLowerCase() === targetLower ||
          (e.parentName && `${e.parentName}.${e.name}`.toLowerCase() === targetLower)
      );

    const relPath = entry ? entry.relPath : targetNorm.replace(/^src\//, '');
    const absPath = safeFile(safeSourceRoot(this.resolveWorkspace(args.workspace),engine.getSourceRoot(config)),relPath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`ST object file not found for target "${args.target}" (checked ${absPath})`);
    }

    const content = fs.readFileSync(absPath, 'utf8');
    const parsed = parseStProjection(
      content,
      entry
        ? {
            kind: entry.kind,
            name: entry.name,
            hasDeclaration: entry.hasDeclaration,
            hasImplementation: entry.hasImplementation,
          }
        : undefined
    );

    return {
      entry,
      relPath,
      absPath,
      content,
      parsed,
    };
  }

  public async sync(args?: {
    reviewToken?: string;
    workspace?: string;
    saveProject?: boolean;
    buildAfterSync?: boolean;
  }) {
    const engine = this.getEngine(args?.workspace);
    return engine.sync({
      reviewToken:args?.reviewToken,
      saveProject: args?.saveProject,
      buildAfterSync: args?.buildAfterSync,
    });
  }

  public async createObject(args: {
    workspace?: string;
    name: string;
    kind: StObjectKind;
    containerPath?: string;
    parentName?: string;
    returnType?: string;
    declaration?: string;
    implementation?: string;
    syncImmediately?: boolean;
  }) {
    const engine = this.getEngine(args.workspace);
    return engine.createStObject(args);
  }

  public async deleteObject(args: {
    workspace?: string;
    target: string;
    syncImmediately?: boolean;
  }) {
    const engine = this.getEngine(args.workspace);
    return engine.deleteStObject(args.target, args.syncImmediately ?? true);
  }

  public async build(args?: { workspace?: string }) {
    const engine = this.getEngine(args?.workspace);
    return engine.build();
  }

  public async resolveConflict(args: {
    workspace?: string;
    target: string;
    strategy: 'accept-local' | 'accept-remote' | 'merged-text';
    mergedText?: string;
  }) {
    const engine = this.getEngine(args.workspace);
    return engine.resolveConflict(args.target, args.strategy, args.mergedText);
  }

  public async saveProject(args?: {
    workspace?: string;
    createBackup?: boolean;
  }) {
    const engine = this.getEngine(args?.workspace);
    return engine.saveProject(args?.createBackup ?? true);
  }

  public async launchDaemon(args?: {
    workspace?: string;
    headless?: boolean;
    waitOnlineMs?: number;
  }) {
    const ws = this.resolveWorkspace(args?.workspace);
    return launchWindowsCodesysDaemon(ws, {
      headless: args?.headless ?? false,
      waitOnlineMs: args?.waitOnlineMs ?? 45000,
    });
  }
}

// A completed JSON-RPC call can still be a failed engineering operation.
export function operationFailed(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  const r = result as Record<string, unknown>;
  return r.matches === false || (typeof r.status === 'string' && r.status !== 'synced') ||
    r.online === false || r.saved === false ||
    (typeof r.errors === 'number' && r.errors > 0) ||
    operationFailed(r.buildResult) || operationFailed(r.syncSummary);
}
