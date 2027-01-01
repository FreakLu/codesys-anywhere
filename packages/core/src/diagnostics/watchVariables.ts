import path from 'node:path';
import {loadObjectMap,loadWorkspaceConfig} from '../config/workspaceConfig';
import type {WatchSignal} from './simulation';

export interface WatchVariable extends WatchSignal {
  sourceFile?: string;
  declaration?: string;
  scopes?: {file:string; prefix:string}[];
}

/** Attach source locations once per catalog. Only the IDE supplies eligible runtime names. */
export function watchVariables(workspace:string, signals:WatchSignal[], owners:unknown[], chains:unknown[]=[]):WatchVariable[] {
  const map=loadObjectMap(workspace);
  const config=loadWorkspaceConfig(workspace);
  const locations=new Map<string,Pick<WatchVariable,'sourceFile'|'declaration'>>();
  for(const entry of Object.values(map.objectsByGuid)) {
    const relative=path.join(config.sourceDir,entry.relPath).replace(/\\/g,'/');
    if(!relative.endsWith('.st') || relative.startsWith('/') || relative.split('/').includes('..') || /[:\0\r\n]/.test(relative)) continue;
    locations.set(entry.guid.toLowerCase(),{sourceFile:relative,declaration:entry.name});
  }
  return signals.map((s,i)=>{
    const path=s.name.split('.');
    const chain=chains[i];
    const scopes=Array.isArray(chain) && chain.length===path.length-1 ? chain.flatMap((id,j)=>{
      const file=locations.get(String(id).toLowerCase())?.sourceFile;
      return file ? [{file,prefix:path.slice(0,j+1).join('.')}] : [];
    }) : [];
    return {...s,...locations.get(String(owners[i]||'').toLowerCase()),...(scopes.length?{scopes}:{})};
  });
}

/** Rank exact paths, then suffixes (including leaf names), prefixes and multi-term matches. */
export function searchWatchVariables(variables:WatchVariable[], input:string) {
  const query=input.trim().toLowerCase();
  if(!query) return variables;
  const words=query.split(/\s+/);
  const groups:WatchVariable[][]=[[],[],[],[]];
  for(const v of variables) {
    const name=v.name.toLowerCase();
    if(name===query) groups[0].push(v);
    else if(name.endsWith('.'+query)) groups[1].push(v);
    else if(name.startsWith(query)||name.includes('.'+query)) groups[2].push(v);
    else {
      const text=[name,v.sourceFile,v.declaration,v.kind].join(' ').toLowerCase();
      if(words.every(w=>text.includes(w))) groups[3].push(v);
    }
  }
  return groups.flat();
}

/** Resolve one visible ST file against a specific running instance, including nested members. */
export function watchScopes(variables:WatchVariable[], file:string) {
  const scopes=new Map<string,Map<string,WatchVariable>>();
  for(const v of variables) for(const scope of v.scopes??[]) {
    if(scope.file!==file) continue;
    if(!scopes.has(scope.prefix)) scopes.set(scope.prefix,new Map());
    scopes.get(scope.prefix)!.set(v.name.slice(scope.prefix.length+1).toLowerCase(),v);
  }
  return scopes;
}

/** Resolve a selected ST member without guessing between instances of the same FB. */
export function editorCandidates(variables:WatchVariable[], expression:string, file:string) {
  if(expression.length>512) return [];
  // Whitespace is allowed around separators, never within a name or number.
  const word=expression.trim().toLowerCase().replace(/[ \t]*([.\[\]])[ \t]*/g,'$1');
  if(!/^[a-z_]\w*(?:\[-?\d{1,10}\])?(?:\.[a-z_]\w*(?:\[-?\d{1,10}\])?){0,8}$/.test(word)) return [];
  const exact:WatchVariable[]=[], local:WatchVariable[]=[], suffix:WatchVariable[]=[];
  for(const variable of variables) {
    const name=variable.name.toLowerCase();
    if(name===word) {
      exact.push(variable);
      continue;
    }
    const ends=name.endsWith('.'+word);
    // A local array or structure can shadow a scalar in another object. Keep
    // its readable leaves ahead of an unrelated suffix, including in FBs.
    const inScope=file && (variable.scopes?.some(scope=>{
      if(scope.file!==file) return false;
      const relative=name.slice(scope.prefix.length+1);
      return relative===word || relative.startsWith(word+'[') || relative.startsWith(word+'.');
    }) || (!variable.scopes && variable.sourceFile===file && ends));
    if(inScope) local.push(variable);
    else if(ends) suffix.push(variable);
  }
  // A qualified global path and an instance-relative path can spell the same
  // thing. Offer both instead of guessing which one the engineer intended.
  return local.length ? local.concat(exact) : exact.length ? exact : suffix;
}
