import {describe,it,expect} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readDialog,requestDialogChoice,dialogStatus,subscribeDialogs} from '../src/transport/dialogTransport';

function fixture() {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ca-dialog-'));
  const session='a'.repeat(32),ticket='b'.repeat(32);
  const dir=path.join(root,'.codesys-anywhere','transport','dialogs');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'..','agent-heartbeat.json'),JSON.stringify({
    pid:42,dialogSession:session,timestamp:Date.now()/1000-30
  }));
  const binding={root,pid:42,session};
  const publish=(patch:Record<string,unknown>={})=>fs.writeFileSync(path.join(dir,session+'.json'),JSON.stringify({
    v:1,session,pid:42,ticket,kind:'simple',at:Date.now(),
    view:{title:'提示',message:'操作完成',buttons:['详情','关闭']},...patch
  }));
  publish();
  return {binding,publish,ticket,dir,clean:()=>fs.rmSync(root,{recursive:true,force:true})};
}

describe('independent IDE dialog transport',()=>{
  it('works during a stale main heartbeat but sends no private content to an agent',()=>{
    const {binding,clean}=fixture();
    try {
      expect(dialogStatus(binding.root)).toEqual({bridgeFresh:false,monitor:'ready',blocked:true,buttonCount:2,
        kind:'simple',requiresNative:false,readOnly:true});
      expect(readDialog(binding)?.view?.message).toBe('操作完成');
    } finally {clean();}
  });
  it('rejects stale, mismatched, ambiguous and unsupported selections without writing',async()=>{
    const {binding,ticket,dir,publish,clean}=fixture();
    try {
      for(const patch of [{at:Date.now()-7000},{pid:43},{session:'e'.repeat(32)},{at:Date.now()+5000}]) {
        publish(patch);expect(readDialog(binding)).toBeUndefined();
      }
      publish({view:{title:'x',message:'y',buttons:['OK','OK']}});
      expect(readDialog(binding)?.kind).toBe('blocked');
      expect(await requestDialogChoice(binding,ticket,'pick0')).toBe(false);
      publish();
      expect(await requestDialogChoice(binding,'c'.repeat(32),'pick0')).toBe(false);
      expect(await requestDialogChoice(binding,ticket,'pick4')).toBe(false);
      expect(await requestDialogChoice(binding,ticket,'dismiss')).toBe(false);
      expect(fs.readdirSync(dir)).toEqual([binding.session+'.json']);
    } finally {clean();}
  });
  it('binds an indexed choice to one snapshot and checks the returned request id',async()=>{
    const {binding,ticket,dir,publish,clean}=fixture();
    try {
      expect(subscribeDialogs(binding)).toBe(true);
      const reply=requestDialogChoice(binding,ticket,'pick1');
      const [id,key,when,action]=fs.readFileSync(path.join(dir,binding.session+'.request'),'utf8').split(' ');
      expect(key).toBe(ticket);expect(action).toBe('pick1');expect(+when).toBeGreaterThan(0);
      publish({kind:'blocked',ticket:'e'.repeat(32),reply:{id,result:'changed'}});
      expect(await reply).toBe(true);
      expect(dialogStatus(binding.root).requiresNative).toBe(true);
    } finally {clean();}
  });
});
