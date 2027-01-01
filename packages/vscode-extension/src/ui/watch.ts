import { esc } from './telemetryRenderer';
import { tr } from './language';

export function watchMarkup(names: string[], project = false, replay = false, file = '', continuous = false) {
  const t = (label: string) => esc(tr(label));
  return `<div class="watch">
    <div class="toolbar"><strong>SP15 · ${replay ? esc(file) : project ? t('Project Watch') : 'WatchSimulation'}</strong>
      <span class="badge">${t(replay ? 'Offline replay' : 'Read-only simulation')}</span>
      <button id="hold" disabled aria-pressed="false">${t('Freeze display')}</button>
      ${continuous ? `<button id="history" disabled>${t('History')}</button>
        <button id="edit">${t('Edit signals')}</button>
        <button id="share" disabled aria-pressed="false" title="${t('Share this selection and its history with local MCP and CLI clients')}">${t('Share with MCP')}</button>
        <button id="endSession" title="${t('Clear history and release Watch access without logging out')}">${t('End session')}</button>` : ''}
      <button id="cancel">${t(continuous ? 'Stop Watch' : replay ? 'Replay again' : 'Cancel capture')}</button>
    </div>
    <progress ${continuous ? 'hidden' : ''} max="10000" value="0" aria-label="${t('Capture progress')}"></progress>
    <p id="status" role="status">${continuous ? t('Waiting for samples') : replay ? t('Offline replay') : t(project ? 'Run watch_project.py in the simulation IDE and select variables (up to 2 min).' : 'Waiting for arm_simulation.py in the running simulation (up to 2 min).')}</p>
    <table><thead><tr><th>${t('Plot')}</th><th>${t('Signal')}</th><th>${t('Value')}</th>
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
let sharingBusy=false,watchEnded=false;
if(continuous){
  for(const id of ['edit','history','share','endSession']) byId(id).onclick=()=>{
    if(id==='share') sharingBusy=byId(id).disabled=true;
    api.postMessage({type:id});
  };
}
let pending, frozen=false, frameCount=0, missed=-1;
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
    head.hidden=!running || !w || t<left || t>left+width;
    if(!head.hidden) head.style.transform='translateX('+((t-left)/width*(w-2)+1)+'px)';
  });
  if(running && t<c.durationMs) animation=requestAnimationFrame(moveHead);
}
function syncHead(){
  if(replay && !animation && !frozen) animation=requestAnimationFrame(moveHead);
}
function drawPreview(update) {
  const {series,capture}=update;
  const firstFrame=frameCount===0;
  frameCount=capture.receivedFrames;
  times=series[0].points.map(p=>p.timeMs);
  if(firstFrame && times.length) marks[0]=times[0];
  if(times.length && follow) marks[1]=times[times.length-1];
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
  if(!frozen && pending) {drawPreview(pending);syncHead()}
  document.querySelector('.watch').classList.toggle('frozen',frozen);
};
byId('cancel').onclick=()=>{
  if(replay){
    if(frozen) byId('hold').click();
    follow=true;
    frameCount=0;
    missed=-1;
    playbackStart=0;
    marks[0]=marks[1]=0;
    fit();
    api.postMessage({type:'replay'});
    return;
  }
  byId('cancel').disabled=true;
  api.postMessage({type:'cancel'});
};
window.addEventListener('message',({data:m})=>{
  if(continuous && m.type==='sharing'){
    sharingBusy=false;
    byId('share').disabled=watchEnded;
    byId('share').textContent=m.shared && !watchEnded?ui.unshare:ui.share;
    byId('share').setAttribute('aria-pressed',String(m.shared && !watchEnded));
  }
  if(m.type==='preview'){
    if(continuous){
      byId('share').disabled=sharingBusy;
      byId('history').disabled=false;
    }
    pending=m.value;
    const c=pending.capture;
    if(replay){
      if(m.playbackMs===0 || !playbackStart) playbackStart=performance.now()-m.playbackMs;
      syncHead();
    } else progress.value=c.elapsedMs;
    byId('hold').disabled=false;
    statusLine.textContent=pending.offset!==undefined ?
      ((pending.offset+c.elapsedMs)/1000).toFixed(1)+' s · '+ui.frames+' '+c.receivedFrames+' · '+ui.missed+' '+c.missedSlots :
      (replay && c.endReason!=='running'?c.endReason+' · ':'')+c.elapsedMs+' / '+c.durationMs+' ms · '+ui.frames+' '+c.receivedFrames+' · '+ui.missed+' '+c.missedSlots;
    if(!frozen && (pending.offset!==undefined || frameCount!==c.receivedFrames || c.missedSlots!==missed || c.endReason!=='running')) {
      missed=c.missedSlots;
      drawPreview(pending);
    }
  } else if(m.type==='end'){
    if(continuous){
      watchEnded=true;
      if(m.ended) byId('endSession').disabled=byId('edit').disabled=true;
      byId('history').disabled=byId('share').disabled=true;
      byId('share').textContent=ui.share;
      byId('share').setAttribute('aria-pressed','false');
    }
    byId('cancel').disabled=true;
    statusLine.classList.toggle('error',m.failed);
    statusLine.textContent=m.text;
  }
});
api.postMessage({type:'ready'});
`;
