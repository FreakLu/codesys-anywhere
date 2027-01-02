export type StObjectKind =
  | 'PROGRAM'
  | 'FUNCTION_BLOCK'
  | 'FUNCTION'
  | 'DUT'
  | 'GVL'
  | 'ACTION'
  | 'METHOD'
  | 'PROPERTY'
  | 'FOLDER'
  | 'UNKNOWN';

export type XmlTextFormat = 'sp15_lines' | 'sp16_blob';

export type IdeSyncState =
  | 'uninitialized'
  | 'synced'
  | 'syncing'
  | 'git_paused'
  | 'queued_offline'
  | 'queued_plc_online'
  | 'conflict'
  | 'error';

export type ProjectSaveState = 'saved' | 'unsaved_in_memory' | 'unknown';

export type BuildCheckState = 'passed' | 'failed' | 'stale' | 'never_built';

export interface StObjectRecord {
  guid: string;
  parentGuid: string;
  typeGuid: string;
  name: string;
  kind: StObjectKind;
  relPath: string;
  parentName?: string;
  containerPath?: string;
  hasDeclaration: boolean;
  hasImplementation: boolean;
  declaration: string;
  implementation: string;
  format: XmlTextFormat;
}

export interface ObjectMapEntry {
  guid: string;
  parentGuid: string;
  typeGuid: string;
  name: string;
  kind: StObjectKind;
  relPath: string;
  parentName?: string;
  containerPath?: string;
  hasDeclaration: boolean;
  hasImplementation: boolean;
  format: XmlTextFormat;
}

export interface ObjectMapManifest {
  version: 1;
  projectFile: string;
  objectsByGuid: Record<string, ObjectMapEntry>;
}

export interface WorkspaceConfig {
  version: 1;
  sourceDir: string;
  projectFile: string;
  macWorkspacePath: string;
  windowsWorkspacePath: string;
  autoSyncOnSave: boolean;
  debounceMs: number;
  autoSaveProject: boolean;
  autoBuildOnSync: boolean;
  xmlFormatPreference: XmlTextFormat;
}

export interface ConflictRecord {
  guid: string;
  relPath: string;
  name: string;
  kind: StObjectKind;
  reason: 'content_overlap' | 'delete_modify' | 'modify_delete' | 'dirty_editor_buffer';
  baseContent: string;
  localContent: string;
  remoteContent: string;
  previewDiff?: string;
  detectedAt: string;
}

export interface RawCodesysMessage {
  severity: string;
  text: string;
  code?: string;
  objectGuid?: string;
  objectName?: string;
  section?: 'declaration' | 'implementation';
  line?: number;
  column?: number;
}

export interface MappedDiagnostic {
  severity: 'error' | 'warning' | 'info';
  code?: string;
  message: string;
  rawText: string;
  relPath?: string;
  absPath?: string;
  objectGuid?: string;
  objectName?: string;
  line: number;
  column: number;
}

export interface EngineRuntimeState {
  version: 1;
  syncState: IdeSyncState;
  projectSaveState: ProjectSaveState;
  projectSaveStamp?: string;
  buildState: BuildCheckState;
  activeProjectPath?: string;
  baseCommitSha?: string;
  lastSyncAt?: string;
  lastBuildAt?: string;
  builtProjectPath?: string;
  builtBaseCommitSha?: string;
  lastError?: string;
  gitPause?: import('./git/worktreeGuard').GitPause;
  queuedRelPaths: string[];
  conflicts: Record<string, ConflictRecord>;
  diagnostics: MappedDiagnostic[];
  buildErrors: number;
  buildWarnings: number;
}

export interface OnlineAccessStatus {
  target: 'simulation' | 'device';
  label: string;
  approved: boolean;
  sessionRead?: boolean;
  editorOwned?: boolean;
  pending: boolean;
  state: 'offline' | 'run' | 'stop' | 'online' | 'unknown';
  programMatches: boolean;
  readable: boolean;
  owned: boolean;
  issue?: string;
}

export interface AgentHeartbeat {
  agentBuild?: string | null;
  bridgeReload?: {
    instance: string;
    key: string;
    owner?: string | null;
    phase: 'idle' | 'busy' | 'ready' | 'starting' | 'active' | 'failed';
  } | null;
  onlineAccess?: OnlineAccessStatus | {readable:false;issue:string} | null;
  onlineIssue?: string | null;
  watchTarget?: 'device' | 'simulation';
  projectActivity?: 'opening' | 'libraries' | null;
  simulationState?: 'ready' | 'run' | 'stop' | 'online' | null;
  watchSession?: string | null;
  dialogSession?: string | null;
  watchTicket?: string | null;
  simulationArm?: string | null;
  simulationConsumer?: 'agent' | 'watch' | 'fixture';
  pid: number;
  timestamp: number;
  isoTime: string;
  agentVersion: string;
  protocolVersion?: number;
  capabilities?: string[];
  writeCompatible?: boolean;
  plcProbe?: string;
  codesysVersion: string;
  xmlFormat: XmlTextFormat;
  projectOpen: boolean;
  openProjectPath: string;
  projectKind: 'project' | 'library' | 'none';
  projectDirty: boolean;
  projectSaveStamp?: string | null;
  plcOnline: boolean | null;
  safetyFirewall: 'offline_only_no_plc_execution' | 'approved_online_read_only';
}

export type AgentAction =
  | 'simulation_prepare' | 'simulation_execute'
  | 'communication_info' | 'device_editor' | 'online_access' | 'prepare_watch'
  | 'watch_begin' | 'watch_progress' | 'watch_cancel' | 'watch_rows'
  | 'watch_history' | 'watch_share' | 'watch_end'
  | 'watch_catalog' | 'watch_inline' | 'watch_subscribe' | 'watch_poll' | 'watch_release'
  | 'capture_simulation'
  | 'poll_simulation'
  | 'cancel_simulation'
  | 'ping'
  | 'get_status'
  | 'open_project'
  | 'export_snapshot'
  | 'inspect_project'
  | 'read_messages'
  | 'read_objects'
  | 'apply_changes'
  | 'build'
  | 'save_project';

export interface AgentRequest<TParams = Record<string, unknown>> {
  id: string;
  action: AgentAction;
  timestamp: number;
  params: TParams;
}

export interface AgentResponse<TData = unknown> {
  id: string;
  ok: boolean;
  code?: string;
  error?: string;
  data?: TData;
  timestamp: number;
}

export interface AgentLiveObjectDto {
  guid: string;
  parentGuid: string;
  typeGuid: string;
  name: string;
  kind: StObjectKind;
  parentName?: string;
  containerPath: string;
  hasDeclaration: boolean;
  hasImplementation: boolean;
  declaration: string;
  implementation: string;
}

export interface ReadObjectsResponseData {
  projectOpen: boolean;
  openProjectPath: string;
  projectKind: 'project' | 'library' | 'none';
  projectDirty: boolean;
  projectSaveStamp?: string | null;
  plcOnline: boolean | null;
  xmlFormat: XmlTextFormat;
  objects: AgentLiveObjectDto[];
}

export interface ApplyUpdateItem {
  guid: string;
  name: string;
  expectedBefore?: {
    declaration?: string;
    implementation?: string;
  };
  after: {
    declaration?: string;
    implementation?: string;
  };
}

export interface ApplyCreateItem {
  relPath: string;
  containerPath: string;
  parentName?: string;
  name: string;
  kind: StObjectKind;
  returnType?: string;
  declaration: string;
  implementation: string;
}

export interface ApplyDeleteItem {
  expectedBefore?: { declaration?: string; implementation?: string };
  guid: string;
  name: string;
}

export interface ApplyChangesParams {
  txId: string;
  expectedProjectPath?: string;
  updates: ApplyUpdateItem[];
  creates: ApplyCreateItem[];
  deletes: ApplyDeleteItem[];
  saveProject?: boolean;
  createBackup?: boolean;
}

export interface CreatedObjectReceipt {
  relPath: string;
  guid: string;
  parentGuid: string;
  typeGuid: string;
  name: string;
  kind: StObjectKind;
  parentName?: string;
  containerPath: string;
  hasDeclaration: boolean;
  hasImplementation: boolean;
  declaration: string;
  implementation: string;
}

export interface ApplyChangesResponseData {
  txId: string;
  updatedGuids: string[];
  createdObjects: CreatedObjectReceipt[];
  deletedGuids: string[];
  readBackVerified: boolean;
  saved: boolean;
  projectDirty: boolean;
  backupDir?: string;
}

export interface BuildResponseData {
  mode: 'rebuild' | 'check_all_pool_objects';
  projectPath: string;
  errors: number;
  warnings: number;
  messages: RawCodesysMessage[];
}

export interface OpenProjectParams {
  projectPath: string;
  saveCurrentIfDirty?: boolean;
  forceCloseDirty?: boolean;
}

export interface OpenProjectResponseData {
  projectOpen: boolean;
  openProjectPath: string;
  projectKind: 'project' | 'library';
  objectCount: number;
  switchedFrom?: string;
}

export interface SyncRunSummary {
  waitingForSave?: boolean;
  status: IdeSyncState;
  pushed: string[];
  pulled: string[];
  merged: string[];
  createdInIde: string[];
  createdOnDisk: string[];
  deletedInIde: string[];
  deletedOnDisk: string[];
  conflicts: ConflictRecord[];
  queued: string[];
  baseCommitSha?: string;
  buildResult?: {
    errors: number;
    warnings: number;
    diagnostics: MappedDiagnostic[];
  };
  message?: string;
}

export interface Inspection {
  source: string;
  capturedAt: string;
  projectPath: string;
  sections: Record<string, {
    status: 'ok' | 'empty' | 'partial' | 'error' | 'unavailable';
    writable: false;
    manual: string;
    items: Record<string, unknown>[];
    issues: string[];
  }>;
}
