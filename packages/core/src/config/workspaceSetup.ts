import { gitExecutable } from '../git/gitEnvironment';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { GitBaselineStore } from '../git/gitBaselineStore';
import { createDefaultWorkspaceConfig, saveWorkspaceConfig, METADATA_DIR_NAME } from './workspaceConfig';
import { deployCodesysBridgeToWorkspace } from './deployBridge';

// Only permit plain relative paths, including when a workspace moves between OSes.
export function localChild(root: string, name: string): string {
  const parts = name.replace(/\\/g, '/').split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || part.includes(':') ||
    ['.git', METADATA_DIR_NAME].includes(part.toLowerCase()))) {
    throw new Error('Expected a relative path inside the workspace.');
  }
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Workspace paths must not cross symbolic links.');
    }
  }
  return current;
}

const ignores = ['/.codesys-anywhere/', '/project/', '.DS_Store', 'Thumbs.db'];

function appendRules(file: string, rules: string[]) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Unsafe Git ignore file.');
  const old = stat ? fs.readFileSync(file, 'utf8') : '';
  const existing = new Set(old.split(/\r?\n/));
  const missing = rules.filter(rule => !existing.has(rule));
  const eol = old.includes('\r\n') ? '\r\n' : '\n';
  if (missing.length) fs.appendFileSync(file,
    (old && !old.endsWith('\n') ? eol : '') + missing.join(eol) + eol);
}

// Use literal, project-scoped sidecar names. Never let a configured path inject Git rules.
function sidecarRules(projectFile: string): string[] {
  const name = projectFile.replace(/\\/g, '/');
  if (!/\.(project|library)$/i.test(name) || /[\x00-\x1f:*?[\]]/.test(name) ||
      name.split('/').some(part => !part || part === '.' || part === '..')) return [];
  const base = '/' + name.slice(0, name.lastIndexOf('.'));
  return ['/' + name + '.~u', base + '-*.opt', base + '.*.bootinfo',
    base + '.*.bootinfo_guids', base + '.*.compileinfo'];
}

export function excludeWorkspaceRuntime(root: string, projectFile: string, includeWorkingCopy = true) {
  const git = path.join(root, '.git');
  if (!fs.lstatSync(git).isDirectory()) throw new Error('Expected a local workspace repository.');
  const info = path.join(git, 'info');
  if (!fs.existsSync(info)) fs.mkdirSync(info);
  if (!fs.lstatSync(info).isDirectory()) throw new Error('Unsafe Git info directory.');
  const rules = ignores.filter(rule =>
    rule !== '/project/' || includeWorkingCopy && /^project[\\/][^\\/]+\.(project|library)$/i.test(projectFile));
  appendRules(path.join(info, 'exclude'), [...rules, ...sidecarRules(projectFile)]);
}

export function checkDestination(root: string) {
  for (let dir = path.dirname(root); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, METADATA_DIR_NAME, 'config.json')))
      throw new Error('Open the parent CODESYS workspace or choose a separate location.');
    if (dir === path.dirname(dir)) break;
  }
  if (!fs.existsSync(root)) return;
  if (!fs.lstatSync(root).isDirectory()) throw new Error('Choose a local folder.');
  for (const name of ['src', 'project', METADATA_DIR_NAME]) {
    if (fs.lstatSync(path.join(root, name), {throwIfNoEntry:false}))
      throw new Error('Choose a separate workspace. Existing path: ' + name);
  }
  const ignore = fs.lstatSync(path.join(root,'.gitignore'), {throwIfNoEntry:false});
  if (ignore && (!ignore.isFile() || ignore.nlink !== 1)) throw new Error('Unsafe Git ignore file.');
  const git = fs.lstatSync(path.join(root,'.git'), {throwIfNoEntry:false});
  if (git) {
    if (!git.isDirectory() || execFileSync(gitExecutable(),['rev-parse','--show-prefix'],{cwd:root,encoding:'utf8'}).trim())
      throw new Error('Expected a local workspace repository.');
    if (new GitBaselineStore(root).hasBaseline() ||
        execFileSync(gitExecutable(),['ls-files','--','src','project',METADATA_DIR_NAME],{cwd:root}).length)
      throw new Error('Choose a separate workspace. Git already manages workspace data.');
  }
}

export function importProjectCopy(source: string, workspace: string, windowsRoot: string,
  bridgeSource?: string, useCurrent = false) {
  if (!/\.(project|library)$/i.test(source) || !fs.statSync(source).isFile() ||
      !fs.statSync(source).size) {
    throw new Error('Choose a saved, non-empty CODESYS .project or .library file.');
  }
  if (!windowsRoot.trim()) throw new Error('Choose a Windows-visible workspace path.');
  const name = path.basename(source);
  const projectFile = 'project/' + name;
  const target = path.join(workspace, projectFile);
  const original = path.join(workspace, METADATA_DIR_NAME, 'original', name);
  checkDestination(workspace);
  if (!useCurrent) fs.mkdirSync(workspace);
  else if (!fs.statSync(workspace).isDirectory()) throw new Error('Choose a local folder.');
  new GitBaselineStore(workspace).ensureGitRepo();
  fs.mkdirSync(path.join(workspace, METADATA_DIR_NAME));
  fs.mkdirSync(path.dirname(original), { recursive: true });
  fs.mkdirSync(path.dirname(target));
  fs.mkdirSync(path.join(workspace, 'src'));
  fs.copyFileSync(source, original, fs.constants.COPYFILE_EXCL);
  fs.copyFileSync(original, target, fs.constants.COPYFILE_EXCL);
  appendRules(path.join(workspace, '.gitignore'), ignores);
  const deployed = deployCodesysBridgeToWorkspace(workspace, bridgeSource);
  saveWorkspaceConfig(workspace, createDefaultWorkspaceConfig(workspace, {
    projectFile, windowsWorkspacePath: windowsRoot,
  }));
  return { workspace, original, target, projectFile, deployed };
}
