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
    body{max-width:760px;margin:0 auto;padding:16px;line-height:1.5;overflow-wrap:anywhere}
    header{display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:space-between}
    h1{font-size:1.35em;margin:0}h2{font-size:1.1em;margin:0 0 8px}
    section{border-top:1px solid var(--vscode-panel-border);padding:14px 0}
    dl{display:grid;grid-template-columns:minmax(100px,32%) 1fr;margin:0;gap:5px 12px}
    dt,p{color:var(--vscode-descriptionForeground)}dd{margin:0;user-select:text}
    button{font:inherit;color:var(--vscode-button-foreground);background:var(--vscode-button-background);
      border:1px solid var(--vscode-contrastBorder,transparent);padding:4px 12px;border-radius:4px;cursor:pointer}
    .actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:10px 0}
    select{flex:1;min-width:120px;max-width:100%;padding:5px;color:var(--vscode-dropdown-foreground);background:var(--vscode-dropdown-background);border:1px solid var(--vscode-dropdown-border)}
    .device{display:block;width:100%;text-align:left;margin:3px 0;padding:9px 12px;color:var(--vscode-foreground);background:var(--vscode-list-inactiveSelectionBackground)}
    .device small{display:block}.device code{float:right}.device:enabled:hover{background:var(--vscode-list-hoverBackground)}
    button:disabled{opacity:.52;cursor:default}
    button:enabled:not(.device):hover{background:var(--vscode-button-hoverBackground)}
    button:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}
    table{width:100%;table-layout:fixed;border-collapse:collapse}td,th{text-align:left;padding:5px;border-bottom:1px solid var(--vscode-panel-border)}
    @media(max-width:340px){dl{display:block}dd{margin-bottom:6px}}
    </style></head><body>
    <header><h1>${tr('Communication details')}</h1><button data-action="refresh">${tr('Refresh')}</button></header>
    <p>${tr('Refresh reads IDE settings. Scan records may be stale and do not confirm a live connection.')}</p>
    <p role="status"></p><main></main>
    <script nonce="${nonce}">
    const api=acquireVsCodeApi(), button=document.querySelector('button'), main=document.querySelector('main');
    const statusLine=document.querySelector('[role=status]');
    function send(action,index){
      if(main.inert)return;
      main.inert=true;
      button.disabled=true;
      api.postMessage({action,index,gateway:document.getElementById('gateway')?.value});
    }
    document.addEventListener('click',e=>{
      const b=e.target.closest('button[data-action]');
      if(b && !b.disabled)send(b.dataset.action,Number(b.dataset.index));
    });
    document.addEventListener('change',e=>{
      if(e.target.id!=='gateway')return;
      const scan=main.querySelector('[data-action="scan"]');
      if(scan)scan.disabled=!e.target.value || scan.dataset.locked==='true';
      main.querySelectorAll('[data-action="apply"]').forEach(b=>b.disabled=true);
    });
    window.addEventListener('message',({data})=>{
      statusLine.textContent=data.status;
      if(data.busy)return;
      main.inert=false;
      button.disabled=false;
      main.innerHTML=data.html;
      const scan=main.querySelector('[data-action="scan"]');
      if(scan?.disabled && document.getElementById('gateway')?.value)scan.dataset.locked='true';
    });
    send('refresh');
    </script></body></html>`;
}
