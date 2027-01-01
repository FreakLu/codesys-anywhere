import { expect, it } from 'vitest';
import { simulationPreview, simulationSignals } from '../src';

it('keeps skipped slots visible without inventing fault transitions', () => {
  const frame = (slot: number) => ({
    slot, timeMs: slot * 250 + 2, readMs: 10,
    values: Object.fromEntries(simulationSignals.map((name, i) => [name, [true, 1, 2, !!slot, !slot][i]])),
  });
  const input = { frames: [frame(0), frame(2)], durationMs: 10000, intervalMs: 250,
    elapsedMs: 512, missedSlots: 1, endReason: 'running' };
  const fault = simulationPreview(input).series[3];
  expect(fault.points[1].value).toBeNull();
  expect(fault.changes).toBe(0);
  expect(fault.gaps).toEqual([[2, 502]]);
  expect(() => simulationPreview(input, true)).toThrow();
  input.frames[0].values['Main.caSimEnable'] = 1;
  expect(() => simulationPreview(input)).toThrow();
});
