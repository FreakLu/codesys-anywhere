import { esc } from './telemetryRenderer';
import { tr } from './language';

export function watchMarkup(names: string[], project = false, replay = false, file = '', continuous = false, target?: 'device'|'simulation') {
  const t = (label: string) => esc(tr(label));
  return `<div class="watch">
    <div class="toolbar"><strong>${target==='device' ? 'PLC · ' : target==='simulation' ? t('Simulation')+' · ' : replay || continuous ? '' : 'SP15 · '}${replay ? esc(file) : project ? t('Project Watch') : 'WatchSimulation'}</strong>
      <span class="badge">${t(replay ? 'Offline replay' : target==='device' ? 'Read-only PLC' : 'Read-only simulation')}</span>
      <button id="hold" disabled aria-pressed="false">${t(replay ? 'Pause replay' : 'Freeze display')}</button>
      ${continuous ? `<button id="history" disabled>${t('History')}</button>
        <button id="edit">${t('Choose variables')}</button>
        <button id="stop">${t('Stop Watch')}</button>` :
        ` ${replay?'<button id="overview">'+t('Full recording')+'</button>':''}<button id="cancel">${t(replay ? 'Replay again' : 'Cancel capture')}</button>`}
    </div>
    ${continuous ? `<div class="lookup">
      <input id="variable" role="combobox" autocomplete="off" aria-autocomplete="list" maxlength="256"
        aria-label="${t('Add variable')}" placeholder="${t('Add variable · name, instance path or ST file')}"
        aria-controls="suggestions" aria-expanded="false">
      <div id="matches" hidden><div role="listbox" id="suggestions"></div><small id="count" role="status"></small></div>
    </div>` : ''}
    <progress ${continuous ? 'hidden' : ''} max="10000" value="0" aria-label="${t('Capture progress')}"></progress>
    <p id="status" role="status">${continuous ? t('Waiting for samples') : replay ? t('Offline replay') : t(project ? 'Run watch_project.py in the simulation IDE and select variables (up to 2 min).' : 'Waiting for arm_simulation.py in the running simulation (up to 2 min).')}</p>
    ${continuous ? '<button id="reviewPause" hidden></button>' : ''}
    <table><thead><tr><th>${t('Plot')}</th><th>${t('Variable')}</th><th>${t('Value')}</th>
      <th>${t('Changes')}</th></tr></thead>
      <tbody>${names.map((name, i) => `<tr class="tone${i}">
        <td><input type="checkbox" checked aria-label="${t('Plot')} ${esc(name)}"></td>
        <th scope="row">${esc(name)} <small></small></th><td class="value">—</td><td class="changes">—</td>
      </tr>`).join('')}</tbody>
    </table>
  </div>`;
}

export const watchStyle = `
.toolbar strong{overflow-wrap:anywhere}
.toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px}
.badge{color:var(--vscode-descriptionForeground);margin-right:auto}
.watch button[aria-pressed=true]{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
.watch progress{width:100%;height:4px;accent-color:var(--vscode-progressBar-background)}
.watch table{border-collapse:collapse;width:100%;text-align:left;font:inherit}
.watch th,.watch td{padding:4px 8px;border-bottom:1px solid var(--vscode-panel-border,GrayText)}
.watch th{font-weight:500;overflow-wrap:anywhere}
.watch td:first-child,.watch thead th:first-child{width:5ch;white-space:nowrap;text-align:center}
.watch input{min-width:0;accent-color:var(--plot);cursor:pointer}
.watch thead{color:var(--vscode-descriptionForeground)}
.watch tr>:nth-last-child(-n+2){text-align:right}
.watch tbody tr>:not(:first-child){font-family:var(--vscode-editor-font-family,monospace)}
.watch tbody th{color:var(--plot)}
.watch small{font-family:var(--vscode-font-family);color:var(--vscode-descriptionForeground)}
.watch:has(tbody:empty) table{display:none}
body:has(.watch tbody:empty) header>p,body:has(.watch tbody:empty) nav,body:has(.watch tbody:empty) .ticks{display:none}
body:has(.watch tbody tr:nth-child(6)) header{position:static}
.watch.frozen table{opacity:.72}
.lookup{position:relative;margin:10px 0 6px}
.watch #variable{width:100%;box-sizing:border-box;cursor:text;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,transparent);font:inherit;border-radius:3px;padding:6px 9px}
#matches{position:absolute;width:100%;top:calc(100% + 3px);z-index:4;box-sizing:border-box;border:1px solid var(--vscode-widget-border,var(--vscode-panel-border));background:var(--vscode-editorSuggestWidget-background,var(--vscode-editor-background));box-shadow:0 3px 12px var(--vscode-widget-shadow)}
#suggestions{max-height:min(40vh,320px);overflow:auto}
#suggestions [role=option]{padding:6px 10px;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 10px;cursor:pointer;align-items:baseline}
#suggestions [aria-selected=true]{background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground)}
#suggestions span{font-family:var(--vscode-editor-font-family);overflow-wrap:anywhere}
#suggestions button{grid-column:1/-1;text-align:left;background:none;color:inherit;padding:0;opacity:.85;overflow-wrap:anywhere;font-size:.9em}
#suggestions button:hover{text-decoration:underline}
#count{display:block;padding:4px 10px}
.watch .value{transition:background-color .25s}
.watch .changed{background:var(--vscode-editor-findMatchHighlightBackground,#8884)}
.watch #status{overflow-wrap:anywhere;margin:4px 0}
.watch #status.error{color:var(--vscode-errorForeground)}
.watch + p{margin:6px 0}
@media(max-height:680px),(max-width:550px){header:has(.watch){position:static}}
`;

export const watchScript = `
const api=acquireVsCodeApi();
const rows=Array.from(document.querySelectorAll('.watch tbody tr'));
const statusLine=byId('status');
if(continuous){
  const input=byId('variable'), box=byId('matches'), options=byId('suggestions');
  let index=0, timer;
  function close(){
    clearTimeout(timer);
    box.hidden=true;
    input.setAttribute('aria-expanded','false');
    input.removeAttribute('aria-activedescendant');
  }
  function lookup(){
    close();
    timer=setTimeout(()=>api.postMessage({type:'lookup',query:input.value}),70);
  }
  function point(i){
    const n=options.children.length;
    if(!n)return;
    index=(i+n)%n;
    Array.from(options.children).forEach((row,j)=>row.setAttribute('aria-selected',String(j===index)));
    input.setAttribute('aria-activedescendant',options.children[index].id);
  }
  input.onfocus=input.oninput=lookup;
  input.onblur=close;
  input.onkeydown=e=>{
    if(e.isComposing)return;
    if(e.key==='Escape'){close();return}
    if(e.key==='Enter'){
      e.preventDefault();
      if(!box.hidden)options.children[index]?.click();
      else if(input.value.trim())api.postMessage({type:'exact',name:input.value.trim()});
    }
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();
      if(box.hidden)return lookup();
      point(index+(e.key==='ArrowDown'?1:-1));
      options.children[index]?.scrollIntoView({block:'nearest'});
    }
  };
  box.onmousedown=e=>e.preventDefault();
  window.addEventListener('message',({data:m})=>{
    if(m.type!=='matches'||input.value!==m.query||document.activeElement!==input)return;
    options.replaceChildren();
    m.items.forEach((v,i)=>{
      const row=document.createElement('div'), name=document.createElement('span'), type=document.createElement('small');
      row.id='var-'+i; row.setAttribute('role','option');
      name.textContent=v.name; type.textContent=(v.selected?'✓ ':'')+v.kind;
      row.append(name,type);
      row.onmouseenter=()=>point(i);
      row.onclick=()=>{close();if(!v.selected)api.postMessage({type:'add',name:v.name})};
      if(v.sourceFile){
        const source=document.createElement('button');
        source.tabIndex=-1;source.textContent=v.sourceFile;source.title=ui.openSource;
        source.onclick=e=>{e.stopPropagation();close();api.postMessage({type:'source',name:v.name})};
        row.append(source);
      }
      options.append(row);
    });
    byId('count').textContent=m.total ? m.items.length+' / '+m.total+' · '+ui.enter : ui.empty;
    box.hidden=false;input.setAttribute('aria-expanded','true');point(0);
  });
  for(const id of ['edit','history','stop']) byId(id).onclick=()=>{
    api.postMessage({type:id});
  };
}
let pending, frozen=false, frameCount=0, missed=-1, pausedRange=null, finished=false;
function latestSlot(value){
  const points=value.series[0].points;
  // A slow read may extend into the next slot, which is still pending.
  for(let i=points.length-1;i>=0;i--){
    if(points[i].value!=null) return value.offset+Math.floor(points[i].timeMs/250)*250;
  }
  return value.offset;
}
function showPause(){
  const button=byId('reviewPause');
  button.hidden=!pausedRange || pausedRange.toMs<=pausedRange.fromMs+250;
  if(!button.hidden) button.textContent=ui.review+' · '+pausedRange.fromMs/1000+' – '+pausedRange.toMs/1000+' s';
}
if(continuous) byId('reviewPause').onclick=()=>{
  if(pausedRange) api.postMessage({type:'history',range:pausedRange});
};
const progress=document.querySelector('progress');
const heads=Array.from(document.querySelectorAll('.head'));
let playbackStart=0, animation=0;
// Only the playhead moves between observations. Values always come from the recording.
function moveHead(now){
  animation=0;
  if(!replay || frozen || !pending) return;
  const c=pending.capture;
  const running=c.endReason==='running';
  const t=running?Math.min(c.durationMs,Math.max(0,now-playbackStart)):c.elapsedMs;
  progress.value=t;
  heads.forEach((head,i)=>{
    const w=tracks[i].w;
    const local=t-timeOffset;
    head.hidden=!running || !w || local<left || local>left+width;
    if(!head.hidden) head.style.transform='translateX('+((local-left)/width*(w-2)+1)+'px)';
  });
  if(running && t<c.durationMs) animation=requestAnimationFrame(moveHead);
}
function syncHead(){
  if(replay && !animation && !frozen) animation=requestAnimationFrame(moveHead);
}
function drawPreview(update) {
  const {series,capture}=update;
  timeOffset=update.offset??0;
  if(replay){
    const span=capture.endReason==='running'?Math.min(capture.durationMs,10000):capture.durationMs;
    if(full!==span){full=span;fit()}
  }
  frameCount=capture.receivedFrames;
  times=series[0].points.map(p=>p.timeMs);
  if(locationTime!=null && times.length) locationTime=times[nearestIndex(locationTime)];
  if(pointerTime!=null && times.length){
    const nearest=times[nearestIndex(pointerTime)];
    hover=Math.abs(nearest-pointerTime)<=gapMs/2?nearest:null;
  }
  series.forEach((s,i)=>{
    const row=rows[i], lane=tracks[i].canvas.parentElement;
    const points=s.points.map(p=>[p.timeMs,p.value]);
    const last=points.at(-1)?.[1];
    const value=row.querySelector('.value'), display=last==null?'—':String(last);
    if(value.textContent!==display){
      value.textContent=display;
      value.classList.add('changed');
      clearTimeout(value.flash);
      value.flash=setTimeout(()=>value.classList.remove('changed'),300);
    }
    row.querySelector('.changes').textContent=s.changes??'—';
    row.querySelector('small').textContent=s.iecType;
    const fmtValue=v=>Number(v.toPrecision(6));
    lane.querySelector('.stats').textContent=s.mean==null ? display :
      ui.range+' '+fmtValue(s.min)+' … '+fmtValue(s.max)+'   ·   '+ui.mean+' '+fmtValue(s.mean);
    lane.querySelector('.quality').textContent=ui.valid+' '+s.valid+' / '+points.length;
    Object.assign(tracks[i],makeTrack(tracks[i].canvas,points,s.gaps));
  });
  render();
}
rows.forEach((row,i)=>row.querySelector('input').onchange=e=>{
  tracks[i].canvas.parentElement.hidden=!e.target.checked;
  render();
});
byId('hold').onclick=()=>{
  frozen=!frozen;
  byId('hold').setAttribute('aria-pressed',String(frozen));
  byId('hold').textContent=frozen?ui.resume:ui.freeze;
  if(replay){
    playbackStart=0;
    api.postMessage({type:frozen?'pause':'resume'});
  } else if(continuous && pending && !finished){
    if(frozen){
      const fromMs=latestSlot(pending);
      pausedRange={fromMs,toMs:fromMs+250};
      statusLine.textContent=ui.frozen+' · '+fromMs/1000+' s';
    } else {
      pausedRange.toMs=latestSlot(pending)+250;
      locationTime=pointerTime=hover=null;
      left=start;
      width=full;
      showStatus(pending);
    }
    showPause();
  }
  if(!replay && !frozen && pending) drawPreview(pending);
  document.querySelector('.watch').classList.toggle('frozen',frozen);
};
if(replay) byId('overview').onclick=()=>{
  frozen=false;playbackStart=0;
  byId('hold').setAttribute('aria-pressed','false');
  byId('hold').textContent=ui.freeze;
  document.querySelector('.watch').classList.remove('frozen');
  api.postMessage({type:'overview'});
};
if(!continuous) byId('cancel').onclick=()=>{
  if(replay){
    frozen=false;
    byId('hold').setAttribute('aria-pressed','false');
    byId('hold').textContent=ui.freeze;
    document.querySelector('.watch').classList.toggle('frozen',false);
    frameCount=0;
    missed=-1;
    playbackStart=0;
    fit();
    api.postMessage({type:'replay'});
    return;
  }
  byId('cancel').disabled=true;
  api.postMessage({type:'cancel'});
};
function showStatus(value){
  const c=value.capture;
  statusLine.textContent=(continuous ? ((value.offset+c.elapsedMs)/1000).toFixed(1)+' s' :
    (replay && c.endReason!=='running'?c.endReason+' · ':'')+c.elapsedMs+' / '+c.durationMs+' ms')+
    ' · '+ui.frames+' '+c.receivedFrames+' · '+ui.missed+' '+c.missedSlots;
}
window.addEventListener('message',({data:m})=>{
  if(m.type==='preview'){
    if(replay && frozen) return;
    if(continuous) byId('history').disabled=false;
    pending=m.value;
    const c=pending.capture;
    if(continuous && frozen){
      pausedRange.toMs=latestSlot(pending)+250;
      showPause();
      return;
    }
    if(replay){
      progress.max=c.durationMs;
      if(m.playbackMs===0 || !playbackStart) playbackStart=performance.now()-m.playbackMs;
      syncHead();
    } else progress.value=c.elapsedMs;
    byId('hold').disabled=replay && c.endReason!=='running';
    showStatus(pending);
    if(!frozen && (pending.offset!==undefined || frameCount!==c.receivedFrames || c.missedSlots!==missed || c.endReason!=='running')) {
      missed=c.missedSlots;
      drawPreview(pending);
    }
  } else if(m.type==='end'){
    finished=true;
    if(continuous){
      byId('reviewPause').hidden=true;
      byId('hold').disabled=!frozen;
      byId('history').disabled=true;
    } else byId('cancel').disabled=true;
    statusLine.classList.toggle('error',m.failed);
    statusLine.textContent=m.text;
  }
});
api.postMessage({type:'ready'});
`;
