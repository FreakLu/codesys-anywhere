import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentHeartbeat } from '../types';
import { FileQueueTransport } from '../transport/fileQueueTransport';
import { resolveBundledBridgeSourceDir } from './bridgeSource';
import {
  BridgeUpgradeError,
  checkDeployedProtocol,
  parseSemver,
  compareSemver,
  inspectBridgeStatus,
  inspectDeployedBridge,
  prepareLaunchBridge,
  matchesReloadKey,
  upgradeCodesysBridge,
} from './bridgeManager';

export { resolveBundledBridgeSourceDir };

export interface DeployBridgeResult {
  targetBridgeDir: string;
  deployedFiles: string[];
  daemonScriptPath: string;
  windowsLauncherPath: string;
  windowsHeadlessLauncherPath: string;
}

export interface LaunchDaemonOptions {
  signingKey?: import('node:crypto').KeyObject;
  onDeployed?: (version:string, backup?:string)=>void;
  headless?: boolean;
  waitOnlineMs?: number;
  /** Windows-only override, scoped to the launcher process. */
  windowsExecutable?: string;
  background?: boolean;
  explicitBridgeSourceDir?: string;
}

export interface LaunchDaemonResult {
  alreadyRunning: boolean;
  launched: boolean;
  online: boolean;
  method: 'existing' | 'parallels-open' | 'win32-cmd';
  launcherBatPath: string;
  vmAppPath?: string;
  heartbeat: AgentHeartbeat | null;
}

// Unified safe deployment entry: always uses atomic lock, symlink checks, staging SHA-256 verification, backup, and rollback.
export function deployCodesysBridgeToWorkspace(
  workspaceRoot: string,
  explicitSourceDir?: string
): DeployBridgeResult {
  const res = upgradeCodesysBridge(workspaceRoot, {
    explicitBridgeSourceDir: explicitSourceDir,
  });
  return {
    targetBridgeDir: res.targetBridgeDir,
    deployedFiles: res.deployedFiles,
    daemonScriptPath: res.daemonScriptPath,
    windowsLauncherPath: res.windowsLauncherPath,
    windowsHeadlessLauncherPath: res.windowsHeadlessLauncherPath,
  };
}

export function findParallelsWindowsVmApp(): string | null {
  if (process.platform !== 'darwin') {
    return null;
  }
  const parallelsDir = path.join(os.homedir(), 'Parallels');
  if (!fs.existsSync(parallelsDir)) {
    return null;
  }
  try {
    const pvms = fs
      .readdirSync(parallelsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.toLowerCase().endsWith('.pvm'));

    for (const pvm of pvms) {
      const pvmDir = path.join(parallelsDir, pvm.name);
      const apps = fs
        .readdirSync(pvmDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name.endsWith('.app'));
      const winApp = apps.find((a) => /windows/i.test(a.name)) || apps[0];
      if (winApp) {
        return path.join(pvmDir, winApp.name);
      }
    }
  } catch {
    return null;
  }
  return null;
}

// Resolve a verified, non-downgraded Bridge launcher before starting Windows CODESYS.
// Never bypasses safe path checks, version protection, backup, or integrity verification.
export function resolveLauncherForOfflineStart(
  workspaceRoot: string,
  options?: Pick<LaunchDaemonOptions, 'headless' | 'explicitBridgeSourceDir' | 'signingKey' | 'onDeployed'>
): string {
  const targetBridgeDir = path.join(workspaceRoot, '.codesys-anywhere', 'bridge');
  const existingLauncher = path.join(
    targetBridgeDir,
    options?.headless ? 'start_codesys_headless_daemon.bat' : 'start_codesys_daemon.bat'
  );

  const deployed = inspectDeployedBridge(workspaceRoot);
  if (deployed.isSymlink) {
    throw new BridgeUpgradeError(
      'UNSAFE_PATH',
      'Refusing to launch Bridge through a symbolic link at .codesys-anywhere/bridge.'
    );
  }
  if (deployed.exists && !fs.lstatSync(targetBridgeDir).isDirectory()) {
    throw new BridgeUpgradeError(
      'UNSAFE_PATH',
      'Expected .codesys-anywhere/bridge to be a directory.'
    );
  }

  if (!deployed.exists || (deployed.complete && parseSemver(deployed.version))) {
    checkDeployedProtocol(deployed.protocolVersion);
    const updated = prepareLaunchBridge(workspaceRoot,options?.explicitBridgeSourceDir,options?.signingKey);
    if (updated) options?.onDeployed?.(updated.deployedVersion,updated.backupPath);
    return existingLauncher;
  }

  // Partial or damaged Bridge directory on disk: never overwrite silently!
  const status = inspectBridgeStatus(workspaceRoot, {
    explicitBridgeSourceDir: options?.explicitBridgeSourceDir,
    heartbeat: null,
  });
  if (
    deployed.version &&
    status.bundledVersion &&
    (compareSemver(deployed.version, status.bundledVersion) ?? 0) > 0
  ) {
    throw new BridgeUpgradeError(
      'BRIDGE_NEWER_THAN_BUNDLED',
      `Workspace Bridge (${deployed.version}) is incomplete and newer than bundled Bridge (${status.bundledVersion}). Update your client or restore the Bridge files instead of downgrading.`
    );
  }
  throw new BridgeUpgradeError(
    'INCOMPLETE_BRIDGE',
    `Workspace Bridge files are incomplete or damaged (missing: ${deployed.missingFiles.join(', ') || 'version metadata'}). Run "Check and update Bridge" or "codesys-anywhere upgrade-bridge" to back up and repair before launching.`
  );
}

export class WindowsLauncherError extends Error {
  constructor(readonly exitCode: number | null) {
    super(exitCode === 12 ? 'Cannot find CODESYS.exe. Select the executable or set CODESYS_EXE.'
      : exitCode === 13 ? 'Cannot determine the CODESYS profile. Set CODESYS_PROFILE to the exact profile name.'
      : exitCode === 14 ? 'Missing codesys_anywhere_daemon.py. Check and update Bridge.'
      : exitCode === 15 ? 'Windows could not start CODESYS.exe. Check the installation and permissions.'
      : 'Windows launcher failed. Check PowerShell and the workspace Bridge scripts.');
  }
}

async function runWindowsLauncher(launcher: string, exe?: string, background=false): Promise<void> {
  const env: NodeJS.ProcessEnv = { ...process.env, CA_LAUNCHER: launcher, CA_BACKGROUND: background ? '1' : '0' };
  if (exe) {
    if (!path.isAbsolute(exe) || path.basename(exe).toLowerCase() !== 'codesys.exe' ||
        !fs.statSync(exe, { throwIfNoEntry: false })?.isFile()) {
      throw new WindowsLauncherError(12);
    }
    env.CODESYS_EXE = exe;
  }
  // /s removes the outer quotes. Expand the path once, inside quotes, even on UNC shares.
  // Wait for the batch file to hand off to the GUI, never for CODESYS itself to exit.
  await new Promise<void>((resolve, reject) => {
    const child = spawn('cmd.exe', ['/d', '/v:off', '/s', '/c', '""%CA_LAUNCHER%""'], {
      env, windowsVerbatimArguments: true, windowsHide: true, stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new WindowsLauncherError(code)));
  });
}

export async function launchWindowsCodesysDaemon(
  workspaceRoot: string,
  options?: LaunchDaemonOptions
): Promise<LaunchDaemonResult> {
  const transport = new FileQueueTransport(workspaceRoot);
  const existingHb = transport.getHeartbeat();
  const targetBridgeDir = path.join(workspaceRoot, '.codesys-anywhere', 'bridge');
  const existingLauncher = path.join(
    targetBridgeDir,
    options?.headless ? 'start_codesys_headless_daemon.bat' : 'start_codesys_daemon.bat'
  );

  // Never overwrite or downgrade workspace Bridge files when a Bridge is already running.
  if (existingHb) {
    return {
      alreadyRunning: true,
      launched: false,
      online: true,
      method: 'existing',
      launcherBatPath: existingLauncher,
      heartbeat: existingHb,
    };
  }

  let installed: string | undefined;
  const launcherBatPath = resolveLauncherForOfflineStart(workspaceRoot, {...options,onDeployed:(version,backup)=>{
    installed=version;
    options?.onDeployed?.(version,backup);
  }});
  if (transport.getHeartbeat()) throw new BridgeUpgradeError('OPERATION_IN_PROGRESS',
    'Bridge is already connected.');

  let method: LaunchDaemonResult['method'];
  let vmAppPath: string | undefined;

  if (process.platform === 'win32') {
    await runWindowsLauncher(launcherBatPath, options?.windowsExecutable, options?.background);
    method = 'win32-cmd';
  } else if (process.platform === 'darwin') {
    const foundVmApp = findParallelsWindowsVmApp();
    if (!foundVmApp) {
      throw new Error(
        `No Parallels Windows VM bundle found under ~/Parallels/*.pvm. Start "${launcherBatPath}" manually inside your Windows VM.`
      );
    }
    vmAppPath = foundVmApp;
    execFileSync('open', ['-a', foundVmApp, launcherBatPath]);
    method = 'parallels-open';
  } else {
    throw new Error(
      `Automatic Windows VM daemon launch is not supported on ${process.platform}. Run "${launcherBatPath}" inside your Windows CODESYS host.`
    );
  }

  const waitOnlineMs = options?.waitOnlineMs ?? 45000;
  const deadline = Date.now() + Math.max(0, waitOnlineMs);
  let hb = transport.getHeartbeat();
  while (!hb && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    hb = transport.getHeartbeat();
  }

  if (hb && installed && (hb.agentVersion !== installed ||
      (options?.signingKey && !options.headless && !matchesReloadKey(hb,options.signingKey)))) {
    throw new BridgeUpgradeError('UPGRADE_FAILED','The running Bridge did not confirm the installed build. Check the workspace and restart CODESYS.');
  }
  return {
    alreadyRunning: false,
    launched: true,
    online: hb !== null,
    method,
    launcherBatPath,
    vmAppPath,
    heartbeat: hb,
  };
}
