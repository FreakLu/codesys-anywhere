import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentHeartbeat } from '../types';
import { FileQueueTransport } from '../transport/fileQueueTransport';

export interface DeployAgentResult {
  targetAgentDir: string;
  deployedFiles: string[];
  daemonScriptPath: string;
  windowsLauncherPath: string;
  windowsHeadlessLauncherPath: string;
}

export interface LaunchDaemonOptions {
  headless?: boolean;
  waitOnlineMs?: number;
  explicitAgentSourceDir?: string;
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

function copyDirRecursive(srcDir: string, dstDir: string, deployed: string[], baseOut: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc') || entry.name === '.DS_Store') {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath, deployed, baseOut);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      deployed.push(path.relative(baseOut, dstPath).replace(/\\/g, '/'));
    }
  }
}

export function resolveBundledAgentSourceDir(explicitSourceDir?: string): string {
  const candidates = [
    explicitSourceDir,
    // Monorepo layout from packages/core/dist/config or packages/core/src/config
    path.resolve(__dirname, '../../../codesys-agent'),
    // Packaged inside VS Code extension dist/agent-bundle or agent-tools dist/agent-bundle
    path.resolve(__dirname, '../agent-bundle'),
    path.resolve(__dirname, './agent-bundle'),
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    if (
      fs.existsSync(path.join(candidate, 'codesys_anywhere_agent', 'agent_core.py')) &&
      fs.existsSync(path.join(candidate, 'scripts', 'codesys_anywhere_daemon.py'))
    ) {
      return candidate;
    }
  }
  throw new Error(
    `Could not locate bundled codesys-agent Python sources. Checked: ${candidates.join(', ')}`
  );
}

export function deployCodesysAgentToWorkspace(
  workspaceRoot: string,
  explicitSourceDir?: string
): DeployAgentResult {
  const srcRoot = resolveBundledAgentSourceDir(explicitSourceDir);
  const targetAgentDir = path.join(workspaceRoot, '.codesys-anywhere', 'agent');
  fs.mkdirSync(targetAgentDir, { recursive: true });

  const deployedFiles: string[] = [];
  copyDirRecursive(
    path.join(srcRoot, 'codesys_anywhere_agent'),
    path.join(targetAgentDir, 'codesys_anywhere_agent'),
    deployedFiles,
    workspaceRoot
  );
  copyDirRecursive(
    path.join(srcRoot, 'scripts'),
    targetAgentDir,
    deployedFiles,
    workspaceRoot
  );

  return {
    targetAgentDir,
    deployedFiles: deployedFiles.sort(),
    daemonScriptPath: path.join(targetAgentDir, 'codesys_anywhere_daemon.py'),
    windowsLauncherPath: path.join(targetAgentDir, 'start_codesys_daemon.bat'),
    windowsHeadlessLauncherPath: path.join(
      targetAgentDir,
      'start_codesys_headless_daemon.bat'
    ),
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
      const winApp =
        apps.find((a) => /windows/i.test(a.name)) || apps[0];
      if (winApp) {
        return path.join(pvmDir, winApp.name);
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function launchWindowsCodesysDaemon(
  workspaceRoot: string,
  options?: LaunchDaemonOptions
): Promise<LaunchDaemonResult> {
  const transport = new FileQueueTransport(workspaceRoot);
  const existingHb = transport.getHeartbeat();
  const deployed = deployCodesysAgentToWorkspace(
    workspaceRoot,
    options?.explicitAgentSourceDir
  );
  const launcherBatPath = options?.headless
    ? deployed.windowsHeadlessLauncherPath
    : deployed.windowsLauncherPath;

  if (existingHb) {
    return {
      alreadyRunning: true,
      launched: false,
      online: true,
      method: 'existing',
      launcherBatPath,
      heartbeat: existingHb,
    };
  }

  let method: LaunchDaemonResult['method'];
  let vmAppPath: string | undefined;

  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/c', launcherBatPath], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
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
