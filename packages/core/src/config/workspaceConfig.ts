import fs from 'node:fs';
import path from 'node:path';
import {
  EngineRuntimeState,
  ObjectMapManifest,
  WorkspaceConfig,
} from '../types';

export const METADATA_DIR_NAME = '.codesys-anywhere';
export const CONFIG_REL_PATH = '.codesys-anywhere/config.json';
export const OBJECT_MAP_REL_PATH = '.codesys-anywhere/object-map.json';
export const STATE_REL_PATH = '.codesys-anywhere/state.json';

export function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function createDefaultWorkspaceConfig(
  workspaceRoot: string,
  overrides?: Partial<WorkspaceConfig>
): WorkspaceConfig {
  return {
    version: 1,
    sourceDir: 'src',
    projectFile: '',
    macWorkspacePath: workspaceRoot,
    windowsWorkspacePath: workspaceRoot,
    autoSyncOnSave: true,
    debounceMs: 300,
    autoSaveProject: false,
    autoBuildOnSync: false,
    xmlFormatPreference: 'sp15_lines',
    ...overrides,
  };
}

export function loadWorkspaceConfig(workspaceRoot: string): WorkspaceConfig {
  const configPath = path.join(workspaceRoot, CONFIG_REL_PATH);
  if (!fs.existsSync(configPath)) {
    return createDefaultWorkspaceConfig(workspaceRoot);
  }
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<WorkspaceConfig>;
  return createDefaultWorkspaceConfig(workspaceRoot, raw);
}

export function saveWorkspaceConfig(
  workspaceRoot: string,
  config: WorkspaceConfig
): void {
  writeJsonAtomic(path.join(workspaceRoot, CONFIG_REL_PATH), config);
}

export function loadObjectMap(workspaceRoot: string): ObjectMapManifest {
  const mapPath = path.join(workspaceRoot, OBJECT_MAP_REL_PATH);
  if (!fs.existsSync(mapPath)) {
    return {
      version: 1,
      projectFile: '',
      objectsByGuid: {},
    };
  }
  return JSON.parse(fs.readFileSync(mapPath, 'utf8')) as ObjectMapManifest;
}

export function saveObjectMap(
  workspaceRoot: string,
  manifest: ObjectMapManifest
): void {
  writeJsonAtomic(path.join(workspaceRoot, OBJECT_MAP_REL_PATH), manifest);
}

export function createInitialRuntimeState(): EngineRuntimeState {
  return {
    version: 1,
    syncState: 'uninitialized',
    projectSaveState: 'unknown',
    buildState: 'never_built',
    queuedRelPaths: [],
    conflicts: {},
    diagnostics: [],
    buildErrors: 0,
    buildWarnings: 0,
  };
}

export function loadRuntimeState(workspaceRoot: string): EngineRuntimeState {
  const statePath = path.join(workspaceRoot, STATE_REL_PATH);
  if (!fs.existsSync(statePath)) {
    return createInitialRuntimeState();
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Partial<EngineRuntimeState>;
    return {
      ...createInitialRuntimeState(),
      ...parsed,
    };
  } catch {
    return createInitialRuntimeState();
  }
}

export function saveRuntimeState(
  workspaceRoot: string,
  state: EngineRuntimeState
): void {
  writeJsonAtomic(path.join(workspaceRoot, STATE_REL_PATH), state);
}
