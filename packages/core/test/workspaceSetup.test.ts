import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { importProjectCopy, localChild, ThreeWaySyncEngine } from '../src';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-setup-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

it.each(['project', 'library'])('imports an independent .%s copy in a new child repository', ext => {
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  const source = path.join(root, '测试 A.' + ext);
  const dest = path.join(root, 'work folder');
  fs.writeFileSync(source, Buffer.from([0, 42, 255]));
  const setup = importProjectCopy(source, dest, 'Z:\\work folder');
  expect(fs.readFileSync(setup.target)).toEqual(fs.readFileSync(source));
  expect(fs.existsSync(setup.deployed.windowsLauncherPath)).toBe(true);
  expect(fs.existsSync(path.join(dest, '.git'))).toBe(true);
  expect(new ThreeWaySyncEngine(dest).getConfig().projectFile).toBe('project/测试 A.' + ext);
  fs.writeFileSync(setup.target, 'changed');
  expect(fs.readFileSync(setup.original)).toEqual(fs.readFileSync(source));
  expect(() => importProjectCopy(source, dest, dest)).toThrow();
  expect(fs.readFileSync(setup.target, 'utf8')).toBe('changed');
});

it('rejects path traversal, an invalid source, and a non-empty unbound ST tree', async () => {
  for (const name of ['..', '../outside', '/tmp', 'C:\\tmp', '.git', '.codesys-anywhere/original']) {
    expect(() => localChild(root, name)).toThrow();
  }
  expect(() => importProjectCopy('bad.txt', root, root)).toThrow();
  const engine = new ThreeWaySyncEngine(root);
  fs.mkdirSync(path.join(root, 'src'));
  const st = path.join(root, 'src', 'Untouched.st');
  fs.writeFileSync(st, 'PROGRAM Untouched');
  await expect(engine.openAndInitializeProject('A.project')).rejects.toThrow(/Unsynced/);
  expect(fs.readFileSync(st, 'utf8')).toBe('PROGRAM Untouched');
});
