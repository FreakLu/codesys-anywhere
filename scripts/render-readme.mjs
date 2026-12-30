// Run from the repository root with Node, Chromium (CHROME_BIN) and FFmpeg.
// All frames are drawn in memory. No workspace, desktop, transport or Git access.
import {buildSync} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';

const seconds=23;
function draw({seconds,facets,centerFace,editorPath,rails}) {
  const canvas=document.createElement('canvas');
  canvas.width=1920; canvas.height=1028;
  const g=canvas.getContext('2d');
  g.scale(2,2);
  const [leftRail,rightRail]=rails.map(x=>x+13);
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
    // Leave two seconds of green at either side of the loop seam.
    const pending=t>=2&&t<7, syncing=t>=7&&t<11, conflict=t>=11&&t<15;
    const locked=t>=15&&t<18, offline=t>=18&&t<21;
    const diff=t>=21, expanded=diff, update=diff, saved=t>=11;
    const red='#ff817c';
    const [tone,label,action,phase]=pending?['#eeb969','PENDING [1]','Build and save','Save in VS Code']
      :syncing?['#54d8ec','SYNCING','Syncing…','Sync saved ST']
      :conflict?[red,'CONFLICT [1]','Review conflicts','Review overlapping edits before applying']
      :locked?['#ff934b','PLC UNKNOWN','Check environment','Writes pause while PLC status is unknown']
      :offline?[muted,'OFFLINE','Open CODESYS project','Keep editing while Bridge is offline']
      :[green,'SYNCED','Build and save',diff?'Review the read-only diff':'Connected'];
    rect(0,0,960,514,'#1d1e21');rect(0,0,328,514,'#191a1d');rect(327,0,1,514,border);
    text('CODESYS Anywhere: Project',14,24,fg,15,'Arial',600);
    text('Example.project',14,57,fg,16,'Arial',600);
    path('M1 13V3h5l2 2h6v2M1 13l3-6h11l-2 6Z',14,69,muted);
    text('Switch project',37,82,fg,14);
    path('M2 7a6 6 0 0 1 10-3l2 2m0-4v4h-4M14 9a6 6 0 0 1-10 3l-2-2m0 4v-4h4',162,69,muted);
    text('Sync now',185,82,fg,14);
    path(editorPath,14,99,'#63b4eb',false,1.15,1.1);
    text('VS Code',39,114);
    if(offline){for(let x=111;x<210;x+=9)rect(x,108,5,1,tone);}
    else rect(111,108,99,1,tone);
    const pulse=(t%5)/3.85;
    if (!offline&&pulse<1){
      const x=210-pulse*99;
      const grad=g.createLinearGradient(x-22,0,x+22,0);
      grad.addColorStop(0,tone+'00');grad.addColorStop(.5,tone);grad.addColorStop(1,tone+'00');
      rect(Math.max(111,x-22),107,Math.min(210,x+22)-Math.max(111,x-22),3,grad);
    }
    dot(111,108,tone);dot(210,108,tone,!offline);
    facets.forEach((d,i)=>path(d,221,97,fg,syncing&&Math.floor(t/.28)%7===i,1,.85));
    path(centerFace,221,97,offline?red:tone,true);
    text('CODESYS',250,114,fg,14);
    const symbol=offline?'M2 8a6 6 0 1 0 12 0a6 6 0 1 0-12 0':locked||conflict?'M1 14L8 1l7 13ZM8 6v3m0 2v.5'
      :syncing||pending?'M1 5h13l-3-3m3 9H1l3 3':'M2 8l4 4 8-9';
    const detail=offline?' · Save state unknown':' · Project saved';
    g.font='400 15px Arial';
    const start=(327-g.measureText(label+detail).width-22)/2;
    path(symbol,start,126,tone);
    text(detail,text(label,start+22,140,tone),140);
    rect(14,152,299,29,syncing?'#383f50':'#247799');
    text(action,(327-g.measureText(action).width)/2,172,'#ffffff',15);
    text('Last build · STALE',110,202,'#eeb969',14);
    function heading(name,y,open=false){
      rect(0,y,327,1,border);
      path(open?'M3 6l5 5 5-5':'M6 3l5 5-5 5',8,y+8,muted);
      text(name,31,y+21,fg,14,'Arial',600);
    }
    heading('Project objects',214);text('+',271,236);path('M12 7a5 5 0 1 1-10 0 5 5 0 1 1 10 0m-1 4 4 4',298,222,fg);
    heading('Sync history',245,true);
    // Use the actual history header paths and center each mark over its SVG rail.
    path(editorPath,leftRail-10,276,'#63b4eb',false,20/16,1.25);
    facets.forEach(d=>path(d,rightRail-11,275,fg,false,22/24,.95));
    path(centerFace,rightRail-11,275,fg,true,22/24);
    text('Files',58,291,muted,13);text('Lines',218,291,muted,13);text('Time',280,291,muted,13);
    let y=312;
    for(const [time,file,dir] of rows.slice(diff?0:saved?1:2)){
      if(y+12>452)break;
      if(expanded&&y===312) rect(0,y-12,327,25,'#303d56');
      for(const x of [leftRail,rightRail])rect(x-.5,y-12,1,25,'#526889');
      rect(leftRail,y-.5,rightRail-leftRail,1,blue);
      path(dir>0?'M-3-4l4 4-4 4':dir<0?'M3-4l-4 4 4 4':'M-3-3l6 6m0-6-6 6',30,y,blue);
      dot(leftRail,y,blue,dir>=0);dot(rightRail,y,blue,dir<=0);let label=file;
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
      if(!diff&&(i===2&&t>=2&&t<11||i===3&&update))rect(328,y-22,632,30,'#273448');
      text(changed?(i===3?'−':'+'):String(i+1-(diff&&i>4?1:0)),353,y,changed?(i===3?'#ff9caa':green):muted,15,mono);
      let left=395;
      for(const part of line.split(/(PROGRAM|END_VAR|VAR|INT|BOOL|UINT|REAL|FALSE|[0-9.]+)/g))
        left=text(part,left,y,/^(PROGRAM|VAR|END_VAR)$/.test(part)?'#c5a4fc':/^(INT|UINT|BOOL|REAL)$/.test(part)?'#63d6ea':/^[0-9.]|FALSE/.test(part)?'#ffb782':fg,17,mono);
    });
    rect(328,422,632,92,'#171b22');rect(328,422,632,1,border);
    text('SAMPLE PROJECT     /     '+(diff?'03    HISTORY':saved?'02    SYNC STATES':'01    EDIT & SYNC'),354,450,blue,12,'Arial',600);
    for (let i=0;i<3;i++) rect(354+i*195,501,184,2,i<=(diff?2:saved?1:0)?blue:border);
    text(phase,354,482,'#f0f3fa',23,'Arial',600);
    return canvas.toDataURL().split(',')[1];
  }
  const frames=[];
  for(let i=0;i<seconds*10;i++)frames.push(frame(i/10));
  document.body.textContent=frames.join('|');
}

const temp=mkdtempSync(join(tmpdir(),'codesys-media-'));
const output='docs/media';
try {
  const src=buildSync({entryPoints:['packages/vscode-extension/src/historyView.ts'],platform:'node',
    external:['vscode','@codesys-anywhere/core'],bundle:true,write:false}).outputFiles[0].text;
  const mod={}, load=createRequire(import.meta.url);
  new Function('module','require',src)(mod,id=>id==='vscode'?{}:load(id));
  const markup=mod.exports.renderHistory([{kind:'Initial export',time:'2020-01-01T00:00Z',sha:'sample',
    files:[{file:'Main.st',added:1,removed:0}]}]);
  const header=markup.split('</header>')[0];
  const paths=[...header.matchAll(/<path[^>]* d="([^"]+)"/g)].map(m=>m[1]);
  const [editorPath,...facets]=paths;
  const centerFace=facets.pop();
  const rails=[...markup.matchAll(/<circle cx="(\d+)"/g)].map(m=>Number(m[1]));
  if(!editorPath || !centerFace || facets.length!==7 || rails.length!==2)
    throw Error('Update artwork for changed history header or rails');
  const html=join(temp,'frames.html');
  writeFileSync(html,'<body style="display:none"><script>('+draw+')('+JSON.stringify({seconds,facets,centerFace,editorPath,rails})+')</script>');
  const browser=process.env.CHROME_BIN || (process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':'chromium');
  if(process.argv.includes('--analysis-only')){
    renderAnalysis(browser,html);
  }else{
  const dom=execFileSync(browser,['--headless','--disable-gpu','--disable-background-networking','--no-first-run','--user-data-dir='+join(temp,'profile'),'--dump-dom',pathToFileURL(html).href],{encoding:'utf8',maxBuffer:180000000});
  const gifOnly=process.argv.includes('--gif-only');
  if(!gifOnly){
  renderAnalysis(browser,html);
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
  }
  const frames=dom.match(/<body[^>]*>([A-Za-z0-9+/=|]+)<\/body>/)?.[1].split('|');
  if(frames?.length!==seconds*10)throw Error('Canvas export failed');
  mkdirSync(output,{recursive:true});
  frames.forEach((png,i)=>writeFileSync(join(temp,i+'.png'),Buffer.from(png,'base64')));
  if(!gifOnly) for(const [index,name] of [[82,'sync-workbench'],[223,'dual-rail-history']])
    writeFileSync(join(output,name+'.png'),Buffer.from(frames[index],'base64'));
  execFileSync('ffmpeg',['-v','error','-y','-framerate','10','-i',join(temp,'%d.png'),'-filter_complex',
    '[0:v]split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=none:diff_mode=rectangle','-loop','0',join(output,'sync-and-review.gif')]);
  }
} finally {rmSync(temp,{recursive:true,force:true});}

function renderAnalysis(browser,html) {
  const bundle=buildSync({entryPoints:['packages/vscode-extension/src/ui/analysis.ts'],platform:'node',bundle:true,write:false}).outputFiles[0].text;
  const mod={};
  new Function('module','require',bundle)(mod,createRequire(import.meta.url));
  const common={capturedAt:'10:24 UTC',nextOffset:null};
  const examples=[
    ['variable-trace',{mode:'upstream',term:'Ready',scope:'Main.st',offset:0},{
      ...common,total:3,declaration:{name:'Ready',file:'Main.st',line:4},items:[
        {expression:'Ready := Enabled AND Valid',access:'write',file:'Main.st',line:26,depth:1,inputs:['Enabled','Valid'],conditions:['IF Mode = Auto THEN']},
        {expression:'Enabled := StartRequest',access:'write',file:'Main.st',line:15,depth:2},
        {expression:'Valid := SampleCount >= 12',access:'write',file:'Main.st',line:19,depth:2}
      ]}],
    ['library-parameters',{mode:'parameters',term:'Channels',scope:'',offset:0},{
      ...common,total:2,coverage:'ok',valueReview:[{key:'Application / BusLib / Channels',values:['8','2']}],
      items:['8','2'].map((value,i)=>({path:'Application',chain:i?['DeviceLib','BusLib']:['BusLib'],version:'1.0',
        parameter:{name:'Channels',status:'read',referenceValue:value}}))}]
  ];
  for(const [name,q,page] of examples){
    const content=mod.exports.analysisHtml(q,page).replace('</style>',`
    body{background:#1d1e21;color:#d6dbe6;font:15px/1.5 Arial;--vscode-descriptionForeground:#a7b0c2;
      --vscode-list-inactiveSelectionBackground:#28354a;--vscode-focusBorder:#83afff;--vscode-input-background:#131519;
      --vscode-textLink-foreground:#83afff;--vscode-button-background:#247799;--vscode-button-foreground:white}
    </style>`).replace('acquireVsCodeApi()','({})');
    writeFileSync(html,content);
    execFileSync(browser,['--headless','--disable-gpu','--disable-background-networking','--no-first-run',
      '--user-data-dir='+join(temp,name),'--window-size=960,'+(name==='variable-trace'?560:365),'--hide-scrollbars',
      '--screenshot='+join(process.cwd(),output,name+'.png'),pathToFileURL(html).href]);
  }
}
