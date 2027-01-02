import { gitExecutable } from './gitEnvironment';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

export interface StructureReview {
  token:string;
  create:string[];
  remove:string[];
}

const messages = {
  busy: 'Git operation in progress. Finish or abort it in Git. Automatic sync waits.',
  conflict: 'Resolve Git conflicts and stage the resolution before syncing.',
  baseline: 'Conflict markers in the sync baseline. Verify the resolved ST and run a manual sync.',
  markers: 'Remove unresolved conflict markers from ST and save before syncing.',
  changed: 'Git or ST changed during inspection. Retry after the workspace settles.',
  interrupted: 'Git or ST changed during an IDE write. Inspect both sides before manually syncing.',
  review: 'Review object changes before syncing. Run status for the paths and review token.',
  unavailable: 'Cannot verify the workspace. Check Git access and the source folder before retrying.',
  ambiguous: 'Ambiguous ST paths. Check filename casing and object mappings before syncing.',
};
export type GitPause = {reason:keyof typeof messages; review?:StructureReview};
export class GitPaused extends Error {
  constructor(public readonly reason:GitPause['reason'],public readonly review?:StructureReview) {
    super('GIT_PAUSED/'+reason+': '+messages[reason]);
  }
}

// Use Git's per-worktree directory, including when .git is a pointer file.
function gitDir(root:string) {
  const entry=path.join(root,'.git');
  if(!fs.existsSync(entry))return;
  if(fs.statSync(entry).isDirectory())return entry;
  const match=/^gitdir: (.+)$/.exec(fs.readFileSync(entry,'utf8').trim());
  if(!match)throw new GitPaused('unavailable');
  return path.resolve(root,match[1]);
}

// REBASE_HEAD can survive a completed rebase. The two state directories indicate active work.
const operations=['index.lock','HEAD.lock','MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD',
  'rebase-merge','rebase-apply','sequencer','BISECT_START'];
function checkLocks(dir:string) {
  if(operations.some(name=>fs.existsSync(path.join(dir,name))))throw new GitPaused('busy');
}

// Never refresh the real index or take a Git lock. Ignore ordinary staged changes.
export function worktreeIdentity(root:string, statusOnly=false):string {
  try {
    const dir=gitDir(root);
    if(!dir)return ''; // New workspaces have no repository before their first export.
    // During a conflicted merge the index tells the user what to resolve.
    // Only show "waiting" after the last unmerged entry has been staged.
    if(fs.existsSync(path.join(dir,'index.lock')))throw new GitPaused('busy');
    // Avoid scanning unrelated tracked files on slow shared folders.
    const opts={cwd:root,encoding:'utf8' as const,timeout:5000,maxBuffer:16*1024*1024};
    const conflicts=execFileSync(gitExecutable(),['--no-optional-locks','ls-files','--unmerged','-z'],{...opts,stdio:'pipe'});
    if(conflicts)throw new GitPaused('conflict');
    if(statusOnly) { checkLocks(dir); return ''; }
    const ref=fs.readFileSync(path.join(dir,'HEAD'),'utf8').trim();
    const head=spawnSync(gitExecutable(),['rev-parse','--verify','--quiet','HEAD'],opts);
    checkLocks(dir);
    if(head.error || (head.status!==0 && !(head.status===1 && ref.startsWith('ref: ') && !head.stderr)))
      throw new GitPaused('unavailable');
    return ref+'\n'+head.stdout.trim();
  } catch(err) {
    if(err instanceof GitPaused)throw err;
    const failure=new GitPaused('unavailable');
    if(err instanceof Error)failure.message+=' '+err.message;
    throw failure;
  }
}

export function hasMarkers(text:string) {
  return /^[ \t]*(?:<{7,}|>{7,}|\|{7,}|={7,})(?:\s|$)/m.test(text);
}

export function checkMarkers(text:string) {
  if(hasMarkers(text))throw new GitPaused('markers');
}

export function fingerprint(value:unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function snapshot(root:string,files:Map<string,string>) {
  const head=worktreeIdentity(root);
  const names=new Set<string>();
  for(const [name,text] of files) {
    checkMarkers(text);
    const key=name.toLowerCase();
    if(names.has(key))throw new GitPaused('ambiguous');
    names.add(key);
  }
  return fingerprint([head,[...files]]);
}
