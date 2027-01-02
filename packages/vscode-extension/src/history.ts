import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {BASELINE_REF,gitExecutable} from '@codesys-anywhere/core';

export interface Change {file:string; before:string; after:string; added:number; removed:number}
export interface RecordEntry {
  sha:string; time:string; kind:ReturnType<typeof direction>; files:Change[];
}

function direction(note:string) {
  if (note.startsWith('Initial CODESYS')) return 'Initial export';
  if (note.startsWith('Resolved conflict')) return 'Conflict resolved';
  const m = /^Sync \+(\d+)↑ \+(\d+)↓ \+(\d+)⇄$/.exec(note);
  if (m) {
    const [push,pull,merge] = m.slice(1).map(Number);
    if (push && !pull && !merge) return 'VS Code → CODESYS';
    if (pull && !push && !merge) return 'CODESYS → VS Code';
    if (merge && !push && !pull) return 'Automatic merge';
    if (push || pull || merge) return 'Mixed sync';
  }
  return 'Baseline update';
}

export async function readHistory(root:string, source:string) {
  const {stdout} = await promisify(execFile)(gitExecutable(), [
    '--literal-pathspecs','log','--first-parent','--no-renames','--no-ext-diff','--no-textconv',
    '-60','-z','--raw','--no-abbrev','--numstat','--format=%x00%H%x00%aI%x00%s',BASELINE_REF,
    '--',source.replace(/\\/g,'/')
  ],{cwd:root,encoding:'utf8',maxBuffer:16*1024*1024});
  const records:RecordEntry[] = [];
  // NUL-delimited raw records give both blob ids even on creation/deletion.
  for (const chunk of stdout.slice(1).split('\0\0')) {
    const [sha, time, subject, ...data] = chunk.split('\0');
    if (!sha) continue;
    let note = '';
    try { note = String(JSON.parse(subject).note); } catch { /* older metadata */ }
    const files = new Map<string,Change>();
    for (let i=0; i<data.length; i++) {
      const raw = /^:(\d+) (\d+) ([a-f0-9]+) ([a-f0-9]+) [ADM]$/.exec(data[i].trim());
      if (raw) {
        const file = data[++i];
        if (/\.st$/i.test(file)) files.set(file,{file,before:raw[3],after:raw[4],added:0,removed:0});
      } else {
        const stat = /^(\d+)\t(\d+)\t([\s\S]+)$/.exec(data[i]);
        if (stat && files.has(stat[3])) Object.assign(files.get(stat[3])!,{added:+stat[1],removed:+stat[2]});
      }
    }
    if (files.size) records.push({sha,time,kind:direction(note),files:[...files.values()]});
  }
  return records;
}

export async function readBlob(root:string, id:string) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)) throw new Error('Invalid Git blob');
  if (/^0+$/.test(id)) return '';
  const {stdout} = await promisify(execFile)(gitExecutable(),['cat-file','blob',id],{cwd:root,encoding:'utf8',maxBuffer:32*1024*1024});
  return stdout;
}
