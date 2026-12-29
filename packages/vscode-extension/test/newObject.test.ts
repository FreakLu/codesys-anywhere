import {beforeEach,expect,it,vi} from 'vitest';
import * as vscode from 'vscode';
import {newObject} from '../src/newObject';
import {sidebar,sidebarCss,sidebarScript} from '../src/sidebar';
import {renderTelemetryHtml} from '../src/ui/telemetryRenderer';
import {createDefaultWorkspaceConfig,createInitialRuntimeState} from '@codesys-anywhere/core';

vi.mock('vscode',()=>({
  ProgressLocation:{Notification:1},
  window:{
    showQuickPick:vi.fn(),showInputBox:vi.fn(),showWarningMessage:vi.fn(),
    showInformationMessage:vi.fn(),withProgress:vi.fn((_,fn)=>fn())
  }
}));

const folder={nodeType:'folder',id:'folder:Device/Application',label:'Application',
  children:[],contextValue:'stFolder',iconKey:'folder'} as any;
const engine={
  workspaceRoot:'/workspace',
  getConfig:()=>({projectFile:'project/Controller.project'}),
  getSourceRoot:()=>'/workspace/src',
  getState:()=>({baseCommitSha:'abc',conflicts:{}}),
  getObjectMap:()=>({objectsByGuid:{a:{name:'Main',kind:'PROGRAM',relPath:'Device/Application/Main.st'}}}),
  capabilities:()=>({stWriteEligible:true}),
  createStObject:vi.fn()
} as any;
const ui=vscode.window as any;
beforeEach(()=>{
  vi.clearAllMocks();
  ui.showQuickPick.mockImplementation(async (items:any[])=>items[0]);
  ui.showInputBox.mockResolvedValue('Task1');
  ui.showInformationMessage.mockResolvedValue('Create and sync');
});

it('shows both destinations before creating, and cancel leaves files untouched',async()=>{
  ui.showInformationMessage.mockResolvedValueOnce(undefined);
  await newObject(engine,undefined,()=>true);
  const detail=ui.showInformationMessage.mock.calls[0][1].detail;
  expect(detail).toContain('Device/Application / Task1');
  expect(detail.replaceAll('\\','/')).toContain('src/Device/Application/Task1.st');
  expect(engine.createStObject).not.toHaveBeenCalled();
});

it('uses a context folder without a second folder prompt',async()=>{
  await newObject(engine,folder,()=>true);
  expect(ui.showQuickPick).toHaveBeenCalledTimes(1);
  expect(engine.createStObject).toHaveBeenCalledWith(expect.objectContaining({name:'Task1',containerPath:'Device/Application'}));
});

it('blocks a changed workspace, an unknown PLC state and duplicate names',async()=>{
  await newObject(engine,folder,()=>false);
  await newObject({...engine,capabilities:()=>({stWriteEligible:false})},folder,()=>true);
  ui.showInputBox.mockResolvedValueOnce('main');
  await newObject(engine,folder,()=>true);
  expect(engine.createStObject).not.toHaveBeenCalled();
  expect(ui.showWarningMessage).toHaveBeenCalledTimes(3);
});

it('opens objects and history with a keyboard accessible divider',()=>{
  const html=renderTelemetryHtml({nonce:'test',config:createDefaultWorkspaceConfig('/workspace'),
    isConfigured:true,state:createInitialRuntimeState(),heartbeat:null,objectCount:0,
    sidebar:{session:'test',html:sidebar([],()=>''),css:sidebarCss,script:sidebarScript}});
  expect(html).toContain('aria-controls="objects" aria-expanded="true"');
  expect(html).toContain('aria-controls="history" aria-expanded="true"');
  expect(html).toContain('role="separator" tabindex="0"');
  for(const id of ['checks','tools']) expect(html).toContain('aria-controls="'+id+'" aria-expanded="false"');
  expect(html).not.toContain('radial-gradient');
  expect(html).toContain('data-command="createObject"');
  expect(()=>new Function(sidebarScript)).not.toThrow();
});

import {renderHistory} from '../src/historyView';

it('labels history rails and totals only recorded changes',()=>{
  const html=renderHistory([{sha:'abc',time:'2026-01-01T12:00:00Z',kind:'Mixed sync',
    files:['a.st','b.st'].map((file,i)=>({file,before:'a',after:'b',added:i+1,removed:1}))}]);
  expect(html).toContain('class="editorMark"');
  expect(html).toContain('class="ideMark"');
  expect(html).toContain('<b>+3</b><i>−2</i>');
  expect(html).toContain('data-file="1"');
  expect(renderHistory([])).not.toContain('class="heads"');
});
