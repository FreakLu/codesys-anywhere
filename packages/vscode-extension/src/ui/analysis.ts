import {randomBytes} from 'node:crypto';
import {tr} from './language';
import {esc} from './telemetryRenderer';

export type Query = {mode:string; term:string; scope:string; offset:number};
type Evidence = {file?:string; line?:number; name?:string; access?:string; expression?:string; depth?:number;
  inputs?:string[]; conditions?:string[]; precedingBranches?:string[]; type?:string; version?:string;
  path?:string; chain?:string[]; parameter?:{name:string; referenceValue?:string; status:string}};
export type Page = {items:Evidence[]; total:number; nextOffset:number|null; capturedAt:string;
  resolution?:string; declaration?:Evidence; multipleWriterCandidates?:boolean; coverage?:string;
  valueReview?:{key:string;values:string[]}[];valueReviewTruncated?:boolean;issues?:unknown[]};

const modes:Record<string,string>={upstream:'Upstream',downstream:'Downstream',references:'Reads and writes'};
export function requestFor(q:Query, library:boolean) {
  if(typeof q.term!=='string'||typeof q.scope!=='string'||!Number.isSafeInteger(q.offset)||q.offset<0)
    throw Error('Invalid query');
  const common={offset:q.offset,limit:25};
  if(library)return {command:'parameters',args:{...common,query:q.term.trim()}};
  if(!q.term.trim()||!Object.hasOwn(modes,q.mode))throw Error('Invalid variable query');
  return {command:q.mode==='references'?'references':'trace',args:{...common,variable:q.term.trim(),
    ...(q.scope.trim()?{scope:q.scope.trim()}:{}),...(q.mode==='references'?{}:{direction:q.mode})}};
}

export function analysisHtml(q:Query,page?:Page,dirty=0) {
  const nonce=randomBytes(16).toString('hex');
  const lib=q.mode==='parameters';
  const title=tr(lib?'Library parameters':'Trace variable');
  const code=(s:unknown)=>'<code>'+esc(String(s??'—'))+'</code>';
  const warning=(s:string)=>'<p class="warn">'+esc(s)+'</p>';
  const list=(label:string,values?:string[])=>values?.length?
    '<div class="pair"><span>'+tr(label)+'</span><div>'+values.map(code).join(' · ')+'</div></div>':'';
  const ambiguous=page?.resolution==='ambiguous';
  const rows=page?.items.map((r,i)=>{
    if(lib)return '<div class="row"><div><strong>'+esc(r.parameter?.name||r.name||'—')+'</strong><small>'+
      esc([r.path,...(r.chain||[])].filter(Boolean).join(' → '))+'</small></div>'+code(r.version)+
      (r.parameter?.status==='read'&&r.parameter.referenceValue!=null?code(r.parameter.referenceValue):tr('Unavailable'))+'</div>';
    const location=esc(r.file)+':'+esc(r.line);
    if(ambiguous)return '<button type="button" class="pick" data-scope="'+esc(r.file)+'">'+location+' · '+esc(r.type)+'</button>';
    return '<details '+(i===0?'open':'')+'><summary class="row"><div>'+code(r.expression||r.name)+
      '<small>'+location+'</small></div><span>'+esc(tr(r.access||''))+'</span>'+code(r.depth)+'</summary>'+
      '<div class="more">'+list('Inputs',r.inputs)+list('Conditions',r.conditions)+list('Earlier branches',r.precedingBranches)+
      '<button type="button" data-open="'+i+'">'+tr('Open source')+' · '+location+'</button></div></details>';
  }).join('');
  const headings=lib?['Parameter and reference path','Version','Reference value']:['Expression and source','Access','Depth'];
  const hint=lib?'Values belong to individual references. The compiled value is unknown.':
    'Saved ST only. Members and indices are grouped by root. Results show possible dependencies, not runtime values.';
  return `<!doctype html><html><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
  <style nonce="${nonce}">
  body{margin:0 auto;padding:20px;max-width:1050px;line-height:1.5;overflow-wrap:anywhere;--line:var(--vscode-panel-border,#393c44);--muted:var(--vscode-descriptionForeground)}
  h1{font-size:1.25em;margin:0}header,footer,form{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  header,footer{justify-content:space-between}header{border-bottom:1px solid var(--line);padding-bottom:12px}
  form{margin-top:18px}input,select,button{font:inherit;color:inherit;padding:5px 9px;border:1px solid var(--vscode-contrastBorder,transparent)}
  input,select{background:var(--vscode-input-background);color:var(--vscode-input-foreground);min-width:0}
  input{flex:1 1 160px}select{background:var(--vscode-dropdown-background,var(--vscode-input-background))}
  button,summary{cursor:pointer}button{color:var(--vscode-textLink-foreground);background:none}
  button[type=submit]{background:var(--vscode-button-background);color:var(--vscode-button-foreground);padding-inline:18px}
  button:disabled{opacity:.6}button:hover,summary:hover{background-color:var(--vscode-list-hoverBackground)}
  :focus-visible{outline:1px solid var(--vscode-focusBorder)}p{margin:10px 0}
  small,.labels,p,footer,.pair span{color:var(--muted)}small{display:block;font-size:.94em}
  .warn{color:var(--vscode-editorWarning-foreground,#edb965)}
  .row{display:grid;grid-template-columns:minmax(0,1fr) minmax(72px,16%) minmax(65px,16%);align-items:baseline;gap:10px;padding:10px 6px;border-bottom:1px solid var(--line)}
  .labels{font-size:.93em;margin-top:16px}.row>:last-child{text-align:right}
  summary{list-style:none}summary div:before{content:'›';display:inline-block;margin-right:9px;font-weight:bold}
  details[open] summary div:before{transform:rotate(90deg)}summary small{padding-left:14px}
  details[open] summary{background:var(--vscode-list-inactiveSelectionBackground)}
  .more{padding:10px 20px;border-bottom:1px solid var(--line)}.more button,.pick{padding-left:0;text-align:left;display:block}
  .pair{display:grid;grid-template-columns:minmax(85px,20%) 1fr;margin:4px 0;gap:8px}
  code{font-family:var(--vscode-editor-font-family,monospace);white-space:pre-wrap}
  footer{margin-top:14px}@media(max-width:480px){body{padding:12px}.row{grid-template-columns:1fr auto auto;font-size:.92em;gap:5px}.row>:first-child{grid-column:1/-1}.row>:last-child{grid-column:3}.pair{display:block}.labels{display:none}}
  </style></head><body>
  <header><h1>${title}</h1><small>${tr('READ ONLY')}${page?' · '+esc(page.capturedAt):''}</small></header>
  <form>
    <input name="term" aria-label="${title}" placeholder="${tr(lib?'Parameter or library name':'Variable or POU.variable')}" value="${esc(q.term)}" ${lib?'':'required'}>
    ${lib?'':`<input name="scope" aria-label="${tr('Scope')}" placeholder="${tr('POU or file (optional)')}" value="${esc(q.scope)}">
    <select name="mode" aria-label="${tr('Direction')}">${Object.entries(modes).map(([m,label])=>'<option value="'+m+'" '+(q.mode===m?'selected':'')+'>'+tr(label)+'</option>').join('')}</select>`}
    <button type="submit">${tr(lib?'Read parameters':'Trace')}</button>
  </form>
  <p>${tr(hint)}</p><p role="status"></p><main>
  ${dirty&&!lib?warning(tr('Unsaved editors excluded')+' · '+dirty):''}
  ${page?.coverage&&page.coverage!=='ok'&&page.coverage!=='empty'?warning(tr('Incomplete snapshot. Check Library Manager in CODESYS.')):''}
  ${page?.issues?.length?warning(tr('Read issues')+' · '+page.issues.length):''}
  ${page?.valueReview?.map(d=>warning(tr('Different reference values')+' · '+d.key+' · '+d.values.join(' / '))).join('')||''}
  ${page?.valueReviewTruncated?warning(tr('Narrow your search to see more differences.')):''}
  ${page?.multipleWriterCandidates?warning(tr('Multiple possible writes')):''}
  ${page?.declaration?'<p>'+tr('Declaration')+' · '+code(page.declaration.name)+' · '+esc(page.declaration.file)+':'+esc(page.declaration.line)+'</p>':''}
  ${ambiguous?warning(tr('Select a declaration to narrow the search.')):''}
  ${page&&!rows?'<p>'+tr(page.resolution==='not-found'?'Declaration not found. Check the name and scope.':'No matches. Try a broader search.')+'</p>':''}
  ${rows&&!ambiguous?'<div class="row labels">'+headings.map(h=>'<span>'+tr(h)+'</span>').join('')+'</div>':''}
  ${rows||''}
  ${page?`<footer><span>${page.items.length?q.offset+1:0}–${q.offset+page.items.length} / ${page.total}</span>
  ${q.offset?'<button data-offset="0">'+tr('First page')+'</button>':''}
  ${page.nextOffset!=null?'<button data-offset="'+page.nextOffset+'">'+tr('Next page')+'</button>':''}</footer>`:''}
  </main><script nonce="${nonce}">
  const api=acquireVsCodeApi(),form=document.querySelector('form'),statusLine=document.querySelector('[role=status]');
  function send(offset=0){
    if(!form.reportValidity())return;
    const fields=Object.fromEntries(new FormData(form));
    document.querySelector('main').hidden=true;
    statusLine.textContent=${JSON.stringify(tr('Reading…'))};
    document.querySelectorAll('button,input,select').forEach(b=>b.disabled=true);
    api.postMessage({...fields,offset});
  }
  form.onsubmit=e=>{e.preventDefault();send()};
  form.oninput=()=>{document.querySelector('main').hidden=true;statusLine.textContent=''};
  document.querySelectorAll('[data-offset]').forEach(b=>b.onclick=()=>send(Number(b.dataset.offset)));
  document.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>api.postMessage({open:Number(b.dataset.open)}));
  document.querySelectorAll('[data-scope]').forEach(b=>b.onclick=()=>{form.elements.scope.value=b.dataset.scope;send()});
  window.onmessage=e=>{if(!e.data?.error)return;statusLine.textContent=e.data.error;document.querySelectorAll('button,input,select').forEach(b=>b.disabled=false)};
  </script></body></html>`;
}
