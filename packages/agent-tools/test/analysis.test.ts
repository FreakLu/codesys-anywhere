import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import { ThreeWaySyncEngine } from '@codesys-anywhere/core';
import { CodesysMcpServer, CodesysAgentToolService, runCli } from '../src';
import {analyze} from '../src/analysis';

let ws:string;
function put(file:string,s:string){fs.writeFileSync(path.join(ws,'src',file),s);}
beforeEach(()=>{
  ws=fs.mkdtempSync(path.join(os.tmpdir(),'offline ST 样例-'));
  fs.mkdirSync(path.join(ws,'src'));
  put('Signals.st','VAR_GLOBAL RETAIN\n  Request AT %MX4.0 : BOOL := TRUE;\nEND_VAR');
  put('Main.st',`PROGRAM Main
VAR
  Output, Enable : BOOL;
  Delay : TON;
  Buffer : ARRAY[0..7] OF BYTE;
END_VAR
(* Output := TRUE; (* nested *) *)
IF Enable THEN
  Output :=
    Signals.Request;
ELSIF Buffer[2].3 THEN
  Output := FALSE;
END_IF
Delay(IN := Output, PT := T#2s);
Aux();
Log('Output := TRUE'); // Output
`);
  put('Aux.st','PROGRAM Aux\nVAR\nOutput : BOOL;\nEND_VAR\nOutput := TRUE;');
});
afterEach(()=>{vi.restoreAllMocks();fs.rmSync(ws,{recursive:true,force:true});});
async function query(command:string,args:Record<string,unknown>={}):Promise<any>{return analyze(command,ws,args);}
it('disambiguates locals and ignores comments, strings and named arguments',async()=>{
  expect((await query('references',{variable:'Output'})).resolution).toBe('ambiguous');
  const result=await query('references',{variable:'output',scope:'Main'});
  expect(result.items.map((h:any)=>h.line)).toEqual([9,12,14]);
  expect(result.multipleWriterCandidates).toBe(true);
  expect(result.items[1].conditions).toContain('ELSIF Buffer [ 2 ] . 3');
  expect(result.items[2].access).toBe('read');
});
it('tracks qualified globals and updates the index after edits',async()=>{
  const result=await query('trace',{variable:'Request',direction:'downstream'});
  expect(result.items[0].name).toBe('Output');
  expect(result.declaration).toMatchObject({initial:'TRUE',section:'VAR_GLOBAL RETAIN',address:'%MX4.0'});
  put('Signals.st','VAR_GLOBAL\nChanged: BOOL;\nEND_VAR');
  expect((await query('trace',{variable:'Request'})).resolution).toBe('not-found');
});
it('follows calls and stops cycles',async()=>{
  put('Aux.st','PROGRAM Aux\nMain();');
  const result=await query('calls',{entry:'Main',depth:8});
  expect(result.items.map((x:any)=>x.target)).toContain('Aux.st');
  expect(result.items.filter((x:any)=>x.target==='Main.st')).toHaveLength(1);
});
it('paginates identical MCP and CLI results',async()=>{
  const mcp=new CodesysMcpServer(ws);
  const reply:any=await mcp.handleJsonRpcMessage({id:3,jsonrpc:'2.0',method:'tools/call',params:{
    name:'codesys_search_variables',arguments:{limit:1}}});
  const data=JSON.parse(reply.result.content[0].text);
  let stdout='';
  expect(await runCli(['variables','--workspace',ws,'--limit','1','--json'],{stdout:s=>stdout=s,stderr:()=>{}})).toBe(0);
  expect(data.items).toEqual(JSON.parse(stdout).data.items);
  expect(data.nextOffset).toEqual(1);
  await expect(query('variables',{limit:101})).rejects.toThrow();
});
it('rejects untrusted paths and non-ST files',async()=>{
  await expect(query('source',{file:'../a.st'})).rejects.toThrow();
  await expect(query('source',{file:'config.json'})).rejects.toThrow();
  fs.writeFileSync(path.join(ws,'outside.st'),'private');
  await expect(new CodesysAgentToolService(ws).readObject({target:'../outside.st'})).rejects.toThrow();
  if(process.platform!=='win32'){
    fs.symlinkSync(path.join(ws,'outside.st'),path.join(ws,'src/link.st'));
    await expect(query('source',{file:'link.st'})).rejects.toThrow();
    await expect(query('variables')).rejects.toThrow();
  }
});
it('retains zero and missing samples separately',async()=>{
  fs.mkdirSync(path.join(ws,'evidence'));
  fs.writeFileSync(path.join(ws,'evidence/sample.csv'),'time,signal,value\n1,X,0\n2,X,1\n3,X,\n');
  const {items}=await query('history',{file:'sample.csv'});
  expect(items.map((r:any)=>r.value)).toEqual(['0','1',null]);
  expect(items.map((r:any)=>r.changed)).toEqual([null,true,null]);
});
it('preserves conflicting references without claiming compile-time values',async()=>{
  const items=['3','6'].map(version=>({version,path:'Manager',title:'Sample',chain:[version],
    parameters:[{name:'Count',referenceValue:version,compiledValue:null}]}));
  vi.spyOn(ThreeWaySyncEngine.prototype,'inspectProject').mockResolvedValue({source:'fixture',capturedAt:'test',projectPath:'Demo',
    sections:{libraries:{items,status:'ok',issues:[],manual:'review',writable:false}}});
  const data=await query('parameters',{query:'Count'});
  expect(data.versionReview[0].versions).toEqual(['3','6']);
  expect(data.items).toHaveLength(2);
  expect(data.compiledValuesVerified).toBe(false);
});
