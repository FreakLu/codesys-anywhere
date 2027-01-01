import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { FileQueueTransport } from '../transport/fileQueueTransport';
import { captureSamples, summarizeCapture } from './monitorSamples';
import { safeSourceRoot } from './sourceIndex';

const signals = ['Main.caSimEnable', 'Main.caSimCounter', 'Main.caSimWave', 'Main.caSimFault', 'Main.caSimOutput'];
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

/** Separate fixture queue. Only manual IDE execution can arm one fixed window. */
export async function captureSimulation(workspace: string, signal?: AbortSignal) {
  const meta = subfolder(workspace, '.codesys-anywhere');
  const fixture = subfolder(meta, 'sp15-check');
  const queue = new FileQueueTransport(fixture);
  const arm = queue.getHeartbeat()?.simulationArm;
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
      await delay(350, undefined, { signal });
      const reply = await queue.sendRequest<{ state: string; capture?: unknown }>(
        'poll_simulation', { jobId }, 3000,
      );
      if (!reply.ok) throw Error(reply.code || 'Simulation poll failed');
      if (reply.data?.state === 'running') continue;
      if (reply.data?.state !== 'finished') throw Error('Invalid simulation response');
      finished = true;
      signal?.throwIfAborted();
      const input = reply.data.capture;
      const report = diagnoseSimulation(input);
      const file = 'simulation-' + randomUUID() + '.capture.json';
      fs.writeFileSync(path.join(folder, file), JSON.stringify(input), { flag: 'wx', mode: 0o600 });
      return { source: 'SP15 IDE simulation', file, ...report };
    }
    throw Error('Simulation capture timed out');
  } finally {
    if (!finished) await queue.sendRequest('cancel_simulation', { jobId }, 1500).catch(() => undefined);
  }
}
