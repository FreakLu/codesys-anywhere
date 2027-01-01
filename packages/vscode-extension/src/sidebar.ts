import {actionEntries} from './actionsView';
import {historyCss} from './historyView';
import {ObjectTreeNode} from './ui/objectTreeModel';
import {tr} from './ui/language';
import {esc} from './ui/telemetryRenderer';

const choices = [...actionEntries(false).entries,...actionEntries(true).entries,...actionEntries(true).advanced];
export const sidebarCommands = new Set([...choices.map(c=>c[2]).filter(Boolean), 'watchReplay']);

const arrow = '<svg class="arrow" viewBox="0 0 16 16"><path d="M6 3l5 5-5 5"/></svg>';
function section(id:string,title:string,body:string,tools='') {
  const expanded = id==='objects' || id==='history';
  return `<section><div class="heading"><button class="toggle" aria-controls="${id}" aria-expanded="${expanded}">${arrow}<b>${tr(title)}</b></button>${tools}</div>
    <div id="${id}" class="pane" ${expanded?'':'hidden'}>${body}</div></section>`;
}

function row(node:ObjectTreeNode,icon:(key:string)=>string):string {
  const folder=node.nodeType==='folder';
  const children=node.children.length>0;
  const attr=esc(JSON.stringify({webviewSection:node.contextValue,objectKey:node.id,preventDefaultContextMenuItems:true}));
  const label=`<img src="${esc(icon(node.iconKey))}" alt=""><span>${esc(node.label)}</span>`;
  const toggle=children?`<button class="toggle" aria-label="${esc(node.label)}" aria-expanded="${folder}" aria-controls="${esc(node.id)}">${arrow}${folder?label:''}</button>`:'';
  return `<div class="line" data-vscode-context="${attr}" title="${esc(node.tooltip)}">${toggle}${folder?'':`
    <button class="file ${children?'':'leaf'}" data-node="${esc(node.id)}">${label}<small>${esc(node.description)}</small></button>`}</div>
    ${children?`<div class="branch" id="${esc(node.id)}" ${folder?'':'hidden'}>${node.children.map(n=>row(n,icon)).join('')}</div>`:''}`;
}

function list(tools:boolean) {
  const {entries,advanced}=actionEntries(tools);
  const button=([name,,id]:typeof entries[number])=>`<button class="entry" data-command="${id}">${tr(name)}</button>`;
  return entries.filter(e=>!['simulationLogin','simulationLogout','liveWatch'].includes(e[2]||''))
    .map(e=>e[2]?button(e):`<details><summary>${tr(e[0])}</summary>${advanced.map(button).join('')}</details>`).join('');
}

export function sidebar(nodes:ObjectTreeNode[],icon:(key:string)=>string) {
  const tools = [['createObject','New CODESYS project object','M8 2v12M2 8h12'],
    ['search','Find ST object','M12 7a5 5 0 1 1-10 0 5 5 0 1 1 10 0m-1 4 4 4']]
    .map(([cmd,title,d])=>`<button class="tool" data-command="${cmd}" title="${tr(title)}" aria-label="${tr(title)}"><svg viewBox="0 0 16 16"><path d="${d}"/></svg></button>`).join('');
  return section('objects','Project objects',nodes.map(n=>row(n,icon)).join('') || '<p>'+tr('Sync to load project objects.')+'</p>',tools)
    +`<div class="split"><div role="separator" tabindex="0" aria-orientation="horizontal"
      aria-label="${tr('Resize project objects and history')}" title="${tr('Drag to resize · Double-click to reset')}"
      aria-controls="objects history" aria-valuemin="10" aria-valuemax="90"></div></div>`
    +section('history','Sync history',tr('Loading history…'))
    +section('checks','Project checks',list(false))+section('tools','Tools and settings',list(true));
}

export const sidebarCss = `
body:has(section){padding:0;display:flex;flex-direction:column;height:100vh;overflow:hidden}
body:has(section) main{padding:3px 10px;max-height:55vh;overflow:auto;flex:none}
nav{display:flex;flex-direction:column;flex:1;min-height:0;overflow:auto;--bg:var(--vscode-sideBar-background)}
.heading,.line,nav button{display:flex;align-items:center;min-width:0;gap:4px}
.heading{color:var(--vscode-sideBar-foreground,var(--vscode-foreground));
  background:transparent;
  border-top:1px solid var(--vscode-contrastBorder,color-mix(in srgb,currentColor 14%,transparent));padding:0 4px;flex:none}
.heading .toggle,.file,.line .toggle:has(img){flex:1;min-width:0}
.heading .toggle{padding:0;border:0;gap:5px;font-size:.93em;min-height:26px;text-align:left}
.toggle[aria-expanded=true] .arrow{transform:rotate(90deg)}
.tool{padding:2px}
.tool:hover{background:var(--vscode-toolbar-hoverBackground)}
section{display:contents}
.pane{overflow:auto;flex:none;max-height:26vh}
#objects,#history{min-height:58px;max-height:none}
#objects{flex:var(--share,62) 1 0px}
#history{flex:calc(100 - var(--share,62)) 1 0px}
.split{position:relative;flex:none;height:0;z-index:1}
nav:has(#history[hidden],#objects[hidden]) .split{display:none}
[role=separator]{position:absolute;top:-4px;left:0;right:0;height:9px;cursor:row-resize;touch-action:none;outline:none}
[role=separator]::before{content:"";display:block;margin-top:4px;height:1px;background:transparent}
[role=separator]:is(:hover,:focus-visible,.drag)::before{margin-top:3px;height:3px;background:var(--vscode-sash-hoverBorder,var(--vscode-focusBorder))}
nav:has(.drag){user-select:none}
.branch{padding-left:16px;position:relative}
.branch::before{content:"";position:absolute;left:12px;top:0;bottom:0;width:1px;pointer-events:none;
  background:color-mix(in srgb,var(--vscode-foreground) 13%,transparent)}
.branch:hover::before{background:var(--vscode-tree-indentGuidesStroke)}
.heading .arrow,.line .arrow{color:var(--vscode-descriptionForeground)}
.heading .toggle:hover{color:var(--vscode-textLink-foreground)}
.line button.file{padding-left:5px}
.line button.file.leaf{padding-left:21px}

.line{padding:0 4px;gap:0}
.line button{border:none;gap:5px}
.line button,.entry,nav summary{min-height:23px;padding-block:0}
.line img{height:16px;width:16px;flex:none}

.line span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.line small{margin-left:auto;padding-right:5px;font-size:.84em;color:var(--vscode-descriptionForeground)}
.line:hover,.entry:hover,nav summary:hover{background:var(--vscode-list-hoverBackground)}
.line:focus-within{background:var(--vscode-list-inactiveSelectionBackground)}
.entry,nav summary{padding-left:25px;text-align:left;cursor:pointer;width:100%;box-sizing:border-box}
nav details .entry{padding-left:37px}
nav p{padding:0 12px}
#history{ ${historyCss} }

#history button{border:none}
`;

export const sidebarScript = `
const nav=document.querySelector('nav');
if(nav){
  const state=api.getState()||{};
  if(state.session!==nav.dataset.session){
    state.session=nav.dataset.session;
    state.objects=true;
    state.history=true;
    state.historyScroll=0;
    state.scroll=0;
  }
  const save=()=>api.setState(state);
  save();
  const historyPane=document.getElementById('history');
  const loadHistory=()=>api.postMessage({command:'history',visible:!historyPane.hidden});
  const objects=document.getElementById('objects');
  const grip=nav.querySelector('[role=separator]');
  function resize(percent){
    state.share=Math.min(90,Math.max(10,Math.round(percent)));
    nav.style.setProperty('--share',state.share);
    grip.setAttribute('aria-valuenow',state.share);
  }
  function persist(){
    save();
    api.postMessage({command:'saveSplit',share:state.share});
  }
  resize(state.share||Number(nav.dataset.share)||62);
  let drag;
  grip.onpointerdown=e=>{
    if(e.button!==0 || drag) return;
    grip.setPointerCapture(e.pointerId);
    grip.classList.add('drag');
    drag={id:e.pointerId,y:e.clientY,height:objects.offsetHeight,total:objects.offsetHeight+historyPane.offsetHeight};
  };
  grip.onpointermove=e=>{
    if(drag && drag.id===e.pointerId && drag.total)
      resize(100*(drag.height+e.clientY-drag.y)/drag.total);
  };
  grip.onlostpointercapture=()=>{drag=undefined;grip.classList.remove('drag');persist()};
  grip.ondblclick=()=>{resize(62);persist()};
  grip.onkeydown=e=>{
    if(!['ArrowUp','ArrowDown','Home','End','Enter'].includes(e.key)) return;
    e.preventDefault();
    resize(({Home:10,End:90,Enter:62})[e.key]??state.share+(e.key==='ArrowUp'?-5:5));
    persist();
  };
  for(const button of nav.querySelectorAll('.toggle')){
    const key=button.getAttribute('aria-controls');
    const pane=document.getElementById(key);
    function expand(open){
      pane.hidden=!open;
      button.setAttribute('aria-expanded',String(open));
      if(key==='history') loadHistory();
    }
    if(typeof state[key]==='boolean') expand(state[key]);
    button.onclick=()=>{expand(pane.hidden);state[key]=!pane.hidden;save()};
    button.onkeydown=e=>{
      if(['ArrowLeft','ArrowRight'].includes(e.key) && pane.hidden===(e.key==='ArrowRight')) button.click();
    };
  }
  for(const b of nav.querySelectorAll('[data-node]')) b.onclick=()=>api.postMessage({command:'node',key:b.dataset.node});
  objects.scrollTop=state.scroll||0;
  objects.onscroll=()=>{state.scroll=objects.scrollTop;save()};
  window.addEventListener('message',({data})=>{
    if(data.command!=='records')return;
    historyPane.innerHTML=data.html;
    for(const d of historyPane.querySelectorAll('details')){
      d.open=!!state[d.id];
      d.ontoggle=()=>{state[d.id]=d.open;save()};
    }
    historyPane.scrollTop=state.historyScroll||0;
    historyPane.onscroll=()=>{state.historyScroll=historyPane.scrollTop;save()};
    for(const b of historyPane.querySelectorAll('button')) b.onclick=()=>api.postMessage({command:'diff',sha:b.parentElement.id,index:Number(b.dataset.file)});
  });
}
`;
