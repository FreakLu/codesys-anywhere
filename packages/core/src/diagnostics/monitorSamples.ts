export interface MonitorSample {
  /** Observation time in milliseconds on one monotonic timeline. */
  timeMs: number;
  /** Missing or invalid observations must be explicit, never substituted with zero. */
  value: number | boolean | null;
}

export type MonitorEvent =
  | { kind: 'rising' | 'falling'; afterMs: number; byMs: number }
  | { kind: 'gap'; previousValidMs: number | null; nextValidMs: number | null; missing: number };

/** Analyze one ordered signal. A gap breaks adjacency even when its endpoints differ. */
export function summarizeSamples(
  samples: readonly MonitorSample[],
  kind: 'bool' | 'number',
  gapMs: number,
) {
  if (!Number.isFinite(gapMs) || gapMs <= 0) throw Error('Expected a positive gap threshold in ms');
  const events: MonitorEvent[] = [];
  let previous: MonitorSample | undefined;
  let first: MonitorSample | undefined;
  let lastTimeMs: number | undefined;
  let min: MonitorSample | undefined;
  let max: MonitorSample | undefined;
  let maxIntervalMs: number | null = null;
  let valid = 0, missing = 0, pendingMissing = 0, gaps = 0, changes = 0;
  let rising = 0, falling = 0, mean = 0, comparablePairs = 0;

  function gap(nextValidMs: number | null) {
    events.push({ kind: 'gap', previousValidMs: previous?.timeMs ?? null, nextValidMs, missing: pendingMissing });
    gaps++;
    pendingMissing = 0;
  }

  for (const sample of samples) {
    const { timeMs, value } = sample;
    if (!Number.isFinite(timeMs) || timeMs < 0 || (lastTimeMs !== undefined && timeMs <= lastTimeMs))
      throw Error('Expected strictly increasing, non-negative observation times in ms');
    lastTimeMs = timeMs;
    if (value === null) {
      missing++;
      pendingMissing++;
      continue;
    }
    if (kind === 'bool' ? typeof value !== 'boolean' : typeof value !== 'number' || !Number.isFinite(value))
      throw Error('Invalid sample value for ' + kind);

    valid++;
    first ??= sample;
    if (typeof value === 'number') {
      if (!min || value < Number(min.value)) min = sample;
      if (!max || value > Number(max.value)) max = sample;
      // Weight opposite signs separately to avoid overflowing the difference.
      if (Math.sign(value) !== Math.sign(mean)) mean = mean * ((valid - 1) / valid) + value / valid;
      else mean += (value - mean) / valid;
    }
    if (previous) {
      const interval = timeMs - previous.timeMs;
      maxIntervalMs = Math.max(maxIntervalMs ?? 0, interval);
      if (pendingMissing || interval > gapMs) {
        gap(timeMs);
      } else {
        comparablePairs++;
        if (value !== previous.value) {
          changes++;
          if (typeof value === 'boolean') {
            if (value) rising++;
            else falling++;
            events.push({ kind: value ? 'rising' : 'falling', afterMs: previous.timeMs, byMs: timeMs });
          }
        }
      }
    } else if (pendingMissing) {
      gap(timeMs);
    }
    previous = sample;
  }
  if (pendingMissing) gap(null);

  return {
    summary: {
      kind, gapMs, samples: samples.length, valid, missing, gaps, maxIntervalMs,
      status: !valid ? 'unavailable' : gaps ? 'partial' : 'observed',
      first: first ?? null, last: previous ?? null,
      spanMs: first && previous ? previous.timeMs - first.timeMs : null,
      comparablePairs, changes: valid ? changes : null,
      numeric: valid && kind === 'number' ? { min, max, mean } : null,
      edges: valid && kind === 'bool' ? { rising, falling } : null,
    },
    events,
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function milliseconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** Decode only the selected signal. Missing scheduled slots always break continuity,
 * even if the caller chooses a more permissive wall-time gap threshold. */
export function captureSamples(input: unknown, variable: string) {
  if (!record(input)) throw Error('Invalid capture');
  const { durationMs, elapsedMs, intervalMs, endReason, missedSlots, frames } = input;
  const extended = input.format==='watch-v1' && intervalMs===250;
  const maxSlots=extended ? 7200 : 1000;
  if (!milliseconds(durationMs) || !Number.isInteger(durationMs) || durationMs > (extended ? 1800000 : 60000) ||
      !milliseconds(intervalMs) || !Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > durationMs ||
      !milliseconds(elapsedMs) || elapsedMs > durationMs || !Number.isSafeInteger(missedSlots) ||
      typeof endReason !== 'string' || !/^[a-zA-Z_]{1,64}$/.test(endReason) ||
      (endReason === 'complete' && elapsedMs !== durationMs) ||
      !Array.isArray(frames) || frames.length > maxSlots || durationMs > intervalMs * maxSlots)
    throw Error('Invalid capture metadata');

  const points: MonitorSample[] = [];
  let next = 0, previousEnd = 0;
  const fill = (until: number) => {
    while (next < until) points.push({ timeMs: next++ * intervalMs, value: null });
  };
  for (const frame of frames) {
    if (!record(frame)) throw Error('Invalid capture frame');
    const { slot, timeMs, readMs, values } = frame;
    if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < next ||
        !milliseconds(timeMs) || !milliseconds(readMs) || timeMs < previousEnd ||
        Math.floor(timeMs / intervalMs) !== slot || timeMs + readMs > elapsedMs ||
        timeMs + readMs >= durationMs || !record(values) || !Object.hasOwn(values, variable))
      throw Error('Invalid capture timing or missing selected signal');
    const value = values[variable];
    if (value !== null && typeof value !== 'boolean' && typeof value !== 'number')
      throw Error('Invalid signal value');
    fill(slot);
    points.push({ timeMs, value });
    next = slot + 1;
    previousEnd = timeMs + readMs;
  }
  fill(Math.ceil(elapsedMs / intervalMs));
  if (points.length - frames.length !== missedSlots) throw Error('Inconsistent missed slot count');
  const capture = { durationMs, elapsedMs, intervalMs, endReason, missedSlots, receivedFrames: frames.length };
  return { points, capture };
}

export function summarizeCapture(input: unknown, variable: string, kind: 'number' | 'bool', gapMs: number) {
  const { points, capture } = captureSamples(input, variable);
  const { summary, events } = summarizeSamples(points, kind, gapMs);
  return {
    summary: {
      ...summary,
      status: capture.endReason !== 'complete' && summary.valid ? 'partial' : summary.status,
      capture,
    },
    events,
  };
}
