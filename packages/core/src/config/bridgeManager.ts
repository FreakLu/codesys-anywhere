import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { AgentHeartbeat } from '../types';
import { FileQueueTransport } from '../transport/fileQueueTransport';
import { PathMapper } from '../transport/pathMapper';
import { loadWorkspaceConfig, METADATA_DIR_NAME } from './workspaceConfig';
import { resolveBundledBridgeSourceDir } from './bridgeSource';
import { GitPaused, worktreeIdentity } from '../git/worktreeGuard';

import {
  BRIDGE_SUPPORTED_PROTOCOL_MAX,
  BRIDGE_SUPPORTED_PROTOCOL_MIN,
  compareSemver,
  parseSemver,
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
  deviceScan?: string;
  numbered?: boolean;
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
  deployedNumbered?: boolean;
  deployedProtocolVersion?: number;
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
  afterLockAcquired?: (ctx: { lockPath: string; lockOwner: string }) => void;
  beforeSwap?: (ctx: { stagingDir: string; targetDir: string }) => void;
  afterBackupBeforeCommit?: (ctx: { stagingDir: string; backupDir: string; targetDir: string }) => void;
  afterCommitBeforeVerify?: (ctx: { targetDir: string; backupDir?: string }) => void;
  afterRollbackBeforeVerify?: (ctx: { targetDir: string; backupDir: string }) => void;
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
  | 'UNSUPPORTED_PROTOCOL'
  | 'INCOMPLETE_BRIDGE'
  | 'INVALID_BUNDLE'
  | 'UPGRADE_FAILED_RESTORED'
  | 'UPGRADE_FAILED';

export class BridgeUpgradeError extends Error {
  constructor(
    public readonly code: BridgeUpgradeErrorCode,
    message: string,
    public readonly restored = false,
    public readonly backupPath?: string
  ) {
    super(message);
    this.name = 'BridgeUpgradeError';
  }
}

// Only the pre-release 0.9.0 builds used the final number before we began
// stamping bundles. Never treat a marked final release as a preview.
function compareBuild(a?:string, b?:string, markedA=false, markedB=false): number|null {
  const base = compareSemver(a,b);
  if (base !== 0) return base;
  function rank(value:string, marked:boolean) {
    if (!marked && value === '0.9.0') return [0,0];
    const tag = /-(dev|rc)\.(\d+)$/.exec(value);
    return tag ? [tag[1] === 'dev' ? 1 : 2,Number(tag[2])] : [3,0];
  }
  const left=rank(a!,markedA), right=rank(b!,markedB);
  return Math.sign(left[0]-right[0] || left[1]-right[1]);
}

function readPythonVersionMetadata(initPyPath: string): { version?: string; protocolVersion?: number; deviceScan?: string; numbered?:boolean } {
  let content: string;
  try {
    content = fs.readFileSync(initPyPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    // A transient share failure must reach the refresh tracker so it retries.
    throw err;
  }
  const version = /^__version__[ \t]*=[ \t]*["']([^"'\r\n]+)["']/m.exec(content)?.[1]?.trim();
  const protocol = /^__protocol_version__[ \t]*=([^\r\n]*)/m.exec(content);
  const raw = protocol?.[1].split('#')[0].trim();
  if (protocol && (!raw || !/^\d+$/.test(raw))) {
    throw new BridgeUpgradeError('INCOMPLETE_BRIDGE', 'Invalid Bridge protocol metadata. Restore __init__.py before retrying.');
  }
  const deviceScan = /^__device_scan__[ \t]*=[ \t]*["'](device_scan_v\d+)["']/m.exec(content)?.[1];
  const build = /^__build__[ \t]*=[ \t]*["']([^"'\r\n]+)["']/m.exec(content)?.[1];
  if (build && (build.split('-')[0] !== version || !/^\d+\.\d+\.\d+(?:-(dev|rc)\.[1-9]\d*)?$/.test(build))) {
    throw new BridgeUpgradeError('INCOMPLETE_BRIDGE','Invalid Bridge build metadata.');
  }
  return { version:build ?? version, numbered:!!build, deviceScan, protocolVersion: raw ? Number(raw) : undefined };
}

export function checkDeployedProtocol(protocol?: number): void {
  // Older Bridges do not declare a protocol. Their heartbeat is checked at runtime.
  if (protocol !== undefined && (protocol < BRIDGE_SUPPORTED_PROTOCOL_MIN || protocol > BRIDGE_SUPPORTED_PROTOCOL_MAX)) {
    throw new BridgeUpgradeError('UNSUPPORTED_PROTOCOL',
      'Unsupported workspace Bridge protocol ' + protocol + '. Use a compatible extension or CLI before launching or replacing it.');
  }
}

function requiredBridgeFiles(version?: string): string[] {
  // Early 0.9.0 previews used the final version number before adding these modules.
  // Keep older, independently usable deployments on their original file contract.
  const required: string[] = [...REQUIRED_BRIDGE_FILES];
  if (version && (compareSemver(version,'0.9.0') ?? -1) >= 0) {
    required.push('codesys_anywhere_bridge/dialogMonitor.ps1');
    for (const module of ['dialog_worker','communication', 'device_editor', 'online_access', 'simulation_session', 'sp15_reader', 'resident', 'read_grant',
      'simulation', 'watch_symbols', 'watch_picker', 'capture']) {
      required.push('codesys_anywhere_bridge/' + module + '.py');
    }
  }
  return required;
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

  const meta = readPythonVersionMetadata(
    path.join(targetBridgeDir, 'codesys_anywhere_bridge', '__init__.py')
  );
  const missingFiles: string[] = [];
  for (const rel of requiredBridgeFiles(meta.version)) {
    const abs = path.join(targetBridgeDir, ...rel.split('/'));
    const fstat = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!fstat || !fstat.isFile() || fstat.size === 0) {
      missingFiles.push(rel);
    }
  }

  return {
    exists: true,
    complete: missingFiles.length === 0 && Boolean(meta.version),
    isSymlink: false,
    version: meta.version,
    deviceScan: meta.deviceScan,
    numbered: meta.numbered,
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
  let bundledScan: string | undefined;
  let bundledNumbered = false;
  let bundledProtocolVersion = BRIDGE_SUPPORTED_PROTOCOL_MAX;
  try {
    const srcDir = resolveBundledBridgeSourceDir(options?.explicitBridgeSourceDir);
    const meta = readPythonVersionMetadata(path.join(srcDir, 'codesys_anywhere_bridge', '__init__.py'));
    bundledVersion = meta.version;
    bundledScan = meta.deviceScan;
    bundledNumbered = !!meta.numbered;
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
    deployed.version && bundledVersion ? compareBuild(deployed.version, bundledVersion, deployed.numbered, bundledNumbered) : null;
  const cmpRunningToBundled =
    runningVersion && bundledVersion ? compareBuild(runningVersion, bundledVersion, !!hb?.agentBuild, bundledNumbered) : null;
  const cmpDeployedToRunning =
    deployed.version && runningVersion ? compareBuild(deployed.version, runningVersion, deployed.numbered, !!hb?.agentBuild) : null;

  // Preview packages share a semver. Distinguish missing disk support from a
  // still-running old script using metadata already read during the check.
  const scanUpdate = bundledVersion === '0.9.0' && deployed.version === bundledVersion &&
    bundledScan === 'device_scan_v3' && (!deployed.deviceScan || deployed.deviceScan === 'device_scan_v2');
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
      upgradeAvailable = scanUpdate || (cmpDeployedToBundled !== null && cmpDeployedToBundled < 0);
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
        compareBuild(deployed.version, bundledVersion, deployed.numbered, bundledNumbered) === 0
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
  } else if ((cmpRunningToBundled ?? 0) > 0 || (cmpDeployedToBundled ?? 0) > 0) {
    state = 'bridge_newer';
    bridgeNewer = true;
    nextStep = 'A newer Bridge is already installed. No downgrade will be performed.';
  } else if (scanUpdate && runningVersion === deployed.version) {
    state = 'update_available';
    upgradeAvailable = true;
    nextStep = 'Update the workspace Bridge for device selection, then reload it in CODESYS.';
  } else if (deployed.version === '0.9.0' && runningVersion === deployed.version &&
      ((deployed.deviceScan === 'device_scan_v3' && !hb.capabilities?.includes(deployed.deviceScan)) ||
       !hb.capabilities?.includes('communication_info_v1') || !hb.capabilities.includes('device_editor_v1') ||
       !hb.capabilities.includes('device_status_v1') || !('dialogSession' in hb) ||
       (hb.capabilities.includes('simulation_session_v1') && !('onlineAccess' in hb)))) {
    // Same-version previews can still be resident after deploying new files.
    state = 'restart_required';
    reloadRequired = true;
    nextStep = 'The IDE is still using a preview Bridge. Reload the deployed Bridge script in CODESYS.';
  } else if (cmpDeployedToRunning !== null && cmpDeployedToRunning > 0) {
    state = 'restart_required';
    reloadRequired = true;
    upgradeAvailable = cmpDeployedToBundled !== null && cmpDeployedToBundled < 0;
    bridgeNewer = cmpDeployedToBundled !== null && cmpDeployedToBundled > 0;
    nextStep = `Bridge ${deployed.version} is deployed on disk, but CODESYS is still running ${runningVersion}. Reload ${paths.windowsDaemonScriptPath || paths.daemonScriptPath} in CODESYS (Tools -> Scripting -> Execute Script File...).`;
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
    deployedNumbered: deployed.numbered,
    deployedProtocolVersion: deployed.protocolVersion,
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
  for (const reqRel of requiredBridgeFiles(expectedVersion)) {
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

function safeRemoveRealTree(dirPath: string): void {
  try {
    const stat = fs.lstatSync(dirPath, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink()) {
      return;
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const child = path.join(dirPath, entry.name);
        const childStat = fs.lstatSync(child, { throwIfNoEntry: false });
        if (!childStat) continue;
        if (childStat.isSymbolicLink()) {
          // Never traverse into symlink targets; unlink only the symlink entry itself if inside our temp tree
          fs.unlinkSync(child);
        } else if (childStat.isDirectory()) {
          safeRemoveRealTree(child);
        } else {
          fs.unlinkSync(child);
        }
      }
      fs.rmdirSync(dirPath);
    } else {
      fs.unlinkSync(dirPath);
    }
  } catch {
    // ignore best-effort cleanup failure
  }
}

function collectTreeManifest(rootDir: string): Map<string, string> {
  const manifest = new Map<string, string>();
  const walk = (currentDir: string, relPrefix: string): void => {
    const dirStat = fs.lstatSync(currentDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new BridgeUpgradeError(
        'UNSAFE_PATH',
        `Refusing to process symbolic link or non-directory inside Bridge tree: ${currentDir}`
      );
    }
    for (const entry of fs.readdirSync(currentDir)) {
      const fullPath = path.join(currentDir, entry);
      const relPath = relPrefix ? `${relPrefix}/${entry}` : entry;
      const entryStat = fs.lstatSync(fullPath);
      if (entryStat.isSymbolicLink()) {
        throw new BridgeUpgradeError(
          'UNSAFE_PATH',
          `Refusing to upgrade Bridge containing symbolic link: ${relPath}`
        );
      }
      if (entryStat.isDirectory()) {
        walk(fullPath, relPath);
      } else if (entryStat.isFile()) {
        manifest.set(relPath, sha256File(fullPath));
      }
    }
  };
  walk(rootDir, '');
  return manifest;
}

function verifyTreeManifest(rootDir: string, expected: Map<string, string>): boolean {
  try {
    const actual = collectTreeManifest(rootDir);
    if (actual.size !== expected.size) {
      return false;
    }
    for (const [rel, sha] of expected.entries()) {
      if (actual.get(rel) !== sha) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

// PID alone is ambiguous on a Mac/Windows share. Do not publish the account or hostname.
const localClient = crypto.createHash('sha256')
  .update(JSON.stringify([process.platform, os.hostname(), os.homedir()])).digest('hex');
const lockBusy = 'Workspace busy. Wait for the current operation to finish and retry.';
const lockUnknown = 'Workspace lock ownership is unknown. Check other clients before recovering operation.lock.';

function readOperation(file: string) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) return;
    const raw = fs.readFileSync(file, 'utf8');
    const data = JSON.parse(raw);
    if (!data || !Number.isSafeInteger(data.pid) || data.pid <= 0 ||
        typeof data.started !== 'string' || !Number.isFinite(Date.parse(data.started))) return;
    return {raw, data, age:Date.now() - Math.max(stat.mtimeMs,Date.parse(data.started))};
  } catch { return; } // Includes a writer between exclusive creation and its first write.
}

function abandoned(file: string) {
  const lock = readOperation(file);
  if (!lock) return;
  const {data,age} = lock;
  const legacy = Object.keys(data).sort().join(',') === 'pid,started';
  if (legacy) {
    if (age < 120000) return;
  } else {
    if (data.host !== localClient || !['sync','bridge_upgrade'].includes(data.operation) ||
        typeof data.owner !== 'string' || !data.owner.startsWith(String(data.pid)+'-') ||
        !/^[0-9]+-[a-f0-9-]{36}$/.test(data.owner) || age < 1500) return;
    // A reload may still be executing in the IDE after the extension host exits.
    if (data.operation === 'bridge_upgrade' &&
        (!Number.isFinite(data.expires) || data.expires * 1000 >= Date.now())) return;
  }
  try {
    process.kill(data.pid, 0); // Existence probe only. Access denied is not proof of exit.
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') return {raw:lock.raw, legacy};
  }
}

function recoverOperation(file: string, approvedLegacy?: string): boolean {
  const stale = abandoned(file);
  if (!stale || (stale.legacy && stale.raw !== approvedLegacy)) return false;
  // Serialize competing reapers of this exact generation. A late waiter must
  // re-read the owner after claiming it, even if the previous claim is gone.
  const claim = file + '.recover-' + crypto.createHash('sha256').update(stale.raw).digest('hex');
  try { fs.writeFileSync(claim, '', {flag:'wx'}); } catch { return false; }
  try {
    if (abandoned(file)?.raw !== stale.raw) return false;
    fs.unlinkSync(file);
    return true;
  } catch { return false; }
  finally { try { fs.unlinkSync(claim); } catch { /* scoped to the old generation */ } }
}

export function workspaceOperationBusy(root: string): boolean {
  const file = path.join(root, METADATA_DIR_NAME, 'operation.lock');
  return fs.existsSync(file) && abandoned(file)?.legacy !== false;
}

function releaseOwnedLock(lockPath: string, lockOwner: string, retries = 3): void {
  try {
    const current = readOperation(lockPath);
    if (!current) {
      if (fs.existsSync(lockPath) && retries) setTimeout(() => releaseOwnedLock(lockPath,lockOwner,retries-1),150).unref();
      return;
    }
    if (current.data.owner !== lockOwner || current.data.host !== localClient) return;
    fs.unlinkSync(lockPath);
  } catch {
    // A brief Windows sharing violation must not permanently block a live host.
    if (retries) setTimeout(() => releaseOwnedLock(lockPath,lockOwner,retries-1), 150).unref();
  }
}

function preserveBackupSafely(metaDir: string, tempBackupDir: string, preferredName: string, token: string): string {
  const backupContainer = path.join(metaDir, 'bridge-backup');
  try {
    const containerStat = fs.lstatSync(backupContainer, { throwIfNoEntry: false });
    if (containerStat && (containerStat.isSymbolicLink() || !containerStat.isDirectory())) {
      // Never follow or delete a symlinked backup container; retain the isolated tempBackupDir.
      return tempBackupDir;
    }
    if (!containerStat) {
      fs.mkdirSync(backupContainer);
    }
    const preferredPath = path.join(backupContainer, preferredName);
    const prevStat = fs.lstatSync(preferredPath, { throwIfNoEntry: false });
    if (prevStat && prevStat.isSymbolicLink()) {
      // Never remove a symlinked target; save under a unique sibling directory instead.
      const fallbackPath = path.join(backupContainer, `${preferredName}-${token}`);
      fs.renameSync(tempBackupDir, fallbackPath);
      return fallbackPath;
    }
    if (prevStat) {
      safeRemoveRealTree(preferredPath);
    }
    fs.renameSync(tempBackupDir, preferredPath);
    return preferredPath;
  } catch {
    return tempBackupDir;
  }
}

function acquireOperation(workspaceRoot: string, operation: 'sync'|'bridge_upgrade', instance?: string, approvedLegacy?: string) {
  const wsStat = fs.lstatSync(workspaceRoot, { throwIfNoEntry: false });
  if (!wsStat || wsStat.isSymbolicLink() || !wsStat.isDirectory()) {
    throw new BridgeUpgradeError('INVALID_WORKSPACE', `Workspace directory does not exist or is unsafe: ${workspaceRoot}`);
  }

  const metaDir = path.join(workspaceRoot, METADATA_DIR_NAME);
  const metaStat = fs.lstatSync(metaDir, { throwIfNoEntry: false });
  if (metaStat && (metaStat.isSymbolicLink() || !metaStat.isDirectory())) {
    throw new BridgeUpgradeError(
      'UNSAFE_PATH',
      'Refusing to deploy Bridge through a symlink or non-directory .codesys-anywhere path.'
    );
  }

  // Ensure .codesys-anywhere exists and is writable before acquiring the cross-process operation lock.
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

  // Cross-process atomic lock shared with ThreeWaySyncEngine (operation.lock via O_EXCL / 'wx').
  const opLockPath = path.join(metaDir, 'operation.lock');
  const lockOwner = `${process.pid}-${crypto.randomUUID()}`;
  const expires = Math.floor(Date.now() / 1000) + 50;
  const lockPayload = JSON.stringify({
    instance, expires:operation === 'bridge_upgrade' ? expires : undefined,
    pid: process.pid, host:localClient, owner:lockOwner, operation,
    started: new Date().toISOString(),
  });
  try {
    try {
      fs.writeFileSync(opLockPath, lockPayload, {flag:'wx'});
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || !recoverOperation(opLockPath,approvedLegacy)) throw err;
      fs.writeFileSync(opLockPath, lockPayload, {flag:'wx'});
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EEXIST') {
      throw new BridgeUpgradeError(
        'OPERATION_IN_PROGRESS',
        readOperation(opLockPath)?.data.host === localClient ? lockBusy : lockUnknown
      );
    }
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
      throw new BridgeUpgradeError(
        'PERMISSION_DENIED',
        `Cannot create operation lock in workspace metadata directory (${code}): ${metaDir}`
      );
    }
    throw err;
  }

  return { metaDir, opLockPath, lockOwner, expires };
}

type UpgradeLock = ReturnType<typeof acquireOperation>;
type LegacyRecovery = (pid:number, started:string) => Promise<boolean>;

// The synchronous deployment API stays fail-fast. Interactive upgrades and
// editor/CLI/MCP operations can yield to the current holder without blocking UI.
async function waitForOperation(root:string, operation:'sync'|'bridge_upgrade', instance?:string,
  waiting?:()=>void, confirmLegacy?:LegacyRecovery): Promise<UpgradeLock> {
  const file = path.join(root,METADATA_DIR_NAME,'operation.lock');
  const deadline = Date.now()+10000;
  let notified = false;
  let approved: string | undefined;
  for (;;) {
    try { return acquireOperation(root,operation,instance,approved); }
    catch (err) {
      if (!(err instanceof BridgeUpgradeError) || err.code !== 'OPERATION_IN_PROGRESS') throw err;
      const old = confirmLegacy && !approved ? abandoned(file) : undefined;
      if (old?.legacy && confirmLegacy) {
        const {pid,started} = JSON.parse(old.raw);
        if (!await confirmLegacy(pid,started)) throw err;
        approved = old.raw;
        continue;
      }
      if (Date.now() >= deadline) throw err;
      if (!notified) waiting?.();
      notified = true;
      await new Promise(resolve => setTimeout(resolve,150));
    }
  }
}

export async function acquireSyncOperation(root:string): Promise<()=>void> {
  const lock = await waitForOperation(root,'sync');
  return () => releaseOwnedLock(lock.opLockPath,lock.lockOwner);
}

type ReloadDeployment = {
  publicKey: string;
  files: Map<string, string>;
  previous?: Map<string, string>;
};

export function upgradeCodesysBridge(workspaceRoot: string, options?: UpgradeBridgeOptions): UpgradeBridgeResult {
  const lock = acquireOperation(workspaceRoot,'bridge_upgrade');
  try {
    return deployLocked(workspaceRoot, lock, options);
  } finally {
    releaseOwnedLock(lock.opLockPath, lock.lockOwner);
  }
}

function deployLocked(workspaceRoot: string, lock: UpgradeLock, options?: UpgradeBridgeOptions,
  reload?: ReloadDeployment, beforeSwap?:()=>void): UpgradeBridgeResult {
    const {metaDir, opLockPath, lockOwner} = lock;
    options?._testHooks?.afterLockAcquired?.({ lockPath: opLockPath, lockOwner });

    // Re-check all preconditions INSIDE the acquired lock!
    const targetBridgeDir = path.join(metaDir, 'bridge');
    const targetStat = fs.lstatSync(targetBridgeDir, { throwIfNoEntry: false });
    if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isDirectory())) {
      throw new BridgeUpgradeError('UNSAFE_PATH', 'Refusing to overwrite symlink or non-directory Bridge path.');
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
    if (!bundledMeta.version || !parseSemver(bundledMeta.version)) {
      throw new BridgeUpgradeError('INVALID_BUNDLE', 'Bundled Bridge source is missing a valid __version__.');
    }
    checkDeployedProtocol(bundledMeta.protocolVersion);
    const bundledVersion = bundledMeta.version;

    const statusBefore = inspectBridgeStatus(workspaceRoot, {
      clientVersion: options?.clientVersion,
      explicitBridgeSourceDir: srcRoot,
      heartbeat: hb,
    });

    if (targetStat) {
      if (!parseSemver(statusBefore.deployedVersion)) {
        throw new BridgeUpgradeError('INCOMPLETE_BRIDGE',
          'Cannot verify the existing Bridge version. Check the shared folder or restore __init__.py before retrying.');
      }
      checkDeployedProtocol(statusBefore.deployedProtocolVersion);
    }
    if (!options?.allowDowngrade) {
      const deployedNewer =
        statusBefore.deployedVersion !== undefined &&
        (compareBuild(statusBefore.deployedVersion, bundledVersion, statusBefore.deployedNumbered, bundledMeta.numbered) ?? 0) > 0;
      const runningNewer =
        statusBefore.runningVersion !== undefined &&
        (compareBuild(statusBefore.runningVersion, bundledVersion, !!hb?.agentBuild, bundledMeta.numbered) ?? 0) > 0;
      if (deployedNewer || runningNewer) {
        throw new BridgeUpgradeError(
          'BRIDGE_NEWER_THAN_BUNDLED',
          `Existing Bridge (${statusBefore.runningVersion || statusBefore.deployedVersion}) is newer than bundled Bridge (${bundledVersion}). Refusing automatic downgrade.`
        );
      }
    }

    // Record full file manifest & SHA-256 of the existing Bridge BEFORE touching anything (also rejects internal symlinks).
    const hadPreviousBridge = Boolean(targetStat);
    const previousManifest = hadPreviousBridge ? collectTreeManifest(targetBridgeDir) : undefined;

    const token = `${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
    const stagingDir = path.join(metaDir, `.bridge-staging-${token}`);
    const tempBackupDir = path.join(metaDir, `.bridge-backup-${token}`);
    const expectedHashes = reload?.files ?? new Map<string, string>();
    if (reload) reload.previous = previousManifest;

    // Step 1: Stage & verify completely in an isolated temporary directory BEFORE touching existing Bridge.
    try {
      copyTreeCollectingHashes(
        path.join(srcRoot, 'codesys_anywhere_bridge'),
        path.join(stagingDir, 'codesys_anywhere_bridge'),
        'codesys_anywhere_bridge',
        expectedHashes
      );
      copyTreeCollectingHashes(path.join(srcRoot, 'scripts'), stagingDir, '', expectedHashes);
      if (reload) {
        fs.writeFileSync(path.join(stagingDir, 'reload-public.xml'), reload.publicKey, {flag:'wx'});
        expectedHashes.set('reload-public.xml', crypto.createHash('sha256').update(reload.publicKey).digest('hex'));
      }
      verifyDeployedTree(stagingDir, bundledVersion, expectedHashes);
      options?._testHooks?.beforeSwap?.({ stagingDir, targetDir: targetBridgeDir });
      beforeSwap?.();
    } catch (err) {
      safeRemoveRealTree(stagingDir);
      if (err instanceof BridgeUpgradeError) throw err;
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

    // Step 2: Back up old Bridge (if present), atomically swap staging -> bridge, verify, or roll back with SHA-256 check!
    if (hadPreviousBridge) {
      try {
        fs.renameSync(targetBridgeDir, tempBackupDir);
      } catch (err) {
        safeRemoveRealTree(stagingDir);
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
      // Automatic rollback: restore backed-up previous Bridge via copy + full SHA-256 verification so tempBackupDir remains intact if restore fails!
      safeRemoveRealTree(stagingDir);
      let restored = false;
      let retainedBackupPath: string | undefined;
      if (hadPreviousBridge && previousManifest && fs.existsSync(tempBackupDir)) {
        safeRemoveRealTree(targetBridgeDir);
        try {
          fs.cpSync(tempBackupDir, targetBridgeDir, { recursive: true, force: true });
          options?._testHooks?.afterRollbackBeforeVerify?.({
            targetDir: targetBridgeDir,
            backupDir: tempBackupDir,
          });
          restored = verifyTreeManifest(targetBridgeDir, previousManifest);
        } catch {
          restored = false;
        }
        retainedBackupPath = preserveBackupSafely(
          metaDir,
          tempBackupDir,
          restored ? 'previous' : `recovery-${token}`,
          token
        );
      } else if (!hadPreviousBridge) {
        safeRemoveRealTree(targetBridgeDir);
      }
      throw new BridgeUpgradeError(
        restored ? 'UPGRADE_FAILED_RESTORED' : 'UPGRADE_FAILED',
        restored
          ? `Bridge upgrade failed and the previous Bridge (${statusBefore.deployedVersion || 'unknown'}) was restored and verified: ${err instanceof Error ? err.message : String(err)}`
          : `Bridge upgrade failed and automatic restoration could not be verified${retainedBackupPath ? ` (backup preserved at ${retainedBackupPath})` : ''}: ${err instanceof Error ? err.message : String(err)}`,
        restored,
        retainedBackupPath
      );
    }

    // Step 3: Preserve a single clean backup of the previous Bridge (symlink-safe!)
    let savedBackupPath: string | undefined;
    if (hadPreviousBridge && fs.existsSync(tempBackupDir)) {
      savedBackupPath = preserveBackupSafely(metaDir, tempBackupDir, 'previous', token);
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
        statusAfter.protocolCompatible && !statusAfter.reloadRequired &&
        (compareBuild(runningAfter, bundledVersion, !!hb?.agentBuild, bundledMeta.numbered) ?? -1) >= 0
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

function restoreReload(result: UpgradeBridgeResult, deployment: ReloadDeployment, lock: UpgradeLock): never {
  const {targetBridgeDir: target, backupPath: backup} = result;
  const failed = path.join(lock.metaDir, '.bridge-rejected-' + lock.lockOwner);
  try {
    if (!backup || !deployment.previous || !verifyTreeManifest(backup, deployment.previous) ||
        !verifyTreeManifest(target, deployment.files) || !ownsUpgrade(lock)) throw new Error();
    fs.renameSync(target, failed);
    try {
      fs.cpSync(backup, target, {recursive:true, errorOnExist:true, force:false});
      if (!verifyTreeManifest(target, deployment.previous)) throw new Error();
    } catch {
      if (!fs.existsSync(target)) fs.renameSync(failed, target);
      throw new Error();
    }
  } catch {
    throw new BridgeUpgradeError('UPGRADE_FAILED', 'Could not verify restoration. Check the Bridge backup.', false, backup);
  }
  try { safeRemoveRealTree(failed); } catch { /* retain isolated rejected files */ }
  throw new BridgeUpgradeError('UPGRADE_FAILED_RESTORED', 'Reload rejected. Previous Bridge restored.', true, backup);
}

function ownsUpgrade(lock: UpgradeLock): boolean {
  try {
    return Date.now() < lock.expires * 1000 &&
      JSON.parse(fs.readFileSync(lock.opLockPath, 'utf8')).owner === lock.lockOwner;
  } catch { return false; }
}

function reloadPublicKey(privateKey:crypto.KeyObject):string {
  const jwk = crypto.createPublicKey(privateKey).export({format:'jwk'});
  const b64 = (s: string) => Buffer.from(s,'base64url').toString('base64');
  const publicKey = '<RSAKeyValue><Modulus>' + b64(jwk.n!) + '</Modulus><Exponent>' +
    b64(jwk.e!) + '</Exponent></RSAKeyValue>';
  return publicKey;
}

export function matchesReloadKey(hb:AgentHeartbeat, key:crypto.KeyObject):boolean {
  return !!hb.capabilities?.includes('bridge_reload_v1') && !!hb.bridgeReload &&
    /^[0-9a-f]{32}$/.test(hb.bridgeReload.instance) &&
    hb.bridgeReload.key === crypto.createHash('sha256').update(reloadPublicKey(key)).digest('hex');
}

// An IDE blocked in a modal dialog may have stopped sending heartbeats.
// Do not treat a recent missing pulse as permission to replace running code.
function requireStopped(transport:FileQueueTransport) {
  if (!fs.existsSync(transport.heartbeatFile)) return;
  const last=transport.getHeartbeat(Number.MAX_SAFE_INTEGER);
  if (last && !transport.getHeartbeat()) {
    if (process.platform === 'win32' && Number.isSafeInteger(last.pid) && last.pid>0) {
      try { process.kill(last.pid,0); }
      catch (err) { if ((err as NodeJS.ErrnoException).code==='ESRCH') return; }
    } else if (last.plcOnline===false && last.projectDirty===false && !last.projectActivity &&
        !last.watchSession && Date.now()-last.timestamp*1000>=120000) return;
  }
  throw new BridgeUpgradeError('OPERATION_IN_PROGRESS','Check that the workspace IDE is closed before updating Bridge.');
}

// Only called from explicit launcher paths, never by status checks or heartbeat polls.
export function prepareLaunchBridge(workspaceRoot:string, source?:string, signingKey?:crypto.KeyObject) {
  const transport = new FileQueueTransport(workspaceRoot);
  const options = {explicitBridgeSourceDir:source,heartbeat:null};
  const publicKey = signingKey && reloadPublicKey(signingKey);
  const needsUpdate = () => {
    const status = inspectBridgeStatus(workspaceRoot,options);
    if (status.bridgeNewer) return false;
    if (status.upgradeAvailable) return true;
    if (!publicKey || !status.deployedComplete || !status.bundledVersion) return false;
    const file=path.join(status.targetBridgeDir,'reload-public.xml');
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    return !stat || !stat.isFile() || stat.size>2048 || fs.readFileSync(file,'utf8')!==publicKey;
  };
  if (!needsUpdate()) return;
  const lock = acquireOperation(workspaceRoot,'bridge_upgrade');
  try {
    requireStopped(transport);
    const deployed = inspectDeployedBridge(workspaceRoot);
    if (deployed.exists && !deployed.complete)
      throw new BridgeUpgradeError('INCOMPLETE_BRIDGE','Check the existing Bridge files before updating.');
    if (!needsUpdate()) return;
    return deployLocked(workspaceRoot,lock,options,publicKey ? {publicKey,files:new Map()} : undefined,
      () => requireStopped(transport));
  } finally {
    releaseOwnedLock(lock.opLockPath,lock.lockOwner);
  }
}

// Only the interactive extension holds a signing key. The queue never accepts
// a caller-specified module, script, import path or command to execute.
export async function updateRunningBridge(workspaceRoot: string, privateKey: crypto.KeyObject,
  options: Pick<UpgradeBridgeOptions,'clientVersion'|'explicitBridgeSourceDir'>,
  progress?: (step: 'wait'|'prepare'|'deploy'|'verify') => void,
  confirmLegacy?: LegacyRecovery): Promise<UpgradeBridgeResult> {
  const transport = new FileQueueTransport(workspaceRoot);
  const hb = transport.getHeartbeat();
  const publicKey = reloadPublicKey(privateKey);
  const deployment: ReloadDeployment = {publicKey, files:new Map()};
  const reload = hb?.bridgeReload;
  const instance = hb && reload && matchesReloadKey(hb,privateKey) ? reload.instance : undefined;
  const busy = () => new BridgeUpgradeError('OPERATION_IN_PROGRESS',
    'Save the project, finish pending operations and log out before updating Bridge.');
  if (hb && (hb.plcOnline !== false || hb.projectActivity || hb.watchSession || hb.projectDirty !== false)) throw busy();
  if (!hb) requireStopped(transport);
  const lock = await waitForOperation(workspaceRoot,'bridge_upgrade',instance,()=>progress?.('wait'),confirmLegacy);
  const owner = lock.lockOwner;
  const marker = path.join(transport.transportRoot, 'bridge-reload-' + owner + '.json');
  const temp = marker + '.tmp';
  try {
    // Waiting for the previous writer (or a human checking a legacy lock)
    // may have outlived the original heartbeat or changed the bound project.
    const current = transport.getHeartbeat();
    if (current?.pid !== hb?.pid || current?.openProjectPath !== hb?.openProjectPath ||
        current?.bridgeReload?.instance !== hb?.bridgeReload?.instance ||
        (current && (current.plcOnline !== false || current.projectDirty !== false ||
          current.projectActivity || current.watchSession))) throw busy();
    if (!instance && fs.existsSync(transport.requestsDir) &&
        fs.readdirSync(transport.requestsDir).some(n => /^req-.*\.json$/.test(n))) throw busy();
    let ready = current;
    if (current && instance) {
      progress?.('prepare');
      ready = await transport.waitForReload(current, owner, 'ready', 8000);
      if (ready?.bridgeReload?.phase !== 'ready' || !ownsUpgrade(lock)) throw busy();
    }
    progress?.('deploy');
    if (!ownsUpgrade(lock)) throw busy();
    const live = transport.getHeartbeat();
    if ((live?.pid !== hb?.pid || live?.openProjectPath !== hb?.openProjectPath ||
        live?.projectSaveStamp !== current?.projectSaveStamp) ||
        (live && (live.plcOnline !== false || live.projectDirty !== false || live.watchSession || live.projectActivity)) ||
        (instance && (live?.bridgeReload?.owner !== owner || live.bridgeReload.phase !== 'ready'))) throw busy();
    const result = deployLocked(workspaceRoot, lock, {...options, heartbeat:ready}, deployment);
    if (!current || !instance) {
      if (current) {
        result.runningUpdated = false;
        result.reloadRequired = true;
        result.nextStep = 'Reload the deployed Bridge once in CODESYS to enable hot updates.';
      }
      return result;
    }
    progress?.('verify');
    try {
      const body = JSON.stringify({owner, instance, expires:lock.expires, version:result.deployedVersion,
        files:Object.fromEntries(deployment.files)});
      const signature = crypto.sign('sha256', Buffer.from(body), privateKey).toString('base64');
      fs.writeFileSync(temp, JSON.stringify({owner, body, signature}), {flag:'wx'});
      if (!ownsUpgrade(lock) || lock.expires * 1000 - Date.now() < 15000) throw busy();
      fs.renameSync(temp, marker);
    } catch {
      return restoreReload(result, deployment, lock);
    }
    const beat = await transport.waitForReload(current, owner, 'active', 15000);
    if (beat?.bridgeReload?.phase === 'failed') return restoreReload(result, deployment, lock);
    if (!beat || beat.bridgeReload?.phase !== 'active' || beat.agentVersion !== result.deployedVersion ||
        !beat.capabilities?.includes('bridge_reload_v1') || !evaluateHeartbeatProtocol(beat).protocolCompatible) {
      // Never rewrite the disk on ambiguous timeout. The new timer may already be running.
      throw new BridgeUpgradeError('UPGRADE_FAILED', 'New Bridge heartbeat not confirmed. Check Bridge before retrying.',
        false, result.backupPath);
    }
    const statusAfter = inspectBridgeStatus(workspaceRoot, {...options, heartbeat:beat});
    return {...result, runningUpdated:true, reloadRequired:false, runningVersionAfter:beat.agentVersion,
      statusAfter, nextStep:statusAfter.nextStep};
  } finally {
    for (const file of [temp, marker]) {
      try { fs.unlinkSync(file); } catch { /* one-use marker expires with its lock */ }
    }
    releaseOwnedLock(lock.opLockPath, owner);
  }
}
