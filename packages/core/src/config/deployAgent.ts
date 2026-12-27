import fs from 'node:fs';
import path from 'node:path';

export interface DeployAgentResult {
  targetAgentDir: string;
  deployedFiles: string[];
  daemonScriptPath: string;
  windowsLauncherPath: string;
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
  };
}
