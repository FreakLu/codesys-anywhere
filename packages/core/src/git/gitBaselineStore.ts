import { gitExecutable } from './gitEnvironment';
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
    const gitCheck = spawnSync(gitExecutable(), ['rev-parse', '--git-dir'], {
      cwd: this.workspaceRoot,
      encoding: 'utf8',
    });
    if (gitCheck.error) throw gitCheck.error;
    if (gitCheck.status !== 0 && fs.existsSync(path.join(this.workspaceRoot, '.git'))) {
      throw new Error(gitCheck.stderr || 'Cannot access workspace Git repository');
    }
    if (!fs.existsSync(path.join(this.workspaceRoot, '.git'))) {
      execFileSync(gitExecutable(), ['init'], {
        cwd: this.workspaceRoot,
        stdio: 'pipe',
      });
    }
  }

  public getBaselineCommitSha(): string | undefined {
    if (!fs.existsSync(path.join(this.workspaceRoot, '.git'))) return undefined;
    const res = spawnSync(gitExecutable(), ['rev-parse', '--verify', '--quiet', `${BASELINE_REF}^{commit}`], {
      cwd: this.workspaceRoot,
      encoding: 'utf8',
    });
    if (res.error) throw res.error;
    if (res.status === 1 && !res.stderr) return undefined;
    if (res.status !== 0) throw new Error(res.stderr || 'Cannot read Git baseline');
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
      gitExecutable(),
      ['ls-tree', '-r', '-z', commitSha],
      {
        cwd: this.workspaceRoot,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      }
    );

    const entries = lsOut.split('\0').filter(Boolean);
    // One Git process per snapshot. Parse lengths in bytes, including embedded newlines.
    const blobs = entries.map(entry => {
      const tab = entry.indexOf('\t');
      const [,type,sha] = entry.slice(0, tab).split(/\s+/);
      if (tab < 0 || type !== 'blob' || !/^[0-9a-f]+$/.test(sha)) throw new Error('Invalid baseline entry');
      return {sha, file:entry.slice(tab+1)};
    });
    for (let i=0; i<blobs.length; i+=128) {
      const group = blobs.slice(i,i+128);
      const bytes = execFileSync(gitExecutable(), ['cat-file', '--batch'], {
        cwd:this.workspaceRoot, input:group.map(b=>b.sha+'\n').join(''), maxBuffer:128*1024*1024,
      });
      let start=0;
      for (const {sha,file} of group) {
        const line = bytes.indexOf(10,start);
        const [id,type,length] = bytes.toString('ascii',start,line).split(' ');
        const end = line+1+Number(length);
        if (line<0 || id!==sha || type!=='blob' || !/^\d+$/.test(length) || bytes[end]!==10)
          throw new Error('Incomplete baseline response');
        files.set(file,bytes.toString('utf8',line+1,end));
        start=end+1;
      }
    }
    return files;
  }

  public writeFullBaseline(
    files: Map<string, string>,
    metadata: BaselineCommitMetadata
  ): string {
    return this.commitSnapshot(files,metadata,false);
  }

  private commitSnapshot(files:Map<string,string|null>, metadata:BaselineCommitMetadata, partial:boolean):string {
    this.ensureGitRepo();
    const prevSha = this.getBaselineCommitSha();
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
      // Reuse unchanged blobs in the private index. update-ref verifies the same parent below.
      if (partial && prevSha) execFileSync(gitExecutable(),['read-tree',prevSha],{cwd:this.workspaceRoot,env:gitEnv});
      const index:string[]=[];
      const sortedEntries = Array.from(files.entries()).sort(([a], [b]) =>
        a.localeCompare(b)
      );

      for (const [rawPath, content] of sortedEntries) {
        const gitPath = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!gitPath) {
          continue;
        }
        if (content===null) {
          index.push('0 '+ '0'.repeat(prevSha?.length ?? 40) + '\t' + gitPath + '\0');
          continue;
        }
        const blobSha = execFileSync(gitExecutable(), ['hash-object', '-w', '--stdin'], {
          cwd: this.workspaceRoot,
          env: gitEnv,
          input: content,
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024,
        }).trim();

        index.push('100644 '+blobSha+'\t'+gitPath+'\0');
      }
      execFileSync(gitExecutable(),['update-index','-z','--index-info'],{
        cwd:this.workspaceRoot,env:gitEnv,input:index.join(''),
      });

      const treeSha = execFileSync(gitExecutable(), ['write-tree'], {
        cwd: this.workspaceRoot,
        env: gitEnv,
        encoding: 'utf8',
      }).trim();


      const commitArgs = ['commit-tree', treeSha];
      if (prevSha) {
        commitArgs.push('-p', prevSha);
      }
      commitArgs.push('-m', JSON.stringify(metadata));

      const commitSha = execFileSync(gitExecutable(), commitArgs, {
        cwd: this.workspaceRoot,
        env: gitEnv,
        encoding: 'utf8',
      }).trim();

      execFileSync(gitExecutable(), ['update-ref', BASELINE_REF, commitSha, prevSha ?? ''], {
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
    return this.commitSnapshot(updates,metadata,true);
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
        gitExecutable(),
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
