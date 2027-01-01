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

export interface WatchSignal { name: string; kind: string }
const fixtureSignals: WatchSignal[] = simulationSignals.map((name, i) =>
  ({ name, kind: ['BOOL', 'DINT', 'REAL', 'BOOL', 'BOOL'][i] }));

/** Only accept the exact name/type pairs selected in the IDE, never expressions. */
export function watchSignals(input: unknown): WatchSignal[] {
  if (!Array.isArray(input) || !input.length || input.length > 8) throw Error('Invalid Watch selection');
  const seen = new Set<string>();
  return input.map(item => {
    const { name, kind } = item ?? {};
    if (typeof name !== 'string' || name.length > 256 ||
        !/^[A-Za-z_]\w*\.[A-Za-z_]\w*$/.test(name) || seen.has(name.toLowerCase()) ||
        typeof kind !== 'string' || !/^(BOOL|U?[SD]?INT|L?REAL|BYTE|D?WORD)$/.test(kind))
      throw Error('Invalid Watch signal or type');
    seen.add(name.toLowerCase());
    return { name, kind };
  });
}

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
export function simulationPreview(input: unknown, finished = false, selected = fixtureSignals) {
  const schema = watchSignals(selected);
  const series = schema.map(({ name, kind: iecType }) => {
    const kind = iecType === 'BOOL' ? 'bool' as const : 'number' as const;
    const { points, capture } = captureSamples(input, name);
    if (capture.durationMs !== 10000 || capture.intervalMs !== 250 ||
        !(finished ? ['complete', 'read_timeout'] : ['running']).includes(capture.endReason))
      throw Error('Unexpected simulation window');
    const { summary, events } = summarizeSamples(points, kind, gapMs);
    const gaps = events.filter(e => e.kind === 'gap').map(e =>
      [e.previousValidMs ?? 0, e.nextValidMs ?? capture.elapsedMs]);
    return { name, kind, iecType, points, capture, gaps, changes: summary.changes, valid: summary.valid,
      min: summary.numeric?.min?.value, max: summary.numeric?.max?.value, mean: summary.numeric?.mean };
  });
  // captureSamples above validated every requested column. Reject additional channels too.
  for (const frame of (input as { frames: { values: object }[] }).frames)
    if (Object.keys(frame.values).length !== schema.length) throw Error('Unexpected Watch signal');
  return { series, capture: series[0].capture, gapMs };
}

/** Same bounded report for a claimed project window and explicit saved evidence. */
export function summarizeWatchCapture(input: unknown) {
  if (!input || typeof input !== 'object' || !('signals' in input))
    throw Error('Expected a project Watch recording with IEC signal types');
  const selected = watchSignals(input.signals);
  const { capture } = simulationPreview(input, true, selected);
  if (!capture.receivedFrames) throw Error('Empty project Watch recording');
  const signals = selected.map(({ name, kind }) => {
    const { summary, events } = summarizeCapture(input, name, kind === 'BOOL' ? 'bool' : 'number', gapMs);
    const { capture: _window, kind: valueKind, ...stats } = summary;
    return { name, kind, valueKind, ...stats, events };
  });
  return { capture, gapMs, signals };
}

export type SimulationPreview = ReturnType<typeof simulationPreview>;

export interface SimulationOptions {
  projectWatch?: boolean;
  forAgent?: boolean;
  onSignals?: (signals: WatchSignal[]) => void;
  onPreview?: (value: SimulationPreview) => void;
  /** Let a user open Watch before manually starting the IDE script. */
  waitForScriptMs?: number;
}

/** Separate fixture queue. Only manual IDE execution can arm one fixed window. */
export async function captureSimulation(workspace: string, signal?: AbortSignal, options: SimulationOptions = {}) {
  const meta = subfolder(workspace, '.codesys-anywhere');
  const project = options.projectWatch;
  const directory = project ? 'project-watch' : 'sp15-check';
  const script = project ? 'watch_project.py' : 'arm_simulation.py';
  const wait = options.waitForScriptMs ?? 0;
  if (!Number.isSafeInteger(wait) || wait < 0 || wait > 120000) throw Error('Invalid simulation wait');
  const until = performance.now() + wait;
  while (!fs.existsSync(path.join(meta, directory)) && performance.now() < until)
    await delay(300, undefined, { signal });
  if (!fs.existsSync(path.join(meta, directory))) throw Error('Run ' + script + ' in the simulation IDE.');
  const fixture = subfolder(meta, directory);
  const queue = new FileQueueTransport(fixture);
  const forAgent = !!(project && options.forAgent);
  const currentArm = () => {
    const beat = queue.getHeartbeat(2500);
    if (project && beat?.simulationArm) {
      if (forAgent && beat.simulationConsumer !== 'agent')
        throw Error('This selection is for Watch. Select MCP / CLI in watch_project.py for an Agent capture.');
      if (!forAgent && beat.simulationConsumer === 'agent')
        throw Error('This selection is reserved for MCP / CLI.');
    }
    return beat?.simulationArm;
  };
  let arm = currentArm();
  while (!arm && performance.now() < until) {
    await delay(300, undefined, { signal });
    arm = currentArm();
  }
  if (!arm) throw Error('Run ' + script + ' in the SP15 simulation IDE before sampling.');
  const transport = subfolder(subfolder(fixture, '.codesys-anywhere'), 'transport');
  subfolder(transport, 'requests');
  subfolder(transport, 'responses');
  const evidence = path.join(meta, 'evidence');
  if (!fs.existsSync(evidence)) fs.mkdirSync(evidence);
  const folder = subfolder(meta, 'evidence');
  signal?.throwIfAborted();
  const start = await queue.sendRequest<{ jobId: string; signals?: unknown }>('capture_simulation',
    forAgent ? { arm, consumer: 'agent' } : { arm }, 3000);
  const jobId = start.data?.jobId;
  if (!start.ok || !jobId) throw Error(start.code || 'Simulation capture unavailable');
  let finished = false;
  try {
    const selected = project ? watchSignals(start.data?.signals) : fixtureSignals;
    options.onSignals?.(selected);
    const deadline = performance.now() + 16000;
    while (performance.now() < deadline) {
      await delay(options.onPreview ? 150 : 350, undefined, { signal });
      const reply = await queue.sendRequest<{ state: string; capture?: unknown }>(
        'poll_simulation', { jobId }, 3000,
      );
      if (!reply.ok) throw Error(reply.code || 'Simulation poll failed');
      signal?.throwIfAborted();
      if (reply.data?.state === 'running') {
        options.onPreview?.(simulationPreview(reply.data.capture, false, selected));
        continue;
      }
      if (reply.data?.state !== 'finished') throw Error('Invalid simulation response');
      finished = true;
      const input = reply.data.capture;
      const preview = simulationPreview(input, true, selected);
      if (!preview.capture.receivedFrames) throw Error('Empty simulation window');
      const evidenceData = project ? { ...(input as object), signals: selected } : input;
      const report = project ? summarizeWatchCapture(evidenceData) : diagnoseSimulation(input);
      const file = 'simulation-' + randomUUID() + '.capture.json';
      fs.writeFileSync(path.join(folder, file), JSON.stringify(evidenceData), { flag: 'wx', mode: 0o600 });
      options.onPreview?.(preview);
      return { source: 'SP15 IDE simulation', file, ...report };
    }
    throw Error('Simulation capture timed out');
  } finally {
    if (!finished) await queue.sendRequest('cancel_simulation', { jobId }, 1500).catch(() => undefined);
  }
}

function residentTransport(workspace: string) {
  const meta = subfolder(workspace, '.codesys-anywhere');
  if (!fs.existsSync(path.join(meta, 'resident-watch'))) throw Error('Run start_watch.py in the SP15 simulation IDE.');
  const folder = subfolder(meta, 'resident-watch');
  const queue = new FileQueueTransport(folder);
  const session = queue.getHeartbeat(3000)?.watchSession;
  if (!session) throw Error('Run start_watch.py in the SP15 simulation IDE.');
  const transport = subfolder(subfolder(folder, '.codesys-anywhere'), 'transport');
  subfolder(transport, 'requests');
  subfolder(transport, 'responses');
  return { queue, session };
}

interface HistoryPage {
  history: string;
  start: number;
  end: number;
  signals: unknown;
  rows: unknown[];
}

/** Slot-aligned, half-open range in milliseconds since subscription. */
export interface WatchRange { fromMs: number; toMs: number }

/** Pin one selection and one ending slot across pages. Times are relative to subscription. */
async function historyWindow({queue, session}: ReturnType<typeof residentTransport>, seconds: number,
  stream?: string, signal?: AbortSignal, range?: WatchRange) {
  if (range && (!Number.isSafeInteger(range.fromMs) || !Number.isSafeInteger(range.toMs) ||
      range.fromMs < 0 || range.toMs <= range.fromMs || range.fromMs % 250 || range.toMs % 250))
    throw Error('Expected fromMs < toMs on 250 ms slot boundaries');
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 1800) throw Error('Invalid history duration');
  const read = async (cursor: object) => {
    signal?.throwIfAborted();
    const result = await queue.sendRequest<HistoryPage>('watch_history', { session, seconds, stream, ...cursor }, 3000);
    signal?.throwIfAborted();
    if (!result.ok || !result.data) throw Error(result.code === 'WATCH_HISTORY_PRIVATE'
      ? 'Start Live Watch and check codesysAnywhere.shareWatchHistory in VS Code user settings.' : result.code || 'Watch history unavailable');
    return result.data;
  };
  // Resolve the current selection before requesting an older range. An ID change
  // between requests must fail rather than mixing two monitoring sessions.
  let page = await read(range ? {seconds: 1} : {});
  const { history, end: latest } = page;
  const end = range ? range.toMs / 250 - 1 : latest;
  if (typeof history !== 'string' || !history || history.length > 64 ||
      !Number.isSafeInteger(latest) || latest < end || end < 0 || !Number.isSafeInteger((latest + 1) * 250))
    throw Error('Invalid Watch timeline');
  const first = range ? Math.max(range.fromMs / 250, latest - 7199) : Math.max(0, end - seconds * 4 + 1);
  if (first > end) throw Error('WATCH_HISTORY_EXPIRED');
  if (range) page = await read({history, start: first, end});
  const signals = watchSignals(page.signals);
  const series = signals.map(({name, kind: iecType}) => ({
    name, iecType, kind: iecType === 'BOOL' ? 'bool' as const : 'number' as const,
    points: [] as {timeMs: number; value: boolean | number | null}[],
  }));
  let missedSlots = 0;
  for (let slot = first; ; ) {
    if (page.history !== history || page.end !== end || page.start !== slot ||
        JSON.stringify(watchSignals(page.signals)) !== JSON.stringify(signals) ||
        !Array.isArray(page.rows) || page.rows.length !== Math.min(600, end-slot+1))
      throw Error('Inconsistent Watch history');
    for (const row of page.rows) {
      if (row !== null && (!Array.isArray(row) || row.length !== signals.length+1 ||
          !Number.isSafeInteger(row[0]) || Math.floor(row[0] / 250) !== slot))
        throw Error('Invalid Watch observation');
      if (row === null) missedSlots++;
      series.forEach(({points,kind},i) => {
        const value = row === null ? null : row[i+1];
        if (row !== null && (kind === 'bool' ? typeof value !== 'boolean' : !Number.isFinite(value)))
          throw Error('Invalid Watch value');
        points.push({timeMs: row === null ? slot * 250 : row[0], value});
      });
      slot++;
    }
    if (slot > end) break;
    page = await read({ history, end, start: slot });
  }
  return { requestedSeconds: range ? (range.toMs-range.fromMs)/1000 : seconds,
    truncated: range ? first*250 > range.fromMs : first === 0 && end+1 < seconds*4,
    startMs: first*250, endExclusiveMs: (end+1)*250,
    intervalMs: 250, gapMs, missedSlots, series };
}

/** Never subscribe, renew the owner's lease, or expose queue/session identifiers to tools. */
export async function summarizeLiveWatch(workspace: string, seconds = 60, variable?: string, range?: WatchRange) {
  const { series, ...window } = await historyWindow(residentTransport(workspace), range ? 1800 : seconds, undefined, undefined, range);
  const selected = series.filter(s => !variable || s.name === variable);
  if (!selected.length) throw Error('Signal is not in the shared Watch selection');
  return { source: 'SP15 simulation Live Watch', timeOrigin: 'subscription start (ms)', ...window,
    signals: selected.map(({name, iecType, points, kind}) => {
      const {summary, events} = summarizeSamples(points, kind, gapMs);
      return {name, iecType, ...summary, eventCount: events.length, recentEvents: events.slice(-12)};
    }) };
}

/** A session is created and scoped by the IDE. The host can only select catalog entries. */
export async function liveWatchSession(workspace: string) {
  const { queue, session } = residentTransport(workspace);
  const reply = await queue.sendRequest<{ signals: unknown }>('watch_catalog', { session }, 3000);
  if (!reply.ok || !Array.isArray(reply.data?.signals)) throw Error(reply.code || 'Watch catalog unavailable');
  const signals = reply.data.signals.map(item => watchSignals([item])[0]);
  const catalog = new Map(signals.map(item => [item.name, item]));
  if (!signals.length || catalog.size !== signals.length) throw Error('Invalid Watch catalog');
  let active: string | undefined;
  return {
    session, signals,
    async history(seconds: number, signal?: AbortSignal, range?: WatchRange) {
      if (!active) throw Error('Watch stopped');
      return historyWindow({queue, session}, range ? 1800 : seconds, active, signal, range);
    },
    async share(enabled: boolean) {
      if (!active) throw Error('Watch stopped');
      const response = await queue.sendRequest<{shared: boolean}>('watch_share', {session, stream: active, enabled}, 3000);
      if (!response.ok || response.data?.shared !== enabled) throw Error(response.code || 'Watch sharing failed');
    },
    async end() {
      const response = await queue.sendRequest('watch_end', {session, stream: active}, 3000);
      if (!response.ok) throw Error(response.code || 'Watch session unavailable');
    },
    async monitor(names: string[], signal: AbortSignal,
      preview: (value: ReturnType<typeof simulationPreview> & { offset: number }) => void,
      onSubscribed?: () => Promise<void>) {
      const selected = watchSignals(names.map(name => catalog.get(name)));
      signal.throwIfAborted();
      const sub = await queue.sendRequest<{ stream: string }>('watch_subscribe', { session, names }, 3000);
      const stream = sub.data?.stream;
      if (!sub.ok || !stream) throw Error(sub.code || 'Watch subscription unavailable');
      active = stream;
      let previous = -1;
      try {
        signal.throwIfAborted();
        await onSubscribed?.();
        while (!signal.aborted) {
          const poll = await queue.sendRequest<{ offset: number; capture?: unknown }>(
            'watch_poll', { session, stream }, 3000);
          signal.throwIfAborted();
          if (!poll.ok || !poll.data) throw Error(poll.code || 'Watch disconnected');
          const { capture, offset } = poll.data;
          if (capture) {
            if (!Number.isSafeInteger(offset) || offset < 0 || offset % 250) throw Error('Invalid Watch offset');
            const value = simulationPreview(capture, false, selected);
            const elapsed = offset + value.capture.elapsedMs;
            if (elapsed > previous) preview({ ...value, offset });
            previous = elapsed;
          }
          await delay(125, undefined, { signal });
        }
      } finally {
        active = undefined;
        await queue.sendRequest('watch_release', { session, stream }, 1500).catch(() => undefined);
      }
    },
  };
}
