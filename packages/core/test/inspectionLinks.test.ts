import {expect,it} from 'vitest';
import {linkInspection} from '../src/diagnostics/inspectionLinks';
import type {Inspection,ObjectMapEntry} from '../src/types';

it('keeps ambiguous task names and correlates only exact parameter paths',()=>{
  const snapshot={sections:{
    tasks:{items:[{calls:['MAIN','Missing']}]},
    io:{items:[{path:'A/1'},{path:'B/1'}]},
    parameters:{items:[{path:'A/1',bit_size:'16'}]}
  }} as unknown as Inspection;
  const entries=['A','B'].map(dir=>({kind:'PROGRAM',name:'Main',relPath:dir+'/Main.st'} as ObjectMapEntry));
  const {tasks,io}=linkInspection(snapshot,entries).sections;
  expect(tasks.items[0].programCandidates).toEqual([
    {call:'MAIN',paths:['A/Main.st','B/Main.st']},{call:'Missing',paths:[]}
  ]);
  expect(io.items[0].parameterMatches).toEqual(snapshot.sections.parameters.items);
  expect(io.items[1].parameterMatches).toBeUndefined();
  linkInspection(snapshot);
  expect(tasks.items[0].programCandidates).toContainEqual({call:'MAIN',paths:null});
});
