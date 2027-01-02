import * as vscode from 'vscode';
import {
  CommunicationInfo, DeviceListing, DeviceDiscovery, deviceGateways, scanDevices, setDevicePath,
  communicationInfo, onlineSession, onlineIssueHint, OnlineAccessError, ThreeWaySyncEngine,
} from '@codesys-anywhere/core';
import {tr} from './ui/language';
import {esc} from './ui/telemetryRenderer';
import {communicationDetails,communicationPage} from './ui/communication';
import {OnlineAccess} from './onlineAccess';

const issues:Record<string,string>={
  BRIDGE_OFFLINE:'Bridge is currently offline.',
  AMBIGUOUS_DEVICE:'Select a single device for the active application.',
  DEVICE_BUSY:'Log out and end monitoring before changing the path.',
  DEVICE_REQUIRED:'Simulation has no physical route.',
  GATEWAY_AMBIGUOUS:'Check duplicate or missing gateway IDs in CODESYS.',
  GATEWAY_CHANGED:'Gateway changed. Refresh and scan again.',
  SCAN_CHANGED:'Device list changed. Scan again.',
  SELECTION_EXPIRED:'Selection expired. Refresh and scan again.',
  SCAN_TOO_LARGE:'Too many devices. Use the CODESYS device editor.',
  ROUTE_READBACK_FAILED:'Path could not be verified. Check the working copy before saving.',
  DEVICE_EDITOR_FAILED:'CODESYS could not complete the operation. Check the gateway and any open IDE dialogs.',
  DEVICE_AUTH_FAILED:'Device authentication failed. Check the CODESYS login window.',
  DEVICE_NOT_ACTIVE:'This device does not own the active application. Select its application in CODESYS first.',
};
function errorHint(err:unknown) {
  const code=err instanceof OnlineAccessError?err.code:'COMMUNICATION_UNAVAILABLE';
  const msg=Object.prototype.hasOwnProperty.call(issues,code)?issues[code]:onlineIssueHint(code);
  return tr(msg===code?'Could not read communication settings. Check the active device in CODESYS.':msg)+' · '+code;
}

export function openDevicePanel(root:string,engine:ThreeWaySyncEngine,access:OnlineAccess,
  active:()=>boolean,nonce:string, device?:string) {
  const panel=vscode.window.createWebviewPanel('codesysAnywhere.communication',tr('Communication details'),
    vscode.ViewColumn.Active,{enableScripts:true,localResourceRoots:[]});
  let closed=false,busy=false,listing:DeviceListing|undefined,scan:DeviceDiscovery|undefined;
  let report:CommunicationInfo|undefined, gateway='',details='',result='',notice='';
  const current=()=> !closed && active() && vscode.workspace.isTrusted;
  const ensure=()=>{if(!current())throw new OnlineAccessError('PROJECT_MISMATCH');};
  const button=(action:string,label:string,disabled=false)=>
    '<button data-action="'+action+'" '+(disabled?'disabled':'')+'>'+esc(tr(label))+'</button>';
  function session() {
    const hb=engine.transport.getHeartbeat(5000);
    if(!hb?.projectOpen || !engine.sameProject(engine.getConfig().projectFile,hb.openProjectPath))return '';
    const a=hb.onlineAccess;
    const ready=a && 'target' in a && a.target==='device' && a.approved && !a.pending && a.state==='offline';
    const route=report?.target==='device' && report.tracking==='Dummy';
    const state=a && 'state' in a ? a.state.toUpperCase() : tr('Unavailable');
    const hint=a && 'pending' in a && a.pending?'Confirm the first read request in CODESYS. This page updates after approval.':route?'The IDE reports an untracked path. Verify the active path and reload the saved project Bridge before login.':
      a?.issue?onlineIssueHint(a.issue):hb.onlineIssue?onlineIssueHint(hb.onlineIssue):'';
    return '<section><h2>'+tr('Online debugging')+' · '+esc(state)+'</h2>'+
      (hint?'<p>'+esc(tr(hint))+'</p>':'')+'<div class="actions">'+
      button('authenticate','Check device login',!ready || route)+
      button('access',ready?'Log in without download':'Read access',!a || route)+
      button('watch','Watch',!a?.readable)+'</div><p>'+tr('Device login checks credentials. Application login keeps the current program. No download or start.')+'</p>'+
      '<details><summary>'+tr('Device credentials stay in CODESYS.')+'</summary><p>'+
      tr('For error 78 during initial setup, check uppercase, lowercase, digits and special characters.')+'</p></details></section>';
  }
  function render(status:string) {
    let toolbar='';
    if(listing){
      const opts=listing.gateways.map(g=>'<option value="'+esc(g.guid)+'" '+(g.guid===gateway?'selected':'')+'>'+
        esc([g.name,g.driver,g.host,g.port].filter(Boolean).join(' · ')||g.guid)+'</option>').join('');
      toolbar='<div class="actions"><label for="gateway">'+tr('Gateway')+'</label><select id="gateway">'+
        '<option value="">'+tr('Choose a gateway')+'</option>'+opts+'</select>'+
        button('scan','Scan network',!gateway || engine.transport.getHeartbeat()?.plcOnline!==false)+'</div>';
    }
    void panel.webview.postMessage({status,html:toolbar+result+(notice?'<p>'+esc(notice)+'</p>':'')+
      (listing?session():'')+details});
  }
  async function load(){
    listing=undefined; scan=undefined; report=undefined; details=result=notice=gateway='';
    const beat=engine.transport.getHeartbeat(5000);
    if(beat?.capabilities?.includes('device_editor_v1')){
      try{
        const next=await deviceGateways(root);
        if(device && device!==next.device)throw new OnlineAccessError('DEVICE_NOT_ACTIVE');
        listing=next;
        gateway=next.gateways.some(g=>g.guid===next.current)?next.current:'';
        if(!gateway && next.gateways.length===1)gateway=next.gateways[0].guid;
      } catch(e){
        if(!(e instanceof OnlineAccessError) || (e.code!=='DEVICE_REQUIRED' &&
           (device || !['ONLINE_BRIDGE_UPDATE_REQUIRED','DEVICE_EDITOR_FAILED','GATEWAY_AMBIGUOUS'].includes(e.code))))throw e;
        if(e.code!=='DEVICE_REQUIRED')notice=errorHint(e);
      }
    }else if(device)throw new OnlineAccessError('ONLINE_BRIDGE_UPDATE_REQUIRED');
    try{
      report=await communicationInfo(root);
      details=communicationDetails(report);
    }catch(err){
      if(!listing || !(err instanceof OnlineAccessError) || err.code!=='DEVICE_ROUTE_UNVERIFIED')throw err;
      notice=tr('Choose a gateway and scan to select a device. Offline editing remains available.');
    }
    ensure();
  }
  async function handle(msg:{action:string;gateway?:string;index?:number}){
    if(!current() || busy || !msg || !['refresh','scan','apply','access','authenticate','watch'].includes(msg.action))return;
    busy=true;
    let status='';
    const progress=(label:string)=>void panel.webview.postMessage({busy:true,status:tr(label)});
    try{
      if(msg.action==='refresh'){
        progress('Reading communication settings…');
        await load();
        status=tr('Read at')+' · '+new Date().toLocaleString();
      }else if(listing && msg.action==='scan'){
        const id=msg.gateway;
        if(!id || !listing.gateways.some(g=>g.guid===id))throw new OnlineAccessError('GATEWAY_CHANGED');
        gateway=id;scan=undefined;result='';
        progress('Scanning the selected gateway…');
        // Refresh the short-lived ticket, without silently changing the operator selection.
        const fresh=await deviceGateways(root);
        if(fresh.device!==listing.device || JSON.stringify(fresh.gateways.find(g=>g.guid===id))!==
           JSON.stringify(listing.gateways.find(g=>g.guid===id)))throw new OnlineAccessError('GATEWAY_CHANGED');
        ensure();
        scan=await scanDevices(root,fresh,id);
        result='<section><h2>'+tr('Select device')+'</h2>'+scan.devices.map((d,i)=>
          '<button class="device" data-action="apply" data-index="'+i+'" '+(d.selectable?'':'disabled')+'>'+
          '<b>'+esc(d.name||'—')+'</b> <code>'+esc(d.address||'—')+'</code><small>'+
          esc([d.vendor,d.model,!d.selectable?tr('Unavailable'):''].filter(Boolean).join(' · '))+'</small></button>'
        ).join('')+'</section>';
        status=scan.devices.length?tr('Devices found')+' · '+scan.devices.length:tr('No devices found.');
      }else if(listing && scan && msg.action==='apply' && msg.gateway===gateway && typeof msg.index==='number'){
        const index=msg.index;
        const selected=scan.devices[index];
        if(!selected?.selectable || !Number.isInteger(index))throw new OnlineAccessError('SCAN_CHANGED');
        const g=listing.gateways.find(g=>g.guid===gateway)!;
        const ok=tr('Set active path');
        progress('Waiting for confirmation in VS Code…');
        const confirmed=await vscode.window.showInformationMessage(tr('Set the communication path in this working copy?'),
          {modal:true,detail:[listing.label,[g.name,g.host,g.port,g.guid].filter(Boolean).join(' · '),
            [selected.name,selected.model,selected.vendor,selected.address].filter(Boolean).join(' · '),
            tr('Changes the IDE working copy only. No automatic save, login or download.')].join('\n')},ok);
        if(confirmed!==ok)return;
        ensure();
        progress('Checking the selected path…');
        await setDevicePath(root,gateway,scan,index);
        listing=scan=undefined;
        result=details=notice='';
        status=tr('Path verified in the working copy. Save in CODESYS and reload the Bridge before login.');
      }else if(listing && msg.action==='watch'){
        await vscode.commands.executeCommand('codesysAnywhere.liveWatch');
      }else if(listing && (msg.action==='access'||msg.action==='authenticate')){
        const fresh=await deviceGateways(root);
        if(fresh.device!==listing.device || fresh.current!==listing.current)throw new OnlineAccessError('ONLINE_TARGET_CHANGED');
        ensure();
        progress('Waiting for CODESYS. Complete any device credentials or certificate prompt in the IDE.');
        if(msg.action==='access')status=await access.manage(root,current)||'';
        else{
          await onlineSession(root,'authenticate');
          status=tr('Device login verified. Application state unchanged.');
        }
      }
    }catch(err){
      status=errorHint(err);
      if(msg.action==='apply'){result='';scan=undefined;}
    }finally{
      busy=false;
      if(current())render(status);
    }
  }
  const listener=panel.webview.onDidReceiveMessage(handle);
  // Observe the existing heartbeat only. Never poll the gateway or retry a login.
  let lastSession='';
  const poll=setInterval(()=>{
    if(!current() || !listing || busy || !panel.visible)return;
    const hb=engine.transport.getHeartbeat(5000);
    const raw=hb?.onlineAccess;
    const a=raw && 'target' in raw ? raw : undefined;
    const key=JSON.stringify([hb?.pid,hb?.plcOnline,a?.pending,a?.approved,a?.state,a?.readable,raw?.issue]);
    if(lastSession && key!==lastSession){
      const status=a?.pending ? tr('Confirm the first read request in CODESYS. This page updates after approval.')
        : raw?.issue ? tr(onlineIssueHint(raw.issue)) : a?.approved ? tr('Read access enabled')+' · '+a.state.toUpperCase()
        : !hb ? tr('Bridge is currently offline.') : tr('Read access disabled');
      render(status);
    }
    lastSession=key;
  },1000);
  panel.onDidDispose(()=>{closed=true;clearInterval(poll);listener.dispose();});
  panel.webview.html=communicationPage(nonce);
  return panel;
}
