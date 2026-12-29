import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const BASELINE_REF = 'refs/codesys-anywhere/base';

export interface BaselineCommitMetadata {
  timestamp: string;
  projectFile?: string;
  objectCount?: number;
  note?: string;
}

export interface ThreeWayMergeOutcome {
  clean: boolean;
  mergedText: string;
}

export class GitBaselineStore {
  constructor(private readonly workspaceRoot: string) {}

  public ensureGitRepo(): void {
    const gitCheck = spawnSync('git', ['rev-parse', '--git-dir'], {
      cwd: this.workspaceRoot,
      encoding: 'utf8',
    });
    if (gitCheck.status !== 0 || !fs.existsSync(path.join(this.workspaceRoot, '.git'))) {
      execFileSync('git', ['init'], {
        cwd: this.workspaceRoot,
        stdio: 'pipe',
      });
    }
  }

  public getBaselineCommitSha(): string | undefined {
    if (!fs.existsSync(path.join(this.workspaceRoot, '.git'))) return undefined;
    const res = spawnSync('git', ['rev-parse', '--verify', `${BASELINE_REF}^{commit}`], {
      cwd: this.workspaceRoot,
      encoding: 'utf8',
    });
    if (res.status !== 0) {
      return undefined;
    }
    return res.stdout.trim() || undefined;
  }

  public hasBaseline(): boolean {
    return Boolean(this.getBaselineCommitSha());
  }

  public readBaselineFiles(): Map<string, string> {
    const commitSha = this.getBaselineCommitSha();
    const files = new Map<string, string>();
    if (!commitSha) {
      return files;
    }

    const lsOut = execFileSync(
      'git',
      ['ls-tree', '-r', '-z', commitSha],
      {
        cwd: this.workspaceRoot,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      }
    );

    const entries = lsOut.split('\0').filter(Boolean);
    for (const entry of entries) {
      // format: "<mode> <type> <object>\t<file>"
      const tabIdx = entry.indexOf('\t');
      if (tabIdx === -1) {
        continue;
      }
      const headerParts = entry.slice(0, tabIdx).trim().split(/\s+/);
      const blobSha = headerParts[2];
      const relPath = entry.slice(tabIdx + 1);
      if (!blobSha || !relPath) {
        continue;
      }
      const content = execFileSync('git', ['cat-file', 'blob', blobSha], {
        cwd: this.workspaceRoot,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      });
      files.set(relPath, content);
    }

    return files;
  }

  public writeFullBaseline(
    files: Map<string, string>,
    metadata: BaselineCommitMetadata
  ): string {
    this.ensureGitRepo();
    const tempIndexFile = path.join(
      os.tmpdir(),
      `codesys-anywhere-index-${process.pid}-${crypto.randomUUID()}`
    );

    const gitEnv: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_INDEX_FILE: tempIndexFile,
      GIT_AUTHOR_NAME: 'CODESYS Anywhere Sync',
      GIT_AUTHOR_EMAIL: 'sync@codesys-anywhere.local',
      GIT_COMMITTER_NAME: 'CODESYS Anywhere Sync',
      GIT_COMMITTER_EMAIL: 'sync@codesys-anywhere.local',
    };

    try {
      const sortedEntries = Array.from(files.entries()).sort(([a], [b]) =>
        a.localeCompare(b)
      );

      for (const [rawPath, content] of sortedEntries) {
        const gitPath = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!gitPath) {
          continue;
        }
        const blobSha = execFileSync('git', ['hash-object', '-w', '--stdin'], {
          cwd: this.workspaceRoot,
          env: gitEnv,
          input: content,
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024,
        }).trim();

        execFileSync(
          'git',
          ['update-index', '--add', '--cacheinfo', `100644,${blobSha},${gitPath}`],
          {
            cwd: this.workspaceRoot,
            env: gitEnv,
            stdio: 'pipe',
          }
        );
      }

      const treeSha = execFileSync('git', ['write-tree'], {
        cwd: this.workspaceRoot,
        env: gitEnv,
        encoding: 'utf8',
      }).trim();

      const prevSha = this.getBaselineCommitSha();
      const commitArgs = ['commit-tree', treeSha];
      if (prevSha) {
        commitArgs.push('-p', prevSha);
      }
      commitArgs.push('-m', JSON.stringify(metadata));

      const commitSha = execFileSync('git', commitArgs, {
        cwd: this.workspaceRoot,
        env: gitEnv,
        encoding: 'utf8',
      }).trim();

      execFileSync('git', ['update-ref', BASELINE_REF, commitSha, prevSha ?? ''], {
        cwd: this.workspaceRoot,
        env: gitEnv,
        stdio: 'pipe',
      });

      return commitSha;
    } finally {
      if (fs.existsSync(tempIndexFile)) {
        try {
          fs.unlinkSync(tempIndexFile);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  public updatePartialBaseline(
    updates: Map<string, string | null>,
    metadata: BaselineCommitMetadata
  ): string {
    const current = this.readBaselineFiles();
    for (const [relPath, nextContent] of updates.entries()) {
      const normalizedKey = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
      if (nextContent === null) {
        current.delete(normalizedKey);
      } else {
        current.set(normalizedKey, nextContent);
      }
    }
    return this.writeFullBaseline(current, metadata);
  }

  public static threeWayMergeText(
    localText: string,
    baseText: string,
    remoteText: string,
    labels?: { local?: string; base?: string; remote?: string }
  ): ThreeWayMergeOutcome {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codesys-anywhere-merge-'));
    const localFile = path.join(tmpDir, 'local.st');
    const baseFile = path.join(tmpDir, 'base.st');
    const remoteFile = path.join(tmpDir, 'remote.st');

    try {
      fs.writeFileSync(localFile, localText, 'utf8');
      fs.writeFileSync(baseFile, baseText, 'utf8');
      fs.writeFileSync(remoteFile, remoteText, 'utf8');

      const res = spawnSync(
        'git',
        [
          'merge-file',
          '-p',
          '-L',
          labels?.local || 'LOCAL (VS Code)',
          '-L',
          labels?.base || 'BASE',
          '-L',
          labels?.remote || 'CODESYS IDE',
          localFile,
          baseFile,
          remoteFile,
        ],
        {
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024,
        }
      );

      if (res.error) {
        throw res.error;
      }

      // git merge-file exits 0 when clean, >0 (conflict count) when conflicts exist, <0 on fatal error
      if (res.status !== null && res.status < 0) {
        throw new Error(`git merge-file failed: ${res.stderr}`);
      }

      return {
        clean: res.status === 0,
        mergedText: res.stdout,
      };
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup failure
      }
    }
  }
}
