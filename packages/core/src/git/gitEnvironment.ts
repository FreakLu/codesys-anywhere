import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_GIT_ENV_CACHE_TTL_MS = 15_000;

interface CachedGitEnvEntry {
  report: GitEnvironmentReport;
  at: number;
}

const gitEnvCache = new Map<string, CachedGitEnvEntry>();

// Share the verified command across workspace checks, sync and history. Never change
// the PATH of the extension host, which is shared with unrelated extensions.
let windowsGit: { command: string; at: number } | undefined;

export function gitExecutable(): string {
  if (process.platform !== 'win32') return 'git';
  if (windowsGit && Date.now() - windowsGit.at < DEFAULT_GIT_ENV_CACHE_TTL_MS) {
    return windowsGit.command;
  }
  // A standalone CLI command may run before the onboarding checks.
  return checkGitEnvironment({ forceRefresh: true }).executablePath ?? 'git';
}

export function clearGitEnvironmentCache(): void {
  windowsGit = undefined;
  gitEnvCache.clear();
}

export type GitEnvironmentStatus =
  | 'ok'
  | 'not_installed'
  | 'path_not_refreshed'
  | 'dubious_ownership'
  | 'permission_error'
  | 'error';

export type HostPlatform = 'win32' | 'darwin' | 'linux';

export interface GitInstallGuide {
  platform: HostPlatform;
  summary: string;
  steps: string[];
  downloadUrl: string;
}

export interface GitCommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: NodeJS.ErrnoException;
}

export interface GitEnvironmentOptions {
  workspaceRoot?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  forceRefresh?: boolean;
  cacheTtlMs?: number;
  runGit?: (executable: string, args: string[], cwd?: string) => GitCommandResult;
  runGitAsync?: (executable: string, args: string[], cwd?: string) => Promise<GitCommandResult>;
  fileExists?: (candidate: string) => boolean;
  isDirWritable?: (targetDir: string) => boolean;
}

export interface GitEnvironmentReport {
  status: GitEnvironmentStatus;
  available: boolean;
  version?: string;
  executablePath?: string;
  detectedUnrefreshedPath?: string;
  platform: HostPlatform;
  workspaceRoot?: string;
  repositoryPath?: string;
  safeDirectoryCommand?: string;
  rawError?: string;
  message: string;
  nextStep: string;
  installGuide?: GitInstallGuide;
}

function normalizePlatform(platform: NodeJS.Platform = process.platform): HostPlatform {
  if (platform === 'win32' || platform === 'darwin') {
    return platform;
  }
  return 'linux';
}

function defaultRunGit(executable: string, args: string[], cwd?: string): GitCommandResult {
  const res = spawnSync(executable, args, {
    cwd,
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
  });
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error as NodeJS.ErrnoException | undefined,
  };
}

function defaultRunGitAsync(executable: string, args: string[], cwd?: string): Promise<GitCommandResult> {
  return new Promise((resolve) => {
    execFile(
      executable,
      args,
      {
        cwd,
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ status: 0, stdout: stdout || '', stderr: stderr || '' });
          return;
        }
        const errObj = error as NodeJS.ErrnoException & { code?: string | number };
        const numericCode = typeof errObj.code === 'number' ? errObj.code : null;
        resolve({
          status: numericCode,
          stdout: stdout || '',
          stderr: stderr || '',
          error: typeof errObj.code === 'string' ? errObj : undefined,
        });
      }
    );
  });
}

function defaultFileExists(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function defaultIsDirWritable(targetDir: string): boolean {
  try {
    fs.accessSync(targetDir, fs.constants.R_OK | fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function getGitInstallGuide(platformInput: NodeJS.Platform = process.platform): GitInstallGuide {
  const platform = normalizePlatform(platformInput);
  if (platform === 'win32') {
    return {
      platform,
      summary: 'Install Git for Windows and keep the default PATH option enabled.',
      steps: [
        'Download Git for Windows from https://git-scm.com/download/win (or run: winget install --id Git.Git -e --source winget).',
        'During setup, keep "Git from the command line and also from 3rd-party software" selected.',
        'After installation, click Recheck Git.',
      ],
      downloadUrl: 'https://git-scm.com/download/win',
    };
  }
  if (platform === 'darwin') {
    return {
      platform,
      summary: 'Install Apple Command Line Tools or Homebrew Git on macOS.',
      steps: [
        'Run `xcode-select --install` in Terminal (or install via Homebrew: `brew install git`).',
        'Finish the installer, reopen VS Code if needed, then click Recheck.',
      ],
      downloadUrl: 'https://git-scm.com/download/mac',
    };
  }
  return {
    platform,
    summary: 'Install Git via your Linux distribution package manager.',
    steps: [
      'Debian/Ubuntu: `sudo apt update && sudo apt install -y git`',
      'Fedora/RHEL: `sudo dnf install -y git` · Arch: `sudo pacman -S git`',
      'After installation completes, reopen VS Code if needed and click Recheck.',
    ],
    downloadUrl: 'https://git-scm.com/download/linux',
  };
}

function parseGitVersion(output: string): string | undefined {
  const match = /git version\s+([^\r\n]+)/i.exec(output);
  return match?.[1]?.trim();
}

function candidateGitExecutables(platform: HostPlatform, env: NodeJS.ProcessEnv): string[] {
  const candidates: string[] = [];
  if (platform === 'win32') {
    const pf = env.ProgramFiles || env.PROGRAMFILES;
    const pf86 = env['ProgramFiles(x86)'];
    const localAppData = env.LOCALAPPDATA || env.LocalAppData;
    if (pf) {
      candidates.push(path.win32.join(pf, 'Git', 'cmd', 'git.exe'));
      candidates.push(path.win32.join(pf, 'Git', 'bin', 'git.exe'));
    }
    if (pf86) {
      candidates.push(path.win32.join(pf86, 'Git', 'cmd', 'git.exe'));
    }
    if (localAppData) {
      candidates.push(path.win32.join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe'));
    }
    candidates.push(
      'C:\\Program Files\\Git\\cmd\\git.exe',
      'C:\\Program Files\\Git\\bin\\git.exe',
      'C:\\Program Files (x86)\\Git\\cmd\\git.exe'
    );
  } else if (platform === 'darwin') {
    candidates.push(
      '/opt/homebrew/bin/git',
      '/usr/local/bin/git',
      '/Library/Developer/CommandLineTools/usr/bin/git',
      '/Applications/Xcode.app/Contents/Developer/usr/bin/git'
    );
  } else {
    candidates.push('/usr/bin/git', '/usr/local/bin/git', '/snap/bin/git');
  }
  // Never resolve a relative Windows environment value against a project directory.
  return Array.from(new Set(candidates)).filter(candidate =>
    platform !== 'win32' || /^[a-z]:\\/i.test(candidate)
  );
}

// Strictly validate a single concrete repository path from Git's dubious ownership message.
// Never emit a wildcard (`*`) or shallow UNC share root, and never execute `git config` automatically.
export function extractSafeDirectoryCommand(
  message: string,
  windows: boolean
): { repositoryPath?: string; command?: string } {
  if (!/detected dubious ownership/i.test(message)) {
    return {};
  }
  const repo = message.match(/ownership in repository at '([^'\r\n]+)'/i)?.[1];
  const candidate = message.match(/git config --global --add safe\.directory '([^'\r\n]+)'/)?.[1];
  const expected = windows && repo?.startsWith('//') ? '%(prefix)/' + repo : repo;
  const safe = Boolean(
    repo &&
      /^(?:[a-z]:\/|\/)/i.test(repo) &&
      !/[*\x00-\x1f‘’“”]/.test(repo) &&
      candidate === expected &&
      (!windows || !repo.startsWith('//') || repo.split('/').length >= 5)
  );
  return {
    repositoryPath: repo,
    command: safe ? `git config --global --add safe.directory '${candidate}'` : undefined,
  };
}

function isPermissionFailure(res: GitCommandResult): boolean {
  const code = res.error?.code;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return true;
  }
  return /permission denied|operation not permitted|access is denied|read-only file system|unable to (?:create|open|access)|cannot open|failed to open/i.test(
    `${res.stderr}\n${res.error?.message || ''}`
  );
}

function isMacOsMissingCltStub(platform: HostPlatform, res: GitCommandResult): boolean {
  return (
    platform === 'darwin' &&
    res.status !== 0 &&
    /xcrun:\s*error|xcode-select|no developer tools were found|invalid active developer path/i.test(
      res.stderr
    )
  );
}

function findUnrefreshedGit(
  platform: HostPlatform,
  env: NodeJS.ProcessEnv,
  runGit: (executable: string, args: string[], cwd?: string) => GitCommandResult,
  fileExists: (candidate: string) => boolean
): { path: string; version: string } | null {
  for (const candidate of candidateGitExecutables(platform, env)) {
    if (!fileExists(candidate)) {
      continue;
    }
    const probe = runGit(candidate, ['--version']);
    if (!probe.error && probe.status === 0) {
      const version = parseGitVersion(probe.stdout);
      if (version) {
        return { path: candidate, version };
      }
    }
  }
  return null;
}

async function findUnrefreshedGitAsync(
  platform: HostPlatform,
  env: NodeJS.ProcessEnv,
  runGitAsync: (executable: string, args: string[], cwd?: string) => Promise<GitCommandResult>,
  fileExists?: (candidate: string) => boolean
): Promise<{ path: string; version: string } | null> {
  for (const candidate of candidateGitExecutables(platform, env)) {
    let exists = false;
    if (fileExists) {
      exists = fileExists(candidate);
    } else {
      try {
        exists = (await fs.promises.stat(candidate)).isFile();
      } catch {
        exists = false;
      }
    }
    if (!exists) {
      continue;
    }
    const probe = await runGitAsync(candidate, ['--version']);
    if (!probe.error && probe.status === 0) {
      const version = parseGitVersion(probe.stdout);
      if (version) {
        return { path: candidate, version };
      }
    }
  }
  return null;
}

function canUseCache(options?: GitEnvironmentOptions): boolean {
  return !options?.runGit && !options?.runGitAsync && !options?.fileExists &&
    !options?.isDirWritable && !options?.env;
}

function storeGitReport(key: string, report: GitEnvironmentReport, options?: GitEnvironmentOptions) {
  if (canUseCache(options)) {
    const at = Date.now();
    gitEnvCache.set(key, { report, at });
    if (report.platform === 'win32' && process.platform === 'win32') {
      windowsGit = report.executablePath ? { command: report.executablePath, at } : undefined;
    }
  }
  return report;
}

function cacheKeyFor(platform: HostPlatform, workspaceRoot?: string): string {
  return `${platform}|${workspaceRoot ? path.resolve(workspaceRoot) : ''}`;
}

function evaluateVersionResult(
  platform: HostPlatform,
  versionRes: GitCommandResult,
  workspaceRoot: string | undefined,
  guide: GitInstallGuide
): { ok: true; version: string } | { ok: false; missingFromPath: boolean; report?: GitEnvironmentReport } {
  const missingFromPath =
    versionRes.error?.code === 'ENOENT' ||
    /spawn(?:Sync)? git ENOENT/i.test(String(versionRes.error?.message || '')) ||
    isMacOsMissingCltStub(platform, versionRes);

  if (missingFromPath) {
    return { ok: false, missingFromPath: true };
  }

  if (isPermissionFailure(versionRes)) {
    return {
      ok: false,
      missingFromPath: false,
      report: {
        status: 'permission_error',
        available: false,
        platform,
        workspaceRoot,
        rawError: versionRes.stderr.trim() || versionRes.error?.message,
        message: 'Git could not be executed due to permission restrictions.',
        nextStep: 'Check Git executable permissions and security policies, then recheck.',
      },
    };
  }

  if (versionRes.error || versionRes.status !== 0) {
    return {
      ok: false,
      missingFromPath: false,
      report: {
        status: 'error',
        available: false,
        platform,
        workspaceRoot,
        rawError: versionRes.stderr.trim() || versionRes.error?.message || `exit ${versionRes.status}`,
        message: 'Git check failed. Inspect the Git installation before retrying.',
        nextStep: 'Run `git --version` in a terminal to diagnose the error, then recheck.',
        installGuide: guide,
      },
    };
  }

  return { ok: true, version: parseGitVersion(versionRes.stdout) || versionRes.stdout.trim() };
}

function buildMissingFromPathReport(
  platform: HostPlatform,
  versionRes: GitCommandResult,
  workspaceRoot: string | undefined,
  guide: GitInstallGuide,
  found: { path: string; version: string } | null
): GitEnvironmentReport {
  if (found) {
    return {
      status: 'path_not_refreshed',
      available: false,
      version: found.version,
      detectedUnrefreshedPath: found.path,
      platform,
      workspaceRoot,
      rawError: versionRes.error?.message || versionRes.stderr.trim() || undefined,
      message:
        'Git is installed, but PATH has not refreshed in this session. Fully restart VS Code or add Git to PATH, then recheck.',
      nextStep: `Git ${found.version} was found at ${found.path}. Restart VS Code (or your terminal) so PATH reloads, then recheck.`,
      installGuide: guide,
    };
  }
  return {
    status: 'not_installed',
    available: false,
    platform,
    workspaceRoot,
    rawError: versionRes.error?.message || versionRes.stderr.trim() || undefined,
    message: 'Git was not found. Install Git and restart VS Code.',
    nextStep: guide.summary,
    installGuide: guide,
  };
}

function evaluateRepoResult(
  platform: HostPlatform,
  version: string,
  workspaceRoot: string,
  repoCheck: GitCommandResult,
  writable: boolean,
  executablePath: string
): GitEnvironmentReport {
  const combinedErr = `${repoCheck.stderr}\n${repoCheck.error?.message || ''}`.trim();

  if (/detected dubious ownership/i.test(combinedErr)) {
    const extracted = extractSafeDirectoryCommand(combinedErr, platform === 'win32');
    return {
      status: 'dubious_ownership',
      available: false,
      version,
      executablePath,
      platform,
      workspaceRoot,
      repositoryPath: extracted.repositoryPath,
      safeDirectoryCommand: extracted.command,
      rawError: combinedErr,
      message:
        'Git blocked this folder. Run git status and verify ownership before trusting this repository.',
      nextStep: extracted.command
        ? `Verify ownership, run this single-repository command, then recheck: ${extracted.command}`
        : 'Run `git status` in this workspace to inspect the repository path and verify ownership before adding a single-repository safe.directory rule.',
    };
  }

  if (isPermissionFailure(repoCheck)) {
    return {
      status: 'permission_error',
      available: false,
      version,
      executablePath,
      platform,
      workspaceRoot,
      rawError: combinedErr,
      message: 'Git repository or workspace folder is not accessible due to permissions.',
      nextStep: 'Check folder and .git read/write permissions (including shared VM mount options), then recheck.',
    };
  }

  if (repoCheck.status === 0) {
    const rawGitDir = repoCheck.stdout.trim();
    const resolvedGitDir = rawGitDir ? path.resolve(workspaceRoot, rawGitDir) : path.join(workspaceRoot, '.git');
    if (!writable) {
      return {
        status: 'permission_error',
        available: false,
        version,
        executablePath,
        platform,
        workspaceRoot,
        repositoryPath: workspaceRoot,
        rawError: `No read/write permission for ${resolvedGitDir}`,
        message: 'Git repository metadata (.git) is not writable.',
        nextStep: 'Grant read/write access to the workspace and .git directory, then recheck.',
      };
    }
    return {
      status: 'ok',
      available: true,
      version,
      executablePath,
      platform,
      workspaceRoot,
      repositoryPath: workspaceRoot,
      message: `Git ${version} is ready.`,
      nextStep: 'No action required.',
    };
  }

  if (/not a git repository/i.test(combinedErr)) {
    if (!writable) {
      return {
        status: 'permission_error',
        available: false,
        version,
        executablePath,
        platform,
        workspaceRoot,
        rawError: `No read/write permission for ${workspaceRoot}`,
        message: 'Workspace directory is not writable.',
        nextStep: 'Check folder read/write permissions (including shared VM folder settings), then recheck.',
      };
    }
    return {
      status: 'ok',
      available: true,
      version,
      executablePath,
      platform,
      workspaceRoot,
      message: `Git ${version} is ready.`,
      nextStep: 'No action required.',
    };
  }

  return {
    status: 'error',
    available: false,
    version,
    executablePath,
    platform,
    workspaceRoot,
    rawError: combinedErr || `exit ${repoCheck.status}`,
    message: 'Cannot access workspace Git repository.',
    nextStep: 'Run `git status` in this workspace to inspect the error, then recheck.',
  };
}

export function checkGitEnvironment(options?: GitEnvironmentOptions): GitEnvironmentReport {
  const platform = normalizePlatform(options?.platform);
  const workspaceRoot = options?.workspaceRoot;
  const key = cacheKeyFor(platform, workspaceRoot);
  const ttl = options?.cacheTtlMs ?? DEFAULT_GIT_ENV_CACHE_TTL_MS;

  if (!options?.forceRefresh && canUseCache(options) && ttl > 0) {
    const cached = gitEnvCache.get(key);
    if (cached && Date.now() - cached.at < ttl) {
      return cached.report;
    }
  }

  const env = options?.env ?? process.env;
  const runGit = options?.runGit ?? defaultRunGit;
  const fileExists = options?.fileExists ?? defaultFileExists;
  const isDirWritable = options?.isDirWritable ?? defaultIsDirWritable;
  const guide = getGitInstallGuide(platform);

  const store = (report: GitEnvironmentReport) => storeGitReport(key, report, options);

  const versionRes = runGit('git', ['--version']);
  const verCheck = evaluateVersionResult(platform, versionRes, workspaceRoot, guide);
  const found = !verCheck.ok && verCheck.missingFromPath
    ? findUnrefreshedGit(platform, env, runGit, fileExists)
    : null;
  if (!verCheck.ok && (!found || platform !== 'win32')) {
    return store(verCheck.report ?? buildMissingFromPathReport(platform, versionRes, workspaceRoot, guide, found));
  }

  const executablePath = found?.path ?? 'git';
  const version = verCheck.ok ? verCheck.version : found!.version;
  if (!workspaceRoot) {
    return store({
      status: 'ok',
      available: true,
      version,
      executablePath,
      platform,
      message: `Git ${version} is ready.`,
      nextStep: 'No action required.',
    });
  }

  const repoCheck = runGit(executablePath, ['rev-parse', '--git-dir'], workspaceRoot);
  let writable = true;
  if (repoCheck.status === 0) {
    const rawGitDir = repoCheck.stdout.trim();
    const resolvedGitDir = rawGitDir ? path.resolve(workspaceRoot, rawGitDir) : path.join(workspaceRoot, '.git');
    if (options?.isDirWritable || fs.existsSync(resolvedGitDir)) {
      writable = isDirWritable(resolvedGitDir);
    }
  } else if (/not a git repository/i.test(`${repoCheck.stderr}\n${repoCheck.error?.message || ''}`)) {
    if (options?.isDirWritable || fs.existsSync(workspaceRoot)) {
      writable = isDirWritable(workspaceRoot);
    }
  }

  return store(evaluateRepoResult(platform, version, workspaceRoot, repoCheck, writable, executablePath));
}

export async function checkGitEnvironmentAsync(
  options?: GitEnvironmentOptions
): Promise<GitEnvironmentReport> {
  const platform = normalizePlatform(options?.platform);
  const workspaceRoot = options?.workspaceRoot;
  const key = cacheKeyFor(platform, workspaceRoot);
  const ttl = options?.cacheTtlMs ?? DEFAULT_GIT_ENV_CACHE_TTL_MS;

  if (!options?.forceRefresh && canUseCache(options) && ttl > 0) {
    const cached = gitEnvCache.get(key);
    if (cached && Date.now() - cached.at < ttl) {
      return cached.report;
    }
  }

  const env = options?.env ?? process.env;
  const runGitAsync =
    options?.runGitAsync ??
    (options?.runGit ? async (exe: string, args: string[], cwd?: string) => options.runGit!(exe, args, cwd) : defaultRunGitAsync);
  const guide = getGitInstallGuide(platform);

  const store = (report: GitEnvironmentReport) => storeGitReport(key, report, options);

  const versionRes = await runGitAsync('git', ['--version']);
  const verCheck = evaluateVersionResult(platform, versionRes, workspaceRoot, guide);
  const found = !verCheck.ok && verCheck.missingFromPath
    ? await findUnrefreshedGitAsync(platform, env, runGitAsync, options?.fileExists)
    : null;
  if (!verCheck.ok && (!found || platform !== 'win32')) {
    return store(verCheck.report ?? buildMissingFromPathReport(platform, versionRes, workspaceRoot, guide, found));
  }

  const executablePath = found?.path ?? 'git';
  const version = verCheck.ok ? verCheck.version : found!.version;
  if (!workspaceRoot) {
    return store({
      status: 'ok',
      available: true,
      version,
      executablePath,
      platform,
      message: `Git ${version} is ready.`,
      nextStep: 'No action required.',
    });
  }

  const repoCheck = await runGitAsync(executablePath, ['rev-parse', '--git-dir'], workspaceRoot);
  let writable = true;
  const checkWritableAsync = async (targetDir: string): Promise<boolean> => {
    if (options?.isDirWritable) {
      return options.isDirWritable(targetDir);
    }
    try {
      await fs.promises.access(targetDir, fs.constants.R_OK | fs.constants.W_OK);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return true;
      }
      return false;
    }
  };

  if (repoCheck.status === 0) {
    const rawGitDir = repoCheck.stdout.trim();
    const resolvedGitDir = rawGitDir ? path.resolve(workspaceRoot, rawGitDir) : path.join(workspaceRoot, '.git');
    writable = await checkWritableAsync(resolvedGitDir);
  } else if (/not a git repository/i.test(`${repoCheck.stderr}\n${repoCheck.error?.message || ''}`)) {
    writable = await checkWritableAsync(workspaceRoot);
  }

  return store(evaluateRepoResult(platform, version, workspaceRoot, repoCheck, writable, executablePath));
}

export function classifyGitError(
  error: unknown,
  options?: GitEnvironmentOptions & { probeUnrefreshed?: boolean }
): GitEnvironmentReport | undefined {
  const message = error instanceof Error ? `${error.message}\n${(error as NodeJS.ErrnoException).code || ''}` : String(error);
  const platform = normalizePlatform(options?.platform);
  const guide = getGitInstallGuide(platform);

  if (/spawn(?:Sync)? git ENOENT/i.test(message) || /xcrun:\s*error|invalid active developer path/i.test(message)) {
    const shouldProbe = options?.probeUnrefreshed === true || Boolean(options?.fileExists);
    if (shouldProbe) {
      const env = options?.env ?? process.env;
      const runGit = options?.runGit ?? defaultRunGit;
      const fileExists = options?.fileExists ?? defaultFileExists;
      const found = findUnrefreshedGit(platform, env, runGit, fileExists);
      if (found) {
        return {
          status: 'path_not_refreshed',
          available: false,
          version: found.version,
          detectedUnrefreshedPath: found.path,
          platform,
          workspaceRoot: options?.workspaceRoot,
          rawError: String(error),
          message:
            'Git is installed, but PATH has not refreshed in this session. Fully restart VS Code or add Git to PATH, then recheck.',
          nextStep: `Git ${found.version} was found at ${found.path}. Restart VS Code so PATH reloads, then recheck.`,
          installGuide: guide,
        };
      }
    }
    return {
      status: 'not_installed',
      available: false,
      platform,
      workspaceRoot: options?.workspaceRoot,
      rawError: String(error),
      message: 'Git was not found. Install Git and restart VS Code.',
      nextStep: guide.summary,
      installGuide: guide,
    };
  }

  if (/detected dubious ownership/i.test(message)) {
    const extracted = extractSafeDirectoryCommand(String(error), platform === 'win32');
    return {
      status: 'dubious_ownership',
      available: false,
      platform,
      workspaceRoot: options?.workspaceRoot,
      repositoryPath: extracted.repositoryPath,
      safeDirectoryCommand: extracted.command,
      rawError: String(error),
      message:
        'Git blocked this folder. Run git status and verify ownership before trusting this repository.',
      nextStep: extracted.command
        ? `Verify ownership, run this single-repository command, then recheck: ${extracted.command}`
        : 'Run `git status` and verify ownership before trusting this repository.',
    };
  }

  if (
    /(?:EACCES|EPERM|EROFS|permission denied|operation not permitted|access is denied|read-only file system)/i.test(
      message
    ) &&
    /git|\.git|baseline|safe\.directory|index/i.test(message)
  ) {
    return {
      status: 'permission_error',
      available: false,
      platform,
      workspaceRoot: options?.workspaceRoot,
      rawError: String(error),
      message: 'Git repository or workspace folder is not accessible due to permissions.',
      nextStep: 'Check folder and .git permissions, then recheck.',
    };
  }

  return undefined;
}
