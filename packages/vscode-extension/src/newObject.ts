import * as vscode from 'vscode';
import fs from 'node:fs';
import path from 'node:path';
import {localChild, ThreeWaySyncEngine} from '@codesys-anywhere/core';
import {tr} from './ui/language';
import {ObjectTreeNode} from './ui/objectTreeModel';
import {destination,destinations,directory,invalidName} from './ui/objectDestination';

const examples = {
  PROGRAM:'PRG_Task', FUNCTION_BLOCK:'FB_Controller', FUNCTION:'Calculate',
  DUT:'ST_Config', GVL:'GVL_Config', ACTION:'ACT_Step'
};
const names = ['Program','Function block','Function','Data type','Global variable list','Action'];

export async function newObject(engine:ThreeWaySyncEngine,node:ObjectTreeNode|undefined,unchanged:()=>boolean) {
  const title = tr('New CODESYS project object');
  const base = engine.getState().baseCommitSha;
  const config = engine.getConfig();
  const entries = Object.values(engine.getObjectMap().objectsByGuid);
  const root = engine.getSourceRoot();
  const display = (rel:string)=>path.relative(engine.workspaceRoot,path.join(root,rel));
  const folder = node?.nodeType==='folder' ? node.id.slice('folder:'.length) : undefined;
  const dirs = destinations(entries);
  const picked = await vscode.window.showQuickPick(
    (Object.keys(examples) as (keyof typeof examples)[]).map((kind,i)=>({objectKind:kind,label:tr(names[i]),description:kind})),
    {title,placeHolder:folder || tr('Choose an object type')});
  if (!picked) return;
  const kind = picked.objectKind;
  let dir = folder;
  let parentName:string|undefined;
  if (kind==='ACTION') {
    const parents = entries.filter(o=>['PROGRAM','FUNCTION_BLOCK'].includes(o.kind) &&
      (dir===undefined || directory(o.relPath)===dir));
    if (!parents.length) return vscode.window.showWarningMessage(tr('Create a program or function block here first, then add its action.'));
    const parent = await vscode.window.showQuickPick(parents.map(o=>({label:o.name,description:display(o.relPath),o})),
      {title,placeHolder:tr('Choose the program or function block that owns this action'),matchOnDescription:true});
    if (!parent) return;
    parentName = parent.o.name;
    dir = directory(parent.o.relPath);
  } else if (dir===undefined) {
    const choices = dirs.map(d=>({label:d || tr('Active application'),detail:display(d),dir:d}));
    const custom = {label:'$(new-folder) '+tr('Other folder…'),detail:tr('Enter a relative CODESYS folder path'),dir:undefined};
    const choice = await vscode.window.showQuickPick([...choices,custom],{title,placeHolder:tr('Choose a CODESYS folder · local folder shown below')});
    if (!choice) return;
    dir = choice.dir;
    if (dir===undefined) {
      dir = await vscode.window.showInputBox({title,prompt:custom.detail,value:dirs[0],
        validateInput:v=>v.split('/').some(p=>!p.trim() || p.trim()!==p || /[.\\:*?"<>|\x00-\x1f]/.test(p)) ? tr('Use folder names separated by /') : undefined});
      if (!dir) return;
    }
  }
  if (dir===undefined) return;
  const target = dir;
  const rel = (name:string)=>destination(target,name,parentName);
  const location = [target || tr('Active application'),parentName].filter(Boolean).join(' / ');
  const validate = (value:string)=>{
    const error = invalidName(value);
    if (error) return error;
    const file = localChild(root,rel(value));
    const exists = entries.some(o=>o.relPath.toLowerCase()===rel(value).toLowerCase()) ||
      (fs.existsSync(path.dirname(file)) && fs.readdirSync(path.dirname(file)).some(f=>f.toLowerCase()===path.basename(file).toLowerCase()));
    return exists ? tr('Already exists')+' · '+display(rel(value)) : undefined;
  };
  const name = await vscode.window.showInputBox({title:title+' · '+picked.label,placeHolder:examples[kind],
    prompt:tr('Object name')+' · '+location+' → '+display(target),validateInput:validate});
  if (!name) return;
  const returnType = kind==='FUNCTION' ? await vscode.window.showInputBox({title,prompt:tr('Enter FUNCTION return type'),
    value:'BOOL',validateInput:v=>!v.trim() || /[;\r\n]/.test(v) ? tr('Enter FUNCTION return type') : undefined}) : undefined;
  if (kind==='FUNCTION' && !returnType) return;
  const action = tr('Create and sync');
  const detail = 'CODESYS · '+config.projectFile+'\n'+location+' / '+name+'\n\nVS Code · '+display(rel(name))+'\n\n'+tr('This sync includes other saved ST changes.');
  if (await vscode.window.showInformationMessage(picked.label+' · '+name,{modal:true,detail},action)!==action) return;
  if (!unchanged() || base!==engine.getState().baseCommitSha || engine.getConfig().projectFile!==config.projectFile ||
      engine.getSourceRoot()!==root || Object.keys(engine.getState().conflicts).length || !engine.capabilities().stWriteEligible)
    return vscode.window.showWarningMessage(tr('Nothing created. Save ST, resolve conflicts and check the project connection and PLC status. Then retry.'));
  const issue = validate(name);
  if (issue) return vscode.window.showWarningMessage(issue);
  const file = localChild(root,rel(name));
  await vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title},async()=>{
    try {
      await engine.createStObject({name,kind,containerPath:target,parentName,returnType});
    } catch (error) {
      if (!fs.existsSync(file) || (error as NodeJS.ErrnoException).code==='EEXIST') throw error;
    }
    const synced = Object.values(engine.getObjectMap().objectsByGuid).some(o=>o.relPath===rel(name));
    if (!synced) void vscode.window.showWarningMessage(tr('Local file created. Check sync before retrying. Do not recreate it.')+' '+display(rel(name)));
    if (fs.existsSync(file)) await vscode.window.showTextDocument(vscode.Uri.file(file));
  });
}
