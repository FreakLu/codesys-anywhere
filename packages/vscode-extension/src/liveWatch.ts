import * as vscode from 'vscode';
import { liveWatchSession } from '@codesys-anywhere/core';
import { sampleChartHtml } from './ui/sampleChart';
import { tr } from './ui/language';

let choosing = false;
let current: vscode.WebviewPanel | undefined;
let remembered = { session: '', names: [] as string[] };
let released = Promise.resolve();

export async function openLiveWatch(workspace: string | null, fromEditor = false) {
  if (choosing) return;
  if (!workspace) return vscode.window.showInformationMessage(tr('Open a single workspace folder per window.'));
  if (!vscode.workspace.isTrusted) return vscode.window.showWarningMessage(tr('Simulation Watch requires a trusted workspace.'));
  const editor = fromEditor ? vscode.window.activeTextEditor : undefined;
  const range = editor && (editor.selection.isEmpty ?
    editor.document.getWordRangeAtPosition(editor.selection.active) : editor.selection);
  const word = range && editor?.document.getText(range).trim().toLowerCase();
  choosing = true;
  try {
    const client = await liveWatchSession(workspace);
    const previous = remembered.session === client.session ? remembered.names : [];
    const matches = client.signals.filter(s => s.name.toLowerCase() === word ||
      s.name.toLowerCase().split('.')[1] === word);
    const items = client.signals.map(s => ({
      label: s.name, description: s.kind,
      picked: previous.includes(s.name) || (matches.length === 1 && matches[0] === s),
      detail: matches.length > 1 && matches.includes(s) ? tr('Matches editor selection') : undefined,
    }));
    const choice = await vscode.window.showQuickPick(items.sort((a,b) =>
      Number(!!b.detail) - Number(!!a.detail)), {
      title: tr('Live Watch'), placeHolder: tr('Select 1–8 simulation signals'),
      canPickMany: true, matchOnDescription: true, ignoreFocusOut: true,
    });
    if (!choice) return;
    if (!choice.length || choice.length > 8) return vscode.window.showWarningMessage(tr('Select 1–8 simulation signals'));
    const names = choice.map(item => item.label);
    current?.dispose();
    await released;
    remembered = { session: client.session, names };
    const panel = vscode.window.createWebviewPanel('codesysAnywhere.liveWatch', tr('Live Watch'),
      vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: true });
    current = panel;
    const controller = new AbortController();
    let started = false;
    let last: object | undefined;
    const send = (message: object) => {
      last = message;
      if (current === panel && panel.visible) void panel.webview.postMessage(message);
    };
    panel.onDidDispose(() => {
      controller.abort();
      if (current === panel) current = undefined;
    });
    panel.onDidChangeViewState(() => { if (last) send(last); });
    panel.webview.onDidReceiveMessage(event => {
      if (event?.type === 'edit') return openLiveWatch(workspace);
      if (event?.type === 'cancel') controller.abort();
      if (event?.type !== 'ready' || started) return;
      started = true;
      released = client.monitor(names, controller.signal, value => send({ type: 'preview', value }))
        .then(() => send({ type: 'end', text: tr('Watch stopped') }))
        .catch(error => send({ type: 'end', failed: !controller.signal.aborted,
          text: controller.signal.aborted ? tr('Watch stopped') : String(error) }));
    });
    panel.webview.html = sampleChartHtml('', choice.map(s => ({
      name: s.label, kind: s.description === 'BOOL' ? 'bool' : 'number', points: [],
    })), 375, undefined, true, true, false, true);
  } catch (error) {
    void vscode.window.showErrorMessage(String(error));
  } finally {
    choosing = false;
  }
}
