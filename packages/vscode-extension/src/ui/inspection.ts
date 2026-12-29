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
type Row=Record<string,unknown>;
const columns:Record<string,string[]>={
  libraries:['Reference','Namespace','Version','Direct dependencies'],
  tasks:['Task','Interval','Program calls'],
  devices:['Device','Type','Version'],buses:['Interface','Role','Module type'],
  io:['Variable','Manual IEC address','Automatic IEC address'],
  parameters:['Parameter','Value','Bit size']
};
function valueHtml(value:unknown):string {
  if(value==null)return esc(tr('Unavailable'));
  if(Array.isArray(value))return value.length
    ? '<ol>'+value.map(v=>'<li>'+valueHtml(v)+'</li>').join('')+'</ol>'
    : '<span class="dim">'+tr('No entries returned')+'</span>';
  if(typeof value==='object')return fields(value as Row);
  return '<code>'+esc(String(value)||'—')+'</code>';
}
function fields(row:Row) {
  const entries=Object.entries(row);
  if(!entries.length)return '';
  return '<dl>'+entries.map(([key,v])=>
    '<dt title="'+esc(key)+'">'+caption(key)+'</dt><dd>'+valueHtml(v)+'</dd>').join('')+'</dl>';
}
function dependencies(items:unknown) {
  if(!Array.isArray(items))return '';
  const names=items.map(item=>typeof item==='object' && item!==null ? item.name : item);
  return `<div class="deps"><h3>${tr('Direct dependencies')} · ${names.length}</h3>
    ${names.length?'<ul>'+names.map(name=>'<li>'+valueHtml(name)+'</li>').join('')+'</ul>':
      '<span class="dim">'+tr('No entries returned')+'</span>'}</div>`;
}
function record(key:string,row:Row,i:number) {
  const leaf=String(row.path||'').split(/[\\/]/).pop();
  const calls=Array.isArray(row.calls)?row.calls.join(' → '):'';
  const timing=[row.interval,row.interval_unit].filter(v=>v!=null).join(' ');
  const summary:Record<string,unknown[]>={
    project:[row.title||leaf,row.get_compilerversion,row.version],
    tasks:[leaf,timing,calls],
    libraries:[row.name||row.title,row.namespace,row.version,Array.isArray(row.dependencies)?row.dependencies.length:null],
    devices:[leaf,row.type,row.version],buses:[row.interface_name||row.connector_id,row.connector_role,row.module_type],
    io:[row.variable||leaf,row.manual_iec_address,row.automatic_iec_address],
    parameters:[row.visible_name||row.identifier,row.value,row.bit_size]
  };
  const cells=summary[key];
  if(!cells[0])cells[0]=key==='libraries'?tr('Unavailable'):leaf||'#'+(i+1);
  const {dependencies:deps,...data}=row;
  const info=key==='libraries'?fields(data)+dependencies(deps):fields(row);
  return `<details class="record" ${i===0 && ['project','tasks'].includes(key)?'open':''}>
    <summary class="grid">${cells.map((cell,j)=>{
      const text=cell==null||cell===''?'—':String(cell);
      return '<span title="'+esc(text)+'" data-label="'+esc(tr(columns[key]?.[j]||''))+'">'+esc(text)+'</span>';
    }).join('')}</summary><div class="more">${info}</div></details>`;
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
    nav.push(`<button data-key="${key}" aria-pressed="${active}" title="${esc(status)}">${title}
      <span>${gap?'<i class="gap" aria-label="'+esc(status)+'">△</i>':''}${part.items.length|| (part.status==='empty'?'0':'—')}</span></button>`);
    const note=key==='tasks'?tr('Candidate files are name matches in the workspace map. Verify the application and call order in CODESYS.')
      :key==='parameters'?tr('Only selected numeric bus settings expose values.'):key==='libraries'?tr('References retain their original names. A dash means the field was not returned.'):'';
    const headings=columns[key];
    sections.push(`<section id="${key}" ${active?'':'hidden'}>
      <div class="title"><h2>${title}</h2><small class="${gap?'gap':''}">${esc(status)}</small></div>
      <details class="coverage"><summary class="${gap?'gap':'dim'}">${gap?tr('Read issues')+' · '+part.issues.length:tr('Manual review')}</summary>
        <p>${esc(tr(part.manual))}</p>${part.issues.length?valueHtml(part.issues):''}</details>
      ${note?'<p class="dim">'+note+'</p>':''}
      ${headings && part.items.length?'<div class="grid headings">'+headings.map(h=>'<span>'+tr(h)+'</span>').join('')+'</div>':''}
      ${part.items.length?'<p class="none" hidden>'+tr('No matches in this section. Clear the filter to see all records.')+'</p>':''}
      ${part.items.map((row,i)=>record(key,row,i)).join('')}
    </section>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
    <style nonce="${nonce}">
    body{--edge:var(--vscode-panel-border,color-mix(in srgb,currentColor 14%,transparent));--dim:var(--vscode-descriptionForeground);max-width:1200px;margin:auto;padding:16px 22px;overflow-wrap:anywhere;line-height:1.5}
    h1,h2,h3,p,dl{margin:0}h1{font-size:1.25em}h2{font-size:1.12em}h3{font-size:1em}
    header,.title{display:flex;align-items:baseline;gap:6px 14px;flex-wrap:wrap}
    header{padding-bottom:12px;border-bottom:1px solid var(--edge)}header small{margin-left:auto}
    header details{flex-basis:100%}
    small,.dim,dt,button span,.headings{color:var(--dim);font-size:.95em}
    .gap{color:var(--vscode-editorWarning-foreground)}i{font-style:normal;margin-right:7px}
    .layout{display:grid;grid-template-columns:184px minmax(0,1fr);gap:20px;margin-top:16px}
    nav{align-self:start;position:sticky;top:10px}main{container-type:inline-size}
    button,input{font:inherit;color:inherit;border:1px solid transparent;background:none;padding:6px 9px}
    button{cursor:pointer;display:flex;justify-content:space-between;gap:6px;width:100%;text-align:left}
    button span{font-variant-numeric:tabular-nums}
    button:hover,summary:hover{background:var(--vscode-list-hoverBackground)}
    button[aria-pressed=true]{background:var(--vscode-list-inactiveSelectionBackground);border-left:2px solid var(--vscode-focusBorder);font-weight:600}
    input::placeholder{color:var(--vscode-input-placeholderForeground,var(--dim))}
    input{width:100%;box-sizing:border-box;background:var(--vscode-input-background);color:var(--vscode-input-foreground);border-color:var(--vscode-input-border,transparent)}
    :focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:-1px}
    .title{margin-top:14px}.coverage{margin:5px 0}.coverage p{padding-left:18px}
    summary{cursor:pointer;list-style:none}summary::before{content:"";width:6px;height:6px;border:solid currentColor;border-width:0 1.5px 1.5px 0;display:inline-block;transform:rotate(-45deg);margin:0 9px 2px 2px}
    details[open]>summary::before{transform:rotate(45deg)}
    .record{border-bottom:1px solid var(--edge)}
    .record[open]>summary{background:var(--vscode-list-inactiveSelectionBackground)}
    .grid{display:grid;grid-template-columns:12px minmax(0,1.5fr) minmax(0,1fr) minmax(0,1fr);align-items:center;padding:7px 6px;column-gap:8px}
    #libraries .grid{grid-template-columns:12px minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) minmax(112px,1fr)}
    #libraries .grid span:last-child{text-align:right;padding-right:4px}
    .grid span{min-width:0;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;font-variant-numeric:tabular-nums}
    .headings span{white-space:normal}
    .grid span:first-child{font-weight:600}
    .headings{margin-top:10px;border-bottom:1px solid var(--edge)}.headings::before{content:""}
    .more{padding:10px 10px 14px 26px}
    dl{display:grid;grid-template-columns:minmax(100px,145px) minmax(0,1fr);gap:4px 12px}
    code{font-family:var(--vscode-editor-font-family,monospace);font-size:.96em;white-space:pre-wrap}
    dd{margin:0}ol{margin:0;padding-left:18px}
    .deps h3{margin:10px 0 4px}
    .deps ul{margin:0;padding:0;list-style:none;column-gap:14px;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr))}
    .deps li{break-inside:avoid;padding:2px 0 2px 11px;border-left:1px solid var(--edge)}
    .match{background:var(--vscode-editor-findMatchHighlightBackground)}
    .none,[role=status]:not(:empty){margin-top:10px}
    @media(max-width:760px){body{padding:12px}.layout{display:block}nav{display:flex;flex-wrap:wrap;position:static;margin-bottom:10px}button{width:auto}}
    @container(max-width:540px){
      .headings{display:none}summary.grid,#libraries summary.grid{grid-template-columns:12px minmax(0,1fr);row-gap:2px}
      .grid span{grid-column:2}.grid span:not(:first-child){color:var(--dim);font-size:.93em}
      .grid span:not(:first-child):not([data-label=""])::before{content:attr(data-label)' · '}
      #libraries .grid span:last-child{text-align:left}
      .more{padding-left:12px}dl{display:block}dd{margin-bottom:6px}
    }
    </style></head><body>
    <header><h1>${esc(project||tr('Project configuration'))}</h1>
      <small>${esc(report.source)} · ${esc(report.capturedAt)} · ${tr('READ ONLY')}</small>
      <details class="dim"><summary>${tr('Snapshot details')}</summary>${esc(report.projectPath)}<p>${tr('Snapshot only. Run again to refresh.')}</p></details>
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
          if(!row.hidden && row.querySelector('.deps')){
            for(const item of row.querySelectorAll('.deps li')){
              const hit=q && item.textContent.toLowerCase().includes(q);
              item.classList.toggle('match',!!hit);
            }
          }
          if(!row.hidden)visible++;
        }
        const none=section.querySelector('.none');
        if(none)none.hidden=visible>0;
        status.textContent=q && rows.length ? visible+' / '+rows.length : '';
      }
    }
    const filters=new Map();
    for(const b of buttons)b.onclick=()=>{
      const previous=sections.find(item=>!item.section.hidden);
      if(previous)filters.set(previous.section.id,input.value);
      input.value=filters.get(b.dataset.key)||'';
      for(const item of buttons)item.setAttribute('aria-pressed',String(item===b));
      for(const {section} of sections)section.hidden=section.id!==b.dataset.key;
      filter();
      window.scrollTo(0,0);
    };
    input.oninput=filter;
    filter();
    </script></body></html>`;
}
