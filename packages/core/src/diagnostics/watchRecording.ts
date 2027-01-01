import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadWorkspaceConfig } from '../config/workspaceConfig';
import { safeSourceRoot } from './sourceIndex';
import { WatchSignal, watchSignals, recordingTarget, simulationPreview } from './simulation';

type Row = [number, number, ...(boolean | number)[]];
const slots = 7200;
const period = 250;

export function recordingFolder(workspace:string, create=false) {
  const meta=safeSourceRoot(workspace,path.join(workspace,'.codesys-anywhere'));
  const dir=path.join(meta,'evidence');
  if(create && !fs.existsSync(dir)) fs.mkdirSync(dir,{mode:0o700});
  return safeSourceRoot(meta,dir);
}

/** Collect already validated preview frames. Overlapping previews share absolute slot IDs. */
export class WatchRecorder {
  private readonly signals:WatchSignal[];
  private readonly ring=new Map<number,Row>();
  private end=0;
  private origin?:number;
  private firstSlot?:number;

  constructor(signals:WatchSignal[], private readonly project?:string,
    private readonly target?:'device'|'simulation', start:'subscription'|'nextSlot'='subscription') {
    this.signals=watchSignals(signals);
    if(start==='subscription') this.firstSlot=0;
  }

  append(offset:number, capture:unknown) {
    const window=capture as {elapsedMs:number;frames:{slot:number;timeMs:number;readMs:number;values:Record<string,number|boolean>}[]};
    this.origin ??= Date.now()-offset-window.elapsedMs;
    // After re-enabling, the first preview can contain ten seconds of disabled
    // history. Use it only to establish a boundary on the Bridge's timeline.
    if(this.firstSlot===undefined) {
      this.firstSlot=Math.ceil((offset+window.elapsedMs)/period);
      return;
    }
    for(const f of window.frames) {
      const slot=offset/period+f.slot;
      if(slot<this.firstSlot || slot<this.end-slots || this.ring.has(slot)) continue;
      const time=offset+f.timeMs;
      this.ring.set(slot,[time,f.readMs,...this.signals.map(s=>f.values[s.name])]);
      const end=Math.floor((time+f.readMs)/period)+1;
      if(end>this.end) this.end=end;
    }
    for(const key of this.ring.keys()) {
      if(key>=this.end-slots) break;
      this.ring.delete(key);
    }
  }

  snapshot(project:string) {
    if(!this.ring.size || this.origin===undefined || this.firstSlot===undefined) return;
    const first=Math.max(this.firstSlot,this.end-slots);
    const offset=first*period;
    const rows=Array.from(this.ring.values(),([time,read,...values])=>[time-offset,read,...values]);
    return {format:'watch-v1',project,target:this.target,recordedAt:new Date(this.origin+offset).toISOString(),
      offset,signals:this.signals,durationMs:this.end*period-offset,rows};
  }

  save(workspace:string) {
    const snapshot=this.snapshot(this.project ?? loadWorkspaceConfig(workspace).projectFile);
    if(!snapshot) return;
    const folder=recordingFolder(workspace,true);
    const file='watch-'+randomUUID()+'.capture.json';
    const target=path.join(folder,file);
    const temp=target+'.tmp';
    fs.writeFileSync(temp,JSON.stringify(snapshot),{flag:'wx',mode:0o600});
    fs.renameSync(temp,target);
    return file;
  }
}

/** Replay the current 10-second window, and send the complete overview only once. */
export function recordingPlayback(input:unknown) {
  const signals=input && typeof input==='object' && 'signals' in input ? watchSignals(input.signals) : undefined;
  const full=simulationPreview(input,true,signals);
  const data=input as {format?:string; frames:{timeMs:number;readMs:number;slot:number;values:object}[]};
  const {durationMs,elapsedMs,intervalMs}=full.capture;
  const frames=data.frames;
  function firstAfter(ms:number) {
    let lo=0,hi=frames.length;
    while(lo<hi) {
      const mid=(lo+hi)>>>1, frame=frames[mid];
      if(frame.timeMs+frame.readMs<=ms) lo=mid+1;
      else hi=mid;
    }
    return lo;
  }
  return {
    full, target:recordingTarget(input),
    next(ms:number) {
      const frame=frames[firstAfter(ms)];
      return frame ? frame.timeMs+frame.readMs : elapsedMs;
    },
    at(ms:number) {
      if(ms>=elapsedMs) return full;
      const count=firstAfter(ms);
      const last=frames[count-1];
      const through=Math.max(Math.floor(ms/intervalMs)*intervalMs,last ? last.timeMs+last.readMs : 0);
      const shownSlots=Math.max(Math.ceil(through/intervalMs),(last?.slot ?? -1)+1);
      const base=Math.max(0,shownSlots-40),offset=base*intervalMs;
      const shown=frames.slice(Math.max(0,count-40),count).filter(f=>f.slot>=base)
        .map(f=>({...f,slot:f.slot-base,timeMs:f.timeMs-offset}));
      const slice=simulationPreview({format:data.format,frames:shown,durationMs,intervalMs,elapsedMs:through-offset,
        endReason:'running',missedSlots:shownSlots-base-shown.length},false,signals);
      return {...slice,offset,capture:{...slice.capture,elapsedMs:through,receivedFrames:count,missedSlots:shownSlots-count}};
    },
  };
}

/** Expand compact local recordings for the same validators as original 10-second captures. */
export function expandRecording(input:unknown):unknown {
  if(!input || typeof input!=='object' || !('format' in input) || input.format!=='watch-v1') return input;
  const data=input as Record<string,unknown>;
  const signals=watchSignals(data.signals);
  const duration=Number(data.durationMs);
  if(!Number.isSafeInteger(duration) || duration<period || duration%period || duration>slots*period ||
     !Array.isArray(data.rows) || !data.rows.length || data.rows.length>duration/period) throw Error('Invalid Watch recording');
  const frames=data.rows.map(row=>{
    if(!Array.isArray(row) || row.length!==signals.length+2 || !Number.isSafeInteger(row[0]) ||
       !Number.isSafeInteger(row[1])) throw Error('Invalid Watch frame');
    const values=Object.fromEntries(signals.map((s,i)=>{
      const value=row[i+2];
      if(s.kind==='BOOL' ? typeof value!=='boolean' : !Number.isFinite(value)) throw Error('Invalid Watch value');
      return [s.name,value];
    }));
    return {slot:Math.floor(row[0]/period),timeMs:row[0],readMs:row[1],values};
  });
  return {format:'watch-v1',target:recordingTarget(data),project:data.project,recordedAt:data.recordedAt,offset:data.offset,
    durationMs:duration,intervalMs:period,elapsedMs:duration,endReason:'complete',
    missedSlots:duration/period-frames.length,frames,signals};
}
