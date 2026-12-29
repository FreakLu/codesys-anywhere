import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BASELINE_REF, GitBaselineStore } from '../src';

describe('GitBaselineStore — Isolated refs/codesys-anywhere/base & 3-Way Merge', () => {
  const tempDirs: string[] = [];

  function makeTempRepo(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-git-test-'));
    tempDirs.push(dir);
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'README.md'), '# User Repo\n', 'utf8');
    execFileSync('git', ['add', 'README.md'], { cwd: dir });
    execFileSync('git', ['commit', '-m', 'Initial user commit'], { cwd: dir });
    return dir;
  }

  it('reads multiple batches without truncating Unicode, empty files or embedded newlines',()=>{
    const store = new GitBaselineStore(makeTempRepo());
    const files = new Map(Array.from({length:133},(_,i):[string,string]=>['src/示例 '+i+'.st', i%3 ? '文字\n\n'+i+'\r\n' : '']));
    store.writeFullBaseline(files,{timestamp:new Date().toISOString()});
    expect(store.readBaselineFiles()).toEqual(files);
    const patch = new Map<string,string|null>([['src/示例 1.st',null],['src/示例 2.st','edited']]);
    store.updatePartialBaseline(patch,{timestamp:new Date().toISOString()});
    files.delete('src/示例 1.st');
    files.set('src/示例 2.st','edited');
    expect(store.readBaselineFiles()).toEqual(files);
  });

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('writes full and partial baselines to refs/codesys-anywhere/base without touching HEAD or .git/index', () => {
    const dir = makeTempRepo();
    const store = new GitBaselineStore(dir);

    // Stage an uncommitted user file in .git/index to prove our temporary GIT_INDEX_FILE never clobbers user staged work!
    fs.writeFileSync(path.join(dir, 'USER_WIP.txt'), 'staged user work\n', 'utf8');
    execFileSync('git', ['add', 'USER_WIP.txt'], { cwd: dir });

    const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: dir,
      encoding: 'utf8',
    }).trim();
    const statusBefore = execFileSync('git', ['status', '--porcelain'], {
      cwd: dir,
      encoding: 'utf8',
    });

    const baseSha1 = store.writeFullBaseline(
      new Map([
        ['src/Application/PRG_Main.st', 'PROGRAM PRG_Main\nVAR\nEND_VAR\n'],
        ['src/Application/GVL_Cfg.st', 'VAR_GLOBAL\n    Speed : INT := 10;\nEND_VAR\n'],
      ]),
      { timestamp: '2026-12-27T00:00:00Z', note: 'init' }
    );

    expect(baseSha1).toMatch(/^[0-9a-f]{40}$/);
    expect(store.getBaselineCommitSha()).toBe(baseSha1);

    // Verify HEAD and user index were 100% untouched!
    const headAfter = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: dir,
      encoding: 'utf8',
    }).trim();
    const statusAfter = execFileSync('git', ['status', '--porcelain'], {
      cwd: dir,
      encoding: 'utf8',
    });
    expect(headAfter).toBe(headBefore);
    expect(statusAfter).toBe(statusBefore);

    // Partial baseline advancement: update 1 file, keep the other intact
    const baseSha2 = store.updatePartialBaseline(
      new Map([['src/Application/GVL_Cfg.st', 'VAR_GLOBAL\n    Speed : INT := 25;\nEND_VAR\n']]),
      { timestamp: '2026-12-27T00:01:00Z', note: 'partial' }
    );
    expect(baseSha2).not.toBe(baseSha1);

    const files = store.readBaselineFiles();
    expect(files.get('src/Application/PRG_Main.st')).toBe(
      'PROGRAM PRG_Main\nVAR\nEND_VAR\n'
    );
    expect(files.get('src/Application/GVL_Cfg.st')).toBe(
      'VAR_GLOBAL\n    Speed : INT := 25;\nEND_VAR\n'
    );

    const refCheck = execFileSync('git', ['rev-parse', BASELINE_REF], {
      cwd: dir,
      encoding: 'utf8',
    }).trim();
    expect(refCheck).toBe(baseSha2);
  });

  it('auto-merges non-overlapping ST edits and flags overlapping edits via git merge-file', () => {
    const base = [
      'PROGRAM PRG_Loop',
      'VAR',
      '    A : INT := 1;',
      '    B : INT := 2;',
      'END_VAR',
      '',
      '// --- implementation ---',
      '',
      'A := A + 1;',
      'B := B + 1;',
      '',
    ].join('\n');

    const local = base.replace('A : INT := 1;', 'A : INT := 10;');
    const remote = base.replace('B := B + 1;', 'B := B + 5;');

    const cleanMerge = GitBaselineStore.threeWayMergeText(local, base, remote);
    expect(cleanMerge.clean).toBe(true);
    expect(cleanMerge.mergedText).toContain('A : INT := 10;');
    expect(cleanMerge.mergedText).toContain('B := B + 5;');

    const conflictingRemote = base.replace('A : INT := 1;', 'A : INT := 99;');
    const conflictMerge = GitBaselineStore.threeWayMergeText(
      local,
      base,
      conflictingRemote
    );
    expect(conflictMerge.clean).toBe(false);
    expect(conflictMerge.mergedText).toContain('<<<<<<<');
  });
});
