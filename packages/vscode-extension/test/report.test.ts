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

it('renders Bridge three-version status, reload instructions, and Git guidance cleanly in capabilities report', () => {
  configureLanguage('zh-CN');
  try {
    const html = renderReport('capabilities', {
      online: true,
      ide: '3.5.15.0',
      bridge: '0.6.0',
      stWriteEligible: true,
      bridgeStatus: {
        state: 'restart_required',
        clientVersion: '0.8.0',
        bundledVersion: '0.8.0',
        deployedVersion: '0.8.0',
        runningVersion: '0.6.0',
        deployedComplete: true,
        runningOnline: true,
        runningPid: 8888,
        protocolCompatible: true,
        runningProtocolVersion: 1,
        bundledProtocolVersion: 1,
        supportedProtocolRange: [1, 1],
        compatibilityReasons: [],
        missingRequiredCapabilities: [],
        missingOptionalCapabilities: [],
        writeAllowed: true,
        upgradeAvailable: false,
        reloadRequired: true,
        launchRequired: false,
        bridgeNewer: false,
        canAutoDowngrade: false,
        targetBridgeDir: '/ws/.codesys-anywhere/bridge',
        daemonScriptPath: '/ws/.codesys-anywhere/bridge/codesys_anywhere_daemon.py',
        launcherScriptPath: '/ws/.codesys-anywhere/bridge/start_codesys_daemon.bat',
        windowsDaemonScriptPath: 'Z:\\ws\\.codesys-anywhere\\bridge\\codesys_anywhere_daemon.py',
        reloadSteps: ['Run <script> in CODESYS'],
        nextStep: 'Reload Bridge in CODESYS',
      },
      git: {
        status: 'dubious_ownership',
        available: false,
        version: '2.47.0',
        platform: 'win32',
        repositoryPath: '//Mac/Home/ws',
        safeDirectoryCommand: "git config --global --add safe.directory '%(prefix)///Mac/Home/ws'",
        message: 'Git blocked this folder.',
        nextStep: 'Verify ownership.',
      },
    });
    expect(html).toContain('script-src \'nonce-');
    expect(html).toContain('需要在 CODESYS 中重新加载 Bridge');
    expect(html).toContain('复制重载脚本路径');
    expect(html).toContain('复制信任命令');
    expect(html).toContain('重新检测 Git');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script> in CODESYS');
  } finally {
    configureLanguage('en');
  }
});
