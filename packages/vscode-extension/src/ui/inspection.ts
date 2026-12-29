import {randomBytes} from 'node:crypto';
import type {Inspection} from '@codesys-anywhere/core';
import {tr} from './language';
import {esc} from './telemetryRenderer';

const titles:Record<string,string>={
  project:'Project',tasks:'Tasks and calls',libraries:'Libraries',devices:'Devices',
  buses:'Connectors',io:'I/O mappings',parameters:'Parameters',
};
const captions:Record<string,string>={
  get_compilerversion:'Compiler version',project_defines:'Project defines',kind_of_task:'Task type',
  programCandidates:'Program candidates by name',parameterMatches:'Parameters at the same path',
  manual_iec_address:'Manual IEC address',automatic_iec_address:'Automatic IEC address',
  connector_id:'Connector ID',connector_role:'Connector role',bit_size:'Bit size',
  interval_unit:'Interval unit',time_unit:'Time unit',is_placeholder:'Placeholder',
  visible_name:'Display name',module_type:'Module type',interface_name:'Interface name',
  calls:'Program calls',paths:'Candidate files',id:'ID',dependencies:'Direct dependencies'
};
function caption(key:string) {
  const label=tr(key);
  return esc(label!==key?label:tr(captions[key]||key.slice(0,1).toUpperCase()+key.slice(1)));
}
function valueHtml(value:unknown):string {
  if(value==null)return esc(tr('Unavailable'));
  if(Array.isArray(value))return value.length
    ? '<ol>'+value.map(v=>'<li>'+valueHtml(v)+'</li>').join('')+'</ol>'
    : '<span class="dim">'+tr('No entries returned')+'</span>';
  if(typeof value==='object')return fields(value as Record<string,unknown>);
  return esc(String(value)) || '—';
}
function fields(row:Record<string,unknown>) {
  return '<dl>'+Object.entries(row).map(([key,v])=>
    '<dt>'+caption(key)+'</dt><dd>'+valueHtml(v)+'</dd>').join('')+'</dl>';
}
function record(key:string,row:Record<string,unknown>,i:number) {
  const leaf=String(row.path||'').split(/[\\/]/).pop();
  const calls=Array.isArray(row.calls)?row.calls.join(' → '):'';
  const timing=[row.interval,row.interval_unit].filter(Boolean).join(' ');
  const summary:Record<string,unknown[]>={
    project:[row.title||leaf,row.get_compilerversion,row.version],
    tasks:[leaf,timing,calls],libraries:[row.name||row.title,row.version,row.company],
    devices:[leaf,row.type,row.version],buses:[row.interface_name||row.connector_id,row.connector_role,row.module_type],
    io:[row.variable||leaf,row.manual_iec_address,row.automatic_iec_address],
    parameters:[row.visible_name||row.identifier,row.value,row.bit_size?row.bit_size+' bit':'']
  };
  const [name,...info]=summary[key]||[];
  const secondary=info.filter(v=>v!==undefined && v!==null && v!=='').join(' · ');
  return `<details class="record" ${i===0 && ['project','tasks'].includes(key)?'open':''}>
    <summary><strong>${esc(String(name||leaf||'#'+(i+1)))}</strong>
      <span>${esc(secondary)}</span></summary>${fields(row)}</details>`;
}

export function inspectionHtml(report:Inspection,dirty:number,start='project'){
  const nonce=randomBytes(16).toString('hex');
  const keys=Object.keys(titles).filter(key=>Object.hasOwn(report.sections,key));
  const initial=keys.includes(start)?start:keys[0];
  const project=String(report.projectPath||'').split(/[\\/]/).pop();
  const nav:string[]=[],sections:string[]=[];
  for(const key of keys){
    const part=report.sections[key];
    const active=key===initial;
    const gap=!['ok','empty'].includes(part.status);
    const title=tr(titles[key]);
    const status=part.status==='ok'?tr('Read'):part.status==='empty'?tr('Confirmed empty'):
      part.status==='partial'?tr('Partial read'):part.status==='error'?tr('Read failed'):tr('Unavailable');
    nav.push(`<button data-key="${key}" aria-pressed="${active}">${title}
      <span class="${gap?'gap':''}">${gap?'! ':''}${part.items.length|| (part.status==='empty'?'0':'—')}</span></button>`);
    sections.push(`<section id="${key}" ${active?'':'hidden'}>
      <h2>${title} <small class="${gap?'gap':''}">${esc(status)}</small></h2>
      ${part.issues.length?`<details class="gap"><summary>${tr('Read issues')} · ${part.issues.length}</summary>${valueHtml(part.issues)}</details>`:''}
      <p class="dim">${tr('Manual review')} · ${esc(tr(part.manual))}</p>
      ${key==='tasks'?'<p>'+tr('Candidate files are name matches in the workspace map. Verify the application and call order in CODESYS.')+'</p>':''}
      ${key==='parameters'?'<p>'+tr('Only selected numeric bus settings expose values.')+'</p>':''}
      ${part.items.length?'<p class="none" hidden>'+tr('No matches in this section. Clear the filter to see all records.')+'</p>':''}
      ${part.items.map((row,i)=>record(key,row,i)).join('')}
    </section>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
    <style nonce="${nonce}">
    body{max-width:1120px;margin:auto;padding:20px;overflow-wrap:anywhere;line-height:1.55}
    h1{font-size:1.5em;margin:0}h2{font-size:1.2em;margin:0}
    small,.dim,dt,button span,summary span{color:var(--vscode-descriptionForeground);font-weight:400}
    small{margin-left:10px}.gap{color:var(--vscode-editorWarning-foreground)}
    header p{margin:4px 0}.layout{display:grid;grid-template-columns:200px minmax(0,1fr);gap:24px;margin-top:20px}
    nav{align-self:start;position:sticky;top:12px}
    button,input{font:inherit;color:inherit;border:1px solid transparent;background:none;padding:6px 9px}
    button{cursor:pointer;display:flex;justify-content:space-between;gap:12px;width:100%;text-align:left}
    button:hover,summary:hover{background:var(--vscode-list-hoverBackground)}
    button[aria-pressed=true]{background:var(--vscode-list-inactiveSelectionBackground);border-left:2px solid var(--vscode-focusBorder)}
    [role=status]:empty{display:none}
    input::placeholder{color:var(--vscode-input-placeholderForeground,var(--vscode-descriptionForeground))}
    input{margin-bottom:12px;width:100%;box-sizing:border-box;background:var(--vscode-input-background);color:var(--vscode-input-foreground);border-color:var(--vscode-input-border,transparent)}
    :focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:-1px}
    summary{padding:8px 3px;cursor:pointer}summary span{margin-left:12px}
    .record{border-top:1px solid var(--vscode-panel-border)}
    dl{display:grid;grid-template-columns:minmax(96px,28%) minmax(0,1fr);gap:4px 12px;margin:0 0 12px 16px}
    dd{margin:0;white-space:pre-wrap}dd dl{margin:0 0 6px}ol{margin:0;padding-left:20px}
    @media(max-width:740px){.layout{display:block}nav{display:flex;flex-wrap:wrap;position:static;margin-bottom:12px}button{width:auto}dl{display:block}dd{margin-bottom:6px}}
    </style></head><body>
    <header><h1>${esc(project||tr('Project configuration'))}</h1>
      <p class="dim">${esc(report.source)} · ${esc(report.capturedAt)} · ${tr('READ ONLY')}</p>
      <p>${esc(report.projectPath)}</p><p class="dim">${tr('Snapshot only. Run again to refresh.')}</p>
      ${dirty?'<p class="gap">'+tr('Unsaved editors excluded')+' · '+dirty+'</p>':''}
    </header>
    <div class="layout"><nav>${nav.join('')}</nav>
    <main><input type="search" aria-label="${tr('Filter configuration')}" placeholder="${tr('Filter by name, path, call or address')}">
      <p role="status" class="dim"></p>${sections.join('')}</main></div>
    <script nonce="${nonce}">
    const input=document.querySelector('input');
    const buttons=document.querySelectorAll('button[data-key]');
    const status=document.querySelector('[role=status]');
    const sections=[...document.querySelectorAll('section')].map(section=>({
      section,rows:[...section.querySelectorAll('.record')].map(row=>[row,row.textContent.toLowerCase()])
    }));
    function filter(){
      const q=input.value.trim().toLowerCase();
      for(const {section,rows} of sections){
        if(section.hidden)continue;
        let visible=0;
        for(const [row,text] of rows){
          row.hidden=!text.includes(q);
          if(!row.hidden)visible++;
        }
        const none=section.querySelector('.none');
        if(none)none.hidden=visible>0;
        status.textContent=q && rows.length ? visible+' / '+rows.length : '';
      }
    }
    for(const b of buttons)b.onclick=()=>{
      for(const item of buttons)item.setAttribute('aria-pressed',String(item===b));
      for(const {section} of sections)section.hidden=section.id!==b.dataset.key;
      filter();
      window.scrollTo(0,0);
    };
    input.oninput=filter;
    filter();
    </script></body></html>`;
}
