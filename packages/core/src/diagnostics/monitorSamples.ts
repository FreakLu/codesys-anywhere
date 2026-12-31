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
  let rising = 0, falling = 0, mean = 0;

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
      } else if (value !== previous.value) {
        changes++;
        if (typeof value === 'boolean') {
          if (value) rising++;
          else falling++;
          events.push({ kind: value ? 'rising' : 'falling', afterMs: previous.timeMs, byMs: timeMs });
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
      changes: valid ? changes : null,
      numeric: valid && kind === 'number' ? { min, max, mean } : null,
      edges: valid && kind === 'bool' ? { rising, falling } : null,
    },
    events,
  };
}
