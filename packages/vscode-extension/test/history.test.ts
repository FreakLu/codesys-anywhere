import {expect,it} from 'vitest';
import {GitBaselineStore} from '@codesys-anywhere/core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readHistory,readBlob} from '../src/history';

it('reads actual parent and child ST blobs including Unicode paths and deletion',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cds-history-'));
  try {
    const store=new GitBaselineStore(root);
    const file='src/测试 A.st';
    const timestamp=new Date().toISOString();
    store.writeFullBaseline(new Map([[file,'a'],['src/B.st','b'],['.codesys-anywhere/state.json','{}']]),{timestamp,note:'Initial CODESYS Anywhere baseline'});
    store.updatePartialBaseline(new Map([[file,'c']]),{timestamp,note:'Sync +1↑ +0↓ +0⇄'});
    store.updatePartialBaseline(new Map([[file,null]]),{timestamp,note:'Resolved conflict (delete) A'});
    const [del,edit,first]=await readHistory(root,'src');
    expect(first.files).toHaveLength(2);
    expect(edit.kind).toBe('VS Code → CODESYS');
    expect(edit.files[0]).toMatchObject({file,added:1,removed:1});
    expect(await readBlob(root,edit.files[0].before)).toBe('a');
    expect(await readBlob(root,edit.files[0].after)).toBe('c');
    expect(await readBlob(root,del.files[0].after)).toBe('');
    expect(del.kind).toBe('Conflict resolved');
    expect(store.getBaselineCommitSha()).toBe(del.sha);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
