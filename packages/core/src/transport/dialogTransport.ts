import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { safeFile,safeSourceRoot } from '../diagnostics/sourceIndex';
import { FileQueueTransport } from './fileQueueTransport';

export type DialogBinding={root:string;session:string;pid:number};
export type DialogView={title:string;message:string;buttons:string[]};
export type DialogChoice='open'|'back'|'dismiss'|`pick${number}`;
export type DialogState={
  ticket:string;kind:'none'|'blocked'|'simple'|'about'|'version';view?:DialogView;
  reply?:{id:string;result:'rejected'|'unconfirmed'|'changed'}
};
const guid=(s:unknown):s is string=>typeof s==='string' && /^[0-9a-f]{32}$/.test(s);
function directory(binding:DialogBinding) {
  if(!guid(binding.session) || !Number.isSafeInteger(binding.pid) || binding.pid<=0) throw Error('Invalid dialog binding');
  let dir=binding.root;
  for(const name of ['.codesys-anywhere','transport','dialogs']) dir=safeSourceRoot(dir,path.join(dir,name));
  return dir;
}
function bounded(value:unknown,max:number,body=false):value is string {
  return typeof value==='string' && !!value.trim() && value.length<=max &&
    !/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value) && (body || !value.includes('\n'));
}

export function readDialog(binding:DialogBinding):DialogState|undefined {
  try {
    const file=safeFile(directory(binding),binding.session+'.json',/\.json$/);
    if(fs.statSync(file).size>16384) return;
    const v=JSON.parse(fs.readFileSync(file,'utf8'));
    const age=Date.now()-v.at;
    if(v.v!==1 || v.pid!==binding.pid || v.session!==binding.session || !guid(v.ticket) ||
       !Number.isSafeInteger(v.at) || age< -2000 || age>6000 ||
       !['none','about','version','blocked','simple'].includes(v.kind)) return;
    const state:DialogState={ticket:v.ticket,kind:v.kind};
    if(v.kind==='simple') {
      const view=v.view;
      if(!view || !bounded(view.title,120) || !bounded(view.message,1100,true) ||
         !Array.isArray(view.buttons) || !view.buttons.length || view.buttons.length>6 ||
         view.buttons.some((s:unknown)=>!bounded(s,48)) || new Set(view.buttons).size!==view.buttons.length)
        return {kind:'blocked',ticket:v.ticket};
      state.view={title:view.title,message:view.message,buttons:view.buttons};
    }
    if(guid(v.reply?.id) && ['changed','unconfirmed','rejected'].includes(v.reply.result))
      state.reply={id:v.reply.id,result:v.reply.result};
    return state;
  } catch {return;}
}

function publish(binding:DialogBinding,suffix:'view'|'request',value:string) {
  const dest=path.join(directory(binding),binding.session+'.'+suffix);
  const tmp=dest+'.'+randomUUID()+'.tmp';
  fs.writeFileSync(tmp,value,{flag:'wx',mode:0o600});
  try {fs.renameSync(tmp,dest);} finally {if(fs.existsSync(tmp)) fs.unlinkSync(tmp);}
}

// Text is shared only while a trusted UI periodically refreshes its lease.
export function subscribeDialogs(binding:DialogBinding) {
  try {publish(binding,'view','1');return true;} catch {return false;}
}

export async function requestDialogChoice(binding:DialogBinding,ticket:string,choice:DialogChoice) {
  const hb=new FileQueueTransport(binding.root).getHeartbeat(Number.MAX_SAFE_INTEGER);
  if(hb?.dialogSession!==binding.session || hb.pid!==binding.pid) return false;
  const state=readDialog(binding);
  if(!state || state.ticket!==ticket || !(
    (state.kind==='about' && (choice==='open'||choice==='dismiss')) ||
    (state.kind==='version' && choice==='back') ||
    (state.kind==='simple' && /^pick[0-5]$/.test(choice) && !!state.view?.buttons[Number(choice.slice(4))])
  )) return false;
  const id=randomUUID().replace(/-/g,'');
  const start=Date.now();
  try {
    publish(binding,'request',[id,ticket,start,choice].join(' '));
    // No retry on timeout. A second click must follow a fresh operator decision.
    while(Date.now()-start<7000) {
      await new Promise(resolve=>setTimeout(resolve,220));
      const next=readDialog(binding);
      if(next?.reply?.id===id) return next.reply.result==='changed' && next.ticket!==ticket &&
        (choice==='open'?next.kind==='version':choice==='back'?next.kind==='about':
          choice==='dismiss'?next.kind==='none':true);
    }
  } catch { /* Share unavailable. No command replay. */ }
  return false;
}

// A stale IDE heartbeat can identify the last worker, never authorize a click.
// No tickets, raw text or handles are returned to the CLI/MCP.
export function dialogStatus(root:string) {
  const transport=new FileQueueTransport(root);
  const hb=transport.getHeartbeat(Number.MAX_SAFE_INTEGER);
  const bridgeFresh=!!hb && Date.now()-hb.timestamp*1000<=8000;
  const s=hb?.dialogSession && readDialog({root,session:hb.dialogSession,pid:hb.pid});
  if(!s) return {bridgeFresh,monitor:'unavailable',blocked:null};
  return {bridgeFresh,monitor:'ready',blocked:s.kind!=='none',kind:s.kind,
    buttonCount:s.view?.buttons.length,requiresNative:s.kind==='blocked',readOnly:true};
}
