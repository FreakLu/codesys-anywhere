import { esc } from './telemetryRenderer';
import { tr } from './language';

export function watchMarkup(names: string[], project = false, replay = false, file = '', continuous = false) {
  const t = (label: string) => esc(tr(label));
  return `<div class="watch">
    <div class="toolbar"><strong>SP15 · ${replay ? esc(file) : project ? t('Project Watch') : 'WatchSimulation'}</strong>
      <span class="badge">${t(replay ? 'Offline replay' : 'Read-only simulation')}</span>
      <button id="hold" disabled aria-pressed="false">${t(replay ? 'Pause replay' : 'Freeze display')}</button>
      ${continuous ? `<button id="history" disabled>${t('History')}</button>
        <button id="edit">${t('Edit signals')}</button>
        <button id="endSession" title="${t('Clear history and release Watch access without logging out')}">${t('End session')}</button>` : ''}
      <button id="cancel">${t(continuous ? 'Stop Watch' : replay ? 'Replay again' : 'Cancel capture')}</button>
    </div>
    <progress ${continuous ? 'hidden' : ''} max="10000" value="0" aria-label="${t('Capture progress')}"></progress>
    <p id="status" role="status">${continuous ? t('Waiting for samples') : replay ? t('Offline replay') : t(project ? 'Run watch_project.py in the simulation IDE and select variables (up to 2 min).' : 'Waiting for arm_simulation.py in the running simulation (up to 2 min).')}</p>
    ${continuous ? '<button id="reviewPause" hidden></button>' : ''}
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
if(continuous){
  for(const id of ['edit','history','endSession']) byId(id).onclick=()=>{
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
  timeOffset=update.offset??0;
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
byId('cancel').onclick=()=>{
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
      if(m.ended) byId('endSession').disabled=byId('edit').disabled=true;
      byId('history').disabled=true;
    }
    byId('cancel').disabled=true;
    statusLine.classList.toggle('error',m.failed);
    statusLine.textContent=m.text;
  }
});
api.postMessage({type:'ready'});
`;
