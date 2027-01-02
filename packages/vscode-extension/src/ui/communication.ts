import type {CommunicationInfo} from '@codesys-anywhere/core';
import {tr} from './language';
import {esc} from './telemetryRenderer';

function group(title:string, rows:Record<string,string|number|null>) {
  return '<section><h2>'+esc(tr(title))+'</h2><dl>'+Object.entries(rows).map(([key,value])=>
    '<dt>'+esc(tr(key))+'</dt><dd>'+esc(value??tr('Unavailable'))+'</dd>').join('')+'</dl></section>';
}

export function communicationDetails(data:CommunicationInfo) {
  let html=group('Active project configuration',{
    'Target mode':data.target==='simulation'?tr('Simulation'):tr('Device'),
    'Project device':data.device,'Application':data.application,'CODESYS':data.ideVersion,
  });
  if(data.target==='simulation') return html+'<p>'+tr('Simulation has no physical route.')+'</p>';
  const g=data.gateway, scan=data.lastScan;
  html+=group('Configured route',{'Device name':data.configuredName,'CODESYS address':data.address,
    'Tracking mode':data.tracking==='Dummy'?tr('Untracked (Dummy)'):data.tracking,'Gateway GUID':data.gatewayGuid});
  if(g.status==='configured'){
    html+=group('Gateway',{'Gateway name':g.name,'Driver':g.driver,'Gateway host':g.host,'Gateway port':g.port});
  } else {
    html+='<p>'+tr(g.status==='ambiguous'?'Multiple gateways have the same ID.':
      g.status==='missing'?'The configured gateway was not found.':'Gateway details unavailable in this IDE.')+'</p>';
  }
  html+=group('Last device scan',{'Device name':scan.name,'PLC IP and port':scan.endpoint,
    'Vendor':scan.vendor,'Model':scan.model,'Target version':scan.version,'Target ID':scan.targetId});
  if(g.status!=='configured') return html;
  const cache=g.cache;
  html+='<section><h2>'+tr('Cached devices')+'</h2>';
  if(!cache || !cache.devices.length) return html+'<p>'+tr(cache?'No cached devices.':'Device cache unavailable.')+'</p></section>';
  if(cache.truncated) html+='<p>'+tr('Showing the first 64 cached devices.')+'</p>';
  return html+'<table><thead><tr>'+['Device name','Router address','Vendor','Model'].map(k=>
    '<th scope="col">'+tr(k)+'</th>').join('')+'</tr></thead><tbody>'+cache.devices.map(d=>
    '<tr>'+[d.name,d.address,d.vendor,d.model].map(v=>'<td>'+esc(v??'—')+'</td>').join('')+'</tr>').join('')+
    '</tbody></table></section>';
}

export function communicationPage(nonce:string) {
  return `<!doctype html><html><head><meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
    <style nonce="${nonce}">
    body{max-width:960px;margin:0 auto;padding:16px;line-height:1.5;overflow-wrap:anywhere}
    header{display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:space-between}
    h1{font-size:1.35em;margin:0}h2{font-size:1.1em;margin:0 0 8px}
    section{border-top:1px solid var(--vscode-panel-border);padding:14px 0}
    dl{display:grid;grid-template-columns:minmax(100px,32%) 1fr;margin:0;gap:5px 12px}
    dt,p{color:var(--vscode-descriptionForeground)}dd{margin:0;user-select:text}
    button{font:inherit;color:var(--vscode-button-foreground);background:var(--vscode-button-background);
      border:1px solid var(--vscode-contrastBorder,transparent);padding:4px 12px;border-radius:4px;cursor:pointer}
    .actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:10px 0}
    select{flex:1;min-width:120px;max-width:100%;padding:5px;color:var(--vscode-dropdown-foreground);background:var(--vscode-dropdown-background);border:1px solid var(--vscode-dropdown-border)}

    button:disabled{opacity:.52;cursor:default}
    button:enabled:hover{background:var(--vscode-button-hoverBackground)}
    button:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}
    table{width:100%;table-layout:fixed;border-collapse:collapse}td,th{text-align:left;padding:5px;border-bottom:1px solid var(--vscode-panel-border)}
    :focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}
    summary{cursor:pointer;padding:6px 0}
    article{min-width:0}
    main:has(.rail){display:grid;grid-template-columns:minmax(126px,18%) minmax(0,1fr);gap:24px}
    .rail{border-right:1px solid var(--vscode-panel-border);padding:8px 10px 0 0}
    .rail button{display:block;width:100%;text-align:left;color:var(--vscode-foreground);background:none;padding:8px}
    .rail button:enabled:hover{background:var(--vscode-list-hoverBackground)}
    .rail button[aria-current]{color:var(--vscode-textLink-foreground);background:var(--vscode-list-inactiveSelectionBackground)}
    @media(max-width:720px){main:has(.rail){display:block}.rail{display:none}}
    nav{display:flex;flex-wrap:wrap;align-items:center;gap:14px;border-bottom:1px solid var(--vscode-panel-border);padding:10px 0}
    nav details{position:relative}nav details[open]{background:var(--vscode-editorWidget-background);z-index:1}
    nav summary{padding:4px 8px}
    nav details div{position:absolute;top:100%;width:210px;max-width:70vw;padding:4px;border:1px solid var(--vscode-widget-border,var(--vscode-panel-border));background:var(--vscode-editorWidget-background);box-shadow:0 4px 12px var(--vscode-widget-shadow)}
    nav details:last-child div{right:0}
    nav details button{display:block;width:100%;text-align:left}
    nav details button,.actions button+button{color:var(--vscode-foreground);background:transparent}
    nav details button:enabled:hover,.actions button+button:enabled:hover,.devices label:hover{background:var(--vscode-list-hoverBackground)}
    .route{display:grid;grid-template-columns:1fr 1.4fr 1fr;gap:8px;padding:24px 0 16px}
    .node{min-width:0;display:flex;flex-direction:column;align-items:center;text-align:center;gap:6px;position:relative}
    .node:not(:last-child)::after{content:"";position:absolute;left:calc(50% + 32px);width:calc(120% - 56px);top:20px;border-top:1px solid var(--vscode-descriptionForeground)}
    .hub.node::after{width:calc(85.71% - 56px)}
    .node.inactive{opacity:.65}
    .node svg{width:48px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linejoin:round}
    .node span,.node code{color:var(--vscode-descriptionForeground);font-variant-numeric:tabular-nums}
    .node strong:before{content:"";display:inline-block;width:7px;height:7px;background:var(--vscode-descriptionForeground);border-radius:50%;margin-right:6px}
    .node strong.live:before{background:var(--vscode-testing-iconPassed)}
    select{flex:none;min-width:0;width:100%}
    aside{padding:14px 0;border-top:1px solid var(--vscode-panel-border)}
    dialog{padding:18px;width:min(630px,84vw);box-sizing:border-box;background:var(--vscode-editorWidget-background);color:var(--vscode-foreground);border:1px solid var(--vscode-focusBorder);box-shadow:0 8px 24px var(--vscode-widget-shadow)}
    dialog::backdrop{background:rgba(0,0,0,.45)}
    .picker{display:grid;grid-template-columns:1fr 1fr;gap:12px}
    .devices{overflow:auto;max-height:42vh}
    .devices label{display:flex;gap:6px;padding:6px;align-items:center;cursor:pointer}
    .devices label:has(:checked){background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground)}
    .devices label:has(:disabled){opacity:.6;cursor:default}
    .devices code{margin-left:auto}
    dialog .actions{justify-content:flex-end;margin-bottom:0}
    [hidden]{display:none!important}
    [role=status]{margin:8px 0;min-height:1.5em}
    [aria-busy=true]{color:var(--vscode-progressBar-background)}
    @media(max-width:540px){.picker{grid-template-columns:1fr}.devices{max-height:26vh}.route{grid-template-columns:1fr}
      .route .node{display:grid;grid-template-columns:36px 1fr;text-align:left;gap:3px 10px}
      .node svg{grid-row:1/4;width:34px}.route .node::after{display:none}.node>*:not(svg){grid-column:2}
      nav details div{right:0;max-width:48vw}nav{gap:6px}}
    @media(max-width:340px){dl{display:block}dd{margin-bottom:6px}}
    </style></head><body>
    <header><h1>${tr('Communication settings')}</h1><button data-action="refresh">${tr('Refresh')}</button></header>
    <p role="status"></p><main></main>
    <footer><details><summary>${tr('About these readings')}</summary>${tr('Refresh reads IDE settings. Scan records may be stale and do not confirm a live connection.')}</details></footer>
    <script nonce="${nonce}">
    const api=acquireVsCodeApi(), button=document.querySelector('button'), main=document.querySelector('main');
    const statusLine=document.querySelector('[role=status]');
    let busy=false, timer, started=0;
    const gateway=()=>document.getElementById('gateway');
    function wait(label,entering=false){
      clearInterval(timer);
      const tick=()=>{
        const elapsed=Math.floor((Date.now()-started)/1000);
        statusLine.textContent=label+' · '+elapsed+' s'+(elapsed>=8 && !entering?' · '+${JSON.stringify(tr('Check CODESYS for a format upgrade, certificate or sign-in prompt.'))}:'');
      };
      tick();timer=setInterval(tick,1000);
    }
    function send(action,index){
      if(busy)return;
      busy=true;started=Date.now();
      button.disabled=true;
      main.querySelectorAll('[data-action]:not([data-action="log"]),select').forEach(el=>el.disabled=true);
      statusLine.setAttribute('aria-busy','true');
      wait(${JSON.stringify(tr('Waiting for CODESYS…'))});
      api.postMessage({action,index,gateway:gateway()?.value});
    }
    function endpoint(){
      const option=gateway()?.selectedOptions[0];
      if(!option)return;
      const g=option.dataset;
      const recent=main.querySelector('[data-action="reselect"]');
      if(recent)recent.hidden=recent.dataset.gateway!==gateway().value;
      const different=gateway().value.toLowerCase()!==gateway().dataset.current.toLowerCase();
      main.querySelectorAll('#application button:not([data-action="save"])').forEach(b=>{
        if(!b.dataset.original)b.dataset.original=String(b.disabled);
        b.disabled=different || b.dataset.original==='true';
      });
      const target=main.querySelector('.plc');
      if(target){
        target.classList.toggle('inactive',different);
        const lamp=target.querySelector('strong');
        if(!lamp.dataset.live)lamp.dataset.live=String(lamp.classList.contains('live'));
        lamp.classList.toggle('live',!different && lamp.dataset.live==='true');
      }
      main.querySelector('.hub strong').classList.toggle('live',!!gateway().value && gateway().value===gateway().dataset.replied);
      document.getElementById('endpoint').textContent=[g.driver,g.host,g.port].filter(Boolean).join(' · ');
    }
    document.addEventListener('click',e=>{
      const b=e.target.closest('button');
      main.querySelectorAll('nav details').forEach(d=>{if(!d.contains(e.target)||b)d.open=false});
      if(!b || b.disabled)return;
      if(b.hasAttribute('data-close')){b.closest('dialog').close();return}
      if(b.dataset.view){
        const section=document.getElementById(b.dataset.view);
        if(section){
          main.querySelectorAll('aside').forEach(el=>el.hidden=true);
          section.hidden=false;
          main.querySelectorAll('.rail button').forEach(el=>el.toggleAttribute('aria-current',el.dataset.view===b.dataset.view));
          if(section.matches('aside'))section.parentElement.querySelector('nav').after(section);
          if(section.tagName==='DETAILS')section.open=true;
          section.scrollIntoView({block:'nearest'});
          (section.querySelector('summary,button:enabled')||section).focus();
        }
        return;
      }
      if(busy && b.dataset.action==='log'){api.postMessage({action:'log'});return}
      if(b.dataset.action==='apply'){
        const dialog=b.closest('dialog');
        dialog.onclose=null;dialog.close();
      }
      if(b.dataset.action)send(b.dataset.action,Number(b.dataset.index));
    });
    document.addEventListener('keydown',e=>{
      if(e.key==='Escape')main.querySelectorAll('nav details[open]').forEach(d=>{d.open=false;d.querySelector('summary').focus()});
    });
    document.addEventListener('dblclick',e=>{
      const radio=e.target.closest('.devices label')?.querySelector('input[name="target"]');
      if(!radio || radio.disabled || busy)return;
      radio.checked=true;
      radio.dispatchEvent(new Event('change',{bubbles:true}));
      main.querySelector('[data-action="apply"]')?.click();
    });
    document.addEventListener('change',e=>{
      if(e.target.name==='target'){
        const i=Number(e.target.value);
        main.querySelector('.preview p').hidden=true;
        main.querySelectorAll('.preview dl').forEach((el,n)=>el.hidden=n!==i);
        const apply=main.querySelector('[data-action="apply"]');
        apply.dataset.index=i;apply.disabled=false;
        return;
      }
      if(e.target.id!=='gateway')return;
      endpoint();
      const scan=main.querySelector('[data-action="scan"]');
      if(e.target.value!==e.target.dataset.current)statusLine.textContent=${JSON.stringify(tr('Gateway selected for scanning. The active path is unchanged.'))};
      else statusLine.textContent='';
      if(scan)scan.disabled=!e.target.value || scan.dataset.locked==='true';
      main.querySelectorAll('[data-action="apply"]').forEach(b=>b.disabled=true);
    });
    window.addEventListener('message',({data})=>{
      if(data.busy){wait(data.status,data.entering);return}
      if(data.patch){
        // Keep the gateway dropdown, menus and keyboard focus in place.
        if(busy || !gateway())return;
        const dialog=main.querySelector('dialog');
        if(!data.hasScan){
          if(dialog){dialog.onclose=null;dialog.remove()}
          main.querySelector('[data-action="reselect"]')?.remove();
        }
        const old=main.querySelector('#application');
        if(old && old.dataset.source!==data.application){
          const template=document.createElement('template');
          template.innerHTML=data.application;
          const next=template.content.firstElementChild;
          next.dataset.source=data.application;
          if(old.querySelector('details[open]') && next.querySelector('details'))next.querySelector('details').open=true;
          const focus=old.contains(document.activeElement)?document.activeElement:null;
          old.replaceWith(next);
          if(focus){
            const item=focus.tagName==='SUMMARY'?next.querySelector('summary'):
              [...next.querySelectorAll('button')].find(b=>b.dataset.action===focus.dataset.action);
            item?.focus({preventScroll:true});
          }
        }
        const scan=main.querySelector('[data-action="scan"]');
        scan.dataset.locked=String(!data.canScan);
        scan.disabled=!data.canScan || !gateway().value;
        main.querySelector('.pc strong').classList.toggle('live',data.pc);
        main.querySelector('.plc strong').dataset.live=String(data.verified);
        main.querySelector('.plc span').textContent=data.pathLabel;
        gateway().dataset.replied=data.replied;
        endpoint();
        if(statusLine.textContent!==data.status)statusLine.textContent=data.status;
        return;
      }
      const previous=busy?null:gateway()?.value;
      const dialog=main.querySelector('dialog[open]');
      if(dialog && !busy){
        dialog.onclose=()=>{if(!busy)window.dispatchEvent(new MessageEvent('message',{data}))};
        return;
      }
      clearInterval(timer);
      busy=false;
      statusLine.removeAttribute('aria-busy');
      statusLine.textContent=data.status;
      button.disabled=false;
      const opened=main.querySelector('#info')?.open;
      const more=main.querySelector('#application details')?.open;
      main.innerHTML=data.html;
      main.querySelector('.rail button')?.setAttribute('aria-current','true');
      if(more && main.querySelector('#application details'))main.querySelector('#application details').open=true;
      if(opened && main.querySelector('#info'))main.querySelector('#info').open=true;
      main.querySelectorAll('nav details').forEach(d=>{
        const menu=document.createElement('div');
        d.querySelectorAll('button').forEach(b=>menu.appendChild(b));d.appendChild(menu);
      });
      const scan=main.querySelector('[data-action="scan"]');
      if(scan?.disabled && gateway()?.value)scan.dataset.locked='true';
      if(previous && gateway() && [...gateway().options].some(o=>o.value===previous))gateway().value=previous;
      endpoint();
      if(data.openScan)main.querySelector('dialog')?.showModal();
    });
    send('refresh');
    </script></body></html>`;
}
