import {expect,it} from 'vitest';
import {createDefaultWorkspaceConfig,createInitialRuntimeState,ConflictRecord,AgentHeartbeat} from '@codesys-anywhere/core';
import {draftStatus,digest} from '../src/draft';
import {primaryAction,renderTelemetryHtml,TelemetryViewSnapshot} from '../src/ui/telemetryRenderer';
import {configureLanguage} from '../src/ui/language';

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

it('lights only live endpoints and respects reduced motion',()=>{
  const offline=renderTelemetryHtml({...base,heartbeat:null});
  expect(offline).toContain('class="light disconnected "');
  expect(offline).toContain('Offline editing');
  const connecting=renderTelemetryHtml({...base,heartbeat:null,connecting:true});
  expect(connecting).toContain('class="channel working offline"');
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
