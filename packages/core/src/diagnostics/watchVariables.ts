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
  const word=expression.trim().toLowerCase();
  if(!/^[a-z_]\w*(?:\[-?\d{1,10}\])?(?:\.[a-z_]\w*(?:\[-?\d{1,10}\])?){0,8}$/.test(word)) return [];
  const exact=variables.filter(v=>v.name.toLowerCase()===word);
  if(exact.length) return exact;
  const matches=variables.filter(v=>v.name.toLowerCase().endsWith('.'+word));
  const local=matches.filter(v=>v.scopes?.some(s=>s.file===file && v.name.slice(s.prefix.length+1).toLowerCase()===word) ||
    (!v.scopes && v.sourceFile===file));
  if(local.length || matches.length) return local.length ? local : matches;
  // A declaration may denote an array or a complete structure. Offer its readable leaves.
  if(!file) return [];
  return variables.filter(v=>v.scopes?.some(s=>{
    const relative=v.name.slice(s.prefix.length+1).toLowerCase();
    return s.file===file && (relative.startsWith(word+'[') || relative.startsWith(word+'.'));
  }));
}
