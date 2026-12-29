import {actionEntries} from './actionsView';
import {historyCss} from './historyView';
import {ObjectTreeNode} from './ui/objectTreeModel';
import {tr} from './ui/language';
import {esc} from './ui/telemetryRenderer';

const choices = [...actionEntries(false).entries,...actionEntries(true).entries,...actionEntries(true).advanced];
export const sidebarCommands = new Set(choices.map(c=>c[2]).filter(Boolean));

const arrow = '<svg class="arrow" viewBox="0 0 16 16"><path d="M6 3l5 5-5 5"/></svg>';
function section(id:string,title:string,body:string,tools='') {
  return `<section><div class="heading"><button class="toggle" aria-controls="${id}" aria-expanded="${id==='objects'}">${arrow}<b>${tr(title)}</b></button>${tools}</div>
    <div id="${id}" class="pane" ${id==='objects'?'':'hidden'}>${body}</div></section>`;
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
  return entries.map(e=>e[2]?button(e):`<details><summary>${tr(e[0])}</summary>${advanced.map(button).join('')}</details>`).join('');
}

export function sidebar(nodes:ObjectTreeNode[],icon:(key:string)=>string) {
  const tools = [['createObject','New CODESYS project object','M8 2v12M2 8h12'],
    ['search','Find ST object','M12 7a5 5 0 1 1-10 0 5 5 0 1 1 10 0m-1 4 4 4']]
    .map(([cmd,title,d])=>`<button class="tool" data-command="${cmd}" title="${tr(title)}" aria-label="${tr(title)}"><svg viewBox="0 0 16 16"><path d="${d}"/></svg></button>`).join('');
  return section('objects','Project objects',nodes.map(n=>row(n,icon)).join('') || '<p>'+tr('Sync to load project objects.')+'</p>',tools)
    +section('history','Sync history',tr('Loading history…'))
    +section('checks','Project checks',list(false))+section('tools','Tools and settings',list(true));
}

export const sidebarCss = `
body:has(section){padding:0;display:flex;flex-direction:column;height:100vh;overflow:hidden}
body:has(section) main{padding:3px 10px;max-height:55vh;overflow:auto;flex:none}
nav{overflow:auto;--bg:var(--vscode-sideBar-background)}
.heading,.line,nav button{display:flex;align-items:center;min-width:0;gap:4px}
.heading{background:var(--vscode-sideBarSectionHeader-background);color:var(--vscode-sideBarSectionHeader-foreground);
  border-top:1px solid var(--vscode-sideBarSectionHeader-border,transparent);padding:0 7px 0 4px}
.heading .toggle,.file,.line .toggle:has(img){flex:1;min-width:0}
.heading .toggle{font-size:.93em;min-height:26px;text-align:left}
.toggle[aria-expanded=true] .arrow{transform:rotate(90deg)}
.tool{padding:2px}
.tool:hover{background:var(--vscode-toolbar-hoverBackground)}
.pane{overflow:auto;max-height:44vh}
#objects{max-height:max(84px,calc(100vh - var(--projectHeight,160px) - 116px))}
nav:has(section:not(:first-child) .pane:not([hidden])) #objects{max-height:30vh}
.branch{padding-left:12px}
.line{padding:0 6px;gap:0}
.line button,.entry,nav summary{min-height:23px;padding-block:0}
.line img{height:16px;width:16px}
.leaf{padding-left:18px}
.line span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.line small{color:var(--vscode-descriptionForeground)}
.line:hover,.entry:hover,nav summary:hover{background:var(--vscode-list-hoverBackground)}
.line:focus-within{background:var(--vscode-list-inactiveSelectionBackground)}
.entry,nav summary{padding-left:22px;text-align:left;cursor:pointer;width:100%;box-sizing:border-box}
nav details .entry{padding-left:34px}
nav p{padding:0 12px}
#history{ ${historyCss} }
#history svg{width:36px;height:24px;stroke-width:1}
#history button{border:none}
`;

export const sidebarScript = `
const nav=document.querySelector('nav');
if(nav){
  const state=api.getState()||{};
  if(state.session!==nav.dataset.session){
    state.session=nav.dataset.session;
    state.objects=true;
    state.scroll=0;
  }
  const save=()=>api.setState(state);
  save();
  const historyPane=document.getElementById('history');
  const loadHistory=()=>api.postMessage({command:'history',visible:!historyPane.hidden});
  new ResizeObserver(([entry])=>nav.style.setProperty('--projectHeight',Math.ceil(entry.target.offsetHeight)+'px')).observe(document.querySelector('main'));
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
  const objects=document.getElementById('objects');
  objects.scrollTop=state.scroll||0;
  objects.onscroll=()=>{state.scroll=objects.scrollTop;save()};
  window.addEventListener('message',({data})=>{
    if(data.command!=='records')return;
    historyPane.innerHTML=data.html;
    for(const d of historyPane.querySelectorAll('details')){
      d.open=!!state[d.id];
      d.ontoggle=()=>{state[d.id]=d.open;save()};
    }
    for(const b of historyPane.querySelectorAll('button')) b.onclick=()=>api.postMessage({command:'diff',sha:b.parentElement.id,index:Number(b.dataset.file)});
  });
}
`;
