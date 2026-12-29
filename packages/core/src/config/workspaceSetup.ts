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

// The caller chooses a NEW folder. Never adopt a directory containing user files.
export function importProjectCopy(source: string, workspace: string, windowsRoot: string,
  bridgeSource?: string) {
  if (!/\.(project|library)$/i.test(source) || !fs.statSync(source).isFile() ||
      !fs.statSync(source).size) {
    throw new Error('Choose a saved, non-empty CODESYS .project or .library file.');
  }
  if (!windowsRoot.trim()) throw new Error('Choose a Windows-visible workspace path.');
  const name = path.basename(source);
  const projectFile = 'project/' + name;
  const target = path.join(workspace, projectFile);
  const original = path.join(workspace, METADATA_DIR_NAME, 'original', name);
  fs.mkdirSync(workspace);
  fs.mkdirSync(path.dirname(original), { recursive: true });
  fs.mkdirSync(path.dirname(target));
  fs.mkdirSync(path.join(workspace, 'src'));
  fs.copyFileSync(source, original, fs.constants.COPYFILE_EXCL);
  fs.copyFileSync(original, target, fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(path.join(workspace, '.gitignore'),
    '/.codesys-anywhere/\n/project/\n', { flag: 'wx' });
  new GitBaselineStore(workspace).ensureGitRepo();
  const deployed = deployCodesysBridgeToWorkspace(workspace, bridgeSource);
  saveWorkspaceConfig(workspace, createDefaultWorkspaceConfig(workspace, {
    projectFile, windowsWorkspacePath: windowsRoot,
  }));
  return { workspace, original, target, projectFile, deployed };
}
