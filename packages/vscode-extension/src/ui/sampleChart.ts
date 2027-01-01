import { randomBytes } from 'node:crypto';
import { MonitorSample, summarizeSamples } from '@codesys-anywhere/core';
import { watchMarkup, watchScript, watchStyle } from './watch';
import { tr } from './language';
import { esc } from './telemetryRenderer';

interface Series {
  name: string;
  kind: 'bool' | 'number';
  points: MonitorSample[];
}

const colors = ['blue', 'orange', 'green', 'purple', 'yellow', 'red', 'teal', 'pink'];

export function sampleChartHtml(file: string, series: Series[], gapMs: number,
  capture?: { endReason: string; elapsedMs: number; durationMs: number }, live = false, project = false, replay = false) {
  const nonce = randomBytes(16).toString('hex');
  const labels = (s: string) => esc(tr(s));
  const data = series.map(s => s.points.map(p => [p.timeMs, p.value]));
  const lanes = series.map(({name, kind, points}, i) => {
    const {summary: s, events} = summarizeSamples(points, kind, gapMs);
    const stats = s.edges ? '↑ ' + s.edges.rising + '   ↓ ' + s.edges.falling :
      s.numeric ? labels('Range') + ' ' + s.numeric.min!.value + ' … ' + s.numeric.max!.value +
        '   ·   ' + labels('Mean') + ' ' + Number(s.numeric.mean.toPrecision(6)) : labels('Unavailable');
    const gaps = events.filter(e => e.kind === 'gap').map(e =>
      [e.previousValidMs ?? points[0].timeMs, e.nextValidMs ?? points[points.length - 1].timeMs]);
    return `<section class="lane tone${i % colors.length}">
      <div class="legend"><strong>${esc(name)}</strong><span class="stats">${stats}</span>
        <span class="quality">${labels('Valid samples')} ${s.valid}/${s.samples} · ${labels('Gaps')} ${s.gaps}</span>
        <output></output></div>
      <canvas title="${labels('Ctrl + wheel to zoom. Double-click to fit.')}" data-gaps="${esc(JSON.stringify(gaps))}" aria-label="${esc(name)}"></canvas>
    </section>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
  <style nonce="${nonce}">
  html{color-scheme:light dark}*{box-sizing:border-box}body{margin:0 auto;padding:0 20px 24px;max-width:1440px;font:var(--vscode-font-size,13px) var(--vscode-font-family,system-ui);font-variant-numeric:tabular-nums;color:var(--vscode-foreground)}
  header{position:sticky;top:0;z-index:1;padding:16px 0 8px;background:var(--vscode-editor-background,Canvas)}
  h1{font-size:1.23em;font-weight:600;margin:0;overflow-wrap:anywhere}
  p,.legend span,.ticks{color:var(--vscode-descriptionForeground,GrayText);line-height:1.6}
  p{margin:6px 0 12px}nav,.legend,.ticks{display:flex;align-items:center;gap:6px 12px;flex-wrap:wrap}
  nav{gap:5px}button{font:inherit;color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground);border:1px solid var(--vscode-contrastBorder,transparent);padding:4px 9px;border-radius:3px;cursor:pointer}
  button:hover{background:var(--vscode-button-secondaryHoverBackground)}button:focus-visible,input:focus-visible{outline:1px solid var(--vscode-focusBorder)}
  button[aria-pressed=true]{background:var(--vscode-button-background,#275dac);color:var(--vscode-button-foreground,white)}
  button:disabled{opacity:.5;cursor:default}input{flex:1;min-width:64px;accent-color:var(--vscode-focusBorder)}
  .ticks{margin-top:10px;justify-content:space-between;font-size:.94em}.lane{padding:13px 0;border-top:1px solid var(--vscode-panel-border,GrayText)}
  .legend{margin-bottom:6px}.legend strong{overflow-wrap:anywhere}.legend strong:before{content:"";display:inline-block;background:var(--plot);width:12px;height:3px;vertical-align:middle;margin-right:7px}
  output,#times{margin-left:auto;font-family:var(--vscode-editor-font-family);white-space:pre-wrap}
  canvas{display:block;width:100%;height:106px;cursor:crosshair;color:var(--plot)}
  ${colors.map((c,i) => '.tone'+i+'{--plot:var(--vscode-charts-'+c+','+
    ['#3783ce','#dd812e','#259b70','#a871d7','#b69218','#db525c','#149c93','#d16ba5'][i]+')}').join('')}
  ${live ? watchStyle : ''}
  </style></head><body><header>
  <h1>${replay ? labels('Watch replay') : live ? labels(project ? 'Project Watch' : 'Simulation Watch') : labels('Offline samples') + ' · ' + esc(file)}</h1>
  ${live ? watchMarkup(series.map(s => s.name), project, replay, file) : ''}
  ${capture && !replay ? '<p>' + labels('Capture') + ' · ' + esc(capture.endReason) + ' · ' +
    capture.elapsedMs + ' / ' + capture.durationMs + ' ms</p>' : ''}
  <p>${labels(live ? '10 s window' : 'Full-file statistics')} · ${labels('Gap threshold')} ${gapMs} ms · ${labels('Shading marks missing data. Click to place A and B on samples.')}</p>
  <nav><button id="out" aria-label="${labels('Zoom out')}">−</button><button id="in" aria-label="${labels('Zoom in')}">+</button>
  <button id="all">${labels('Fit all')}</button><input id="pan" type="range" min="0" max="10000" value="0" aria-label="${labels('Pan')}">
  <button id="a" aria-pressed="true">A</button><button id="b" aria-pressed="false">B</button>
  <button id="prev" aria-label="${labels('Previous sample')}">‹</button><button id="next" aria-label="${labels('Next sample')}">›</button>
  <span id="hover"></span><span id="times" aria-live="polite"></span></nav><div class="ticks"></div></header>
  <main>${lanes}</main>
  <script nonce="${nonce}">
  const data = ${JSON.stringify(data)};
  const gapMs = ${gapMs};
  const live = ${live}, replay = ${replay};
  ${chartScript}
  ${live ? 'const ui=' + JSON.stringify({ freeze: tr('Freeze display'), resume: tr('Resume display'),
    range: tr('Range'), mean: tr('Mean'), valid: tr('Valid samples'), frames: tr('Frames'), missed: tr('Missed') }).replace(/</g, '\\u003c') + ';' + watchScript : ''}
  </script></body></html>`;
}

const chartScript = `
const byId = id => document.getElementById(id);
let times = [...new Set(data.flatMap(points => points.map(p => p[0])))].sort((a,b) => a-b);
const start = live ? 0 : times[0], end = live ? 10000 : times[times.length-1], full = end-start || 1;
const marks = [start,end];
let follow = live, hover = null;
function makeTrack(canvas,points,gaps) {
  const values = points.map(p=>p[1]).filter(v=>v!==null);
  const bit = typeof values[0]==='boolean';
  const lo = bit || !values.length ? 0 : Math.min(...values);
  const hi = bit || !values.length ? 1 : Math.max(...values);
  return {canvas,points,bit,lo,hi,lookup:new Map(points),gaps};
}
const tracks = Array.from(document.querySelectorAll('canvas'),(canvas,i)=>makeTrack(canvas,data[i],JSON.parse(canvas.dataset.gaps)));
let left=start, width=full, active=0;
const fmt = t => Number(t.toFixed(6))+' ms';
function select(i) {
  active=i;
  byId('a').setAttribute('aria-pressed',String(i===0));
  byId('b').setAttribute('aria-pressed',String(i===1));
}
function render() {
  left=Math.max(start,Math.min(left,start+full-width));
  byId('prev').disabled=byId('next').disabled=!times.length;
  byId('pan').disabled=byId('out').disabled=width===full;
  byId('in').disabled=width<=full/1024 || start===end;
  byId('pan').value=width===full ? 0 : 10000*(left-start)/(full-width);
  byId('times').textContent='A '+fmt(marks[0])+'   B '+fmt(marks[1])+'   Δ '+fmt(Math.abs(marks[1]-marks[0]));
  byId('hover').textContent=hover==null?'':'⌖ '+fmt(hover);
  const ticks=document.querySelector('.ticks');
  ticks.replaceChildren(...(start===end?[0]:[0,.5,1]).map(f=>{
    const node=document.createElement('span');
    node.textContent=fmt(left+width*f);
    return node;
  }));
  for(const {canvas,points,bit,lo,hi,lookup,gaps} of tracks) {
    if(canvas.parentElement.hidden) continue;
    const w=canvas.clientWidth,h=canvas.clientHeight,dpr=window.devicePixelRatio||1;
    canvas.width=Math.round(w*dpr); canvas.height=Math.round(h*dpr);
    const ctx=canvas.getContext('2d');
    ctx.scale(dpr,dpr);
    const x=t=>(t-left)/width*(w-2)+1;
    const y=v=>hi===lo?h/2:h-10-(Number(v)-lo)/(hi-lo)*(h-20);
    ctx.fillStyle=getComputedStyle(document.body).color;
    ctx.globalAlpha=.13;
    for(let i=0;i<=4;i++) ctx.fillRect(0,10+(h-20)*i/4,w,1);
    for(let i=0;i<=10;i++) ctx.fillRect(i*(w-1)/10,0,1,h);
    for(const [a,b] of gaps) ctx.fillRect(x(a),0,Math.max(2,x(b)-x(a)),h);
    ctx.globalAlpha=1;
    ctx.fillStyle=ctx.strokeStyle=getComputedStyle(canvas).color;
    ctx.lineWidth=1.7;
    ctx.beginPath();
    let last=null;
    for(const p of points) {
      const [t,v]=p;
      if(v===null){last=null;continue;}
      if(last && t-last[0]<=gapMs) {
        if(bit) ctx.lineTo(x(t),y(last[1]));
        ctx.lineTo(x(t),y(v));
      } else ctx.moveTo(x(t),y(v));
      // Isolated valid samples stay visible on either side of a gap.
      if(t>=left && t<=left+width) ctx.fillRect(x(t)-1.25,y(v)-1.25,2.5,2.5);
      last=p;
    }
    ctx.stroke();
    ctx.strokeStyle=getComputedStyle(document.body).color;
    ctx.lineWidth=1;
    if(hover!=null) {
      ctx.beginPath(); ctx.setLineDash([2,2]);
      ctx.moveTo(x(hover),0);ctx.lineTo(x(hover),h);ctx.stroke();
    }
    const a=lookup.get(marks[0]), b=lookup.get(marks[1]);
    const diff=typeof a==='number' && typeof b==='number' ? '   Δ '+Number((b-a).toPrecision(6)) : '';
    const cursor=hover==null?'':'   ⌖ '+(lookup.get(hover)??'—');
    canvas.parentElement.querySelector('output').textContent=marks.map((t,i)=>{
      ctx.beginPath(); ctx.setLineDash(i?[4,3]:[]);
      ctx.moveTo(x(t),0);ctx.lineTo(x(t),h);ctx.stroke();
      const v=lookup.get(t);
      return (i?'B ':'A ')+(v==null?'—':String(v));
    }).join('   ')+diff+cursor;
  }
}
function zoom(factor) {
  const center=marks[active]>=left && marks[active]<=left+width ? marks[active] : left+width/2;
  width=Math.max(full/1024,Math.min(full,width*factor));
  left=center-width/2;
  render();
}
function step(delta) {
  if(!times.length) return;
  if(active===1) follow=false;
  const index=Math.max(0,Math.min(times.length-1,times.indexOf(marks[active])+delta));
  const t=marks[active]=times[index];
  if(t<left || t>left+width) left=t-width/2;
  render();
}
function sampleAt(track,e) {
  const {canvas,points}=track;
  if(!points.length) return null;
  const time=left+width*e.offsetX/canvas.clientWidth;
  let i=0, j=points.length;
  while(i<j){
    const mid=(i+j)>>>1;
    if(points[mid][0]<time) i=mid+1; else j=mid;
  }
  const nearby=points.slice(Math.max(0,i-1),i+1).filter(p=>p[0]>=left && p[0]<=left+width);
  if(!nearby.length) return null;
  const t=nearby.reduce((a,b)=>Math.abs(a[0]-time)<=Math.abs(b[0]-time)?a:b)[0];
  return Math.abs(time-t)<=Math.max(gapMs/2,width*5/canvas.clientWidth)?t:null;
}
function fit(){hover=null;left=start;width=full;render()}
let scheduled=false;
function inspect(time){
  if(hover===time) return;
  hover=time;
  if(!scheduled) {
    scheduled=true;
    requestAnimationFrame(()=>{scheduled=false;render()});
  }
}
for(const track of tracks) {
  const canvas=track.canvas;
  canvas.onpointermove=e=>inspect(sampleAt(track,e));
  canvas.onpointerleave=()=>inspect(null);
  canvas.onwheel=e=>{
    if(!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const fraction=e.offsetX/canvas.clientWidth;
    const old=width;
    width=Math.max(full/1024,Math.min(full,width*(e.deltaY>0?1.25:.8)));
    left+=fraction*(old-width);
    hover=null;
    render();
  };
  canvas.ondblclick=fit;
  canvas.onclick=e=>{
    const nearest=sampleAt(track,e);
    if(nearest==null) return;
    if(active===1) follow=false;
    marks[active]=nearest;
    select(1-active);
    render();
  };
}
byId('pan').oninput=e=>{left=start+(full-width)*e.target.value/10000;render()};
byId('a').onclick=()=>select(0);
byId('b').onclick=()=>select(1);
byId('prev').onclick=()=>step(-1);
byId('next').onclick=()=>step(1);
byId('in').onclick=()=>zoom(.5);
byId('out').onclick=()=>zoom(2);
byId('all').onclick=fit;
window.addEventListener('resize',render);
new MutationObserver(render).observe(document.body,{attributes:true,attributeFilter:['class']});
render();
`;
