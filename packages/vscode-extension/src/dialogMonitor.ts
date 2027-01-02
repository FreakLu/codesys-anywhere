import {readDialog,requestDialogChoice,subscribeDialogs,type DialogChoice,type DialogBinding,type DialogView} from '@codesys-anywhere/core';
import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {release} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

export type DialogKind='about'|'version'|'blocked'|'simple';
export type DialogAction=DialogChoice;
export type DialogSnapshot={kind:DialogKind; key:string; view?:DialogView};

export function parseDialog(line:string):DialogSnapshot|undefined {
  if(line==='none') return;
  if(line==='blocked') return {kind:'blocked',key:line};
  if(!/^(about|version)(:[1-9]\d{0,9}){4}$/.test(line)) throw Error('Invalid dialog response');
  return {kind:line.startsWith('about:')?'about':'version',key:line};
}

export function allowed(current:DialogSnapshot|undefined,original:DialogSnapshot,action:DialogAction) {
  return current===original && (current.kind==='about' ? action==='open'||action==='dismiss'
    : current.kind==='version' ? action==='back'
    : current.kind==='simple' && /^pick[0-5]$/.test(action) && !!current.view?.buttons[Number(action.slice(4))]);
}

type Target={pid:number;project:string};
type Operation='idle'|'connect'|'device'|'login'|'logout'|'build'|'sync'|'verify';
type Pending={timer:ReturnType<typeof setTimeout>;action?:DialogAction;done?:(ok:boolean)=>void};

// The worker is bound to one trusted local IDE. A missed heartbeat never
// selects a new process. Only a new matched Bridge sample can do that.
export class DialogMonitor {
  private binding?:DialogBinding;
  private sending=false;
  private lastLease=0;
  private lastSeen=0;
  private child?:ChildProcessWithoutNullStreams;
  private pending?:Pending;
  private target?:Target;
  private snapshot?:DialogSnapshot;
  private retryAfter=0;
  private lastPoll=0;
  private operation:Operation='idle';
  private events:string[]=[];
  private lastBeat=0;
  private awaitingBeat?:number;
  private followUntil=0;
  private lastError='';
  private ideVersion='';
  private clearedAt=0;
  private delayed=false;
  constructor(private readonly extensionPath:string,private readonly changed:()=>void,
    private readonly version:string) {}

  get current(){return this.snapshot;}
  get report(){
    return ['CODESYS Anywhere '+this.version+' / client '+process.platform+' '+release()+' / CODESYS '+(this.ideVersion||'?'),
      ...this.events].join('\n');
  }
  private record(event:string) {
    this.events.push(new Date().toISOString()+' '+this.operation+' '+event);
    if(this.events.length>40) this.events.shift();
  }

  // This log is deliberately limited to timestamps, known categories and
  // transitions. No window strings, handles, project paths or exception text.
  update(project:string|undefined,pid:number|undefined,beat:number|undefined,operation:Operation,
         failed:boolean,ideVersion?:string,error?:string,shared?:DialogBinding,observeOnly=false) {
    if(!project || (this.target && (this.target.project!==project || (pid && this.target.pid!==pid)))) this.dispose();
    if(!project) return;
    if(shared && this.binding?.session!==shared.session) {
      this.stop();
      this.target={project,pid:shared.pid};
      this.binding=shared;
      this.lastLease=this.lastSeen=0;
    } else if(pid && !shared && this.binding) this.stop();
    this.operation=operation;
    if(ideVersion && /^\d+(?:\.\d+){1,4}$/.test(ideVersion)) this.ideVersion=ideVersion;
    if(beat) this.lastBeat=beat;
    if(this.awaitingBeat!==undefined && beat && beat>this.awaitingBeat) {
      this.record('heartbeat advanced after dialog'); this.awaitingBeat=undefined;
    }
    if(this.awaitingBeat!==undefined && !this.delayed && Date.now()-this.clearedAt>10000) {
      this.delayed=true;
      this.record('no fresh heartbeat 10s after dialog');
    }
    const code=error?.match(/\b(AGENT_TIMEOUT|DEVICE_ROUTE_UNVERIFIED|SAVE_PROJECT_FIRST|INTERNAL_ERROR|PLC_STATE_UNKNOWN)\b/)?.[1];
    const issue=code || (failed?'sync or build error':'');
    if(issue && issue!==this.lastError && (this.snapshot || Date.now()<this.followUntil)) this.record(issue);
    this.lastError=issue;
    if(this.binding){
      this.sample(this.binding,observeOnly);
      return;
    }
    // Backward compatibility for a local Windows IDE running an older Bridge.
    if(process.platform!=='win32') return;
    if(!this.child && pid && Number.isSafeInteger(pid) && pid>0 && Date.now()>=this.retryAfter) {
      this.target={project,pid};
      try {this.start(pid);} catch {this.unavailable();}
    }
    if(this.child && !this.pending && Date.now()-this.lastPoll>=1000) this.send('poll');
  }

  private sample(binding:DialogBinding,observeOnly=false) {
    const now=Date.now();
    if(!observeOnly && now-this.lastLease>5000 && subscribeDialogs(binding)) this.lastLease=now;
    const state=readDialog(binding);
    if(!state) {
      if(this.snapshot && now-this.lastSeen>6000) {
        this.record('dialog heartbeat lost');
        this.snapshot=undefined;
      }
      return;
    }
    this.lastSeen=now;
    if(observeOnly && state.kind!=='none') {
      state.kind='blocked'; state.view=undefined;
    }
    if(state.kind==='none') {
      if(this.snapshot) {
        this.record('dialog cleared / awaiting heartbeat');
        this.awaitingBeat=this.lastBeat;
        this.clearedAt=now;
        this.delayed=false;
        this.followUntil=now+60000;
        this.snapshot=undefined;
      }
    } else if(state.ticket!==this.snapshot?.key || state.kind!==this.snapshot.kind) {
      this.snapshot={key:state.ticket,kind:state.kind,view:state.view};
      this.awaitingBeat=undefined;
      this.record('blocked / '+state.kind);
    }
  }

  private start(pid:number) {
    const script=readFileSync(join(this.extensionPath,'resources','windows','dialogMonitor.ps1'),'utf8');
    const exe=join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const child=this.child=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{
      windowsHide:true,cwd:this.extensionPath,env:{...process.env,CA_DIALOG_PID:String(pid)},
    });
    const fail=()=>{if(this.child===child)this.unavailable();};
    child.once('error',fail);
    child.once('exit',fail);
    child.stdin.on('error',fail);
    child.stderr.resume();
    createInterface({input:child.stdout}).on('line',line=>{
      if(this.child!==child || !this.pending) return;
      const pending=this.pending;
      if(line==='rejected') {
        this.finish(false);
        this.record('action rejected');
        this.send('poll');
        return;
      }
      let next:DialogSnapshot|undefined;
      try {next=parseDialog(line);} catch {fail();return;}
      const before=this.snapshot;
      const changed=next?.key!==before?.key;
      if(changed) {
        this.snapshot=next;
        if(next) {
          this.record('blocked / '+next.kind);
          this.awaitingBeat=undefined;
        } else {
          this.record('dialog cleared / awaiting heartbeat');
          this.awaitingBeat=this.lastBeat;
          this.clearedAt=Date.now();
          this.delayed=false;
          this.followUntil=this.clearedAt+60000;
        }
      }
      const ok=!pending.action || (pending.action==='open' ? next?.kind==='version' :
        pending.action==='back' ? next?.kind==='about' : !next);
      if(pending.action) this.record(pending.action+(ok?' verified':' outcome unconfirmed'));
      this.finish(ok);
      if(changed) this.changed();
    });
  }

  async act(original:DialogSnapshot,action:DialogAction):Promise<boolean> {
    if(this.binding) {
      const bound=this.binding;
      if(this.sending || !allowed(this.snapshot,original,action))return false;
      this.sending=true;
      try {
        const ok=await requestDialogChoice(bound,original.key,action);
        if(this.binding!==bound)return false;
        this.record(action+(ok?' window changed':' unconfirmed'));
        this.sample(bound);
        this.changed();
        return ok;
      } finally {this.sending=false;}
    }
    // Never queue a click behind another click. Let an in-flight poll settle.
    if(this.pending && !this.pending.action) await new Promise(resolve=>setTimeout(resolve,150));
    if(!this.child || this.pending || !allowed(this.snapshot,original,action)) return false;
    return new Promise(resolve=>this.send(action+' '+original.key,action,resolve));
  }

  private send(line:string,action?:DialogAction,done?:(ok:boolean)=>void) {
    this.lastPoll=Date.now();
    this.pending={action,done,timer:setTimeout(()=>this.unavailable(),8000)};
    this.child!.stdin.write(line+'\n');
  }
  private finish(ok:boolean) {
    const pending=this.pending;
    this.pending=undefined;
    clearTimeout(pending?.timer);
    pending?.done?.(ok);
  }
  private stop() {
    this.binding=undefined;
    this.finish(false);
    const child=this.child;
    this.child=undefined;
    this.snapshot=undefined;
    child?.kill();
  }
  private unavailable() {
    const visible=!!this.snapshot;
    this.record('dialog monitor unavailable');
    this.retryAfter=Date.now()+60000;
    this.stop();
    if(visible)this.changed();
  }
  dispose() {
    this.stop();
    this.target=undefined;
    this.events=[];
    this.lastError=this.ideVersion='';
    this.awaitingBeat=undefined;
    this.followUntil=this.retryAfter=this.lastBeat=this.lastPoll=0;
  }
}
