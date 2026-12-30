import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AgentHeartbeat } from '../types';
import { FileQueueTransport } from '../transport/fileQueueTransport';
import { PathMapper } from '../transport/pathMapper';
import { loadWorkspaceConfig, METADATA_DIR_NAME } from './workspaceConfig';
import { resolveBundledBridgeSourceDir } from './deployBridge';
import { GitPaused, worktreeIdentity } from '../git/worktreeGuard';

import {
  BRIDGE_SUPPORTED_PROTOCOL_MAX,
  BRIDGE_SUPPORTED_PROTOCOL_MIN,
  compareSemver,
  evaluateHeartbeatProtocol,
} from './bridgeProtocol';
export * from './bridgeProtocol';

export const REQUIRED_BRIDGE_FILES = [
  'codesys_anywhere_daemon.py',
  'start_codesys_daemon.bat',
  'start_codesys_headless_daemon.bat',
  'codesys_anywhere_bridge/__init__.py',
  'codesys_anywhere_bridge/bridge_core.py',
  'codesys_anywhere_bridge/daemon_runner.py',
  'codesys_anywhere_bridge/inspection.py',
  'codesys_anywhere_bridge/xml_compat.py',
] as const;

export type BridgeVersionState =
  | 'not_deployed'
  | 'deployed_offline'
  | 'up_to_date'
  | 'update_available'
  | 'incompatible'
  | 'restart_required'
  | 'bridge_newer';

export interface DeployedBridgeMetadata {
  exists: boolean;
  complete: boolean;
  isSymlink: boolean;
  version?: string;
  protocolVersion?: number;
  missingFiles: string[];
  targetBridgeDir: string;
}

export interface BridgeStatusReport {
  state: BridgeVersionState;
  clientVersion: string;
  bundledVersion?: string;
  deployedVersion?: string;
  runningVersion?: string;
  deployedComplete: boolean;
  runningOnline: boolean;
  runningPid?: number;
  codesysVersion?: string;
  protocolCompatible: boolean;
  runningProtocolVersion?: number;
  bundledProtocolVersion: number;
  supportedProtocolRange: [number, number];
  compatibilityReasons: string[];
  missingRequiredCapabilities: string[];
  missingOptionalCapabilities: string[];
  writeAllowed: boolean;
  upgradeAvailable: boolean;
  reloadRequired: boolean;
  launchRequired: boolean;
  bridgeNewer: boolean;
  canAutoDowngrade: false;
  targetBridgeDir: string;
  daemonScriptPath: string;
  launcherScriptPath: string;
  windowsDaemonScriptPath?: string;
  windowsLauncherPath?: string;
  reloadSteps: string[];
  nextStep: string;
}

export interface InspectBridgeOptions {
  clientVersion?: string;
  explicitBridgeSourceDir?: string;
  heartbeat?: AgentHeartbeat | null;
}

export interface BridgeUpgradeTestHooks {
  beforeSwap?: (ctx: { stagingDir: string; targetDir: string }) => void;
  afterBackupBeforeCommit?: (ctx: { stagingDir: string; backupDir: string; targetDir: string }) => void;
  afterCommitBeforeVerify?: (ctx: { targetDir: string; backupDir?: string }) => void;
}

export interface UpgradeBridgeOptions {
  clientVersion?: string;
  explicitBridgeSourceDir?: string;
  allowDowngrade?: boolean;
  heartbeat?: AgentHeartbeat | null;
  _testHooks?: BridgeUpgradeTestHooks;
}

export interface UpgradeBridgeResult {
  ok: true;
  diskDeployed: true;
  previousDeployedVersion?: string;
  deployedVersion: string;
  runningVersionBefore?: string;
  runningVersionAfter?: string;
  runningUpdated: boolean;
  reloadRequired: boolean;
  launchRequired: boolean;
  backupPath?: string;
  targetBridgeDir: string;
  deployedFiles: string[];
  daemonScriptPath: string;
  windowsLauncherPath: string;
  windowsHeadlessLauncherPath: string;
  windowsDaemonScriptPath?: string;
  windowsLauncherDisplayPath?: string;
  reloadSteps: string[];
  nextStep: string;
  statusAfter: BridgeStatusReport;
}

export type BridgeUpgradeErrorCode =
  | 'INVALID_WORKSPACE'
  | 'UNSAFE_PATH'
  | 'PERMISSION_DENIED'
  | 'OPERATION_IN_PROGRESS'
  | 'GIT_PAUSED'
  | 'PLC_ONLINE'
  | 'BRIDGE_NEWER_THAN_BUNDLED'
  | 'INVALID_BUNDLE'
  | 'UPGRADE_FAILED_RESTORED'
  | 'UPGRADE_FAILED';

export class BridgeUpgradeError extends Error {
  constructor(
    public readonly code: BridgeUpgradeErrorCode,
    message: string,
    public readonly restored = false
  ) {
    super(message);
    this.name = 'BridgeUpgradeError';
  }
}

function readPythonVersionMetadata(initPyPath: string): { version?: string; protocolVersion?: number } {
  if (!fs.existsSync(initPyPath)) {
    return {};
  }
  try {
    const content = fs.readFileSync(initPyPath, 'utf8');
    const versionMatch = /^__version__\s*=\s*["']([^"']+)["']/m.exec(content);
    const protoMatch = /^__protocol_version__\s*=\s*(\d+)/m.exec(content);
    return {
      version: versionMatch?.[1]?.trim(),
      protocolVersion: protoMatch ? Number(protoMatch[1]) : undefined,
    };
  } catch {
    return {};
  }
}

export function inspectDeployedBridge(workspaceRoot: string): DeployedBridgeMetadata {
  const targetBridgeDir = path.join(workspaceRoot, METADATA_DIR_NAME, 'bridge');
  const stat = fs.lstatSync(targetBridgeDir, { throwIfNoEntry: false });
  if (!stat) {
    return {
      exists: false,
      complete: false,
      isSymlink: false,
      missingFiles: [...REQUIRED_BRIDGE_FILES],
      targetBridgeDir,
    };
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return {
      exists: true,
      complete: false,
      isSymlink: stat.isSymbolicLink(),
      missingFiles: [...REQUIRED_BRIDGE_FILES],
      targetBridgeDir,
    };
  }

  const missingFiles: string[] = [];
  for (const rel of REQUIRED_BRIDGE_FILES) {
    const abs = path.join(targetBridgeDir, ...rel.split('/'));
    const fstat = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!fstat || !fstat.isFile() || fstat.size === 0) {
      missingFiles.push(rel);
    }
  }

  const meta = readPythonVersionMetadata(
    path.join(targetBridgeDir, 'codesys_anywhere_bridge', '__init__.py')
  );
  return {
    exists: true,
    complete: missingFiles.length === 0 && Boolean(meta.version),
    isSymlink: false,
    version: meta.version,
    protocolVersion: meta.protocolVersion,
    missingFiles,
    targetBridgeDir,
  };
}

function buildWindowsPaths(workspaceRoot: string): {
  daemonScriptPath: string;
  launcherScriptPath: string;
  windowsDaemonScriptPath?: string;
  windowsLauncherPath?: string;
} {
  const targetBridgeDir = path.join(workspaceRoot, METADATA_DIR_NAME, 'bridge');
  const daemonScriptPath = path.join(targetBridgeDir, 'codesys_anywhere_daemon.py');
  const launcherScriptPath = path.join(targetBridgeDir, 'start_codesys_daemon.bat');

  let winRoot: string | undefined;
  try {
    const config = loadWorkspaceConfig(workspaceRoot);
    if (config.windowsWorkspacePath && path.win32.isAbsolute(config.windowsWorkspacePath)) {
      winRoot = config.windowsWorkspacePath;
    } else if (process.platform === 'win32') {
      winRoot = workspaceRoot;
    } else if (config.macWorkspacePath && config.windowsWorkspacePath) {
      const mapped = new PathMapper(config.macWorkspacePath, config.windowsWorkspacePath).toWindowsPath(
        '.codesys-anywhere/bridge'
      );
      if (path.win32.isAbsolute(mapped)) {
        return {
          daemonScriptPath,
          launcherScriptPath,
          windowsDaemonScriptPath: path.win32.join(mapped, 'codesys_anywhere_daemon.py'),
          windowsLauncherPath: path.win32.join(mapped, 'start_codesys_daemon.bat'),
        };
      }
    }
  } catch {
    if (process.platform === 'win32') {
      winRoot = workspaceRoot;
    }
  }

  if (!winRoot) {
    return { daemonScriptPath, launcherScriptPath };
  }
  return {
    daemonScriptPath,
    launcherScriptPath,
    windowsDaemonScriptPath: path.win32.join(winRoot, METADATA_DIR_NAME, 'bridge', 'codesys_anywhere_daemon.py'),
    windowsLauncherPath: path.win32.join(winRoot, METADATA_DIR_NAME, 'bridge', 'start_codesys_daemon.bat'),
  };
}

function buildReloadSteps(
  windowsDaemonScriptPath: string | undefined,
  windowsLauncherPath: string | undefined,
  daemonScriptPath: string,
  launcherScriptPath: string
): string[] {
  const scriptDisplay = windowsDaemonScriptPath || daemonScriptPath;
  const launcherDisplay = windowsLauncherPath || launcherScriptPath;
  return [
    'Keep CODESYS open (no restart needed) and confirm you are logged out of any PLC.',
    `In Windows CODESYS, choose Tools -> Scripting -> Execute Script File... and select: ${scriptDisplay}`,
    `If CODESYS is closed or running headless (--noUI), start: ${launcherDisplay}`,
    'Return to VS Code or CLI and recheck Bridge status to confirm the running version updated.',
  ];
}

export function inspectBridgeStatus(
  workspaceRoot: string,
  options?: InspectBridgeOptions
): BridgeStatusReport {
  let bundledVersion: string | undefined;
  let bundledProtocolVersion = BRIDGE_SUPPORTED_PROTOCOL_MAX;
  try {
    const srcDir = resolveBundledBridgeSourceDir(options?.explicitBridgeSourceDir);
    const meta = readPythonVersionMetadata(path.join(srcDir, 'codesys_anywhere_bridge', '__init__.py'));
    bundledVersion = meta.version;
    if (meta.protocolVersion !== undefined) {
      bundledProtocolVersion = meta.protocolVersion;
    }
  } catch {
    // Bundled source may be absent in minimal mock environments
  }

  const clientVersion = options?.clientVersion || bundledVersion || '0.0.0';
  const deployed = inspectDeployedBridge(workspaceRoot);
  const hb =
    options?.heartbeat !== undefined
      ? options.heartbeat
      : new FileQueueTransport(workspaceRoot).getHeartbeat();
  const runningVersion = hb?.agentVersion;
  const protocolEval = evaluateHeartbeatProtocol(hb);
  const paths = buildWindowsPaths(workspaceRoot);
  const reloadSteps = buildReloadSteps(
    paths.windowsDaemonScriptPath,
    paths.windowsLauncherPath,
    paths.daemonScriptPath,
    paths.launcherScriptPath
  );

  const cmpDeployedToBundled =
    deployed.version && bundledVersion ? compareSemver(deployed.version, bundledVersion) : null;
  const cmpRunningToBundled =
    runningVersion && bundledVersion ? compareSemver(runningVersion, bundledVersion) : null;
  const cmpDeployedToRunning =
    deployed.version && runningVersion ? compareSemver(deployed.version, runningVersion) : null;

  let state: BridgeVersionState;
  let nextStep: string;
  let upgradeAvailable = false;
  let reloadRequired = false;
  let launchRequired = false;
  let bridgeNewer = false;

  if (!hb) {
    if (!deployed.complete || !deployed.version) {
      state = 'not_deployed';
      upgradeAvailable = Boolean(bundledVersion);
      nextStep = 'Deploy the bundled CODESYS Bridge to this workspace.';
    } else {
      state = 'deployed_offline';
      launchRequired = true;
      upgradeAvailable = cmpDeployedToBundled !== null && cmpDeployedToBundled < 0;
      bridgeNewer = cmpDeployedToBundled !== null && cmpDeployedToBundled > 0;
      nextStep = upgradeAvailable
        ? `Bridge ${deployed.version} is deployed but offline (bundled ${bundledVersion} available). Update Bridge or launch ${paths.windowsLauncherPath || paths.launcherScriptPath} in Windows.`
        : `Start ${paths.windowsLauncherPath || paths.launcherScriptPath} in Windows CODESYS to connect Bridge ${deployed.version}.`;
    }
  } else if (!protocolEval.protocolCompatible) {
    state = 'incompatible';
    bridgeNewer =
      (cmpRunningToBundled !== null && cmpRunningToBundled > 0) ||
      (hb.protocolVersion !== undefined && hb.protocolVersion > BRIDGE_SUPPORTED_PROTOCOL_MAX);
    const deployedProtocolOk =
      deployed.complete &&
      (deployed.protocolVersion === undefined ||
        (deployed.protocolVersion >= BRIDGE_SUPPORTED_PROTOCOL_MIN &&
          deployed.protocolVersion <= BRIDGE_SUPPORTED_PROTOCOL_MAX));
    const diskAlreadyUpdated = Boolean(
      deployedProtocolOk &&
        bundledVersion &&
        deployed.version &&
        compareSemver(deployed.version, bundledVersion) === 0
    );
    if (bridgeNewer) {
      upgradeAvailable = false;
      reloadRequired = false;
      nextStep =
        'Running Bridge uses a newer incompatible protocol. Update the VS Code extension / CLI tools instead of downgrading Bridge. Writes are paused.';
    } else if (diskAlreadyUpdated) {
      upgradeAvailable = false;
      reloadRequired = true;
      nextStep = `Updated Bridge ${deployed.version} is already on disk, but incompatible Bridge ${runningVersion || 'unknown'} is still running in CODESYS. Reload ${paths.windowsDaemonScriptPath || paths.daemonScriptPath} in CODESYS. Writes are paused until reloaded.`;
    } else {
      upgradeAvailable = Boolean(bundledVersion);
      nextStep = `Running Bridge (${runningVersion || 'unknown'}) is not protocol-compatible (${protocolEval.reasons.join(' ')}). Writes are blocked. Upgrade Bridge and reload it in CODESYS.`;
    }
  } else if (!deployed.complete || !deployed.version) {
    state = 'not_deployed';
    upgradeAvailable = Boolean(bundledVersion);
    nextStep =
      'Workspace Bridge files are missing or incomplete on disk. Deploy Bridge to restore workspace scripts.';
  } else if (cmpDeployedToRunning !== null && cmpDeployedToRunning > 0) {
    state = 'restart_required';
    reloadRequired = true;
    upgradeAvailable = cmpDeployedToBundled !== null && cmpDeployedToBundled < 0;
    bridgeNewer = cmpDeployedToBundled !== null && cmpDeployedToBundled > 0;
    nextStep = `Bridge ${deployed.version} is deployed on disk, but CODESYS is still running ${runningVersion}. Reload ${paths.windowsDaemonScriptPath || paths.daemonScriptPath} in CODESYS (Tools -> Scripting -> Execute Script File...).`;
  } else if (
    (cmpRunningToBundled !== null && cmpRunningToBundled > 0) ||
    (cmpDeployedToBundled !== null && cmpDeployedToBundled > 0)
  ) {
    state = 'bridge_newer';
    bridgeNewer = true;
    nextStep = `Bridge ${runningVersion || deployed.version} is newer than this client (${clientVersion}) and protocol-compatible. Keeping existing Bridge without downgrading.`;
  } else if (
    (cmpRunningToBundled !== null && cmpRunningToBundled < 0) ||
    (cmpDeployedToBundled !== null && cmpDeployedToBundled < 0)
  ) {
    state = 'update_available';
    upgradeAvailable = true;
    nextStep = `Bridge ${runningVersion || deployed.version} is protocol-compatible and working normally. Bundled Bridge ${bundledVersion} is available to upgrade when convenient.`;
  } else {
    state = 'up_to_date';
    nextStep = 'Bridge is up to date and protocol-compatible.';
  }

  const writeAllowed = Boolean(
    hb && protocolEval.protocolCompatible && hb.writeCompatible === true && hb.plcOnline === false
  );

  return {
    state,
    clientVersion,
    bundledVersion,
    deployedVersion: deployed.version,
    runningVersion,
    deployedComplete: deployed.complete,
    runningOnline: hb !== null,
    runningPid: hb?.pid,
    codesysVersion: hb?.codesysVersion,
    protocolCompatible: hb ? protocolEval.protocolCompatible : true,
    runningProtocolVersion: protocolEval.inferredProtocolVersion,
    bundledProtocolVersion,
    supportedProtocolRange: [BRIDGE_SUPPORTED_PROTOCOL_MIN, BRIDGE_SUPPORTED_PROTOCOL_MAX],
    compatibilityReasons: hb ? protocolEval.reasons : [],
    missingRequiredCapabilities: protocolEval.missingRequiredCapabilities,
    missingOptionalCapabilities: protocolEval.missingOptionalCapabilities,
    writeAllowed,
    upgradeAvailable,
    reloadRequired,
    launchRequired,
    bridgeNewer,
    canAutoDowngrade: false,
    targetBridgeDir: deployed.targetBridgeDir,
    daemonScriptPath: paths.daemonScriptPath,
    launcherScriptPath: paths.launcherScriptPath,
    windowsDaemonScriptPath: paths.windowsDaemonScriptPath,
    windowsLauncherPath: paths.windowsLauncherPath,
    reloadSteps,
    nextStep,
  };
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function copyTreeCollectingHashes(
  srcDir: string,
  dstDir: string,
  relPrefix: string,
  hashes: Map<string, string>
): void {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc') || entry.name === '.DS_Store') {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      copyTreeCollectingHashes(srcPath, dstPath, relPath, hashes);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      hashes.set(relPath, sha256File(srcPath));
    }
  }
}

function verifyDeployedTree(
  dir: string,
  expectedVersion: string,
  expectedHashes: Map<string, string>
): void {
  for (const reqRel of REQUIRED_BRIDGE_FILES) {
    const abs = path.join(dir, ...reqRel.split('/'));
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.size === 0) {
      throw new Error(`Missing or empty required Bridge file: ${reqRel}`);
    }
  }
  for (const [rel, expectedSha] of expectedHashes.entries()) {
    const abs = path.join(dir, ...rel.split('/'));
    if (!fs.existsSync(abs) || sha256File(abs) !== expectedSha) {
      throw new Error(`Checksum mismatch while verifying deployed Bridge file: ${rel}`);
    }
  }
  const meta = readPythonVersionMetadata(path.join(dir, 'codesys_anywhere_bridge', '__init__.py'));
  if (meta.version !== expectedVersion) {
    throw new Error(
      `Deployed Bridge version mismatch: expected ${expectedVersion}, got ${meta.version || 'none'}`
    );
  }
}

function safeRemoveDir(dirPath: string): void {
  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }
  } catch {
    // ignore best-effort cleanup failure
  }
}

function moveOrCopyRestore(srcDir: string, dstDir: string): void {
  try {
    fs.renameSync(srcDir, dstDir);
  } catch {
    fs.cpSync(srcDir, dstDir, { recursive: true, force: true });
    safeRemoveDir(srcDir);
  }
}

export function upgradeCodesysBridge(
  workspaceRoot: string,
  options?: UpgradeBridgeOptions
): UpgradeBridgeResult {
  const wsStat = fs.lstatSync(workspaceRoot, { throwIfNoEntry: false });
  if (!wsStat || !wsStat.isDirectory()) {
    throw new BridgeUpgradeError('INVALID_WORKSPACE', `Workspace directory does not exist: ${workspaceRoot}`);
  }

  const metaDir = path.join(workspaceRoot, METADATA_DIR_NAME);
  const metaStat = fs.lstatSync(metaDir, { throwIfNoEntry: false });
  if (metaStat) {
    if (metaStat.isSymbolicLink() || !metaStat.isDirectory()) {
      throw new BridgeUpgradeError('UNSAFE_PATH', 'Refusing to deploy Bridge through a symlink or non-directory .codesys-anywhere path.');
    }
  }

  const targetBridgeDir = path.join(metaDir, 'bridge');
  const targetStat = fs.lstatSync(targetBridgeDir, { throwIfNoEntry: false });
  if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isDirectory())) {
    throw new BridgeUpgradeError('UNSAFE_PATH', 'Refusing to overwrite symlink or non-directory Bridge path.');
  }

  // Operation state preflight: never modify Bridge while a workspace operation, Git conflict/op, or PLC online lock is active.
  const opLockPath = path.join(metaDir, 'operation.lock');
  if (fs.existsSync(opLockPath)) {
    throw new BridgeUpgradeError(
      'OPERATION_IN_PROGRESS',
      'Another CODESYS Anywhere operation is in progress (operation.lock present). Wait for it to finish before upgrading Bridge.'
    );
  }

  try {
    worktreeIdentity(workspaceRoot, true);
  } catch (err) {
    if (err instanceof GitPaused && (err.reason === 'conflict' || err.reason === 'busy')) {
      throw new BridgeUpgradeError(
        'GIT_PAUSED',
        'Resolve active Git conflicts or finish the ongoing Git operation before upgrading Bridge.'
      );
    }
    // Other Git states (e.g. Git not yet installed or not initialized) do not prevent Bridge file deployment.
  }

  const hb =
    options?.heartbeat !== undefined
      ? options.heartbeat
      : new FileQueueTransport(workspaceRoot).getHeartbeat();
  if (hb?.plcOnline === true) {
    throw new BridgeUpgradeError(
      'PLC_ONLINE',
      'PLC is currently logged in. Log out of the PLC in CODESYS before upgrading Bridge.'
    );
  }

  let srcRoot: string;
  try {
    srcRoot = resolveBundledBridgeSourceDir(options?.explicitBridgeSourceDir);
  } catch (err) {
    throw new BridgeUpgradeError(
      'INVALID_BUNDLE',
      err instanceof Error ? err.message : String(err)
    );
  }

  const bundledMeta = readPythonVersionMetadata(path.join(srcRoot, 'codesys_anywhere_bridge', '__init__.py'));
  if (!bundledMeta.version) {
    throw new BridgeUpgradeError('INVALID_BUNDLE', 'Bundled Bridge source is missing a valid __version__.');
  }
  const bundledVersion = bundledMeta.version;

  const statusBefore = inspectBridgeStatus(workspaceRoot, {
    clientVersion: options?.clientVersion,
    explicitBridgeSourceDir: srcRoot,
    heartbeat: hb,
  });

  if (!options?.allowDowngrade) {
    const deployedNewer =
      statusBefore.deployedVersion !== undefined &&
      (compareSemver(statusBefore.deployedVersion, bundledVersion) ?? 0) > 0;
    const runningNewer =
      statusBefore.runningVersion !== undefined &&
      (compareSemver(statusBefore.runningVersion, bundledVersion) ?? 0) > 0;
    if (deployedNewer || runningNewer) {
      throw new BridgeUpgradeError(
        'BRIDGE_NEWER_THAN_BUNDLED',
        `Existing Bridge (${statusBefore.runningVersion || statusBefore.deployedVersion}) is newer than bundled Bridge (${bundledVersion}). Refusing automatic downgrade.`
      );
    }
  }

  // Ensure .codesys-anywhere exists and is writable before touching existing bridge
  try {
    fs.mkdirSync(metaDir, { recursive: true });
    fs.accessSync(metaDir, fs.constants.R_OK | fs.constants.W_OK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    throw new BridgeUpgradeError(
      'PERMISSION_DENIED',
      `Workspace metadata directory is not writable (${code || 'permission error'}): ${metaDir}`
    );
  }

  const token = `${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const stagingDir = path.join(metaDir, `.bridge-staging-${token}`);
  const tempBackupDir = path.join(metaDir, `.bridge-backup-${token}`);
  const expectedHashes = new Map<string, string>();

  // Step 1: Stage & verify completely in an isolated temporary directory BEFORE touching existing Bridge.
  try {
    copyTreeCollectingHashes(
      path.join(srcRoot, 'codesys_anywhere_bridge'),
      path.join(stagingDir, 'codesys_anywhere_bridge'),
      'codesys_anywhere_bridge',
      expectedHashes
    );
    copyTreeCollectingHashes(path.join(srcRoot, 'scripts'), stagingDir, '', expectedHashes);
    verifyDeployedTree(stagingDir, bundledVersion, expectedHashes);
    options?._testHooks?.beforeSwap?.({ stagingDir, targetDir: targetBridgeDir });
  } catch (err) {
    safeRemoveDir(stagingDir);
    const errno = (err as NodeJS.ErrnoException)?.code;
    if (errno === 'EACCES' || errno === 'EPERM' || errno === 'EROFS') {
      throw new BridgeUpgradeError(
        'PERMISSION_DENIED',
        `Cannot write Bridge staging files (${errno}): ${err instanceof Error ? err.message : String(err)}`
      );
    }
    throw new BridgeUpgradeError(
      'UPGRADE_FAILED',
      `Bridge staging verification failed (existing Bridge untouched): ${err instanceof Error ? err.message : String(err)}`
    );
  }

  // Step 2: Back up old Bridge (if present), atomically swap staging -> bridge, verify, or roll back!
  const hadPreviousBridge = fs.existsSync(targetBridgeDir);
  if (hadPreviousBridge) {
    try {
      fs.renameSync(targetBridgeDir, tempBackupDir);
    } catch (err) {
      safeRemoveDir(stagingDir);
      const errno = (err as NodeJS.ErrnoException)?.code;
      throw new BridgeUpgradeError(
        errno === 'EACCES' || errno === 'EPERM' || errno === 'EROFS' ? 'PERMISSION_DENIED' : 'UPGRADE_FAILED',
        `Could not back up existing Bridge before upgrade (existing Bridge untouched): ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  try {
    options?._testHooks?.afterBackupBeforeCommit?.({
      stagingDir,
      backupDir: tempBackupDir,
      targetDir: targetBridgeDir,
    });
    fs.renameSync(stagingDir, targetBridgeDir);
    options?._testHooks?.afterCommitBeforeVerify?.({
      targetDir: targetBridgeDir,
      backupDir: hadPreviousBridge ? tempBackupDir : undefined,
    });
    verifyDeployedTree(targetBridgeDir, bundledVersion, expectedHashes);
  } catch (err) {
    // Automatic rollback: restore backed-up previous Bridge cleanly!
    safeRemoveDir(stagingDir);
    let restored = false;
    if (hadPreviousBridge && fs.existsSync(tempBackupDir)) {
      safeRemoveDir(targetBridgeDir);
      try {
        moveOrCopyRestore(tempBackupDir, targetBridgeDir);
        restored = fs.existsSync(targetBridgeDir);
      } catch {
        restored = false;
      }
    } else if (!hadPreviousBridge) {
      safeRemoveDir(targetBridgeDir);
    }
    throw new BridgeUpgradeError(
      restored ? 'UPGRADE_FAILED_RESTORED' : 'UPGRADE_FAILED',
      restored
        ? `Bridge upgrade failed and the previous Bridge (${statusBefore.deployedVersion || 'unknown'}) was restored: ${err instanceof Error ? err.message : String(err)}`
        : `Bridge upgrade failed: ${err instanceof Error ? err.message : String(err)}`,
      restored
    );
  }

  // Step 3: Preserve a single clean backup of the previous Bridge (inside .codesys-anywhere/bridge-backup/previous)
  let savedBackupPath: string | undefined;
  if (hadPreviousBridge && fs.existsSync(tempBackupDir)) {
    const backupContainer = path.join(metaDir, 'bridge-backup');
    const previousBackup = path.join(backupContainer, 'previous');
    try {
      fs.mkdirSync(backupContainer, { recursive: true });
      safeRemoveDir(previousBackup);
      fs.renameSync(tempBackupDir, previousBackup);
      savedBackupPath = previousBackup;
    } catch {
      savedBackupPath = tempBackupDir;
    }
  }

  // Step 4: Re-inspect status to separately confirm disk deployment vs running memory process!
  const statusAfter = inspectBridgeStatus(workspaceRoot, {
    clientVersion: options?.clientVersion,
    explicitBridgeSourceDir: srcRoot,
    heartbeat: options?.heartbeat,
  });

  const deployedFiles = Array.from(expectedHashes.keys())
    .map((rel) => path.posix.join(METADATA_DIR_NAME, 'bridge', rel))
    .sort();
  const runningAfter = statusAfter.runningVersion;
  const runningUpdated = Boolean(
    runningAfter &&
      statusAfter.protocolCompatible &&
      (compareSemver(runningAfter, bundledVersion) ?? -1) >= 0
  );
  const reloadRequired = Boolean(hb !== null && !runningUpdated);
  const launchRequired = hb === null;

  const nextStep = reloadRequired
    ? `Bridge ${bundledVersion} files were deployed and verified on disk, but CODESYS is still running ${runningAfter || 'an older Bridge'}. Reload ${statusAfter.windowsDaemonScriptPath || statusAfter.daemonScriptPath} in CODESYS (Tools -> Scripting -> Execute Script File...).`
    : launchRequired
      ? `Bridge ${bundledVersion} files were deployed and verified on disk. Start ${statusAfter.windowsLauncherPath || statusAfter.launcherScriptPath} in Windows CODESYS to connect.`
      : `Bridge ${bundledVersion} is deployed on disk and active in CODESYS.`;

  return {
    ok: true,
    diskDeployed: true,
    previousDeployedVersion: statusBefore.deployedVersion,
    deployedVersion: bundledVersion,
    runningVersionBefore: statusBefore.runningVersion,
    runningVersionAfter: runningAfter,
    runningUpdated,
    reloadRequired,
    launchRequired,
    backupPath: savedBackupPath,
    targetBridgeDir,
    deployedFiles,
    daemonScriptPath: statusAfter.daemonScriptPath,
    windowsLauncherPath: statusAfter.launcherScriptPath,
    windowsHeadlessLauncherPath: path.join(targetBridgeDir, 'start_codesys_headless_daemon.bat'),
    windowsDaemonScriptPath: statusAfter.windowsDaemonScriptPath,
    windowsLauncherDisplayPath: statusAfter.windowsLauncherPath,
    reloadSteps: statusAfter.reloadSteps,
    nextStep,
    statusAfter,
  };
}
