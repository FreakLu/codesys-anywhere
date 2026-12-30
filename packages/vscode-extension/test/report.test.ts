import {it,expect} from 'vitest';
import {configureLanguage,tr} from '../src/ui/language';
import {renderReport} from '../src/ui/report';
it('uses VS Code locale, escapes untrusted configuration and falls back to English',()=>{
  configureLanguage('zh-CN');
  const html=renderReport('inspect',{sections:{devices:{status:'partial',manual:'Review',issues:[],items:[{name:'<script>write()</script>'}]}}});
  expect(html).toContain('部分读取');
  expect(html).not.toContain('<script>');
  configureLanguage('fr-CA');
  expect(tr('OFFLINE')).toBe('OFFLINE');
});

import en from '../package.nls.json';
import zh from '../package.nls.zh-cn.json';
import manifest from '../package.json';

it('maps every command by ID, including destructive commands',()=>{
  expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
  for(const command of manifest.contributes.commands) {
    expect(command.title).toBe('%'+command.command+'%');
    expect(zh).toHaveProperty([command.command]);
  }
  expect(zh['codesysAnywhere.deleteObject']).toBe('删除 ST 对象');
  expect(zh['codesysAnywhere.acceptRemote']).toBe('保留 CODESYS 版本');
});

it('groups calls, watchdog settings and direct dependencies without raw JSON or active project text',()=>{
  const section={status:'partial',manual:'Verify in IDE',issues:['<img onerror=1>']};
  const html=renderReport('inspect',{source:'IDE',projectPath:'Example.project',sections:{
    tasks:{...section,items:[{path:'App/Cyclic',calls:['Main'],watchdog:{enabled:true},programCandidates:[{call:'Main',paths:['App/Main.st']}]}]},
    libraries:{...section,items:[{name:'<script>run()</script>',dependencies:[{name:'Base'}]}]},
    io:{...section,status:'empty',items:[],issues:[]}
  }},1,'tasks');
  expect(html).toContain('data-key="tasks" aria-pressed="true"');
  expect(html).toContain('App/Main.st');
  expect(html).toContain('Direct dependencies');
  expect(html).toContain('Confirmed empty');
  expect(html).toContain('Partial read');
  expect(html).toContain('script-src \'nonce-');
  expect(html).not.toContain('<img onerror');
  expect(html).not.toContain('<script>run');
  expect(html).not.toContain('{"enabled"');
  expect(html).toContain('Unsaved editors excluded');
});

it('keeps placeholder syntax and version gaps without repeating name labels in dependency lists',()=>{
  const html=renderReport('inspect',{sections:{libraries:{
    status:'partial',manual:'Library Manager',issues:['resolution unknown'],items:[
      {name:'#Demo',namespace:'Demo',dependencies:[{name:'#Child'},{name:'Leaf, * (Example)'}]}
    ]
  }}});
  expect(html).toContain('title="#Demo"');
  expect(html).toContain('data-label="Version">—');
  expect(html).toContain('<li><code>#Child</code></li>');
  expect(html).toContain('<li><code>Leaf, * (Example)</code></li>');
  expect(html).toContain('Direct dependencies · 2');
  expect(html).not.toContain('<li><dl>');
});

import {analysisHtml,requestFor} from '../src/ui/analysis';
const query={mode:'upstream',term:'Ready',scope:'Main.st',offset:0};
const page={capturedAt:'10:00',total:2,nextOffset:1};
it('limits the check panel to read-only signal and parameter commands',()=>{
  expect(requestFor(query,false)).toMatchObject({command:'trace',args:{direction:'upstream',scope:'Main.st'}});
  expect(requestFor({...query,mode:'references'},false).args).not.toHaveProperty('direction');
  expect(()=>requestFor({...query,mode:'sync'},false)).toThrow();
  expect(requestFor(query,true)).toMatchObject({command:'parameters',args:{query:'Ready'}});
});
it('keeps differing values visible beyond the first page and warns about coverage',()=>{
  const html=analysisHtml({...query,mode:'parameters'},{...page,coverage:'partial',
    valueReview:[{key:'Count',values:['8','2']}],
    items:[{chain:['App','<script>'],parameter:{name:'Count',status:'read',referenceValue:'8'}}]});
  expect(html).toContain('8 / 2');
  expect(html).toContain('compiled value is unknown');
  expect(html).toContain('Incomplete snapshot');
  expect(html).toContain('App → &lt;script&gt;');
  expect(html).toContain('data-offset="1"');
});
it('shows declaration choices, excludes dirty buffers and escapes ST in trace details',()=>{
  const html=analysisHtml(query,{...page,resolution:'ambiguous',items:[{file:'A.st',line:2}]},1);
  expect(html).toContain('data-scope="A.st"');
  expect(html).toContain('Unsaved editors excluded');
  expect(analysisHtml(query,{...page,items:[{expression:'<img>',conditions:['x < y']}]})).toContain('x &lt; y');
  expect(analysisHtml(query,{...page,items:[],resolution:'not-found'})).toContain('Declaration not found');
});
