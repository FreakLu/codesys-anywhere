import { expect, it } from 'vitest';
import { WatchRecorder, expandRecording, recordingPlayback, watchReferences } from '../src';

it('anchors hints at ST tokens, excluding comments, strings and named parameters',()=>{
  const rows=['PROGRAM Main','VAR','  x,y : INT; // x','END_VAR',
    "(* 中文 🟢 x *) x := x + Sensors[ 1 ].Speed;","Call(Input := y, Name := 'x');"];
  const refs=watchReferences(rows.join('\r\n'));
  expect(refs.map(r=>[rows[r.line-1].slice(r.start,r.end),r.role])).toEqual([
    ['x','declaration'],['y','declaration'],['x','write'],['x','read'],['Sensors[ 1 ].Speed','read'],['y','read']]);
  expect(refs[0].declarationEnd).toBe(rows[2].indexOf(';')+1);
});

it('starts a re-enabled recording after the overlapping preview, without backfilling disabled history',()=>{
  const rec=new WatchRecorder([{name:'Main.x',kind:'INT'}],undefined,'device','nextSlot');
  const frame=(slot:number,value:number)=>({slot,timeMs:slot*250+2,readMs:2,values:{'Main.x':value}});
  rec.append(1800000,{elapsedMs:9754,frames:[frame(38,1),frame(39,2)]});
  expect(rec.snapshot('Demo.project')).toBeUndefined();
  rec.append(1800250,{elapsedMs:9754,frames:[frame(37,1),frame(38,2),frame(39,3)]});
  rec.append(1800750,{elapsedMs:9754,frames:[frame(36,2),frame(37,3),frame(39,4)]});
  const saved=rec.snapshot('Demo.project')!;
  expect(saved).toMatchObject({offset:1810000,durationMs:750,rows:[[2,2,3],[502,2,4]]});
  expect(recordingPlayback(expandRecording(saved)).full.capture.missedSlots).toBe(1);
});

it('archives overlapping windows once, retaining 30 minutes and real missing slots',()=>{
  const signals=[{name:'Main.Pump.Speed',kind:'REAL'}];
  const rec=new WatchRecorder(signals,undefined,'device');
  const append=(offset:number,slot:number)=>rec.append(offset,{elapsedMs:slot*250+8,
    frames:[{slot,timeMs:slot*250+2,readMs:6,values:{'Main.Pump.Speed':42}}]});
  append(0,0);append(0,1);append(250,0);append(1800000,0);
  const saved=rec.snapshot('Demo.project')!;
  expect(saved.offset).toBe(250);
  expect(saved.rows).toHaveLength(2);
  const report=simulationPreview(expandRecording(saved),true,signals);
  expect(report.capture.missedSlots).toBe(7198);
  const replay=recordingPlayback(expandRecording(saved));
  expect(replay.target).toBe('device');
  expect(recordingPlayback(expandRecording({...saved,target:undefined})).target).toBeUndefined();
  expect(replay.at(0).capture.receivedFrames).toBe(0);
  expect(replay.at(8).capture.receivedFrames).toBe(1);
  expect(replay.at(1799760).series[0].points.length).toBeLessThanOrEqual(40);
  expect(replay.at(1800000)).toBe(replay.full);
  expect(report.series[0].points.at(-1)?.value).toBe(42);
  expect(()=>expandRecording({...saved,rows:[[2,2,'bad']]})).toThrow();
});
import { simulationPreview, simulationSignals, watchSignals, searchWatchVariables, editorCandidates } from '../src';

it('resolves spaced indices and keeps a local array ahead of another object’s scalar',()=>{
  const local={name:'Main.Cells[1].Ready',kind:'BOOL',scopes:[{file:'Main.st',prefix:'Main'}]};
  const other={name:'Remote.Cells',kind:'BOOL'};
  expect(editorCandidates([other,local],'Cells','Main.st')).toEqual([local]);
  expect(editorCandidates([local],'Cells [ 1 ] . Ready','Main.st')).toEqual([local]);
  expect(editorCandidates([local,other],'Cells','Remote.st')).toEqual([other]);
  expect(editorCandidates([local],'Ce lls[1].Ready','Main.st')).toEqual([]);
  expect(editorCandidates([local],'Cells[i].Ready','Main.st')).toEqual([]);
  const axis={name:'Main.Axis.Speed',kind:'REAL',scopes:[{file:'Main.st',prefix:'Main'}]};
  const global={name:'Axis.Speed',kind:'REAL'};
  expect(editorCandidates([global,axis],'Axis.Speed','Main.st')).toEqual([axis,global]);
  expect(editorCandidates([global,axis],'Axis.Speed','')).toEqual([global]);
});

it('resolves instance paths and ranks searches without accepting expressions',()=>{
  const vars=['Motor1','Motor2'].map(name=>({name:'Main.'+name+'.Speed',kind:'REAL',sourceFile:'src/Drive.st'}));
  const sensor={name:'Main.Stations[1].Running',kind:'BOOL',scopes:[{file:'Main.st',prefix:'Main'}]};
  expect(watchSignals([sensor,{name:'Main.Sensor[-3]',kind:'REAL'}])).toHaveLength(2);
  expect(editorCandidates([sensor],'Stations','Main.st')).toEqual([sensor]);
  expect(editorCandidates([sensor],'Stations[1].Running','Main.st')).toEqual([sensor]);
  for(const path of ['Main.x[i]','Main.x[1+1]','Main.x[2]()','Main.x[1,2]'])
    expect(()=>watchSignals([{name:path,kind:'INT'}])).toThrow();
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
