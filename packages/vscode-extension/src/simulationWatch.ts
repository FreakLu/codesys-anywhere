import * as vscode from 'vscode';
import { captureSimulation, simulationSignals } from '@codesys-anywhere/core';
import { tr } from './ui/language';
import { sampleChartHtml } from './ui/sampleChart';

let active: vscode.WebviewPanel | undefined;

export function openSimulationWatch(workspace: string | null) {
  if (!workspace) return vscode.window.showInformationMessage(tr('Open a single workspace folder per window.'));
  if (!vscode.workspace.isTrusted) return vscode.window.showWarningMessage(tr('Simulation Watch requires a trusted workspace.'));
  if (active) return active.reveal();

  const panel = vscode.window.createWebviewPanel('codesysAnywhere.simulationWatch', tr('Simulation Watch'),
    vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: true });
  active = panel;
  const controller = new AbortController();
  let started = false, disposed = false;
  const send = (message: object) => {
    if (!disposed && panel.visible) void panel.webview.postMessage(message);
  };
  let latest: object | undefined, end: object | undefined;
  const listener = panel.webview.onDidReceiveMessage(async event => {
    if (event?.type === 'cancel') controller.abort();
    if (event?.type !== 'ready' || started) return;
    started = true;
    try {
      const result = await captureSimulation(workspace, controller.signal, {
        waitForScriptMs: 120000,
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
        tr('Simulation Watch') + ' · ' + (err instanceof Error ? err.message : String(err)) };
    } finally {
      if (active === panel) active = undefined;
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
    if (active === panel) active = undefined;
  });
  panel.webview.html = sampleChartHtml('', simulationSignals.map((name, i) => ({
    name, kind: i === 1 || i === 2 ? 'number' : 'bool', points: [],
  })), 375, undefined, true);
}
