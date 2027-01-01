import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { FileQueueTransport } from '../transport/fileQueueTransport';
import { captureSamples, summarizeCapture, summarizeSamples } from './monitorSamples';
import { safeSourceRoot } from './sourceIndex';

export const simulationSignals = ['Main.caSimEnable', 'Main.caSimCounter', 'Main.caSimWave', 'Main.caSimFault', 'Main.caSimOutput'] as const;
const signals = simulationSignals;
const gapMs = 375;

/** Compare only simultaneous observations. Never bridge a missing slot or infer causality. */
export function diagnoseSimulation(input: unknown) {
  const [enable, counter, wave, fault, output] = signals.map(name => captureSamples(input, name));
  const { capture } = enable;
  if (capture.durationMs !== 10000 || capture.intervalMs !== 250 ||
      !['complete', 'read_timeout'].includes(capture.endReason) || !capture.receivedFrames)
    throw Error('Expected a non-empty SP15 simulation capture');
  const columns = [enable, counter, wave, fault, output];
  const summaries = Object.fromEntries(signals.map((name, index) => {
    const numeric = index === 1 || index === 2;
    return [name, summarizeCapture(input, name, numeric ? 'number' : 'bool', gapMs)];
  }));
  const blockedMs: number[] = [];
  const unexpectedOutputMs: number[] = [];
  let unknownSlots = 0;
  for (const [i, point] of fault.points.entries()) {
    if (columns.some(col => col.points[i].value === null)) {
      unknownSlots++;
      continue;
    }
    if (point.value && output.points[i].value) unexpectedOutputMs.push(point.timeMs);
    if (point.value && enable.points[i].value && !output.points[i].value) blockedMs.push(point.timeMs);
  }
  return {
    capture, gapMs, summaries,
    observations: {
      counterChanges: summaries[signals[1]].summary.changes,
      enabledFaultWithOutputOffMs: blockedMs,
      faultWithOutputOnMs: unexpectedOutputMs,
      unknownSlots,
    },
  };
}

function subfolder(parent: string, name: string) {
  return safeSourceRoot(parent, path.join(parent, name));
}

/** A fresh, validated view over at most 40 slots. No raw queue objects enter the webview. */
export function simulationPreview(input: unknown, finished = false) {
  const series = signals.map((name, index) => {
    const kind = index === 1 || index === 2 ? 'number' as const : 'bool' as const;
    const { points, capture } = captureSamples(input, name);
    if (capture.durationMs !== 10000 || capture.intervalMs !== 250 ||
        !(finished ? ['complete', 'read_timeout'] : ['running']).includes(capture.endReason))
      throw Error('Unexpected simulation window');
    const { summary, events } = summarizeSamples(points, kind, gapMs);
    const gaps = events.filter(e => e.kind === 'gap').map(e =>
      [e.previousValidMs ?? 0, e.nextValidMs ?? capture.elapsedMs]);
    return { name, kind, points, capture, gaps, changes: summary.changes, valid: summary.valid };
  });
  return { series, capture: series[0].capture, gapMs };
}

export type SimulationPreview = ReturnType<typeof simulationPreview>;

export interface SimulationOptions {
  onPreview?: (value: SimulationPreview) => void;
  /** Let a user open Watch before manually starting the IDE script. */
  waitForScriptMs?: number;
}

/** Separate fixture queue. Only manual IDE execution can arm one fixed window. */
export async function captureSimulation(workspace: string, signal?: AbortSignal, options: SimulationOptions = {}) {
  const meta = subfolder(workspace, '.codesys-anywhere');
  const fixture = subfolder(meta, 'sp15-check');
  const queue = new FileQueueTransport(fixture);
  const wait = options.waitForScriptMs ?? 0;
  if (!Number.isSafeInteger(wait) || wait < 0 || wait > 120000) throw Error('Invalid simulation wait');
  const until = performance.now() + wait;
  let arm = queue.getHeartbeat(2500)?.simulationArm;
  while (!arm && performance.now() < until) {
    await delay(300, undefined, { signal });
    arm = queue.getHeartbeat(2500)?.simulationArm;
  }
  if (!arm) throw Error('Run arm_simulation.py once in the SP15 WatchSimulation IDE before sampling.');
  const transport = subfolder(subfolder(fixture, '.codesys-anywhere'), 'transport');
  subfolder(transport, 'requests');
  subfolder(transport, 'responses');
  const evidence = path.join(meta, 'evidence');
  if (!fs.existsSync(evidence)) fs.mkdirSync(evidence);
  const folder = subfolder(meta, 'evidence');
  signal?.throwIfAborted();
  const start = await queue.sendRequest<{ jobId: string }>('capture_simulation', { arm }, 3000);
  const jobId = start.data?.jobId;
  if (!start.ok || !jobId) throw Error(start.code || 'Simulation capture unavailable');
  let finished = false;
  try {
    const deadline = performance.now() + 16000;
    while (performance.now() < deadline) {
      await delay(options.onPreview ? 150 : 350, undefined, { signal });
      const reply = await queue.sendRequest<{ state: string; capture?: unknown }>(
        'poll_simulation', { jobId }, 3000,
      );
      if (!reply.ok) throw Error(reply.code || 'Simulation poll failed');
      signal?.throwIfAborted();
      if (reply.data?.state === 'running') {
        options.onPreview?.(simulationPreview(reply.data.capture));
        continue;
      }
      if (reply.data?.state !== 'finished') throw Error('Invalid simulation response');
      finished = true;
      const input = reply.data.capture;
      const report = diagnoseSimulation(input);
      const file = 'simulation-' + randomUUID() + '.capture.json';
      fs.writeFileSync(path.join(folder, file), JSON.stringify(input), { flag: 'wx', mode: 0o600 });
      options.onPreview?.(simulationPreview(input, true));
      return { source: 'SP15 IDE simulation', file, ...report };
    }
    throw Error('Simulation capture timed out');
  } finally {
    if (!finished) await queue.sendRequest('cancel_simulation', { jobId }, 1500).catch(() => undefined);
  }
}
