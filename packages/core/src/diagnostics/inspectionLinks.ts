import type {Inspection, ObjectMapEntry} from '../types';

// Enrich a fresh, read-only response before section selection. Never infer a runtime call graph.
export function linkInspection(snapshot:Inspection, entries?:ObjectMapEntry[]) {
  const programs=new Map<string,string[]>();
  for(const entry of entries ?? []) {
    if(entry.kind!=='PROGRAM' || entry.parentName) continue;
    const name=entry.name.toLowerCase();
    programs.set(name,[...(programs.get(name) ?? []),entry.relPath]);
  }
  for(const task of snapshot.sections.tasks?.items ?? []) {
    if(!Array.isArray(task.calls)) continue;
    task.programCandidates=task.calls.map(call=>({
      call,
      paths:entries ? programs.get(String(call).trim().toLowerCase()) ?? [] : null
    }));
  }
  const params=snapshot.sections.parameters;
  if(!params) return;
  const byPath=new Map<string,Record<string,unknown>[]>();
  for(const row of params.items) {
    if(typeof row.path!=='string' || !row.path) continue;
    const matches=byPath.get(row.path) ?? [];
    matches.push(row);
    byPath.set(row.path,matches);
  }
  for(const row of snapshot.sections.io?.items ?? []) {
    if(typeof row.path==='string' && byPath.has(row.path)) row.parameterMatches=byPath.get(row.path);
  }
  return snapshot;
}
