import * as vscode from 'vscode';
import path from 'node:path';
import fs from 'node:fs';
import { captureSamples, captureSignalNames, readCaptureFile, readEvidenceRows, signalSamples, safeSourceRoot } from '@codesys-anywhere/core';
import { tr } from './ui/language';
import { sampleChartHtml } from './ui/sampleChart';

async function chooseGap(interval: number, prompt: string) {
  const gap = await vscode.window.showInputBox({
    title: tr('Break lines when the interval exceeds (ms)'), prompt,
    value: Number.isFinite(interval) ? String(Math.ceil(interval * 1.5)) : '',
    validateInput: s => /^\d+$/.test(s) && Number.isSafeInteger(+s) && +s > 0 ? undefined : tr('Enter positive whole milliseconds.'),
  });
  return gap ? Number(gap) : undefined;
}

function show(file: string, html: string) {
  const panel = vscode.window.createWebviewPanel('codesysAnywhere.sampleChart', tr('Offline samples') + ' · ' + file,
    vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [] });
  panel.webview.html = html;
}

export async function openSampleChart(workspace: string | null) {
  if (!workspace) return vscode.window.showInformationMessage(tr('Open a single workspace folder per window.'));
  try {
    const dir = path.join(workspace, '.codesys-anywhere', 'evidence');
    const help = tr('Place a time,signal,value CSV or .capture.json in .codesys-anywhere/evidence/ in this workspace.');
    if (!fs.existsSync(dir)) return vscode.window.showInformationMessage(help);
    const files = fs.readdirSync(safeSourceRoot(workspace, dir), { withFileTypes: true })
      .filter(entry => entry.isFile() && /\.(csv|capture\.json)$/i.test(entry.name)).map(entry => entry.name).sort();
    if (!files.length) return vscode.window.showInformationMessage(help);
    const file = await vscode.window.showQuickPick(files, { title: tr('Open offline sample chart') });
    if (!file) return;
    if (/\.capture\.json$/i.test(file)) {
      const input = readCaptureFile(workspace, file);
      const names = captureSignalNames(input);
      if (!names.length) throw Error(tr('No samples in this file.'));
      const picked = await vscode.window.showQuickPick(names, {
        canPickMany: true, title: tr('Select recorded signals'),
      });
      if (!picked?.length) return;
      const series = picked.map(name => {
        const { points, capture } = captureSamples(input, name);
        const first = points.find(p => p.value !== null);
        const kind = typeof first?.value === 'boolean' ? 'bool' as const : 'number' as const;
        return { name, points, kind, capture };
      });
      const { capture } = series[0];
      const gap = await chooseGap(capture.intervalMs, tr('Suggested threshold uses the recorded interval. Missed slots always break the line.'));
      if (gap) show(file, sampleChartHtml(file, series, gap, capture));
      return;
    }
    const rows = readEvidenceRows(workspace, file);
    if (!rows.length) throw Error(tr('No samples in this file.'));
    const signals = new Map<string, Set<string>>();
    for (const {signal, value} of rows) {
      if (!signals.has(signal)) signals.set(signal, new Set());
      if (signals.size > 512) throw Error(tr('Choose a smaller CSV with at most 512 signals.'));
      if (value !== null) signals.get(signal)!.add(/^(true|false)$/i.test(value) ? 'bool' :
        /^[01]$/.test(value) ? 'bit' : 'number');
    }
    // 0/1 alone could mean either a number or a BOOL. Offer both explicitly.
    const options = Array.from(signals).flatMap(([label, formats]) => {
      const kinds: ('bool'|'number')[] = formats.has('bool') ? ['bool'] :
        formats.has('number') ? ['number'] : ['bool', 'number'];
      return kinds.map(kind => ({ label, sampleKind: kind, description: kind === 'bool' ? 'BOOL' : tr('Numeric') }));
    });
    const picked = await vscode.window.showQuickPick(options, {
      canPickMany: true, title: tr('Select up to 8 signals and one type per signal'),
    });
    if (!picked?.length) return;
    if (picked.length > 8 || new Set(picked.map(p => p.label)).size !== picked.length)
      throw Error(tr('Select up to 8 signals and one type per signal'));
    const unit = await vscode.window.showQuickPick(['ms', 's'], { title: tr('Time unit in the CSV') });
    if (unit !== 'ms' && unit !== 's') return;
    const series = picked.map(({label, sampleKind: kind}) => ({
      name: label, kind, points: signalSamples(rows, label, kind, unit),
    }));
    if (series.reduce((n, s) => n + s.points.length, 0) > 50000)
      throw Error(tr('Select fewer signals or a shorter file (50,000 points maximum).'));
    const intervals = series.flatMap(s => s.points.slice(1).map((p, i) => p.timeMs - s.points[i].timeMs))
      .filter(ms => ms > 0).sort((a, b) => a - b);
    const mid = Math.floor(intervals.length / 2);
    const median = intervals.length % 2 ? intervals[mid] : (intervals[mid - 1] + intervals[mid]) / 2;
    const gap = await chooseGap(median, tr('The suggested threshold is 1.5 times the median interval across selected signals.'));
    if (gap) show(file, sampleChartHtml(file, series, gap));
  } catch (e) {
    void vscode.window.showErrorMessage(tr('Offline samples') + ' · ' + (e instanceof Error ? e.message : String(e)));
  }
}
