import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { excludeWorkspaceRuntime, importProjectCopy, localChild, ThreeWaySyncEngine } from '../src';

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

it('adopts a folder with system files and preserves existing Git history and staged content', () => {
  const git = (...args:string[]) => execFileSync('git', args, {cwd:root,encoding:'utf8'});
  const write = (file:string) => fs.writeFileSync(path.join(root,file),'existing');
  git('init','-q');
  write('notes'); git('add','notes');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','initial');
  const head = git('rev-parse','HEAD');
  write('plan'); git('add','plan');
  const index = git('ls-files','-s');
  for (const name of ['.DS_Store','Thumbs.db','A.project','readme.md']) write(name);
  fs.writeFileSync(path.join(root,'.gitignore'),'old\r\n/project/');
  importProjectCopy(path.join(root,'A.project'),root,root,undefined,true);
  expect(fs.readFileSync(path.join(root,'.gitignore'),'utf8')).toBe('old\r\n/project/\r\n/.codesys-anywhere/\r\n.DS_Store\r\nThumbs.db\r\n');
  write('src/A.st');
  const status = git('status','-uall','--porcelain');
  expect(status).toContain('src/A.st');
  expect(status).toContain('readme.md');
  expect(status).not.toMatch(/bridge|project\/|DS_Store|Thumbs.db/);
  excludeWorkspaceRuntime(root,'project/A.project');
  const rules = fs.readFileSync(path.join(root,'.git/info/exclude'));
  excludeWorkspaceRuntime(root,'project/A.project');
  expect(fs.readFileSync(path.join(root,'.git/info/exclude'))).toEqual(rules);
  expect(git('ls-files','-s')).toBe(index);
  expect(git('rev-parse','HEAD')).toBe(head);
});

it('excludes only generated sidecars and runtime in an existing repository', () => {
  const git = (...args:string[]) => execFileSync('git',args,{cwd:root,encoding:'utf8'});
  git('init','-q');
  fs.mkdirSync(path.join(root,'.codesys-anywhere'));
  for (const name of ['.codesys-anywhere/heartbeat.json','Main.st','Demo.project','Demo.project.~u',
    'Demo-User.opt','Demo.Device.simulation.compileinfo','Demo.Device.bootinfo_guids','Other-User.opt']) {
    fs.writeFileSync(path.join(root,name),'');
  }
  excludeWorkspaceRuntime(root,'Demo.project',false);
  excludeWorkspaceRuntime(root,'x\n/*.st\nDemo.project',false);
  expect(git('ls-files','--others','--exclude-standard').trim().split('\n').sort())
    .toEqual(['Demo.project','Main.st','Other-User.opt']);
  expect(fs.existsSync(path.join(root,'.gitignore'))).toBe(false);
});

it.each(['src','project','.codesys-anywhere','.gitignore'])('protects reserved paths and links: %s', name => {
  const source = path.join(root,'A.project');
  fs.writeFileSync(source,'original');
  fs.mkdirSync(path.join(root,name));
  expect(() => importProjectCopy(source,root,root,undefined,true)).toThrow();
  expect(fs.readdirSync(root).sort()).toEqual([name,'A.project'].sort());
});
