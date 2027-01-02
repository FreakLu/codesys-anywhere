import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkGitEnvironment,
  checkGitEnvironmentAsync,
  classifyGitError,
  clearGitEnvironmentCache,
  extractSafeDirectoryCommand,
  GitCommandResult,
} from '../src';

describe('Git environment detection and onboarding guidance (P0-1)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      try {
        fs.chmodSync(d, 0o755);
      } catch {
        // ignore
      }
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  const enoent = (): GitCommandResult => {
    const err = Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' });
    return { status: null, stdout: '', stderr: '', error: err };
  };

  it('detects Git not installed across Windows, macOS (including xcrun stub), and Linux with OS guides', () => {
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      const report = checkGitEnvironment({
        platform,
        runGit: () => enoent(),
        fileExists: () => false,
      });
      expect(report.status).toBe('not_installed');
      expect(report.available).toBe(false);
      expect(report.installGuide?.platform).toBe(platform);
      expect(report.installGuide?.steps.length).toBeGreaterThan(0);
    }

    // macOS /usr/bin/git CLT stub returns exit 1 with xcrun message
    const macStub = checkGitEnvironment({
      platform: 'darwin',
      runGit: () => ({
        status: 1,
        stdout: '',
        stderr: 'xcrun: error: invalid active developer path (/Library/Developer/CommandLineTools), missing xcrun',
      }),
      fileExists: () => false,
    });
    expect(macStub.status).toBe('not_installed');
    expect(macStub.installGuide?.platform).toBe('darwin');
    expect(macStub.installGuide?.steps.join(' ')).toContain('xcode-select --install');
  });

  it('distinguishes Git installed with unrefreshed PATH from Git not installed', () => {
    const winCandidate = 'C:\\Program Files\\Git\\cmd\\git.exe';
    const winReport = checkGitEnvironment({
      platform: 'win32',
      env: { ProgramFiles: 'C:\\Program Files' },
      fileExists: (candidate) => candidate === winCandidate,
      runGit: (exe) =>
        exe === 'git'
          ? enoent()
          : { status: 0, stdout: 'git version 2.47.1.windows.1\n', stderr: '' },
    });
    expect(winReport.status).toBe('ok');
    expect(winReport.available).toBe(true);
    expect(winReport.executablePath).toBe(winCandidate);
    expect(winReport.version).toBe('2.47.1.windows.1');

    const macCandidate = '/opt/homebrew/bin/git';
    const macReport = checkGitEnvironment({
      platform: 'darwin',
      fileExists: (candidate) => candidate === macCandidate,
      runGit: (exe) =>
        exe === 'git'
          ? { status: 1, stdout: '', stderr: 'xcrun: error: invalid active developer path' }
          : { status: 0, stdout: 'git version 2.48.0\n', stderr: '' },
    });
    expect(macReport.status).toBe('path_not_refreshed');
    expect(macReport.detectedUnrefreshedPath).toBe(macCandidate);
  });

  it('uses the verified per-user Git for Windows repo checks without changing PATH', async () => {
    const local = 'C:\\Users\\Demo User\\AppData\\Local';
    const candidate = local + '\\Programs\\Git\\cmd\\git.exe';
    const workspaceRoot = 'F:\\Demo Project';
    const before = process.env.PATH;
    const calls: string[] = [];
    const options = {
      platform: 'win32' as const, workspaceRoot, env: { LOCALAPPDATA: local },
      fileExists: (p: string) => p === candidate,
      runGit: (exe: string, args: string[], cwd?: string) => {
        if (exe === 'git') return enoent();
        expect(exe).toBe(candidate);
        if (args[0] === '--version') return { status: 0, stdout: 'git version 2.56.1.windows.2', stderr: '' };
        expect(cwd).toBe(workspaceRoot);
        calls.push(exe);
        return { status: 0, stdout: '.git', stderr: '' };
      },
      isDirWritable: () => true,
    };
    expect(checkGitEnvironment(options)).toMatchObject({available: true, executablePath: candidate});
    expect(await checkGitEnvironmentAsync(options)).toMatchObject({available: true, executablePath: candidate});
    expect(checkGitEnvironment({...options, isDirWritable: () => false}).status).toBe('permission_error');
    expect(calls).toEqual([candidate, candidate, candidate]);
    expect(process.env.PATH).toBe(before);
  });

  it('detects shared-folder dubious ownership and only emits a validated single-repo safe.directory command', () => {
    const uncStderr =
      "fatal: detected dubious ownership in repository at '//Mac/Home/projects/PLC Demo'\n" +
      'To add an exception for this directory, call:\n\n' +
      "\tgit config --global --add safe.directory '%(prefix)///Mac/Home/projects/PLC Demo'\n";

    let commandsRun: string[][] = [];
    const report = checkGitEnvironment({
      workspaceRoot: 'Z:\\projects\\PLC Demo',
      platform: 'win32',
      runGit: (_exe, args) => {
        commandsRun.push(args);
        if (args[0] === '--version') {
          return { status: 0, stdout: 'git version 2.47.0.windows.1\n', stderr: '' };
        }
        return { status: 128, stdout: '', stderr: uncStderr };
      },
    });
    expect(report.status).toBe('dubious_ownership');
    expect(report.available).toBe(false);
    expect(report.repositoryPath).toBe('//Mac/Home/projects/PLC Demo');
    expect(report.safeDirectoryCommand).toBe(
      "git config --global --add safe.directory '%(prefix)///Mac/Home/projects/PLC Demo'"
    );
    // Must NEVER auto-execute `git config`!
    expect(commandsRun.some((a) => a[0] === 'config')).toBe(false);

    // Wildcard, shallow UNC share, and mismatched target must all be rejected
    expect(
      extractSafeDirectoryCommand(
        "fatal: detected dubious ownership in repository at '*'\ngit config --global --add safe.directory '*'",
        true
      ).command
    ).toBeUndefined();
    expect(
      extractSafeDirectoryCommand(
        "fatal: detected dubious ownership in repository at '//Mac/Home'\ngit config --global --add safe.directory '%(prefix)///Mac/Home'",
        true
      ).command
    ).toBeUndefined();
    expect(
      extractSafeDirectoryCommand(
        "fatal: detected dubious ownership in repository at '/tmp/repo'\ngit config --global --add safe.directory '/tmp/other'",
        false
      ).command
    ).toBeUndefined();
  });

  it('detects Git repository and folder permission errors', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-git-perm-'));
    tempDirs.push(ws);

    const report = checkGitEnvironment({
      workspaceRoot: ws,
      platform: 'linux',
      runGit: (_exe, args) => {
        if (args[0] === '--version') {
          return { status: 0, stdout: 'git version 2.43.0\n', stderr: '' };
        }
        return { status: 0, stdout: '.git\n', stderr: '' };
      },
      isDirWritable: () => false,
    });
    expect(report.status).toBe('permission_error');
    expect(report.available).toBe(false);

    const eacces = classifyGitError(new Error('EACCES: permission denied, open .git/index'), {
      platform: 'linux',
    });
    expect(eacces?.status).toBe('permission_error');
  });

  it('supports non-blocking async Git checks, TTL caching, and manual forceRefresh (P2-6)', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-git-async-'));
    tempDirs.push(ws);

    const asyncNotInstalled = await checkGitEnvironmentAsync({
      platform: 'linux',
      runGitAsync: async () => enoent(),
      fileExists: () => false,
    });
    expect(asyncNotInstalled.status).toBe('not_installed');

    const asyncUnrefreshed = await checkGitEnvironmentAsync({
      platform: 'darwin',
      fileExists: (p) => p === '/opt/homebrew/bin/git',
      runGitAsync: async (exe) =>
        exe === 'git'
          ? enoent()
          : { status: 0, stdout: 'git version 2.48.0\n', stderr: '' },
    });
    expect(asyncUnrefreshed.status).toBe('path_not_refreshed');
    expect(asyncUnrefreshed.detectedUnrefreshedPath).toBe('/opt/homebrew/bin/git');

    // Real workspace check populates shared TTL cache, and forceRefresh returns a fresh report
    clearGitEnvironmentCache();
    const first = await checkGitEnvironmentAsync({ workspaceRoot: ws });
    const second = checkGitEnvironment({ workspaceRoot: ws });
    expect(first.available).toBe(true);
    expect(second).toBe(first); // exact cached object hit!
    const refreshed = await checkGitEnvironmentAsync({ workspaceRoot: ws, forceRefresh: true });
    expect(refreshed.available).toBe(true);
    expect(refreshed).not.toBe(first);
  });
});
