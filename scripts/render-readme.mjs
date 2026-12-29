// Run from the repository root with Node, Chromium (CHROME_BIN) and FFmpeg.
// All frames are drawn in memory. No workspace, desktop, transport or Git access.
import {buildSync} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';

function draw({facets,centerFace}) {
  const canvas=document.createElement('canvas');
  canvas.width=960; canvas.height=514;
  const g=canvas.getContext('2d');
  const fg='#d6dbe6', muted='#9aa5ba', border='#363b46', blue='#83afff', green='#69d49d';
  const rect=(x,y,w,h,c)=>{g.fillStyle=c;g.fillRect(x,y,w,h)};
  function text(value,x,y,c=fg,size=15,font='Arial',weight=400){
    g.font=weight+' '+size+'px '+font;
    g.fillStyle=c;g.fillText(value,x,y);
    return x+g.measureText(value).width;
  }
  function path(d,x,y,c,fill=false,scale=1,width=1.5){
    g.save();g.translate(x,y);g.scale(scale,scale);
    g.strokeStyle=g.fillStyle=c;g.lineWidth=width;g.lineJoin=g.lineCap='round';
    g[fill?'fill':'stroke'](new Path2D(d));g.restore();
  }
  function dot(x,y,c,solid=true){
    g.beginPath();g.arc(x,y,3.2,0,2*Math.PI);
    g.fillStyle=solid?c:'#191a1d';g.strokeStyle=c;g.lineWidth=1.4;g.fill();g.stroke();
  }
  const mono='Menlo, Consolas, monospace';
  const rows=[
    ['10:24','Main.st',-1],['10:22','Main.st',1],['10:17','Automatic merge · 2 ST files',0],
    ['10:12','Settings.st',-1],['10:08','Main.st',1],['10:02','Initial export · 3 ST files',-1]
  ];
  function frame(t) {
    const diff=t>=12, expanded=t>=10, update=t>=8, saved=t>=6;
    const syncing=t>=3&&t<6||t>=8&&t<10;
    const pending=t>=2&&t<3;
    const tone=syncing?'#54d8ec':pending?'#eeb969':green;
    const phase=t<2?'Connected':t<3?'Save in VS Code':t<6?'Sync saved ST':t<8?'Check project save state':t<10?'Save in CODESYS':t<12?'Expand the latest entry':'Review the read-only diff';
    rect(0,0,960,514,'#1d1e21');rect(0,0,328,514,'#191a1d');rect(327,0,1,514,border);
    text('CODESYS Anywhere: Project',14,24,fg,15,'Arial',600);
    text('Example.project',14,57,fg,16,'Arial',600);
    path('M1 13V3h5l2 2h6v2M1 13l3-6h11l-2 6Z',14,69,muted);
    text('Switch project',37,82,fg,14);
    path('M2 7a6 6 0 0 1 10-3l2 2m0-4v4h-4M14 9a6 6 0 0 1-10 3l-2-2m0 4v-4h4',162,69,muted);
    text('Sync now',185,82,fg,14);
    path('M1 5 3 3.5 5.8 5.7 11.8 1 15 2.5V13.5L11.8 15 5.8 10.3 3 12.5 1 11 4 8Z M7.6 8 11.8 5V11Z M11.8 1V15',14,99,'#438cb9',false,1.15,1.1);
    text('VS Code',39,114);
    rect(111,108,99,1,tone);
    const pulse=(t%5)/3.85;
    if (pulse<1){
      const x=210-pulse*99;
      const grad=g.createLinearGradient(x-22,0,x+22,0);
      grad.addColorStop(0,tone+'00');grad.addColorStop(.5,tone);grad.addColorStop(1,tone+'00');
      rect(Math.max(111,x-22),107,Math.min(210,x+22)-Math.max(111,x-22),3,grad);
    }
    dot(111,108,tone);dot(210,108,tone);
    facets.forEach((d,i)=>path(d,221,97,fg,syncing&&Math.floor(t/.28)%7===i,1,.85));
    path(centerFace,221,97,tone,true);
    text('CODESYS',250,114,fg,14);
    const label=syncing?'SYNCING':pending?'PENDING [1]':'SYNCED';
    path(syncing||pending?'M1 5h13l-3-3m3 9H1l3 3':'M2 8l4 4 8-9',57,126,tone);
    const x=text(label,79,140,tone);
    text(' · '+(saved&&t<8?'Project unsaved':'Project saved'),x,140);
    rect(14,152,299,29,syncing?'#383f50':'#247799');
    text(syncing?'Syncing…':'Build and save',syncing?129:113,172,'#ffffff',15);
    text('Last build · STALE',110,202,'#eeb969',14);
    function heading(name,y,open=false){
      rect(0,y,327,1,border);
      path(open?'M3 6l5 5 5-5':'M6 3l5 5-5 5',8,y+8,muted);
      text(name,31,y+21,fg,14,'Arial',600);
    }
    heading('Project objects',214);text('+',271,236);path('M12 7a5 5 0 1 1-10 0 5 5 0 1 1 10 0m-1 4 4 4',298,222,fg);
    heading('Sync history',245,true);
    path('M1 5 3 3.5 5.8 5.7 11.8 1 15 2.5V13.5L11.8 15 5.8 10.3 3 12.5 1 11 4 8Z M7.6 8 11.8 5V11Z M11.8 1V15',9,278,'#438cb9',false,1,1.1);
    facets.forEach(d=>path(d,34,277,fg,false,.75,.95));
    path(centerFace,34,277,fg,true,.75);
    text('Files',58,291,muted,13);text('Lines',218,291,muted,13);text('Time',280,291,muted,13);
    let y=312;
    for(const [time,file,dir] of rows.slice(t>=10?0:saved?1:2)){
      if(y+12>452)break;
      if(expanded&&y===312) rect(0,y-12,327,25,'#303d56');
      rect(17,y-12,1,25,'#485673');rect(43,y-12,1,25,'#485673');
      rect(18,y,25,1,blue);
      path(dir>0?'M-3-4l4 4-4 4':dir<0?'M3-4l-4 4 4 4':'M-3-3l6 6m0-6-6 6',30,y,blue);
      dot(17,y,blue,dir>=0);dot(43,y,blue,dir<=0);let label=file;
      g.font='14px Arial';
      while(g.measureText(label+(label===file?'':'…')).width>147)label=label.slice(0,-1);
      text(label===file?file:label+'…',58,y+5,fg,14);
      text(time==='10:02'?'+48':dir?'+1':'+4',217,y+5,green,13);
      text(time==='10:02'?'−0':dir?'−1':'−2',241,y+5,'#ed8280',13);
      text(time,278,y+5,muted,13);
      if(expanded&&y===312){y+=25;text('Main.st',70,y+5,blue,14);text('+1  −1',268,y+5,fg,13);}
      y+=25;
    }
    heading('Project checks',452);heading('Tools and settings',483);
    rect(328,0,632,40,'#16191f');rect(328,0,diff?303:143,40,'#1d1e21');
    rect(328,0,diff?303:143,2,blue);
    text(diff?'Main.st  ·  Before ↔ After':'Main.st',351,26,fg,15);
    text(diff?'Sync history   /   10:24   /   Main.st':'src   /   Main.st',351,65,muted,14);
    rect(328,77,632,1,border);
    const count=t>=2?'16':'12', delay=update?'500':'250';
    const variables=['PROGRAM Main','VAR','    sampleCount : INT  := '+count+';','    delayMs     : INT  := '+delay+';','    ready       : BOOL := FALSE;','    index       : UINT := 0;','    average     : REAL := 0.0;','END_VAR'];
    if(diff) variables.splice(3,0,'    delayMs     : INT  := 250;');
    variables.forEach((line,i)=>{
      const y=111+30*i;
      const changed=diff&&(i===3||i===4);
      if(changed)rect(328,y-22,632,30,i===3?'#512e39':'#203e35');
      if(!diff&&(i===2&&t>=2&&t<8||i===3&&update))rect(328,y-22,632,30,'#273448');
      text(changed?(i===3?'−':'+'):String(i+1-(diff&&i>4?1:0)),353,y,changed?(i===3?'#ff9caa':green):muted,15,mono);
      let left=395;
      for(const part of line.split(/(PROGRAM|END_VAR|VAR|INT|BOOL|UINT|REAL|FALSE|[0-9.]+)/g))
        left=text(part,left,y,/^(PROGRAM|VAR|END_VAR)$/.test(part)?'#c5a4fc':/^(INT|UINT|BOOL|REAL)$/.test(part)?'#63d6ea':/^[0-9.]|FALSE/.test(part)?'#ffb782':fg,17,mono);
    });
    rect(328,422,632,92,'#171b22');rect(328,422,632,1,border);
    text('SAMPLE PROJECT     /     '+(diff?'03    HISTORY':update?'02    READ BACK':'01    EDIT & SYNC'),354,450,blue,12,'Arial',600);
    for (let i=0;i<3;i++) rect(354+i*195,501,184,2,i<=(diff?2:update?1:0)?blue:border);
    text(phase,354,482,'#f0f3fa',23,'Arial',600);
    return canvas.toDataURL().split(',')[1];
  }
  const frames=[];
  for(let i=0;i<150;i++)frames.push(frame(i/10));
  document.body.textContent=frames.join('|');
}

const temp=mkdtempSync(join(tmpdir(),'codesys-media-'));
const output='docs/media';
try {
  const src=buildSync({entryPoints:['packages/vscode-extension/src/ui/telemetryRenderer.ts'],platform:'node',bundle:true,write:false}).outputFiles[0].text;
  const mod={};new Function('module','require',src)(mod,()=>({}));
  const {facets,centerFace}=mod.exports;
  const html=join(temp,'frames.html');
  writeFileSync(html,'<body style="display:none"><script>('+draw+')('+JSON.stringify({facets,centerFace})+')</script>');
  const browser=process.env.CHROME_BIN || (process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':'chromium');
  const dom=execFileSync(browser,['--headless','--disable-gpu','--disable-background-networking','--no-first-run','--user-data-dir='+join(temp,'profile'),'--dump-dom',pathToFileURL(html).href],{encoding:'utf8',maxBuffer:64000000});
  // Render the actual inspection template using only public, synthetic data.
  const bundle=buildSync({entryPoints:['packages/vscode-extension/src/ui/inspection.ts'],platform:'node',bundle:true,write:false}).outputFiles[0].text;
  const report={};
  new Function('module','require',bundle)(report,createRequire(import.meta.url));
  const sample={source:'Sample project',projectPath:'Example.project',capturedAt:'10:24 UTC',sections:{}};
  for (const [key,items] of Object.entries({
    project:[{title:'Example'}],tasks:[
      {path:'Application/Cyclic',interval:20,interval_unit:'ms',priority:5,calls:['Main'],watchdog:{enabled:true},
        programCandidates:[{call:'Main',paths:['src/Main.st']}]},
      {path:'Application/Background',interval:200,interval_unit:'ms',calls:['Statistics']}],
    libraries:[{name:'Standard'}],devices:[{path:'Device'}],buses:[],io:[],parameters:[]
  })) sample.sections[key]={items,status:items.length?'ok':'empty',manual:'Task Configuration',issues:[]};
  const rendered=report.exports.inspectionHtml(sample,0,'tasks').replace('</style>',`
    body{background:#1d1e21;color:#d6dbe6;font:15px/1.5 Arial;--vscode-descriptionForeground:#a7b0c2;
    --vscode-list-inactiveSelectionBackground:#28354a;--vscode-focusBorder:#83afff;--vscode-input-background:#131519}
    </style>`);
  writeFileSync(html,rendered);
  execFileSync(browser,['--headless','--disable-gpu','--disable-background-networking','--no-first-run',
    '--user-data-dir='+join(temp,'checks'),'--window-size=960,720','--hide-scrollbars',
    '--screenshot='+join(process.cwd(),output,'project-checks.png'),pathToFileURL(html).href]);
  const frames=dom.match(/<body[^>]*>([A-Za-z0-9+/=|]+)<\/body>/)?.[1].split('|');
  if(frames?.length!==150)throw Error('Canvas export failed');
  mkdirSync(output,{recursive:true});
  frames.forEach((png,i)=>writeFileSync(join(temp,i+'.png'),Buffer.from(png,'base64')));
  for(const [index,name] of [[42,'sync'],[133,'history']])
    writeFileSync(join(output,name+'.png'),Buffer.from(frames[index],'base64'));
  execFileSync('ffmpeg',['-v','error','-y','-framerate','10','-i',join(temp,'%d.png'),'-filter_complex',
    '[0:v]split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=none:diff_mode=rectangle','-loop','0',join(output,'workflow.gif')]);
} finally {rmSync(temp,{recursive:true,force:true});}
