import type {indexSources} from './sourceIndex';
import type {MonitorEvent} from './monitorSamples';

type Units=ReturnType<typeof indexSources>;
type Evidence={
  name:string; valid:number; changes:number|null; gaps:number; comparablePairs:number;
  eventCount:number; recentEvents:MonitorEvent[];
};

/** Walk exact declarations from the runtime root. Never match a same-named member in another FB. */
export function watchWriters(units:Units,name:string) {
  const parts=name.toUpperCase().split('.');
  const writers:{file:string;line:number;instance:string;inputs:string[]}[]=[];
  const declarations:{file:string;line:number}[]=[];
  let object=parts[0];
  for(let i=1;i<parts.length;i++) {
    const matches=units.filter(u=>u.object.toUpperCase()===object);
    if(matches.length!==1) return {status:'unresolved',declarations,writers};
    const unit=matches[0];
    const member=/^([A-Z_]\w*)(?:\[(-?\d+)\])?$/.exec(parts[i]);
    const fields=unit.declarations.filter(d=>d.name.toUpperCase()===member?.[1]);
    if(!member || fields.length!==1) return {status:'unresolved',declarations,writers};
    const field=fields[0];
    let type=field.type.replace(/\s/g,'').toUpperCase();
    if(member[2]!==undefined) {
      const array=/^ARRAY\[(-?\d+)\.\.(-?\d+)\]OF([A-Z_]\w*)$/.exec(type);
      if(!array || +member[2]<+array[1] || +member[2]>+array[2]) return {status:'unresolved',declarations,writers};
      type=array[3];
    }
    declarations.push({file:unit.file,line:field.line});
    const local=parts.slice(i).join('.');
    for(const hit of unit.hits) {
      if(hit.access!=='write') continue;
      const target=hit.name.toUpperCase();
      if(local!==target && !local.startsWith(target+'.') && !local.startsWith(target+'[')) continue;
      if(writers.length>=12) return {status:'truncated',declarations,writers};
      writers.push({file:unit.file,line:hit.line,instance:name.split('.').slice(0,i).join('.'),
        inputs:[...new Set([...hit.guards,...hit.inputs])].filter(s=>/^[a-z_]\w*(?:\[-?\d+\])?(?:\.[a-z_]\w*(?:\[-?\d+\])?)*$/i.test(s)).slice(0,6)});
    }
    object=type;
  }
  return {status:writers.length?'candidates':'no-direct-write',declarations,writers};
}

/** Sample intervals, not exact transition times. Missing slots split observations. */
export function watchDiagnosis(signals:Evidence[],units?:Units) {
  const timeline=new Map<string,{afterMs:number;byMs:number;changes:{name:string;kind:string}[]}>();
  const observations=signals.map(s=>{
    for(const event of s.recentEvents) {
      if(event.kind==='gap') continue;
      const {afterMs,byMs}=event;
      const key=afterMs+':'+byMs;
      const interval=timeline.get(key)??{afterMs,byMs,changes:[]};
      interval.changes.push({name:s.name,kind:event.kind});
      timeline.set(key,interval);
    }
    return {name:s.name,coverage:s.valid===0?'unavailable':s.gaps?'gaps':'observed',
      behavior:!s.comparablePairs?'insufficient-samples':s.changes?'changed':'no-observed-change',
      source:units?watchWriters(units,s.name):{status:'unavailable'}};
  });
  const ordered=[...timeline.values()].sort((a,b)=>a.byMs-b.byMs);
  return {timeUnit:'ms',observations,edgeIntervals:ordered.slice(-24),
    truncated:ordered.length>24 || signals.some(s=>s.eventCount>s.recentEvents.length),
    sourceBasis:'current saved ST',executionVerified:false,causalityVerified:false};
}
