import { expect, it } from 'vitest';
import { simulationPreview, simulationSignals, watchSignals, searchWatchVariables, editorCandidates } from '../src';

it('resolves instance paths and ranks searches without accepting expressions',()=>{
  const vars=['Motor1','Motor2'].map(name=>({name:'Main.'+name+'.Speed',kind:'REAL',sourceFile:'src/Drive.st'}));
  expect(watchSignals(vars)[0].name).toBe('Main.Motor1.Speed');
  expect(()=>watchSignals([{...vars[0],name:'Main.Motor1.Speed()'}])).toThrow();
  expect(searchWatchVariables(vars,'motor2. drive.st')).toEqual([vars[1]]);
  expect(editorCandidates(vars,'Speed','src/Drive.st')).toEqual(vars);
  expect(editorCandidates(vars,'Motor1.speed','src/Main.st')).toEqual([vars[0]]);
});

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

it('maps IDE-selected scalars by name and IEC type, independent of the fixed fixture', () => {
  const selected = [{ name: 'Pump.Rpm', kind: 'INT' }, { name: 'Data.Trip', kind: 'BOOL' }];
  const input = { durationMs: 10000, intervalMs: 250, elapsedMs: 320, missedSlots: 0,
    endReason: 'running', frames: [-12, 42].map((rpm, slot) => ({
      timeMs: slot * 250, slot, readMs: 20, values: { 'Data.Trip': !!slot, 'Pump.Rpm': rpm },
    })) };
  const [rpm, trip] = simulationPreview(input, false, selected).series;
  expect(rpm).toMatchObject({ min: -12, max: 42, mean: 15, iecType: 'INT' });
  expect(trip).toMatchObject({ changes: 1, kind: 'bool' });
  expect(() => simulationPreview(input, false, selected.slice(1))).toThrow();
  for (const name of ['Pump.Rpm()', 'Pump.Rpm.extra', 'DATA.Trip'])
    expect(() => simulationPreview(input, false, [{ name, kind: 'INT' }, selected[1]])).toThrow();
});
