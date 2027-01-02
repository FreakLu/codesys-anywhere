import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { promptEditorSession, editorSession, FileQueueTransport, ThreeWaySyncEngine } from '@codesys-anywhere/core';
import { CodesysMcpServer, CodesysAgentToolService, runCli } from '../src';
import { analyze } from '../src/analysis';

let ws: string;
function put(file: string, s: string) {
  fs.writeFileSync(path.join(ws, 'src', file), s);
}
beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), 'offline ST 样例-'));
  fs.mkdirSync(path.join(ws, 'src'));
  put('Signals.st', 'VAR_GLOBAL RETAIN\n  Request AT %MX4.0 : BOOL := TRUE;\nEND_VAR');
  put(
    'Main.st',
    `PROGRAM Main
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
`,
  );
  put('Aux.st', 'PROGRAM Aux\nVAR\nOutput : BOOL;\nEND_VAR\nOutput := TRUE;');
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(ws, { recursive: true, force: true });
});
async function query(command: string, args: Record<string, unknown> = {}): Promise<any> {
  return analyze(command, ws, args);
}
it('returns only IDE communication facts via MCP and CLI and rejects stale or invalid replies',async()=>{
  const t=new FileQueueTransport(ws);
  t.ensureDirectories();
  new ThreeWaySyncEngine(ws).updateConfig({projectFile:'Demo.project'});
  const beat={pid:2,writeCompatible:false,timestamp:Date.now()/1000,protocolVersion:1,projectOpen:true,projectKind:'project',
    openProjectPath:path.join(ws,'Demo.project'),capabilities:['sync_v1','write_guard','communication_info_v1']};
  const publish=()=>fs.writeFileSync(t.heartbeatFile,JSON.stringify(beat));
  publish();
  const gateway={status:'configured',name:'Home',host:'localhost',driver:'TCP/IP',port:1217,cache:null};
  const data={target:'device',application:'App',device:'PLC',ideVersion:'3.5.16.0',verifiedOnline:false,
    gatewayGuid:'11111111-1111-1111-1111-111111111111',address:'00AF',tracking:null,configuredName:null,
    gateway,lastScan:{name:'PLC',model:null,vendor:null,version:null,targetId:null,endpoint:'192.0.2.3:11740'}};
  let switched=false;
  const send=vi.spyOn(FileQueueTransport.prototype,'sendRequest').mockImplementation(async(action,params)=>{
    expect(action).toBe('communication_info');
    expect(params).toEqual({});
    if(switched){ beat.pid++; publish(); }
    return {id:'mock',timestamp:Date.now(),ok:true,data:{...data,password:'REDACTED'}};
  });
  const reply:any=await new CodesysMcpServer(ws).handleJsonRpcMessage({id:9,jsonrpc:'2.0',method:'tools/call',
    params:{name:'codesys_communication_info',arguments:{}}});
  expect(JSON.parse(reply.result.content[0].text)).toEqual(data);
  let stdout='';
  expect(await runCli(['communication-info','--workspace',ws,'--json'],{stdout:s=>stdout=s,stderr:()=>{}})).toBe(0);
  expect(JSON.parse(stdout).data).toEqual(data);
  await expect(query('communication-info',{scan:true})).rejects.toThrow('Unknown argument');
  expect(send).toHaveBeenCalledTimes(2);
  gateway.port=99999;
  await expect(query('communication-info')).rejects.toThrow('INVALID_COMMUNICATION_REPLY');
  switched=true;
  await expect(query('communication-info')).rejects.toThrow('ONLINE_TARGET_CHANGED');
  beat.capabilities.pop(); publish();
  await expect(query('communication-info')).rejects.toThrow('ONLINE_BRIDGE_UPDATE_REQUIRED');
});

it('MCP prompts on the IDE desktop and exchanges only opaque IDs, never credential fields',async()=>{
  const transport=new FileQueueTransport(ws);
  transport.ensureDirectories();
  new ThreeWaySyncEngine(ws).updateConfig({projectFile:'Demo.project'});
  const beat={timestamp:Date.now()/1000,protocolVersion:1,pid:123,projectOpen:true,projectKind:'project',
    openProjectPath:path.join(ws,'Demo.project'),capabilities:['sync_v1','write_guard','online_session_v1','online_watch_v1','editor_session_v1','device_prompt_v1'],writeCompatible:false,
    projectDirty:false,plcOnline:false,safetyFirewall:'approved_online_read_only'};
  fs.writeFileSync(transport.heartbeatFile,JSON.stringify(beat));
  const ticket='10000000-0000-4000-8000-000000000001',lease='20000000-0000-4000-8000-000000000002';
  const prompt='30000000-0000-4000-8000-000000000003';
  const sent:Record<string,string>[]=[];
  const server=new CodesysMcpServer(ws);
  const call=async(args:Record<string,string>)=>{
    const res:any=await server.handleJsonRpcMessage({id:1,jsonrpc:'2.0',method:'tools/call',
      params:{name:'codesys_online_login_prompt',arguments:args}});
    return JSON.parse(res.result.content[0].text);
  };
  let ready=false,editor=false,direct=false;
  const timer=setInterval(()=>{
    for(const file of fs.readdirSync(transport.requestsDir).filter(f=>f.startsWith('req-'))){
      const request=path.join(transport.requestsDir,file);
      const {id,params}=JSON.parse(fs.readFileSync(request,'utf8'));
      fs.unlinkSync(request);
      sent.push(params);
      const status={target:'device',label:'fixture',approved:true,pending:false,programMatches:false,
        editorOwned:false,owned:false,readable:false,state:'offline'};
      const data=params.mode==='status'?{...status,ticket}:params.mode==='cancel'?{cancelled:true}:
        ready && (params.mode==='finish'||direct)?{...status,state:'run',lease,owned:true,editorOwned:editor,readable:true,programMatches:true,extra:'private'}:
        {waiting:true,prompt,label:'fixture',pipe:'f'.repeat(32),canSetup:true};
      fs.writeFileSync(path.join(transport.responsesDir,'res-'+id+'.json'),JSON.stringify({id,ok:true,data}));
    }
  },5);
  try{
    for(const key of ['username','password','pipe','channel'])
      await expect(query('online-login-prompt',{[key]:'private'})).rejects.toThrow('Unknown argument');
    expect(await call({})).toEqual({waiting:true,prompt,expiresInSeconds:90});
    expect(await call({prompt})).toEqual({waiting:true,prompt});
    ready=true;
    const result=await call({prompt});
    expect(result).toMatchObject({waiting:false,readable:true,lease});
    expect(result.extra).toBeUndefined();
    expect(sent).toEqual([{mode:'status'},{mode:'prompt',operation:'login',ticket,channel:'terminal'},
      {mode:'finish',prompt},{mode:'finish',prompt}]);
    ready=false;
    await expect(promptEditorSession(ws,'login',()=>true,async()=>{throw Error('private');}))
      .rejects.toThrow('PROMPT_UNAVAILABLE');
    expect(sent.at(-1)).toEqual({mode:'cancel',prompt});
    // A Mac client must use the Windows IDE terminal, never an editor pipe over a share.
    ready=editor=true;
    await expect(promptEditorSession(ws,'login',()=>true)).resolves.toMatchObject({waiting:false,editorOwned:true,lease});
    expect(sent.slice(-3)).toEqual([{mode:'status'},{mode:'prompt',operation:'login',ticket,channel:'terminal'},
      {mode:'finish',prompt}]);
    beat.capabilities.push('device_prompt_v2');
    fs.writeFileSync(transport.heartbeatFile,JSON.stringify({...beat,timestamp:Date.now()/1000}));
    direct=true;
    const input=vi.fn();
    await expect(promptEditorSession(ws,'login',()=>true,input)).resolves.toMatchObject({waiting:false,editorOwned:true,lease});
    expect(input).not.toHaveBeenCalled();
    editor=false;
    expect(await call({})).toMatchObject({waiting:false,lease,editorOwned:false});
    expect(sent.slice(-2)).toEqual([{mode:'status'},{mode:'prompt',operation:'auto_login',ticket,channel:'terminal'}]);
    editor=true;
    direct=false;
    await expect(promptEditorSession(ws,'login',()=>true,input)).resolves.toMatchObject({waiting:false,editorOwned:true,lease});
    expect(input).toHaveBeenCalledWith('fixture','f'.repeat(32),123,true);
    expect(JSON.stringify(sent)).not.toContain('private');
    expect(JSON.stringify(sent)).not.toContain('initial-confirmed');
  }finally{ clearInterval(timer); }
});

it('shares an existing editor session without granting autonomous login or exposing editor operations',async()=>{
  const transport=new FileQueueTransport(ws);
  transport.ensureDirectories();
  new ThreeWaySyncEngine(ws).updateConfig({projectFile:'Demo.project'});
  const beat={timestamp:Date.now()/1000,protocolVersion:1,projectOpen:true,projectKind:'project',
    openProjectPath:path.join(ws,'Demo.project'),capabilities:['sync_v1','write_guard','online_session_v1','online_watch_v1'],
    safetyFirewall:'approved_online_read_only',writeCompatible:false};
  fs.writeFileSync(transport.heartbeatFile,JSON.stringify(beat));
  await expect(editorSession(ws,'login')).rejects.toThrow('ONLINE_BRIDGE_UPDATE_REQUIRED');
  beat.capabilities.push('editor_session_v1');
  fs.writeFileSync(transport.heartbeatFile,JSON.stringify(beat));
  const ticket='10000000-0000-4000-8000-000000000001',lease='20000000-0000-4000-8000-000000000002';
  let online=false;
  const writes:string[]=[];
  const timer=setInterval(()=>{
    for(const file of fs.readdirSync(transport.requestsDir).filter(f=>f.startsWith('req-'))){
      const request=path.join(transport.requestsDir,file);
      const {id,action,params}=JSON.parse(fs.readFileSync(request,'utf8'));
      fs.unlinkSync(request);
      if(params.mode!=='status')writes.push(action+'/'+params.mode);
      const ok=params.mode==='status' || (action==='device_editor' && params.ticket===ticket &&
        (params.mode==='login'||(params.mode==='logout' && params.lease===lease)));
      if(ok && params.mode!=='status')online=params.mode==='login';
      const data={target:'device',label:'fixture',approved:false,pending:false,sessionRead:online,
        state:online?'run':'offline',programMatches:online,owned:online,editorOwned:online,readable:online,
        ...(params.mode==='status'?{ticket}:params.mode==='login'?{lease}:{})};
      fs.writeFileSync(path.join(transport.responsesDir,'res-'+id+'.json'),JSON.stringify({id,ok,data}));
    }
  },5);
  try{
    expect(await editorSession(ws,'login')).toMatchObject({lease,approved:false,readable:true});
    expect(await query('online-status')).toMatchObject({approved:false,readable:true});
    await expect(query('online-login',{editor:'true'})).rejects.toThrow('Unknown argument');
    expect(await editorSession(ws,'logout',lease)).toMatchObject({readable:false});
    await expect(query('online-login')).rejects.toThrow('LOCAL_APPROVAL_REQUIRED');
    expect(writes).toEqual(['device_editor/login','device_editor/logout']);
  }finally{clearInterval(timer);}
});

it('uses the same approved device session from MCP and CLI without accepting targets or write flags', async()=>{
  const transport=new FileQueueTransport(ws);
  transport.ensureDirectories();
  new ThreeWaySyncEngine(ws).updateConfig({projectFile:'Demo.project'});
  const beat={timestamp:Date.now()/1000,protocolVersion:1,projectOpen:true,projectKind:'project',
    openProjectPath:path.join(ws,'Demo.project'),capabilities:['sync_v1','write_guard','online_session_v1','online_watch_v1'],watchTicket:'start',
    safetyFirewall:'approved_online_read_only',
    writeCompatible:false};
  fs.writeFileSync(transport.heartbeatFile,JSON.stringify(beat));
  const ticket='10000000-0000-4000-8000-000000000001', lease='20000000-0000-4000-8000-000000000002';
  const modes:string[]=[];
  const watch=new FileQueueTransport(path.join(ws,'.codesys-anywhere','resident-watch'));
  watch.ensureDirectories();
  const actions:string[]=[];
  let approved=false, connected=false, dirty=false, sharing=false;
  let sharedReads=0;
  const publishDevice=(session:string)=>{
    fs.writeFileSync(transport.heartbeatFile,JSON.stringify({...beat,timestamp:Date.now()/1000,
      plcOnline:connected,watchSession:session,onlineAccess:{target:'device',label:'fixture',approved,
        pending:false,state:connected?'run':'offline',programMatches:connected,owned:connected,readable:connected}}));
  };
  const timer=setInterval(()=>{
    for(const file of fs.readdirSync(watch.requestsDir).filter(f=>f.startsWith('req-'))) {
      const request=path.join(watch.requestsDir,file);
      const {id,action,params}=JSON.parse(fs.readFileSync(request,'utf8'));
      fs.unlinkSync(request);
      actions.push(action);
      const signals=[{name:'Main.Motor.Speed',kind:'REAL'}];
      const data=sharing && action==='watch_subscribe' && params.allowShared
        ? {history:'one',firstSlot:7}
        : sharing && action==='watch_history' && ++sharedReads>1
        ? {history:'one',start:4,end:7,signals,rows:[null,null,null,[1752,19]]}
        : action==='watch_catalog' ? {signals} : action==='watch_subscribe' ? {stream:'owned'} :
        action==='watch_history' ? {history:'one',start:0,end:0,signals,rows:[[25,12.5]]} : {};
      const ok=connected && params.session==='active' &&
        (action!=='watch_subscribe' || params.names.join(',')===signals[0].name);
      fs.writeFileSync(path.join(watch.responsesDir,'res-'+id+'.json'),JSON.stringify({id,ok,data}));
    }
    for(const file of fs.readdirSync(transport.requestsDir).filter(f=>f.startsWith('req-'))) {
      const request=path.join(transport.requestsDir,file);
      const {id,action,params}=JSON.parse(fs.readFileSync(request,'utf8'));
      fs.unlinkSync(request);
      if(action==='prepare_watch' && params.ticket==='start' && connected) {
        publishDevice('active');
        fs.writeFileSync(watch.heartbeatFile,JSON.stringify({watchTarget:'device',watchSession:'active',timestamp:Date.now()/1000}));
        fs.writeFileSync(path.join(transport.responsesDir,'res-'+id+'.json'),JSON.stringify({id,ok:true,data:{session:'active'}}));
        continue;
      }
      modes.push(action+'/'+params.mode);
      const ok=action==='online_access' && (params.mode==='status'||params.ticket===ticket) &&
        (params.mode!=='logout'||params.lease===lease);
      const login=params.mode==='login';
      if(ok && (login || params.mode==='logout')) connected=login;
      if(ok && params.mode==='revoke') approved=false;
      const data={target:'device',label:'fixture',approved,pending:params.mode==='request',
        state:connected?'run':'offline',programMatches:connected,owned:connected,readable:connected,
        ...(dirty?{state:'unknown',issue:'SAVE_PROJECT_FIRST'}:{}),
        ...(params.mode==='status'?{ticket}:login?{lease}:{})};
      fs.writeFileSync(path.join(transport.responsesDir,'res-'+id+'.json'),JSON.stringify({id,ok,data}));
    }
  },5);
  try {
    await expect(query('online-login',{address:'other'})).rejects.toThrow('Unknown argument');
    await expect(query('online-login',{download:'true'})).rejects.toThrow('Unknown argument');
    await expect(query('online-logout')).rejects.toThrow('Missing lease');
    await expect(query('online-login')).rejects.toThrow('LOCAL_APPROVAL_REQUIRED');
    expect((await query('online-request')).pending).toBe(true);
    expect(modes).not.toContain('online_access/login');
    approved=true;
    const result:any=await new CodesysMcpServer(ws).handleJsonRpcMessage({id:9,jsonrpc:'2.0',method:'tools/call',
      params:{name:'codesys_online_login',arguments:{}}});
    const data=JSON.parse(result.result.content[0].text);
    expect(data).toMatchObject({target:'device',readable:true,lease});
    expect(data.ticket).toBeUndefined();
    const server=new CodesysMcpServer(ws);
    const call=async(name:string,args:Record<string,string>)=>{
      const reply:any=await server.handleJsonRpcMessage({id:10,jsonrpc:'2.0',method:'tools/call',
        params:{name,arguments:args}});
      return JSON.parse(reply.result.content[0].text);
    };
    const catalog=await call('codesys_watch_signals',{query:'Speed'});
    expect(catalog.items[0].name).toBe('Main.Motor.Speed');
    const snapshot=await call('codesys_watch_snapshot',{signals:catalog.items[0].name});
    expect(snapshot.source).toContain('device');
    publishDevice('another');
    await expect(query('watch-signals')).rejects.toThrow('Project or target changed');
    publishDevice('active');
    expect(snapshot.signals).toEqual([{name:'Main.Motor.Speed',iecType:'REAL',value:12.5}]);
    expect(actions).toEqual(['watch_catalog','watch_catalog','watch_subscribe','watch_poll','watch_history','watch_release']);
    sharing=true;
    const fresh=await call('codesys_watch_snapshot',{signals:catalog.items[0].name});
    expect(fresh).toMatchObject({timeMs:1752,signals:[{value:19}]});
    expect(actions.slice(-4)).toEqual(['watch_catalog','watch_subscribe','watch_history','watch_history']);
    sharing=false;
    let stdout='';
    expect(await runCli(['online-logout','--workspace',ws,'--lease',data.lease,'--json'],
      {stdout:s=>stdout=s,stderr:()=>{}})).toBe(0);
    expect(JSON.parse(stdout).data.state).toBe('offline');
    publishDevice('active');
    await expect(query('watch-snapshot',{signals:'Main.Motor.Speed'})).rejects.toThrow('Project or target changed');
    expect(modes.filter(m=>!m.endsWith('/status'))).toEqual(['online_access/request','online_access/login','online_access/logout']);
    dirty=true;
    await expect(query('online-login')).rejects.toThrow('SAVE_PROJECT_FIRST');
    expect(modes.filter(m=>m.endsWith('/login'))).toHaveLength(1);
    expect(await query('online-revoke')).toMatchObject({state:'unknown',approved:false,readable:false});
    fs.writeFileSync(transport.heartbeatFile,JSON.stringify({...beat,openProjectPath:'wrong.project'}));
    await expect(query('online-login')).rejects.toThrow('PROJECT_MISMATCH');
  } finally { clearInterval(timer); }
});
it('prepares Watch only for an explicit request and reuses the resulting session', async () => {
  const transport = new FileQueueTransport(ws);
  transport.ensureDirectories();
  const publish = (queue: FileQueueTransport, fields: object) => {
    fs.writeFileSync(queue.heartbeatFile, JSON.stringify({timestamp: Date.now()/1000, ...fields}));
  };
  const daemon = { protocolVersion: 1, capabilities: ['sync_v1','write_guard'],
    writeCompatible: true, projectOpen: true, projectKind: 'project' };
  publish(transport, daemon);
  await expect(query('watch-signals')).rejects.toThrow('interactive Bridge');
  await expect(query('watch-sample', {signals: 'Main.x()', seconds: 1})).rejects.toThrow('qualified');
  await expect(query('watch-sample', {signals: 'Main.x', seconds: 1801})).rejects.toThrow('seconds');
  await expect(query('watch-result', {})).rejects.toThrow('Missing task');
  expect(fs.readdirSync(transport.requestsDir)).toEqual([]);
  publish(transport, {...daemon, capabilities: [...daemon.capabilities, 'simulation_watch_v1'], watchTicket: 'once'});
  const watch = new FileQueueTransport(path.join(ws,'.codesys-anywhere','resident-watch'));
  const calls: string[] = [];
  const serve = (queue: FileQueueTransport) => {
    for (const file of fs.readdirSync(queue.requestsDir).filter(f => f.startsWith('req-'))) {
      const request = path.join(queue.requestsDir, file);
      const {id,action,params} = JSON.parse(fs.readFileSync(request,'utf8'));
      fs.unlinkSync(request);
      calls.push(action);
      if (action === 'prepare_watch' && params.ticket === 'once') publish(watch, {watchSession:'approved'});
      const data = action === 'prepare_watch' ? {session:'approved'} :
        {signals:[{name:'Main.Output',kind:'BOOL'}]};
      fs.writeFileSync(path.join(queue.responsesDir,'res-'+id+'.json'), JSON.stringify({id,ok:true,data}));
    }
  };
  watch.ensureDirectories();
  const timer = setInterval(() => {serve(transport); serve(watch);}, 10);
  try {
    await expect(query('watch-history')).rejects.toThrow('No active Watch');
    expect((await query('watch-signals')).items).toEqual([{name:'Main.Output',kind:'BOOL'}]);
    expect((await query('watch-signals',{query:'other'})).total).toBe(0);
    expect(calls).toEqual(['prepare_watch','watch_catalog','watch_catalog']);
  } finally { clearInterval(timer); }
});

it('finds variables beyond page one and rejects an inconsistent catalog',async()=>{
  const watch=new FileQueueTransport(path.join(ws,'.codesys-anywhere','resident-watch'));
  watch.ensureDirectories();
  fs.writeFileSync(watch.heartbeatFile, JSON.stringify({timestamp:Date.now()/1000,watchSession:'paged',watchTarget:'simulation'}));
  let changed=false;
  const timer=setInterval(()=>{
    for(const file of fs.readdirSync(watch.requestsDir).filter(f=>f.startsWith('req-'))) {
      const request=path.join(watch.requestsDir,file);
      const {id,params:{offset,limit}}=JSON.parse(fs.readFileSync(request,'utf8'));
      fs.unlinkSync(request);
      const total=changed && offset ? 2051 : 2050;
      const signals=Array.from({length:Math.min(limit,total-offset)},(_,i)=>({name:'Main.a['+(offset+i)+']',kind:'INT'}));
      fs.writeFileSync(path.join(watch.responsesDir,'res-'+id+'.json'),JSON.stringify({id,ok:true,data:{offset,total,signals}}));
    }
  },5);
  try {
    expect((await query('watch-signals',{query:'a[2049]'})).items).toEqual([{name:'Main.a[2049]',kind:'INT'}]);
    changed=true;
    await expect(query('watch-signals')).rejects.toThrow('Inconsistent Watch catalog page');
  } finally {clearInterval(timer);}
});

it('diagnoses fixed array members and FB writes without inventing edges across gaps',async()=>{
  put('Main.st','PROGRAM Main\nVAR\n axes: ARRAY[1..2] OF Drive;\nEND_VAR');
  put('Drive.st','FUNCTION_BLOCK Drive\nVAR_OUTPUT\n running : BOOL;\nEND_VAR\nrunning := FALSE;');
  const dir=path.join(ws,'.codesys-anywhere','evidence');
  fs.mkdirSync(dir,{recursive:true});
  const file='drives.capture.json';
  fs.writeFileSync(path.join(dir,file),JSON.stringify({format:'watch-v1',durationMs:1000,
    signals:[1,2].map(n=>({name:'Main.axes['+n+'].running',kind:'BOOL'})),
    rows:[[1,5,true,false],[251,5,false,true],[751,5,true,false]]}));
  const {diagnosis}=await query('watch-diagnose',{file});
  expect(diagnosis.edgeIntervals).toHaveLength(1);
  expect(diagnosis.edgeIntervals[0].changes.map((x:any)=>x.kind)).toEqual(['falling','rising']);
  expect(diagnosis.observations[1].source.writers[0]).toMatchObject({file:'Drive.st',line:5,instance:'Main.axes[2]'});
  expect(diagnosis.observations[0]).toMatchObject({coverage:'gaps',behavior:'changed'});
  fs.writeFileSync(path.join(dir,file),JSON.stringify({format:'watch-v1',durationMs:1000,
    signals:[{name:'Main.axes[1].running',kind:'BOOL'}],rows:[[1,5,true],[751,5,false]]}));
  const isolated=await query('watch-diagnose',{file});
  expect(isolated.signals[0]).toMatchObject({valid:2,comparablePairs:0,changes:0});
  expect(isolated.diagnosis.observations[0]).toMatchObject({coverage:'gaps',behavior:'insufficient-samples'});
  expect(isolated.diagnosis.edgeIntervals).toEqual([]);
  await expect(query('watch-diagnose',{file,seconds:5})).rejects.toThrow('new sample');
  await expect(query('watch-diagnose',{query:'Main',task:'id'})).rejects.toThrow('exactly one');
});

it('reports only summaries for a selected Watch recording and rejects a Watch-only grant', async () => {
  const meta = path.join(ws, '.codesys-anywhere');
  const evidence = path.join(meta, 'evidence');
  const transport = path.join(meta, 'project-watch', '.codesys-anywhere', 'transport');
  fs.mkdirSync(evidence, { recursive: true });
  fs.mkdirSync(transport, { recursive: true });
  const file = 'pump.capture.json';
  fs.writeFileSync(path.join(evidence, file), JSON.stringify({
    durationMs: 10000, elapsedMs: 10000, intervalMs: 250, missedSlots: 0, endReason: 'complete',
    signals: [{ name: 'Pump.Trip', kind: 'BOOL' }],
    frames: Array.from({ length: 40 }, (_, slot) => ({
      slot, timeMs: slot * 250, readMs: 10, values: { 'Pump.Trip': slot >= 4 && slot < 8 },
    })),
  }));
  const data = await query('read-watch-capture', { file });
  expect(data.signals[0]).toMatchObject({ kind: 'BOOL', valid: 40, edges: { rising: 1, falling: 1 } });
  expect(data).not.toHaveProperty('frames');
  fs.writeFileSync(path.join(transport, 'agent-heartbeat.json'), JSON.stringify({
    timestamp: Date.now() / 1000, simulationArm: 'local', simulationConsumer: 'watch',
  }));
  await expect(query('capture-project', {})).rejects.toThrow('for Watch');
  await expect(query('capture-project', { variable: 'Other.X' })).rejects.toThrow('Unknown argument');
  expect(fs.existsSync(path.join(transport, 'requests'))).toBe(false);
});

it('disambiguates locals and ignores comments, strings and named arguments', async () => {
  expect((await query('references', { variable: 'Output' })).resolution).toBe('ambiguous');
  const result = await query('references', { variable: 'output', scope: 'Main' });
  expect(result.items.map((h: any) => h.line)).toEqual([9, 12, 14]);
  expect(result.multipleWriterCandidates).toBe(true);
  expect(result.items[1].conditions).toContain('ELSIF Buffer [ 2 ] . 3');
  expect(result.items[2].access).toBe('read');
});
it('tracks qualified globals and updates the index after edits', async () => {
  const result = await query('trace', { variable: 'Request', direction: 'downstream' });
  expect(result.items[0].name).toBe('Output');
  expect(result.declaration).toMatchObject({
    initial: 'TRUE',
    section: 'VAR_GLOBAL RETAIN',
    address: '%MX4.0',
  });
  put('Signals.st', 'VAR_GLOBAL\nChanged: BOOL;\nEND_VAR');
  expect((await query('trace', { variable: 'Request' })).resolution).toBe('not-found');
});
it('follows calls and stops cycles', async () => {
  put('Aux.st', 'PROGRAM Aux\nMain();');
  const result = await query('calls', { entry: 'Main', depth: 8 });
  expect(result.items.map((x: any) => x.target)).toContain('Aux.st');
  expect(result.items.filter((x: any) => x.target === 'Main.st')).toHaveLength(1);
});
it('paginates identical MCP and CLI results', async () => {
  const mcp = new CodesysMcpServer(ws);
  const reply: any = await mcp.handleJsonRpcMessage({
    id: 3,
    jsonrpc: '2.0',
    method: 'tools/call',
    params: {
      name: 'codesys_search_variables',
      arguments: { limit: 1 },
    },
  });
  const data = JSON.parse(reply.result.content[0].text);
  let stdout = '';
  expect(
    await runCli(['variables', '--workspace', ws, '--limit', '1', '--json'], {
      stdout: (s) => (stdout = s),
      stderr: () => {},
    }),
  ).toBe(0);
  expect(data.items).toEqual(JSON.parse(stdout).data.items);
  expect(data.nextOffset).toEqual(1);
  await expect(query('variables', { limit: 101 })).rejects.toThrow();
});
it('rejects untrusted paths and non-ST files', async () => {
  await expect(query('source', { file: '../a.st' })).rejects.toThrow();
  await expect(query('source', { file: 'config.json' })).rejects.toThrow();
  fs.writeFileSync(path.join(ws, 'outside.st'), 'private');
  await expect(new CodesysAgentToolService(ws).readObject({ target: '../outside.st' })).rejects.toThrow();
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(ws, 'outside.st'), path.join(ws, 'src/link.st'));
    await expect(query('source', { file: 'link.st' })).rejects.toThrow();
    await expect(query('variables')).rejects.toThrow();
  }
});
it('summarizes one offline CSV signal identically via CLI and MCP without bridging missing values', async () => {
  const dir = path.join(ws, '.codesys-anywhere/evidence');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'signal.csv'),
    'time,signal,value\n0,X,0\n0.1,X,TRUE\n0.2,X,\n0.21,XX,private\n0.3,X,0\n');
  const args = { file: 'signal.csv', variable: 'X', kind: 'bool', unit: 's', 'gap-ms': 150, limit: 1 };
  const reply: any = await new CodesysMcpServer(ws).handleJsonRpcMessage({
    id: 4, jsonrpc: '2.0', method: 'tools/call',
    params: { name: 'codesys_summarize_samples', arguments: args },
  });
  const data = JSON.parse(reply.result.content[0].text);
  let stdout = '';
  const flags = Object.entries(args).flatMap(([key, value]) => ['--' + key, String(value)]);
  expect(await runCli(['summarize-samples', '--workspace', ws, ...flags, '--json'], {
    stdout: (s) => (stdout = s), stderr: () => {},
  })).toBe(0);
  expect(JSON.parse(stdout).data.summary).toEqual(data.summary);
  expect(data.summary).toMatchObject({ valid: 3, gaps: 1, edges: { rising: 1, falling: 0 } });
  expect(data.items).toEqual([{ kind: 'rising', afterMs: 0, byMs: 100 }]);
  expect(data.nextOffset).toBe(1);
  expect(stdout).not.toContain('private');
  await expect(query('summarize-samples', { ...args, variable: 'XX' })).rejects.toThrow(/line 5/);
  await expect(query('summarize-samples', { ...args, file: '../signal.csv' })).rejects.toThrow();
});
it('preserves missed capture slots, cancellation and signal scope in offline summaries', async () => {
  const dir = path.join(ws, '.codesys-anywhere/evidence');
  fs.mkdirSync(dir, { recursive: true });
  const file = 'partial.capture.json';
  const capture = {
    durationMs: 1000, elapsedMs: 501, intervalMs: 250, endReason: 'cancelled', missedSlots: 1,
    frames: [
      { slot: 0, timeMs: 0, readMs: 10, values: { X: false, Other: 12345 } },
      { slot: 2, timeMs: 500, readMs: 1, values: { X: true, Other: 54321 } },
    ],
  };
  const args = { file, variable: 'X', kind: 'bool', unit: 'ms', 'gap-ms': 1000 };
  fs.writeFileSync(path.join(dir, file), JSON.stringify(capture));
  const result = await query('summarize-samples', args);
  expect(result.summary).toMatchObject({
    changes: 0, missing: 1, status: 'partial', capture: { endReason: 'cancelled', receivedFrames: 2 },
  });
  expect(result.items).toEqual([{ kind: 'gap', previousValidMs: 0, nextValidMs: 500, missing: 1 }]);
  expect(JSON.stringify(result)).not.toContain('Other');
  await expect(query('summarize-samples', { ...args, variable: 'missing' })).rejects.toThrow();
  capture.frames[1].slot = 9999999;
  fs.writeFileSync(path.join(dir, file), JSON.stringify(capture));
  await expect(query('summarize-samples', args)).rejects.toThrow();
});
it('adds only requested saved-ST writer locations without claiming the sampled code ran', async () => {
  const dir = path.join(ws, '.codesys-anywhere/evidence');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'output.csv'), 'time,signal,value\n0,Main.Output,0\n200,Main.Output,1\n');
  const args = { file: 'output.csv', variable: 'Main.Output', kind: 'bool', unit: 'ms', 'gap-ms': 250 };
  const plain = await query('summarize-samples', args);
  expect(plain.sourceReview).toBeUndefined();
  const linked = await query('summarize-samples', { ...args, scope: 'Main' });
  expect(linked.summary).toEqual(plain.summary);
  expect(linked.sourceReview).toMatchObject({
    executionVerified: false, status: 'static-candidates', total: 2,
    writers: [{ file: 'Main.st', line: 9 }, { file: 'Main.st', line: 12 }],
  });
  expect(JSON.stringify(linked)).not.toContain('Signals.Request');
  const other = await query('summarize-samples', { ...args, scope: 'Aux' });
  expect(other.sourceReview).toEqual({ status: 'not-found', writers: [] });
});
it('retains zero and missing samples separately', async () => {
  fs.mkdirSync(path.join(ws, '.codesys-anywhere/evidence'), { recursive: true });
  fs.writeFileSync(
    path.join(ws, '.codesys-anywhere/evidence/sample.csv'),
    'time,signal,value\n1,X,0\n2,X,1\n3,X,\n',
  );
  const { items } = await query('history', { file: 'sample.csv' });
  expect(items.map((r: any) => r.value)).toEqual(['0', '1', null]);
  expect(items.map((r: any) => r.changed)).toEqual([null, true, null]);
});
it('preserves conflicting references without claiming compile-time values', async () => {
  const items = ['3', '6'].map((version) => ({
    version,
    path: 'Manager',
    title: 'Sample',
    chain: [version],
    parameters: [{ name: 'Count', status: 'read', referenceValue: version, compiledValue: null }],
  }));
  vi.spyOn(ThreeWaySyncEngine.prototype, 'inspectProject').mockResolvedValue({
    source: 'fixture',
    capturedAt: 'test',
    projectPath: 'Demo',
    sections: { libraries: { items, status: 'ok', issues: [], manual: 'review', writable: false } },
  });
  const data = await query('parameters', { query: 'Count' });
  expect(data.versionReview[0].versions).toEqual(['3', '6']);
  expect(data.items).toHaveLength(2);
  expect(data.compiledValuesVerified).toBe(false);
  items[0].version = items[1].version = '1.0';
  items[0].chain = ['Sample'];
  items[1].chain = ['Parent', 'Sample'];
  const first = await query('parameters', { query: 'Count', limit: 1 });
  expect(first.nextOffset).toBe(1);
  expect(first.versionReview).toEqual([]);
  expect(first.valueReview[0].references).toEqual([
    {chain:['Sample'],version:'1.0',referenceValue:'3'},
    {chain:['Parent','Sample'],version:'1.0',referenceValue:'6'},
  ]);
  expect(first.compiledValuesVerified).toBe(false);
});

it('identifies a missing explicit bit write and mismatched DLC', async () => {
  const other = path.join(ws, 'other');
  fs.mkdirSync(path.join(other, 'src'), { recursive: true });
  put('Sender.st', 'PROGRAM Sender\nPacket[2].1 := Button;\nCAN_Send(ID:=16#245, Data:=Packet, DLC:=8);');
  fs.writeFileSync(
    path.join(other, 'src/Receiver.st'),
    'PROGRAM Receiver\nCAN_Read(ID:=581,Data:=Frame,DLC:=4);\nLight:=Frame[2].0;',
  );
  const pair = (await query('frames', { other })).items[0];
  expect(pair.sender.id).toEqual(581);
  expect(pair.review).toEqual(['length arguments differ', 'No explicit local bit write found for [2].0']);
  expect((await query('compare', { other })).items.some((r: any) => r.change === 'only-other')).toBe(true);
});
it('resolves conditional assignments and retains cycles only once', async () => {
  put(
    'State.st',
    `PROGRAM State
VAR
Mode : INT;
A,B,C : BOOL;
END_VAR
CASE Mode OF
  1: A:=B;
  2: B:=C;
  ELSE C:=A;
END_CASE`,
  );
  const rows = (await query('trace', { variable: 'A', depth: 8 })).items;
  expect(rows.map((r: any) => r.name)).toEqual(['A', 'B', 'C']);
  expect(rows[0].conditions).toEqual(['CASE Mode → 1']);
});
it('distinguishes invocation inputs and explicit outputs', async () => {
  put('Block.st', 'PROGRAM Block\nVAR\nT : TON;\nX: BOOL;\nY: BOOL;\nEND_VAR\nT(IN:=X, Q=>Y);');
  const rows = (await query('references', { variable: 'Y' })).items;
  expect(rows[0].access).toBe('write');
  expect((await query('trace', { variable: 'T.Q' })).items[0].inputs).toContain('X');
});
it('joins task and I/O snapshots without asserting observed execution', async () => {
  vi.spyOn(ThreeWaySyncEngine.prototype, 'inspectProject').mockResolvedValue({
    source: 'mock',
    capturedAt: 'fixture',
    projectPath: 'test',
    sections: {
      tasks: {
        status: 'ok',
        issues: [],
        manual: '',
        writable: false,
        items: [{ path: 'Task', programCandidates: [{ call: 'Main', paths: ['Main.st'] }] }],
      },
      io: {
        status: 'partial',
        issues: ['incomplete'],
        manual: '',
        writable: false,
        items: [{ variable: 'Signals.Request' }],
      },
    },
  });
  expect((await query('execution')).items[0].entry).toBe('Main.st');
  expect((await query('io')).items[0].candidates[0].address).toBe('%MX4.0');
});

it('extracts parameter list defaults without accepting commented directives', async () => {
  put('Settings.st', "{attribute 'parameterlist'}\nVAR_GLOBAL CONSTANT\nPorts: INT := 8;\nEND_VAR");
  put('Ignored.st', "// {attribute 'parameterlist'}\nVAR_GLOBAL CONSTANT\nPorts: INT := 1;\nEND_VAR");
  const result = await query('defaults');
  expect(result.total).toBe(1);
  expect(result.items[0]).toMatchObject({ name: 'Ports', initial: '8', compiledValue: null });
});
it('measures intervals between exported CAN records of the same ID', async () => {
  fs.mkdirSync(path.join(ws, '.codesys-anywhere/evidence'), { recursive: true });
  fs.writeFileSync(
    path.join(ws, '.codesys-anywhere/evidence/f.log'),
    '(1.0) can0 123#00\n(1.5) can0 123#11\n',
  );
  expect((await query('history', { file: 'f.log' })).items[1]).toMatchObject({ delta: 0.5, changed: true });
});

it('separates branch dependencies from data and follows interlocks', async () => {
  put(
    'Gates.st',
    'PROGRAM Gates\nVAR\nPermit, Source, Result, Safety: BOOL;\nEND_VAR\nPermit := Safety;\nIF Permit THEN Result := Source; END_IF',
  );
  const trace = await query('trace', { variable: 'Result' });
  expect(trace.items[0].guards).toEqual(['Permit']);
  expect(trace.items[0].inputs).toEqual(['Source']);
  expect(trace.items[1].name).toBe('Permit');
  expect((await query('trace', { variable: 'Safety', direction: 'downstream' })).items[1].name).toBe(
    'Result',
  );
});

it('tracks subscript reads on both sides and excludes formal argument labels', async () => {
  put('Slots.st', `PROGRAM Slots
VAR
  Slot: INT;
  Payload, Positions: ARRAY[0..7] OF INT;
END_VAR
Payload[Slot] := Payload[Positions[Slot]] + 1;
Process(Slot := Slot);
IF Payload[Slot] > 0 THEN
  Slot := 0;
END_IF`);
  const refs = await query('references', { variable: 'Slot' });
  expect(refs.items.map((h: any) => [h.line, h.access])).toEqual([
    [6, 'read'], [6, 'read'], [7, 'read'], [8, 'read'], [9, 'write'],
  ]);
  const trace = await query('trace', { variable: 'Payload' });
  expect(trace.items[0].inputs).toContain('Slot');
  expect(trace.items[0].inputs).toContain('Positions');
  expect(trace.items[0].name).toBe('Payload[Slot]');
});
