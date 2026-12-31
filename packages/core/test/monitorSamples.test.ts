import { expect, it } from 'vitest';
import { summarizeSamples } from '../src';

it('reports edge bounds only for adjacent valid observations', () => {
  const data = [false, true, null, false, true, false].map((value, i) => ({ timeMs: i * 100, value }));
  const result = summarizeSamples(data, 'bool', 100);
  expect(result.summary).toMatchObject({
    valid: 5, missing: 1, maxIntervalMs: 200, changes: 3, edges: { rising: 2, falling: 1 },
  });
  expect(result.events).toEqual([
    { kind: 'rising', afterMs: 0, byMs: 100 },
    { kind: 'gap', previousValidMs: 100, nextValidMs: 300, missing: 1 },
    { kind: 'rising', afterMs: 300, byMs: 400 },
    { kind: 'falling', afterMs: 400, byMs: 500 },
  ]);
});

it('keeps incomplete windows and excessive intervals separate from changes', () => {
  const { summary, events } = summarizeSamples([
    { timeMs: 0, value: null }, { timeMs: 10, value: 0 }, { timeMs: 20, value: 6 },
    { timeMs: 100, value: -3 }, { timeMs: 110, value: null },
  ], 'number', 50);
  expect(summary).toMatchObject({
    status: 'partial', spanMs: 90, changes: 1, gaps: 3,
    numeric: { min: { timeMs: 100, value: -3 }, max: { timeMs: 20, value: 6 }, mean: 1 },
  });
  expect(events).toEqual([
    { kind: 'gap', previousValidMs: null, nextValidMs: 10, missing: 1 },
    { kind: 'gap', previousValidMs: 20, nextValidMs: 100, missing: 0 },
    { kind: 'gap', previousValidMs: 100, nextValidMs: null, missing: 1 },
  ]);
});

it('does not invent values for empty windows or accept mixed types and reordered samples', () => {
  for (const data of [[], [{ timeMs: 0, value: null }]]) {
    expect(summarizeSamples(data, 'number', 10).summary).toMatchObject({
      status: 'unavailable', changes: null, numeric: null, spanMs: null,
    });
  }
  const point = { timeMs: 1, value: false };
  expect(() => summarizeSamples([point, point], 'bool', 10)).toThrow();
  expect(() => summarizeSamples([point], 'number', 10)).toThrow();
  expect(() => summarizeSamples([{ timeMs: 0, value: NaN }], 'number', 10)).toThrow();
});
