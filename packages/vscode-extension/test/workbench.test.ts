import {allowed,parseDialog,DialogMonitor} from '../src/dialogMonitor';
import {expect,it,vi} from 'vitest';
import {communicationDetails,communicationPage} from '../src/ui/communication';
import {createDefaultWorkspaceConfig,createInitialRuntimeState,ConflictRecord,AgentHeartbeat} from '@codesys-anywhere/core';
import {draftStatus,digest} from '../src/draft';
import {primaryAction,renderTelemetryBody,renderTelemetryHtml,TelemetryViewSnapshot} from '../src/ui/telemetryRenderer';
import {configureLanguage} from '../src/ui/language';
import {ObjectTreeNode,projectViews} from '../src/ui/objectTreeModel';

it('separates shared folders from renamed devices and keeps ST navigation by GUID',()=>{
  const main:ObjectTreeNode={id:'obj:m',guid:'m',label:'Main',description:'PRG',tooltip:'Main',nodeType:'object',
    iconKey:'program',contextValue:'stObject',children:[]};
  const shared={...main,id:'obj:s',guid:'s',label:'Common'};
  const {devices,pous}=projectViews([main,shared],[
    {parent:-1,name:'Line 1',kind:'device'}, {parent:0,name:'App',kind:'application'},
    {parent:1,name:'Main',guid:'M'}, {parent:1,name:'Libraries',kind:'libraries'},
    {parent:1,name:'Fast',kind:'task',calls:['Main']}, {parent:-1,name:'Shared'}, {parent:5,name:'Common',guid:'s'},
  ]);
  const children=devices[0].children[0].children;
  expect(children[0].id).toBe(main.id);
  expect(children[1].inspect).toBe('inspectLibraries');
  expect(children[2].children[0].label).toBe('Main');
  expect(pous[0].children[0].id).toBe(shared.id);
  expect(projectViews([{...main,nodeType:'folder',guid:undefined,label:'Device',children:[main]},shared]).devices).toHaveLength(1);
});

const config=createDefaultWorkspaceConfig('/workspace',{projectFile:'project/Controller.project'});
const state={...createInitialRuntimeState(),baseCommitSha:'abc',syncState:'synced' as const};
const heartbeat={projectOpen:true,openProjectPath:config.projectFile,plcOnline:false,writeCompatible:true,projectDirty:false} as AgentHeartbeat;
const base:TelemetryViewSnapshot={config,state,heartbeat,isConfigured:true,nonce:'nonce',objectCount:0};

it.each<[Partial<TelemetryViewSnapshot>,string]>([
  [{},'verifyAndSave'],[{heartbeat:null},'connect'],[{mismatch:true},'connect'],
  [{dirty:1},''],[{connecting:true},''],[{building:true},''],[{busy:true},''],
  [{heartbeat:{...heartbeat,plcOnline:true}},''],
  [{heartbeat:{...heartbeat,plcOnline:null}},'capabilities'],
  [{heartbeat:{...heartbeat,writeCompatible:false}},'capabilities'],
  [{state:{...state,buildState:'failed',buildErrors:1}},'problems'],
  [{state:{...state,syncState:'error'}},'diagnose'],
])('selects a single primary action %#',(patch,expected)=>{
  const snap={...base,...patch};
  expect(primaryAction(snap)[0]).toBe(expected);
  expect(renderTelemetryHtml(snap).match(/class="primary"/g)).toHaveLength(1);
});

it('separates a verified device reader from all simulation download and logout controls',()=>{
  const access={target:'device' as const,label:'Demo',state:'run' as const,approved:true,pending:false,
    owned:false,readable:true,programMatches:true};
  const hb:AgentHeartbeat={...heartbeat,protocolVersion:1,projectKind:'project',plcOnline:true,writeCompatible:false,
    capabilities:['sync_v1','write_guard','online_session_v1','online_watch_v1'],onlineAccess:access,
    safetyFirewall:'approved_online_read_only'};
  const html=renderTelemetryHtml({...base,heartbeat:hb});
  expect(html).toContain('PLC · RUN');
  const missing=renderTelemetryHtml({...base,heartbeat:{...hb,onlineAccess:null,onlineIssue:'MONITOR_API_UNAVAILABLE'}});
  expect(missing).toContain('MONITOR_API_UNAVAILABLE');
  expect(missing).toContain('This IDE lacks the required monitoring interfaces.');
  const incompatible=renderTelemetryHtml({...base,heartbeat:{...hb,protocolVersion:999}});
  expect(incompatible).not.toMatch(/data-command="simulation(Login|Logout|Download)"/);
  expect(incompatible).toMatch(/data-command="liveWatch"[^>]*disabled/);
  expect(missing).not.toMatch(/data-command="simulation(Login|Logout|Download)"/);
  expect(missing).toMatch(/data-command="liveWatch"[^>]*disabled/);
  expect(html).not.toContain('data-command="onlineAccess"');
  expect(html).not.toContain('Read access');
  expect(missing).not.toContain('data-command="communicationInfo" data-arg="login"');
  const capabilities=[...hb.capabilities!,'editor_session_v1'];
  const ready=renderTelemetryHtml({...base,heartbeat:{...hb,capabilities,plcOnline:false,
    onlineAccess:{...access,approved:false,state:'offline',programMatches:false,readable:false}}});
  expect(ready).toContain('Not logged in');
  expect(ready).toContain('data-command="onlineAccess" data-arg="login"');
  expect(ready).not.toMatch(/Read access|Request read access/);
  const interactive=renderTelemetryHtml({...base,heartbeat:{...hb,capabilities,
    onlineAccess:{...access,approved:false,sessionRead:true,owned:true,editorOwned:true}}});
  expect(interactive).toContain('data-command="onlineAccess" data-arg="logout"');
  expect(interactive).not.toMatch(/data-command="liveWatch"[^>]*disabled/);
  expect(html).not.toMatch(/data-command="simulation(Login|Logout|Download)"/);
  expect(html).not.toMatch(/data-command="liveWatch"[^>]*disabled/);
  for(const patch of [{approved:false},{programMatches:false},{readable:false}]) {
    const blocked=renderTelemetryHtml({...base,heartbeat:{...hb,onlineAccess:{...access,...patch}}});
    expect(blocked).toMatch(/data-command="liveWatch"[^>]*disabled/);
  }
});

it('keeps project work independent from missing online routes and separates rebuild from write-back',()=>{
  const hb:AgentHeartbeat={...heartbeat,onlineIssue:'DEVICE_ROUTE_UNVERIFIED',projectKind:'project',
    protocolVersion:1,capabilities:['sync_v1','write_guard']};
  const ready=renderTelemetryHtml({...base,heartbeat:hb});
  expect(ready).toContain('<span>Log in</span>');
  expect(ready).not.toMatch(/data-command="simulation(Login|Download)"/);
  expect(ready.split('class="debugBar"')[0]).not.toContain('Check the gateway');
  expect(ready).toMatch(/data-command="syncNow"[^>]*><svg/);
  expect(ready).toMatch(/data-command="verifyAndSave"[^>]*><svg/);
  const limited={...hb,writeCompatible:false};
  const html=renderTelemetryHtml({...base,heartbeat:limited});
  expect(html).toMatch(/data-command="syncNow"[^>]*disabled/);
  expect(html).toMatch(/data-command="build"[^>]*><svg/);
  expect(html).toMatch(/data-command="diagnose"[^>]*>/);
  expect(html).not.toContain('data-command="verifyAndSave"');
  expect(html).toMatch(/data-command="liveWatch"[^>]*disabled/);
  expect(renderTelemetryHtml({...base,heartbeat:limited,dirty:1})).toMatch(/data-command="build"[^>]*disabled/);
});

it('keeps Watch and replay separate from the project selector and displays a verified session',()=>{
  const hb:AgentHeartbeat={...heartbeat,projectKind:'project',projectSaveStamp:'saved',capabilities:['sync_v1','write_guard','simulation_session_v1','simulation_watch_v1']};
  const live=renderTelemetryHtml({...base,heartbeat:{...hb,plcOnline:true,simulationState:'run'}});
  expect(live).toContain('class="centerFace orange"');
  expect(live).toContain('Writes paused');
  expect(live).not.toContain('Writes paused. Check PLC status');
  expect(live).toMatch(/data-command="simulationLogout"[^>]*><svg/);
  expect(live).not.toMatch(/data-command="liveWatch"[^>]*disabled/);
  expect(live.indexOf('data-command="liveWatch"')).toBeGreaterThan(live.indexOf('class="debugBar"'));
  const unknown=renderTelemetryHtml({...base,heartbeat:{...hb,plcOnline:true}});
  expect(unknown).not.toContain('data-command="simulationLogout"');
  expect(unknown).toMatch(/data-command="liveWatch"[^>]*disabled/);
  const offline=renderTelemetryHtml({...base,heartbeat:{...hb,simulationState:'ready'}});
  expect(offline).not.toMatch(/data-command="simulationLogin"[^>]*disabled/);
  expect(offline).toMatch(/data-command="simulationDownload"[^>]*><svg/);
  expect(offline).toContain('aria-controls="loginOptions"');
  expect(offline).toContain('Log in without download');
  const dirty=renderTelemetryHtml({...base,dirty:1,heartbeat:{...hb,plcOnline:false,simulationState:'ready'}});
  expect(dirty).toContain('>Logged out</span>');
  expect(dirty).toContain('Unsaved ST');
  expect(dirty).toContain('class="hint">Save local ST buffers first.');
  expect(dirty).toMatch(/data-command="simulationDownload"[^>]*disabled/);
  expect(dirty).toMatch(/data-command="liveWatch"[^>]*disabled/);
  expect(dirty).not.toContain('data-command="simulationLogout"');
  expect(unknown).not.toContain('>Logged out</span>');
  expect(live).not.toContain('data-command="simulationDownload"');
  for (const change of [{simulationState:null},{projectDirty:true},{plcOnline:null},{writeCompatible:false}]) {
    const blocked=renderTelemetryHtml({...base,heartbeat:{...hb,simulationState:'ready',...change}});
    expect(blocked).toMatch(/data-command="simulationDownload"[^>]*disabled/);
    expect(blocked).toMatch(/data-command="simulationLogin"[^>]*disabled/);
  }
  expect(renderTelemetryHtml({...base,heartbeat:hb})).toContain('Enable simulation, then restart');
  expect(offline).toContain('aria-controls="buildOptions"');
  expect(offline).toContain('data-command="verifyAndSave"');
  expect(offline).toContain('data-command="build"');
  expect(offline).toContain('data-command="diagnose"');
  const opening=renderTelemetryHtml({...base,activity:{label:'Loading project libraries…',since:2000}});
  expect(opening).toContain('data-start="2000"');
  expect(opening).toContain('data-command="showOutput"');
  expect(opening).toMatch(/data-command="syncNow"[^>]*disabled/);
});

it('distinguishes initial snapshots, markers, edits, explicit saves and deletions',()=>{
  const c={reason:'content_overlap',localContent:'local'} as ConflictRecord;
  const ready='Draft saved · awaiting application';
  expect(draftStatus(c,undefined,false)).not.toBe(ready);
  expect(draftStatus(c,'local',false)).not.toBe(ready);
  expect(draftStatus(c,'local',false,digest('local'))).toBe(ready);
  expect(draftStatus(c,'<<<<<<< A',false)).not.toBe(ready);
  expect(draftStatus(c,'',false)).not.toBe(ready);
  expect(draftStatus(c,'merged',true)).not.toBe(ready);
  expect(draftStatus(c,'merged',false)).toBe(ready);
  expect(draftStatus({...c,reason:'modify_delete'},'merged',false)).not.toBe(ready);
});

it('offers a direct import, alternate location and resume, escapes names and avoids stale save success',()=>{
  configureLanguage('zh-CN');
  try {
    const html=renderTelemetryHtml({...base,hasWorkspace:true,isConfigured:false});
    for(const id of ['copy','resume','new','template','separate']) expect(html).toContain('data-arg="'+id+'"');
    expect(html).toContain('导入 CODESYS 工程');
    const offline=renderTelemetryHtml({...base,heartbeat:null,config:{...config,projectFile:'<img onerror=1>.project'}});
    expect(offline).not.toContain('<img');
    expect(offline).toContain('保存状态未知');
    expect(offline).not.toContain('工程已保存');
  } finally {configureLanguage('en');}
});

it('keeps switch, build, login and debug controls next to read-only communication details',()=>{
  const html=renderTelemetryHtml(base);
  for(const cmd of ['openProject','communicationInfo','syncNow','verifyAndSave','simulationLogin','liveWatch','watchReplay'])
    expect(html).toContain('data-command="'+cmd+'"');
  expect(html).toContain('Controller.project');
  expect(html).toContain('class="wire"');
  const info={target:'simulation' as const,device:'<img onerror=1>',application:'App',ideVersion:'3.5.16.0',verifiedOnline:false as const};
  expect(communicationDetails(info)).not.toContain('Gateway port');
  const report=communicationDetails({...info,target:'device',gatewayGuid:'abc',address:'00AF',configuredName:null,tracking:null,
    gateway:{status:'configured',host:'localhost',port:1217,driver:'TCP/IP',name:'Gateway',cache:{truncated:false,
      devices:[{name:'Drive',address:'1.2',model:null,vendor:null}]}},
    lastScan:{name:'PLC',model:null,vendor:null,endpoint:'192.0.2.1:11740',version:null,targetId:null}});
  expect(report).not.toContain('<img');
  for(const key of ['Gateway port','1217','Last device scan','192.0.2.1:11740','Cached devices','1.2'])
    expect(report).toContain(key);
  const page=communicationPage('nonce');
  expect(page).toContain('do not confirm a live connection');
  expect(page).toContain("send('refresh')");
  expect(page).not.toContain("send('scan')");
  expect(page).toContain("addEventListener('dblclick'");
  expect(page).toContain('radio.disabled || busy');
  const script=page.match(/<script nonce="nonce">([\s\S]*?)<\/script>/)![1];
  expect(()=>new Function(script)).not.toThrow();
});

it('reopens the same unconsumed device scan after cancellation without scanning or applying again',async()=>{
  const post=vi.fn(), apply=vi.fn(async()=>({scanBound:true})), manage=vi.fn(), prompt=vi.fn();
  let connected=false, issue='DEVICE_ROUTE_UNVERIFIED', address='00F7';
  const routes=vi.fn(async()=>({target:'device',device:'Device',gatewayGuid:'gw',address,
    configuredName:'PLC',tracking:'Dummy',gateway:{status:'configured'},lastScan:{}}));
  const scan=vi.fn(async()=>({ticket:'scan',scanMs:4321,devices:[{name:'PLC',address:'00F7',selectable:true}]}));
  let receive!:(msg:unknown)=>Promise<void>, dispose:(()=>void)|undefined;
  const panel={visible:true,onDidDispose:(fn:()=>void)=>{dispose=fn;},
    webview:{postMessage:post,onDidReceiveMessage:(fn:typeof receive)=>{receive=fn;return {dispose:vi.fn()};}}};
  vi.useFakeTimers();
  vi.doMock('vscode',()=>({workspace:{isTrusted:true},ViewColumn:{Active:1},
    window:{createWebviewPanel:()=>panel,showInformationMessage:prompt}}));
  vi.doMock('@codesys-anywhere/core',async()=>({
    ...await vi.importActual<typeof import('@codesys-anywhere/core')>('@codesys-anywhere/core'),
    deviceGateways:async()=>({device:'device',current:'gw',gateways:[{guid:'gw',name:'Gateway'}]}),
    communicationInfo:routes,scanDevices:scan,setDevicePath:apply,
  }));
  try{
    const {openDevicePanel}=await import('../src/devicePanel');
    const {initialStrength}=await import('../src/deviceCredentials');
    expect(initialStrength('admin','lower_only0')).toBe('weak');
    expect(initialStrength('admin','Aa77+123')).toBe('fair');
    expect(initialStrength('admin','Aa77+1234567')).toBe('strong');
    expect(initialStrength('Aa77+1234567','Aa77+1234567')).toBe('weak');
    const engine={transport:{getHeartbeat:()=>connected?{...heartbeat,pid:7,capabilities:['device_editor_v1','editor_session_v1'],
        onlineAccess:issue?{issue,readable:false}:{target:'device',state:'offline',approved:false,owned:false,readable:false}}:null},
      sameProject:()=>true,getConfig:()=>config};
    openDevicePanel('/workspace',engine as never,{manage} as never,()=>true,'nonce',undefined,()=>{});
    await receive({action:'refresh'});
    expect(post.mock.lastCall?.[0].status).toContain('BRIDGE_OFFLINE');
    connected=true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(routes).toHaveBeenCalledTimes(1);
    const events=post.mock.calls.length;
    connected=false;
    await vi.advanceTimersByTimeAsync(1000);
    connected=true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(post.mock.calls).toHaveLength(events);
    expect(routes).toHaveBeenCalledTimes(1);
    expect(post.mock.lastCall?.[0].html).toContain('00F7');
    expect(post.mock.lastCall?.[0].html).not.toContain('No active path');
    expect(post.mock.lastCall?.[0].html.match(/class="live"/g)).toHaveLength(1);
    expect(scan).not.toHaveBeenCalled();
    await receive({action:'scan',gateway:'gw'});
    expect(post.mock.lastCall?.[0].html.match(/class="live"/g)).toHaveLength(2);
    expect(post.mock.lastCall?.[0].html).toContain('4321 ms');
    // Closing the native HTML picker sends no message. Reopen without rescanning.
    await receive({action:'reselect',gateway:'gw'});
    expect(post.mock.lastCall?.[0].openScan).toBe(true);
    vi.advanceTimersByTime(121000);
    await receive({action:'apply',gateway:'gw',index:0});
    expect(post.mock.lastCall?.[0].status).toContain('SELECTION_EXPIRED');
    expect(scan).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
    await receive({action:'scan',gateway:'gw'});
    issue='';
    await receive({action:'apply',gateway:'gw',index:0});
    expect(apply).toHaveBeenCalledTimes(1);
    expect(prompt).not.toHaveBeenCalled();
    expect(manage).not.toHaveBeenCalled();
    const html=post.mock.lastCall?.[0].html;
    expect(html.match(/class="live"/g)).toHaveLength(3);
    expect(html).toContain('Selected by scan');
    expect(html).not.toContain('Application online');
    expect(html).toContain('data-action="login"');
    expect(html).not.toMatch(/data-action="login"[^>]*disabled|Read access|Request read access/);
    await receive({action:'login',gateway:'gw'});
    expect(manage).toHaveBeenCalledWith('/workspace',expect.any(Function),'login',expect.any(Function),expect.any(Function));
    expect(html).toContain('data-action="native"');
    expect(post.mock.lastCall?.[0].html).not.toMatch(/data-action="login"[^>]*disabled/);
    expect(post.mock.lastCall?.[0].html).toMatch(/data-action="watch"[^>]*disabled/);
    expect(scan).toHaveBeenCalledTimes(2);
    issue='SELECTION_EXPIRED';
    await vi.advanceTimersByTimeAsync(121000);
    expect(post.mock.lastCall?.[0]).toMatchObject({patch:true,verified:false,pc:true,replied:''});
    expect(post.mock.lastCall?.[0].html).toBeUndefined();
    expect(post.mock.lastCall?.[0].application).toMatch(/data-action="login"[^>]*disabled/);
    await receive({action:'scan',gateway:'gw'});
    address='00FF';
    await receive({action:'apply',gateway:'gw',index:0});
    expect(post.mock.lastCall?.[0].status).toContain('ROUTE_READBACK_FAILED');
    expect(post.mock.lastCall?.[0].html).toMatch(/data-action="login"[^>]*disabled/);
    expect(manage).toHaveBeenCalledTimes(1);
  }finally{
    dispose?.();
    vi.useRealTimers();
    vi.doUnmock('vscode');
    vi.doUnmock('@codesys-anywhere/core');
  }
});

it('keeps the telemetry document stable across state and heartbeat changes',()=>{
  const initial=renderTelemetryBody(base);
  const offline=renderTelemetryBody({...base,heartbeat:null});
  expect(initial).not.toEqual(offline);
  expect(renderTelemetryBody({...base,heartbeat:{...heartbeat,timestamp:123}})).toEqual(initial);
  const page=renderTelemetryHtml(base);
  expect(page.replace(initial,'')).toEqual(renderTelemetryHtml({...base,heartbeat:null}).replace(offline,''));
  const script=page.match(/<script nonce="nonce">([\s\S]*?)<\/script>/)![1];
  expect(()=>new Function(script)).not.toThrow();
  expect(script).toContain('telemetryReady');
  expect(script).toContain('main.innerHTML=data.main');
  expect(script).not.toContain('document.body.innerHTML');
});

it('lights only live endpoints and respects reduced motion',()=>{
  const offline=renderTelemetryHtml({...base,heartbeat:null});
  expect(offline).toContain('class="light disconnected "');
  expect(offline).toContain('Offline editing');
  const connecting=renderTelemetryHtml({...base,heartbeat:null,connecting:true});
  expect(connecting).toContain('class="channel working pending"');
  expect(connecting).toContain('prefers-reduced-motion:no-preference');
  expect(renderTelemetryHtml(base).match(/light emerald lit/g)).toHaveLength(2);
});

import {destination,destinations,invalidName} from '../src/ui/objectDestination';
it('suggests the mapped application and keeps actions beside their parent',()=>{
  expect(destinations([{relPath:'Device/Application/Logic/Main.st'}] as any)).toEqual(['Device/Application','Device','Device/Application/Logic']);
  expect(destination('Device/Application','Step','Main')).toBe('Device/Application/Main.Step.st');
  expect(destination('','Task1')).toBe('Task1.st');
  for(const value of ['../a','bad name','con','a__b','1st']) expect(invalidName(value)).toBeTruthy();
  expect(invalidName('FB_Controller')).toBeUndefined();
});

it('names both project actions and attaches the signal only to a live matching project',()=>{
  configureLanguage('zh');
  try {
    const html=renderTelemetryHtml(base);
    expect(html).toContain('切换工程');
    expect(html).toContain('立即同步');
    expect(html).toContain('class="signal"');
    expect(html).toContain('class="editorMark"');
    expect(html).toContain('class="ideMark"');
    expect(html).not.toMatch(/data-command="syncNow"[^>]*disabled/);
    for (const snap of [{heartbeat:null},{mismatch:true},{heartbeat:{...heartbeat,projectOpen:false}},
      {heartbeat:{...heartbeat,plcOnline:true}},{heartbeat:{...heartbeat,plcOnline:null}}]) {
      const inactive=renderTelemetryHtml({...base,...snap});
      expect(inactive).not.toContain('class="signal"');
      expect(inactive).toMatch(/data-command="syncNow"[^>]*disabled/);
    }
  } finally { configureLanguage('en'); }
});

it('uses one status face and lights the seven perimeter faces only while synchronizing',()=>{
  const live=renderTelemetryHtml(base);
  expect(live.match(/class="facet"/g)).toHaveLength(7);
  expect(live).toContain('class="centerFace emerald"');
  expect(live).toContain('class="statusGlyph"');
  expect(live).toContain('data-syncing="false"');
  const syncing={...base,state:{...base.state,syncState:'syncing' as const}};
  expect(renderTelemetryHtml(syncing)).toContain('data-syncing="true"');
  expect(renderTelemetryHtml({...syncing,building:true})).toContain('data-syncing="false"');
  const offline=renderTelemetryHtml({...syncing,heartbeat:null});
  expect(offline).toContain('class="centerFace disconnected"');
  expect(offline).toContain('data-syncing="false"');
  expect(renderTelemetryHtml({...base,heartbeat:{...heartbeat,plcOnline:true}})).toContain('class="centerFace orange"');
});

it.each<[Partial<TelemetryViewSnapshot>,string]>([
  [{state:{...state,queuedRelPaths:['Main.st']}},'amber'],
  [{dirty:1},'amber'],
  [{state:{...state,syncState:'syncing'}},'cyan'],
  [{state:{...state,syncState:'git_paused',gitPause:{reason:'conflict'}}},'rose'],
  [{state:{...state,syncState:'git_paused',gitPause:{reason:'baseline'}}},'rose'],
  [{state:{...state,syncState:'git_paused',gitPause:{reason:'busy'}}},'amber'],
  [{state:{...state,syncState:'conflict'}},'rose'],
  [{state:{...state,syncState:'error'}},'rose'],
  [{heartbeat:{...heartbeat,plcOnline:null}},'orange'],
  [{mismatch:true},'rose'],
  [{heartbeat:{...heartbeat,projectOpen:false}},'standby'],
  [{},'emerald'],
])('keeps both lights, line, logo and status in sync for %j', (change,tone)=>{
  const html=renderTelemetryHtml({...base,...change});
  expect(html.split('class="light '+tone+' lit"')).toHaveLength(3);
  expect(html).toContain('class="track '+tone+'"');
  expect(html).toContain('class="centerFace '+tone+'"');
  expect(html).toContain('role="status"><span class="'+tone+'"');
});

it('keeps queued work visible when the remote light disconnects',()=>{
  const html=renderTelemetryHtml({...base,heartbeat:null,state:{...state,queuedRelPaths:['Main.st']}});
  expect(html).toContain('class="light amber lit"');
  expect(html).toContain('class="light disconnected "');
  expect(html).toContain('class="centerFace disconnected"');
  expect(html).not.toContain('class="signal"');
});

it('offers one confirmed apply only for a saved draft and a writable matching target',()=>{
  const snap={...base,draftHint:'Draft saved · awaiting application',state:{...state,conflicts:{a:{} as ConflictRecord}}};
  expect(primaryAction(snap)[0]).toBe('applyMerge');
  for (const patch of [{dirty:1},{mismatch:true},{heartbeat:null},{heartbeat:{...heartbeat,plcOnline:null}},
    {draftHint:'Unsaved draft · save result.st'},{state:{...state,conflicts:{a:{} as ConflictRecord,b:{} as ConflictRecord}}}])
    expect(primaryAction({...snap,...patch})[0]).toBe('review');
  expect(primaryAction({...snap,heartbeat:null,checking:true})[0]).toBe('');
});

import {gitHelp} from '../src/gitHelp';
it('offers a reviewed Git exception only for the exact reported repository',()=>{
  const issue="fatal: detected dubious ownership in repository at '//host/share/work'\n";
  const cmd="git config --global --add safe.directory '%(prefix)///host/share/work'";
  expect(gitHelp(issue+cmd,true)?.command).toBe(cmd);
  expect(gitHelp(issue+cmd.replace('work','other'),true)?.command).toBeUndefined();
  expect(gitHelp((issue+cmd).replaceAll('work','*'),true)?.command).toBeUndefined();
  expect(gitHelp(new Error('spawnSync git ENOENT'),false)?.download).toBe(true);
});

it('distinguishes Git waiting, structural review and interrupted writes without advertising a build',()=>{
  for(const [reason,action] of [['busy',''],['baseline','syncNow'],['conflict','workbench.view.scm'],['review','syncNow'],['interrupted','syncNow']] as const){
    const snap:TelemetryViewSnapshot={...base,state:{...state,syncState:'git_paused',gitPause:{reason}}};
    expect(primaryAction(snap)[0]).toBe(action);
    expect(renderTelemetryHtml(snap)).not.toContain('Build and save');
    expect(primaryAction({...snap,heartbeat:{...heartbeat,plcOnline:true}})[0]).toBe('capabilities');
  }
});

it('blocks writes and falls back to Check environment when Bridge protocol is incompatible', () => {
  const incompatSnap: TelemetryViewSnapshot = {
    ...base,
    heartbeat: { ...heartbeat, protocolVersion: 2 },
  };
  expect(primaryAction(incompatSnap)[0]).toBe('capabilities');
  const html = renderTelemetryHtml(incompatSnap);
  expect(html).toContain('READ ONLY');
  expect(html).toMatch(/data-command="syncNow"[^>]*disabled/);
});

import {createBridgeRefreshTrackerState, evaluateBridgeRefresh, nextProjectWait, confirmsSession, confirmsReadOnlyProject} from '../src/bridgeRefresh';

it('confirms a read-only reconnect only for the same IDE and workspace project',()=>{
  const current={...heartbeat,pid:4,plcOnline:true};
  const matches=(file:string)=>file===config.projectFile;
  expect(confirmsReadOnlyProject(current,current,matches)).toBe(true);
  const older={...current,plcOnline:false,writeCompatible:false};
  expect(confirmsReadOnlyProject(older,older,matches)).toBe(true);
  for(const change of [{pid:7},{openProjectPath:'other.project'},{projectOpen:false},
    {plcOnline:false},{protocolVersion:999}])
    expect(confirmsReadOnlyProject(current,{...current,...change},matches)).toBe(false);
  expect(confirmsReadOnlyProject(current,current,()=>false)).toBe(false);
  expect(confirmsReadOnlyProject(current,undefined,matches)).toBe(false);
});

it('waits through an empty IDE and library heartbeat gaps, but expires on a real disconnect',()=>{
  const started={since:1000};
  const early={...heartbeat,pid:5,projectOpen:false,timestamp:2};
  const loading={...early,projectOpen:true,projectActivity:'libraries' as const};
  expect(nextProjectWait(started,early,2000)).toEqual(started);
  expect(nextProjectWait(started,loading,3000)).toEqual(started);
  expect(nextProjectWait(started,null,20000)).toEqual(started);
  const ready={...early,projectOpen:true,timestamp:21};
  const candidate=nextProjectWait(started,ready,21000);
  expect(nextProjectWait(candidate,ready,21200)).toEqual(candidate);
  expect(nextProjectWait(candidate,{...ready,timestamp:21.3},21300)).toBeUndefined();
  expect(nextProjectWait(started,null,181000)).toBeUndefined();
  expect(nextProjectWait(undefined,null,181000)).toBeUndefined();
});

it('holds only the disabled session button while waiting for a new, matching heartbeat',()=>{
  const idle={...heartbeat,pid:8,timestamp:1,simulationState:'ready' as const,projectSaveStamp:'abc'};
  const run={...idle,timestamp:2,plcOnline:true,simulationState:'run' as const};
  expect(confirmsSession(idle,null,false)).toBe(false);
  expect(confirmsSession(idle,{...run,pid:9},false)).toBe(false);
  expect(confirmsSession(idle,{...run,openProjectPath:'other.project'},false)).toBe(false);
  expect(confirmsSession(idle,run,false)).toBe(true);
  expect(confirmsSession(run,idle,true)).toBe(false);
  expect(confirmsSession(run,{...idle,timestamp:3},true)).toBe(true);
  const loginViews=new Set<string>();
  const logoutViews=new Set<string>();
  for(const hb of [idle,null,run]) {
    const active={label:'Checking connection…',since:100,pendingLink:true};
    const enter=renderTelemetryHtml({...base,heartbeat:hb,activity:{...active,button:'login'}});
    const leave=renderTelemetryHtml({...base,heartbeat:hb,activity:{...active,button:'logout'}});
    expect(enter).toMatch(/data-command="simulationDownload"[^>]*disabled/);
    expect(enter).not.toContain('data-command="simulationLogout"');
    expect(leave).toMatch(/data-command="simulationLogout"[^>]*disabled/);
    expect(leave).not.toContain('data-command="simulationDownload"');
    expect(leave).toContain('class="track cyan"');
    expect(leave).not.toContain('class="centerFace disconnected"');
    expect(leave).toMatch(/data-command="liveWatch"[^>]*disabled/);
    loginViews.add(enter);
    logoutViews.add(leave);
  }
  expect(loginViews.size).toBe(1);
  expect(logoutViews.size).toBe(1);
});
it('refreshes Bridge reload notice when another client upgrades disk Bridge, throttles stats, handles transient EIO, and deduplicates popups (P2-7)', () => {
  const tracker = createBridgeRefreshTrackerState();
  let statCalls = 0;
  let diskStat = { mtimeMs: 1000, size: 120 };
  let inspectState: 'update_available' | 'restart_required' | 'up_to_date' = 'update_available';
  let deployedVersion = '0.6.0';
  let runningVersion = '0.6.0';
  const hb = { ...heartbeat, pid: 777, agentVersion: runningVersion } as AgentHeartbeat;

  const mockInspect = () =>
    ({
      state: inspectState,
      deployedVersion,
      runningVersion,
    }) as any;

  // 1. Initial check at t=1000 -> inspects once and notifies update_available
  const r1 = evaluateBridgeRefresh(tracker, {
    workspaceRoot: '/ws',
    heartbeat: hb,
    clientVersion: '0.8.0',
    now: 1000,
    statFile: () => {
      statCalls += 1;
      return diskStat;
    },
    inspect: mockInspect,
  });
  expect(r1.shouldNotify).toBe(true);
  expect(r1.status?.state).toBe('update_available');
  expect(statCalls).toBe(1);

  // 2. Poll within 10s throttle window (t=4000) -> does NOT stat disk or re-notify
  const r2 = evaluateBridgeRefresh(tracker, {
    workspaceRoot: '/ws',
    heartbeat: hb,
    clientVersion: '0.8.0',
    now: 4000,
    statFile: () => {
      statCalls += 1;
      return diskStat;
    },
    inspect: mockInspect,
  });
  expect(r2.inspected).toBe(false);
  expect(r2.shouldNotify).toBe(false);
  expect(statCalls).toBe(1);

  // 3. Transient shared-folder EIO at t=12000 -> handled cleanly without crashing or poisoning state
  const r3 = evaluateBridgeRefresh(tracker, {
    workspaceRoot: '/ws',
    heartbeat: hb,
    clientVersion: '0.8.0',
    now: 12000,
    statFile: () => {
      statCalls += 1;
      throw Object.assign(new Error('EIO: share temporarily disconnected'), { code: 'EIO' });
    },
    inspect: mockInspect,
  });
  expect(r3.transientError).toContain('EIO');
  expect(r3.shouldNotify).toBe(false);

  // 4. Another client (CLI/MCP) upgrades disk Bridge to 0.8.0 while heartbeat stays at 0.6.0 -> detected at t=13000!
  diskStat = { mtimeMs: 12500, size: 145 };
  deployedVersion = '0.8.0';
  inspectState = 'restart_required';
  const r4 = evaluateBridgeRefresh(tracker, {
    workspaceRoot: '/ws',
    heartbeat: hb,
    clientVersion: '0.8.0',
    now: 13000,
    statFile: () => {
      statCalls += 1;
      return diskStat;
    },
    inspect: mockInspect,
  });
  expect(r4.inspected).toBe(true);
  expect(r4.shouldNotify).toBe(true);
  expect(r4.status?.state).toBe('restart_required');

  // 5. Next throttle tick with unchanged state (t=25000) -> deduplicated, zero repeat popup
  const r5 = evaluateBridgeRefresh(tracker, {
    workspaceRoot: '/ws',
    heartbeat: hb,
    clientVersion: '0.8.0',
    now: 25000,
    statFile: () => {
      statCalls += 1;
      return diskStat;
    },
    inspect: mockInspect,
  });
  expect(r5.shouldNotify).toBe(false);
});

it('retries a Bridge metadata read after EIO even with an unchanged file timestamp', () => {
  const tracker = createBridgeRefreshTrackerState();
  const opts = {
    workspaceRoot: '/ws', heartbeat, clientVersion: '0.8.0',
    statFile: () => ({mtimeMs: 1000, size: 120}),
  };
  const failed = evaluateBridgeRefresh(tracker, {
    ...opts, inspect: () => { throw new Error('EIO reading metadata'); },
  });
  expect(failed.transientError).toContain('EIO');
  const retry = evaluateBridgeRefresh(tracker, {
    ...opts, inspect: () => ({state: 'restart_required'} as any),
  });
  expect(retry.shouldNotify).toBe(true);
});

it('gives blocking dialogs priority over a running operation without hiding offline replay',()=>{
  configureLanguage('zh-cn');
  try {
    const loading={...base,heartbeat:null,activity:{label:'Syncing…',since:1,pendingLink:true}};
    for(const dialog of ['blocked','about','version'] as const){
      const html=renderTelemetryBody({...loading,dialog});
      expect(html).toContain('data-command="dialogDetails"');
      expect(html).toContain('查看弹窗');
      expect(html).not.toContain('class="progress"');
      expect(html).not.toContain('data-start=');
      expect(html).toContain('data-command="watchReplay"');
    }
    expect(renderTelemetryBody(loading)).toContain('class="progress"');
  } finally {configureLanguage('en');}
});

it('rejects unrecognized window data and stale or inappropriate actions',()=>{
  expect(parseDialog('none')).toBeUndefined();
  expect(()=>parseDialog('about:1:2:3:4\nback')).toThrow();
  const a=parseDialog('about:10:11:11:12')!;
  const b=parseDialog('version:10:11:13:14')!;
  expect(allowed(a,a,'open')).toBe(true);
  expect(allowed(a,a,'dismiss')).toBe(true);
  expect(allowed(b,b,'back')).toBe(true);
  expect(allowed(b,b,'dismiss')).toBe(false);
  expect(allowed({...a},a,'open')).toBe(false);
  const unknown=parseDialog('blocked')!;
  expect(allowed(unknown,unknown,'dismiss')).toBe(false);
});

it('keeps dialog diagnostics bounded and omits paths and raw error text',()=>{
  const monitor=new DialogMonitor('',()=>{},'0.9.0');
  monitor.update('/private/project',undefined,10,'idle',false,'3.5.18.60');
  expect(monitor.report).toContain('3.5.18.60');
  expect(monitor.report).not.toContain('/private/project');
  monitor.update('/private/project',undefined,10,'login',true,'untrusted message','AGENT_TIMEOUT private data');
  expect(monitor.report).not.toMatch(/private|untrusted/);
  monitor.dispose();
  expect(monitor.report).not.toContain('3.5.18.60');
});
