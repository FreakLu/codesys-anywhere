import { tr } from './ui/language';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import {
  CONFIG_REL_PATH,
  checkDestination,
  checkGitEnvironmentAsync,
  GitEnvironmentReport,
  importProjectCopy,
} from '@codesys-anywhere/core';

async function chooseFolder(label: string): Promise<string | undefined> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
    defaultUri: vscode.Uri.file(os.homedir()), title: label, openLabel: label,
  });
  return picked?.[0]?.fsPath;
}

async function ensureGitReady(workspaceRoot?: string): Promise<boolean> {
  for (;;) {
    const report: GitEnvironmentReport = await checkGitEnvironmentAsync({ workspaceRoot, forceRefresh: true });
    if (report.available) {
      return true;
    }
    const detailLines: string[] = [];
    if (report.detectedUnrefreshedPath) {
      detailLines.push(tr('Detected Git executable: ') + report.detectedUnrefreshedPath);
    }
    if (report.safeDirectoryCommand) {
      detailLines.push(tr('Verify ownership before running:'));
      detailLines.push(report.safeDirectoryCommand);
    }
    if (report.installGuide) {
      detailLines.push(...report.installGuide.steps.map(tr));
    } else if (report.nextStep) {
      detailLines.push(tr(report.nextStep));
    }

    const actions: string[] = [tr('Recheck Git')];
    if (report.status === 'not_installed' && report.installGuide?.downloadUrl) {
      actions.unshift(tr('Download Git'));
    }
    if (report.safeDirectoryCommand) {
      actions.unshift(tr('Copy trust command'));
    }

    const choice = await vscode.window.showWarningMessage(
      tr(report.message),
      { modal: true, detail: detailLines.join('\n') },
      ...actions
    );
    if (!choice) {
      return false;
    }
    if (choice === tr('Download Git') && report.installGuide?.downloadUrl) {
      await vscode.env.openExternal(vscode.Uri.parse(report.installGuide.downloadUrl));
      continue;
    }
    if (choice === tr('Copy trust command') && report.safeDirectoryCommand) {
      await vscode.env.clipboard.writeText(report.safeDirectoryCommand);
      void vscode.window.showInformationMessage(tr('Trust command copied. Run it after verifying ownership, then recheck.'));
      continue;
    }
    if (choice === tr('Recheck Git')) {
      continue;
    }
    return false;
  }
}

export type StartMode = 'copy' | 'template' | 'new' | 'resume' | 'separate';

export async function getStarted(context: vscode.ExtensionContext, mode?: StartMode) {
  const choice = mode ? {id:mode} : await vscode.window.showQuickPick([
    { label: tr('Import an existing project or library'), id: 'copy', description: tr('Keep the original untouched') },
    { label: tr('Start from a template'), id: 'template', description: tr('Use a saved .project or .library as a starting point') },
    { label: tr('New project without a template'), id: 'new', description: tr('Choose the controller in Windows CODESYS') },
    { label: tr('Resume an existing workspace'), id: 'resume', description: tr('Keep unsynced edits and Git baseline') },
  ], { title: tr('CODESYS Anywhere — Get Started') });
  if (!choice) return;
  const folders = vscode.workspace.workspaceFolders;
  const folder = folders?.length === 1 && folders[0].uri.scheme === 'file' ? folders[0].uri.fsPath : undefined;
  let current = folder && choice.id !== 'separate' && !fs.existsSync(path.join(folder, CONFIG_REL_PATH))
    ? folder : undefined;
  let resume = choice.id === 'resume';
  if (!resume && current && fs.readdirSync(current).some(name => !/^(\.DS_Store|Thumbs\.db)$/i.test(name))) {
    const options = [
      {label:tr('Create a separate workspace'),id:'separate'},
      {label:tr('Open existing workspace'),id:'resume'},
    ];
    let title = tr('This folder contains files');
    try {
      checkDestination(current);
      options.unshift({label:tr('Initialize here and keep existing files'),id:'here'});
    } catch (error) { title = tr('Use a separate folder to protect existing files') + ' · ' + String(error); }
    const where = await vscode.window.showQuickPick(options,{title});
    if (!where) return;
    resume = where.id === 'resume';
    if (where.id !== 'here') current = undefined;
  }
  if (resume) {
    const root = await chooseFolder(tr('Open workspace root'));
    if (!root) return;
    if (!fs.existsSync(path.join(root, CONFIG_REL_PATH))) {
      throw new Error(tr('Select the folder containing .codesys-anywhere, not src or project.'));
    }
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(root), true);
    return;
  }
  // Preflight Git environment with clear OS-specific guidance and Recheck before creating anything.
  if (!(await ensureGitReady(current))) return;
  if (choice.id === 'new') {
    const ready = await vscode.window.showInformationMessage(
      tr('In Windows CODESYS use File → New Project, select your controller and ST, then save and close the project. Choose any location visible to this computer.'),
      { modal: true }, tr('Choose Saved Project'));
    if (!ready) return;
  }
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false, openLabel: tr('Use saved file as a copy'),
    filters: { 'CODESYS projects and libraries': ['project', 'library'] },
  });
  if (!picked?.length) return;
  const source = picked[0].fsPath;
  let root = current;
  if (!root) {
    const next = tr('Choose parent folder');
    const proceed = await vscode.window.showInformationMessage(
      tr('Create a separate workspace?'),
      { modal: true, detail: [
        path.basename(source),
        tr('The original stays unchanged. You will edit a copy in a new workspace.'),
        tr('Next, choose a parent folder accessible from Windows. You can name the workspace before it is created.'),
      ].join('\n\n') }, next);
    if (proceed !== next) return;
    const parent = await chooseFolder(tr('Choose parent folder visible to Windows'));
    if (!parent) return;
    const stem = path.parse(source).name + '-workspace';
    let value = stem;
    for (let i = 2; fs.existsSync(path.join(parent,value)); i++) value = stem + '-' + i;
    const name = await vscode.window.showInputBox({
      title:tr('Workspace name'), value, prompt:parent,
      validateInput:s => !s.trim() || /[<>:"/\\|?*]|[. ]$/.test(s) || s.startsWith('.') ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s) || fs.existsSync(path.join(parent,s))
        ? tr('Choose an unused folder name valid on Windows.') : undefined,
    });
    if (!name) return;
    root = path.join(parent,name);
  }
  checkDestination(root);
  let windowsRoot = root;
  if (process.platform !== 'win32') {
    const macShared = process.platform === 'darwin' && root.startsWith(os.homedir() + path.sep);
    const value = macShared ? path.win32.join('Z:\\', path.relative(os.homedir(), root)) : '';
    const input = await vscode.window.showInputBox({
      title: tr('Confirm the new folder as seen by Windows'),
      prompt: root + tr(' — check the mapped drive or UNC share on your Windows host.'),
      value, validateInput: s => /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(s.trim())
        ? undefined : tr('Use a Windows drive or UNC share path.'),
    });
    if (!input) return;
    windowsRoot = input.trim();
  }
  const accepted = await vscode.window.showInformationMessage(
    tr('Create working copy?'),
    { modal: true, detail: [
      tr('Workspace to reopen in VS Code') + '\n' + root,
      tr('Working copy in CODESYS') + '\n' + path.win32.join(windowsRoot, 'project', path.basename(source)),
      tr('Save and close the original first. Copies only the selected file, not external devices, dependencies or libraries. All future saves target the working copy.'),
      current ? '' : tr('If VS Code asks, trust this folder only if you trust its contents. Restricted Mode pauses the extension. You can review Workspace Trust later.'),
    ].filter(Boolean).join('\n\n') },
    tr('Create and open in CODESYS'),tr('Create Workspace'));
  if (!accepted) return;
  const destination = root;
  await vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:tr('Creating working copy…')}, async () => {
    importProjectCopy(source, destination, windowsRoot, path.join(context.extensionPath, 'dist', 'bridge-bundle'), !!current);
  });
  // Only seed Explorer preferences where no workspace settings exist.
  const settingsDir = path.join(destination,'.vscode');
  if (!fs.existsSync(settingsDir)) {
    try {
      fs.mkdirSync(settingsDir);
      fs.writeFileSync(path.join(settingsDir,'settings.json'),JSON.stringify({'files.exclude':{'.codesys-anywhere':true}},null,2)+'\n',{flag:'wx'});
    } catch { /* Optional Explorer preference. The copy is usable without it. */ }
  }
  const connect = accepted === tr('Create and open in CODESYS');
  await context.globalState.update('offerOnline:'+root,true);
  if (current) return {connect};
  if (connect) await context.globalState.update('openOnce:'+root, Date.now());
  await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(root), true);
}
