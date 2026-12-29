import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import { CONFIG_REL_PATH, importProjectCopy } from '@codesys-anywhere/core';

async function chooseFolder(label: string): Promise<string | undefined> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
    defaultUri: vscode.Uri.file(os.homedir()), openLabel: label,
  });
  return picked?.[0]?.fsPath;
}

export async function getStarted(context: vscode.ExtensionContext): Promise<void> {
  const choice = await vscode.window.showQuickPick([
    { label: 'Import an existing project or library', id: 'copy', description: 'Keep the original untouched' },
    { label: 'Start from a template', id: 'template', description: 'Use a saved .project or .library as a starting point' },
    { label: 'New project without a template', id: 'new', description: 'Choose the controller in Windows CODESYS' },
    { label: 'Resume an existing workspace', id: 'resume', description: 'Keep unsynced edits and Git baseline' },
  ], { title: 'CODESYS Anywhere — Get Started' });
  if (!choice) return;
  if (choice.id === 'resume') {
    const root = await chooseFolder('Open workspace root');
    if (!root) return;
    if (!fs.existsSync(path.join(root, CONFIG_REL_PATH))) {
      throw new Error('Select the folder containing .codesys-anywhere, not src or project.');
    }
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(root), true);
    return;
  }
  if (choice.id === 'new') {
    const ready = await vscode.window.showInformationMessage(
      'In Windows CODESYS use File → New Project, select your controller and ST, then save and close the project. Choose any location visible to this computer.',
      { modal: true }, 'Choose Saved Project');
    if (!ready) return;
  }
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false, openLabel: 'Use saved file as a copy',
    filters: { 'CODESYS projects and libraries': ['project', 'library'] },
  });
  if (!picked?.length) return;
  const source = picked[0].fsPath;
  const parent = await chooseFolder('Choose parent folder visible to Windows');
  if (!parent) return;
  const stem = path.parse(source).name + '-workspace';
  let root = path.join(parent, stem);
  for (let i = 2; fs.existsSync(root); i++) root = path.join(parent, stem + '-' + i);
  let windowsRoot = root;
  if (process.platform !== 'win32') {
    const macShared = process.platform === 'darwin' && root.startsWith(os.homedir() + path.sep);
    const value = macShared ? path.win32.join('Z:\\', path.relative(os.homedir(), root)) : '';
    const input = await vscode.window.showInputBox({
      title: 'Confirm the new folder as seen by Windows',
      prompt: root + ' — check the mapped drive or UNC share on your Windows host.',
      value, validateInput: s => /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(s.trim())
        ? undefined : 'Use a Windows drive or UNC share path.',
    });
    if (!input) return;
    windowsRoot = input.trim();
  }
  const accepted = await vscode.window.showInformationMessage(
    'Create an independent copy in ' + root + '?',
    { modal: true, detail: 'Save and close the original first. Copies only the selected file, not external devices, dependencies or libraries. All future saves target the working copy.' },
    'Create Workspace');
  if (!accepted) return;
  importProjectCopy(source, root, windowsRoot, path.join(context.extensionPath, 'dist', 'bridge-bundle'));
  await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(root), true);
}
