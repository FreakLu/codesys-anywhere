import * as vscode from 'vscode';
import fs from 'node:fs';
import path from 'node:path';
import { readCaptureFile, safeSourceRoot, simulationPreview, watchSignals } from '@codesys-anywhere/core';
import { sampleChartHtml } from './ui/sampleChart';
import { tr } from './ui/language';

/** Playback is local. Show a frame only after its recorded read completed. */
export function watchReplay(input: unknown) {
  const signals = input && typeof input === 'object' && 'signals' in input ? watchSignals(input.signals) : undefined;
  const full = simulationPreview(input, true, signals);
  if (!full.capture.receivedFrames) throw Error(tr('No samples in this file.'));
  const frames = (input as { frames: { timeMs: number; readMs: number; slot: number }[] }).frames;
  const { durationMs, elapsedMs, intervalMs } = full.capture;
  return {
    full,
    next(ms: number) {
      const next = frames.find(f => f.timeMs + f.readMs > ms);
      return next ? next.timeMs + next.readMs : elapsedMs;
    },
    at(ms: number) {
      if (ms >= elapsedMs) return full;
      const shown = frames.filter(f => f.timeMs + f.readMs <= ms);
      // A slot still being acquired is not a missing sample.
      const slots = Math.max(Math.floor(ms / intervalMs), (shown.at(-1)?.slot ?? -1) + 1);
      const last = shown.at(-1);
      const through = Math.max(Math.floor(ms / intervalMs) * intervalMs,
        last ? last.timeMs + last.readMs : 0);
      return simulationPreview({ frames: shown, durationMs, intervalMs, elapsedMs: through,
        endReason: 'running', missedSlots: slots - shown.length }, false, signals);
    },
  };
}

export async function openWatchReplay(workspace: string | null) {
  if (!workspace) return vscode.window.showInformationMessage(tr('Open a single workspace folder per window.'));
  const title = tr('Watch replay');
  try {
    const folder = path.join(workspace, '.codesys-anywhere', 'evidence');
    const files = fs.existsSync(folder) ? fs.readdirSync(safeSourceRoot(workspace, folder), { withFileTypes: true })
      .filter(f => f.isFile() && /\.capture\.json$/i.test(f.name)).map(f => f.name).sort() : [];
    if (!files.length) return vscode.window.showInformationMessage(tr('No Watch recordings in this workspace.'));
    const file = files.length === 1 ? files[0] : await vscode.window.showQuickPick(files, { title });
    if (!file) return;
    const replay = watchReplay(readCaptureFile(workspace, file));
    const panel = vscode.window.createWebviewPanel('codesysAnywhere.watchReplay', title,
      vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let start = 0, pausedAt: number | undefined;
    // Wake for the next completed read, not for duplicate 100 ms snapshots.
    const tick = (initial = false) => {
      timer = undefined;
      if (!panel.visible || pausedAt !== undefined) return;
      const playbackMs = initial ? 0 : performance.now() - start;
      const value = replay.at(playbackMs);
      void panel.webview.postMessage({ type: 'preview', value, playbackMs });
      if (value !== replay.full) {
        const due = start + replay.next(playbackMs);
        timer = setTimeout(() => tick(), Math.max(1, Math.ceil(due - performance.now())));
      }
    };
    panel.onDidChangeViewState(() => {
      if (panel.visible && start && !timer) tick();
    });
    const listener = panel.webview.onDidReceiveMessage(message => {
      if (message?.type === 'pause' && start && pausedAt === undefined) {
        clearTimeout(timer);
        timer = undefined;
        pausedAt = Math.min(performance.now() - start, replay.full.capture.elapsedMs);
        return;
      }
      if (message?.type === 'resume' && pausedAt !== undefined) {
        start = performance.now() - pausedAt;
        pausedAt = undefined;
        tick();
        return;
      }
      if (message?.type !== 'ready' && message?.type !== 'replay') return;
      pausedAt = undefined;
      clearTimeout(timer);
      start = performance.now();
      tick(true);
    });
    panel.onDidDispose(() => { clearTimeout(timer); listener.dispose(); });
    panel.webview.html = sampleChartHtml(file, replay.full.series.map(({ name, kind }) =>
      ({ name, kind, points: [] })), replay.full.gapMs, replay.full.capture, true, true, true);
  } catch (e) {
    void vscode.window.showErrorMessage(title + ' · ' + (e instanceof Error ? e.message : String(e)));
  }
}
