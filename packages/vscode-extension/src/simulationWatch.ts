import * as vscode from 'vscode';
import { captureSimulation, simulationSignals } from '@codesys-anywhere/core';
import { tr } from './ui/language';
import { sampleChartHtml } from './ui/sampleChart';

const active = new Map<boolean, vscode.WebviewPanel>();

export function openSimulationWatch(workspace: string | null, projectWatch = false) {
  if (!workspace) return vscode.window.showInformationMessage(tr('Open a single workspace folder per window.'));
  if (!vscode.workspace.isTrusted) return vscode.window.showWarningMessage(tr('Simulation Watch requires a trusted workspace.'));
  const existing = active.get(projectWatch);
  if (existing) return existing.reveal();
  const title = tr(projectWatch ? 'Project Watch' : 'Simulation Watch');

  const panel = vscode.window.createWebviewPanel('codesysAnywhere.simulationWatch', title,
    vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: true });
  active.set(projectWatch, panel);
  const controller = new AbortController();
  let started = false, disposed = false, ready = false;
  const send = (message: object) => {
    if (ready && !disposed && panel.visible) void panel.webview.postMessage(message);
  };
  let latest: object | undefined, end: object | undefined;
  const listener = panel.webview.onDidReceiveMessage(async event => {
    if (event?.type === 'cancel') controller.abort();
    if (event?.type !== 'ready') return;
    ready = true;
    if (started) {
      if (latest) send(latest);
      if (end) send(end);
      return;
    }
    started = true;
    try {
      const result = await captureSimulation(workspace, controller.signal, {
        waitForScriptMs: 120000, projectWatch,
        onSignals(selected) {
          if (disposed || !projectWatch) return;
          ready = false;
          panel.webview.html = sampleChartHtml('', selected.map(({ name, kind }) => ({
            name, kind: kind === 'BOOL' ? 'bool' : 'number', points: [],
          })), 375, undefined, true, true);
        },
        onPreview(value) {
          latest = { type: 'preview', value };
          send(latest);
        },
      });
      const { receivedFrames, missedSlots, endReason } = result.capture;
      const status = endReason === 'complete' ? tr('Capture saved') : tr('Partial capture saved');
      end = { type: 'end', text: [status, tr('Frames') + ' ' + receivedFrames,
        tr('Missed') + ' ' + missedSlots, result.file].join(' · ') };
    } catch (err) {
      const cancelled = controller.signal.aborted;
      end = { type: 'end', failed: !cancelled, text: cancelled ? tr('Capture cancelled') :
        title + ' · ' + (err instanceof Error ? err.message : String(err)) };
    } finally {
      if (active.get(projectWatch) === panel) active.delete(projectWatch);
      if (end) send(end);
    }
  });
  panel.onDidChangeViewState(() => {
    if (latest) send(latest);
    if (end) send(end);
  });
  panel.onDidDispose(() => {
    disposed = true;
    controller.abort();
    listener.dispose();
    if (active.get(projectWatch) === panel) active.delete(projectWatch);
  });
  panel.webview.html = sampleChartHtml('', projectWatch ? [] : simulationSignals.map((name, i) => ({
    name, kind: i === 1 || i === 2 ? 'number' : 'bool', points: [],
  })), 375, undefined, true, projectWatch);
}
