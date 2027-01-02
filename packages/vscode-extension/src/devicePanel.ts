import * as vscode from 'vscode';
import {
  CommunicationInfo, DeviceListing, DeviceDiscovery, deviceGateways, scanDevices, setDevicePath,
  communicationInfo, onlineIssueHint, OnlineAccessError, ThreeWaySyncEngine,
} from '@codesys-anywhere/core';
import {tr} from './ui/language';
import {esc} from './ui/telemetryRenderer';
import {communicationDetails,communicationPage} from './ui/communication';
import {OnlineAccess,applicationState} from './onlineAccess';

const issues:Record<string,string>={
  AGENT_TIMEOUT:'CODESYS did not reply. Check for a format upgrade or authentication prompt, then refresh before retrying.',
  BRIDGE_OFFLINE:'Bridge is currently offline.',
  AMBIGUOUS_DEVICE:'Select a single device for the active application.',
  DEVICE_BUSY:'Log out and end monitoring before changing the path.',
  DEVICE_REQUIRED:'Simulation has no physical route.',
  GATEWAY_AMBIGUOUS:'Check duplicate or missing gateway IDs in CODESYS.',
  GATEWAY_CHANGED:'Gateway changed. Refresh and scan again.',
  SCAN_TOO_LARGE:'Too many devices. Use the CODESYS device editor.',
  ROUTE_READBACK_FAILED:'Path could not be verified. Check the working copy before saving.',
  SCAN_CHECK_FAILED:'Could not read the gateway cache. Refresh and scan again.',
  DEVICE_PATH_SET_FAILED:'CODESYS rejected the path. Refresh and check the working copy.',
  DEVICE_EDITOR_FAILED:'The Bridge device operation failed. Update Bridge and refresh. See the output log for the operation and code.',
  DEVICE_AUTH_FAILED:'Device authentication failed. Check the CODESYS login window.',
  DEVICE_NOT_ACTIVE:'This device does not own the active application. Select its application in CODESYS first.',
};
function errorHint(err:unknown) {
  const code=err instanceof OnlineAccessError?err.code:'COMMUNICATION_UNAVAILABLE';
  const msg=Object.prototype.hasOwnProperty.call(issues,code)?issues[code]:onlineIssueHint(code);
  return tr(msg===code?'Could not read communication settings. Check the active device in CODESYS.':msg)+' · '+code;
}

export function openDevicePanel(root:string,engine:ThreeWaySyncEngine,access:OnlineAccess,
  active:()=>boolean,nonce:string, device:string|undefined, activity:(label:string)=>void, record:(status:string)=>void=()=>{}) {
  const panel=vscode.window.createWebviewPanel('codesysAnywhere.communication',tr('Communication details'),
    vscode.ViewColumn.Active,{enableScripts:true,localResourceRoots:[]});
  let closed=false,busy=false,listing:DeviceListing|undefined,scan:DeviceDiscovery|undefined;
  let listedAt=0, scannedAt=0, pathFailed=false;
  // A gateway reply is short-lived evidence, never inferred from saved settings.
  let response:{gateway:string;pid:number;address?:string}|undefined;
  const freshReply=()=>!!response && Date.now()>=scannedAt && Date.now()-scannedAt<115000;
  // Leave a small margin before the Bridge consumes its 120 s ticket.
  const recent=()=>!!scan?.devices.length && Date.now()>=scannedAt && Date.now()-scannedAt<115000;
  let report:CommunicationInfo|undefined, gateway='',details='',result='',notice='';
  const current=()=> !closed && active() && vscode.workspace.isTrusted;
  const ensure=()=>{if(!current())throw new OnlineAccessError('PROJECT_MISMATCH');};
  const button=(action:string,label:string,disabled=false)=>
    '<button data-action="'+action+'" '+(disabled?'disabled':'')+'>'+esc(tr(label))+'</button>';
  function session(hb:ReturnType<typeof engine.transport.getHeartbeat>) {
    if(!hb?.projectOpen || !engine.sameProject(engine.getConfig().projectFile,hb.openProjectPath))
      return '<section id="application"><p>'+tr(hb?'Check the open project in Windows.':'Bridge is currently offline.')+'</p></section>';
    const raw=hb.onlineAccess;
    const a=raw && 'target' in raw ? raw : undefined;
    const dirty=hb.projectDirty!==false;
    const compatible=hb.capabilities?.includes('editor_session_v1');
    const ready=compatible && !dirty && a?.target==='device' && a.state==='offline' && hb.plcOnline===false
      && !pathFailed && (!raw?.issue || raw.issue==='APPROVAL_NOT_SAVED') && !hb.onlineIssue;
    const state=applicationState(a?.state || (hb.plcOnline===true?'online':
      hb.plcOnline===false && raw?.issue!=='ONLINE_STATE_UNKNOWN'?'offline':undefined));
    const issue=raw?.issue || hb.onlineIssue;
    const hint=pathFailed ? issues.ROUTE_READBACK_FAILED : dirty ? 'Save the working copy first. If CODESYS asks to upgrade the file format, review the prompt there.'
      : !compatible ? onlineIssueHint('ONLINE_BRIDGE_UPDATE_REQUIRED')
      : issue==='DEVICE_ROUTE_UNVERIFIED' && hb.plcOnline===true ? 'The IDE has an application login. Its route is unverified. Log out in CODESYS before selecting a controller.'
      : issue==='DEVICE_ROUTE_UNVERIFIED' && hb.plcOnline===false ? 'Scan the gateway and confirm the controller, even if the address is already shown.'
      : issue ? onlineIssueHint(issue)
      : hb.plcOnline===true && !a?.editorOwned ? 'Application logged in outside VS Code.'
      : ready ? 'Log in to the existing application without downloading or starting it.'
      : a?.readable ? 'Open Watch to select variables.' : '';
    return '<section id="application" tabindex="-1"><h2>'+tr('Application')+' · '+esc(state)+'</h2>'+
      (hint?'<p>'+esc(tr(hint))+'</p>':'')+
      '<div class="actions">'+
      (hb.projectDirty===true ? button('save','Save working copy',hb.plcOnline!==false || !hb.writeCompatible):'')+
      (a?.editorOwned?button('logout','Log out',dirty || hb.plcOnline!==true):
        hb.plcOnline===true?'':button('login','Log in',!ready))+
      button('watch','Watch',!a?.readable || hb.plcOnline!==true)+'</div>'+
      '<details><summary>'+tr('More sign-in options')+'</summary><p>'+button('native','Log in via CODESYS',!ready)+
      button('authenticate','Check device login',!ready)+'</p><p>'+tr('For first setup, scan and select the device. If prompted, choose first administrator. For unsupported setup or a required password change, use CODESYS.')+'</p></details></section>';
  }
  function render(status:string, openScan=false, beat=engine.transport.getHeartbeat(5000), passive=false) {
    const activeRoute=report?.target==='device'?report:undefined;
    let toolbar='';
    if(listing){
      const opts=passive?'':listing.gateways.map(g=>'<option value="'+esc(g.guid)+'" '+(g.guid===gateway?'selected':'')+
        ' data-host="'+esc(g.host??'—')+'" data-port="'+esc(g.port??'—')+'" data-driver="'+esc(g.driver??'—')+'">'+
        esc(g.name||g.guid)+'</option>').join('');
      const offline=beat?.plcOnline===false && beat.projectDirty===false && !!beat.projectOpen &&
        engine.sameProject(engine.getConfig().projectFile,beat.openProjectPath);
      const matched=!pathFailed && !!beat?.projectOpen && engine.sameProject(engine.getConfig().projectFile,beat.openProjectPath)
        && activeRoute?.gatewayGuid===listing.current && !!activeRoute?.address;
      const online=matched && beat?.plcOnline===true && beat.onlineAccess && 'target' in beat.onlineAccess
        && beat.onlineAccess.target==='device' && ['run','stop','online'].includes(beat.onlineAccess.state);
      const confirmed=!!(matched && beat?.onlineAccess && 'target' in beat.onlineAccess
        && beat.onlineAccess.target==='device' && beat.onlineAccess.state==='offline' && !beat.onlineAccess.issue);
      const replied=beat && freshReply() && response?.pid===beat.pid ? response : undefined;
      const selected=!!(matched && replied?.address && replied.gateway===listing.current &&
        replied.address===activeRoute?.address && !beat?.onlineAccess?.issue);
      const bound=activeRoute?.tracking==='Dummy' && (confirmed || selected);
      const verified=!!online || selected || bound;
      const liveGateway=online || bound ? listing.current : replied?.gateway;
      const pathLabel=online?'Application online':bound?'Selected by scan · IDE not tracking':
        selected?'Path verified':activeRoute?.tracking==='Dummy'?'Saved address · Scan to confirm':
        !activeRoute?.address?'No active path':beat?.plcOnline===false?'Path configured · Application offline':'Unavailable';
      if(passive){
        void panel.webview.postMessage({patch:true,status,application:session(beat),pc:!!beat,
          replied:liveGateway||'',verified,pathLabel:tr(pathLabel),canScan:offline,hasScan:recent()});
        return;
      }
      const controller=activeRoute?.configuredName || activeRoute?.device || listing.label;
      const node=(kind:string,path:string,title:string,body:string,lit=false)=>
        '<div class="node '+kind+'"><svg viewBox="0 0 48 40" aria-hidden="true"><path d="'+path+'"/></svg>'+
        '<strong class="'+(lit?'live':'')+'">'+esc(title)+'</strong>'+body+'</div>';
      const option=(target:string,title:string)=>'<button data-view="'+target+'">'+tr(title)+'</button>';
      const links=option('communication','Communication settings')+option('application','Application')+
        button('log','View log')+button('diagnose','Check project')+(details?option('info','Device information'):'');
      toolbar='<div class="rail" aria-label="'+tr('Device')+'">'+links+'</div><article>'+
        '<nav id="communication" tabindex="-1">'+button('scan','Scan network',!gateway || !offline)+
        (recent() && offline?'<button data-action="reselect" data-gateway="'+esc(gateway)+'">'+tr('Last scan')+'</button>':'')+
        '<details><summary>'+tr('Gateway')+'</summary>'+option('gateway','Choose a gateway')+option('addGateway','Add new gateway')+option('gateways','Manage gateways')+
        option('local','Configure local gateway')+'</details>'+
        '<details><summary>'+tr('Device')+'</summary>'+option('application','Application')+(details?option('info','Device information'):'')+
        button('diagnose','Check project')+button('log','View log')+'</details></nav>'+
        '<div class="route">'+node('pc','M6 29V5H42V29ZM2 34H46M18 29V34M30 29V34','VS Code',
          '<span>'+esc('CODESYS '+(beat?.codesysVersion||''))+'</span>',!!beat)+
        node('hub','M10 4H38V36H10ZM15 10H33V18H15ZM15 24H20M15 29H20M28 24V30M32 24V30',tr('Gateway'),
          '<select id="gateway" data-replied="'+esc(liveGateway||'')+'" data-current="' +esc(listing.current)+'" aria-label="'+tr('Gateway')+'"><option value="">'+tr('Choose a gateway')+'</option>'+opts+
          '</select><span id="endpoint"></span>',!!liveGateway && liveGateway===gateway)+
        node('plc','M3 6H45V34H3ZM23 6V34M30 6V34M37 6V34M8 12H18V20H8ZM8 26H12M16 26H19',
          controller||tr('Device'),(activeRoute?.address?'<code>'+esc(activeRoute.address)+'</code>':'')+
          '<span>'+tr(pathLabel)+'</span>',verified)+'</div>'+
        '<aside id="addGateway" hidden tabindex="-1"><h2>'+tr('Add new gateway')+' · CODESYS</h2><p>'+
        tr('In CODESYS choose Gateway → Add new gateway, enter the gateway host and port, then refresh this list. For a local gateway select localhost.')+'</p></aside>'+
        '<aside id="gateways" hidden tabindex="-1"><h2>'+tr('Manage gateways')+'</h2>'+
        listing.gateways.map(g=>'<div>'+esc([g.name,g.driver,g.host,g.port].filter(Boolean).join(' · '))+'</div>').join('')+
        '<p>'+tr('To add or edit a gateway, open Device → Communication Settings → Gateway in CODESYS, then refresh here.')+'</p></aside>'+
        '<aside id="local" hidden tabindex="-1"><h2>'+tr('Configure local gateway')+'</h2><p>'+
        tr('In CODESYS, use Gateway → Configure local gateway for UDP, TCP/IP or serial interfaces. The gateway port above is not the PLC port.')+'</p></aside>';
    }
    const info=details?'<details id="info"><summary>'+tr('Device information')+'</summary><p>'+
      tr('Refresh reads IDE settings. Scan records may be stale and do not confirm a live connection.')+'</p>'+details+'</details>':'';
    void panel.webview.postMessage({status,openScan,html:toolbar+(notice?'<p>'+esc(notice)+'</p>':'')+
      (listing?session(beat)+info+'</article>':details)+result});
  }
  async function load(){
    listing=undefined; scan=undefined; report=undefined; details=result=notice=gateway='';
    const beat=engine.transport.getHeartbeat(5000);
    if(!beat)throw new OnlineAccessError('BRIDGE_OFFLINE');
    if(beat.capabilities?.includes('device_editor_v1')){
      try{
        const next=await deviceGateways(root);
        if(device && device!==next.device)throw new OnlineAccessError('DEVICE_NOT_ACTIVE');
        listing=next;listedAt=Date.now();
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
    if(current() && busy && msg?.action==='log'){
      await vscode.commands.executeCommand('codesysAnywhere.showOutput');
      return;
    }
    if(!current() || busy || !msg || !['refresh','scan','reselect','apply','login','logout','authenticate','native','watch','save','diagnose','log'].includes(msg.action))return;
    busy=true;
    let status='',openScan=false;
    const started=Date.now();
    const progress=(label:string,entering=false)=>{
      if(!closed && msg.action!=='refresh')activity(tr(label));
      void panel.webview.postMessage({busy:true,status:tr(label),entering});
    };
    try{
      if(msg.action==='refresh'){
        progress('Reading communication settings…');
        await load();
        pathFailed=false;
        status=tr('Read at')+' · '+new Date().toLocaleString();
      }else if(listing && msg.action==='save'){
        const ok=tr('Save working copy');
        const choice=await vscode.window.showWarningMessage(tr('Save all pending IDE changes in this working copy?'),
          {modal:true,detail:tr('A backup is created before saving. Review any file format upgrade in CODESYS.')},ok);
        if(choice!==ok)return;
        ensure();
        progress('Saving the working copy…');
        if(await vscode.commands.executeCommand('codesysAnywhere.saveProject')){
          ensure();
          await load();
          status=tr('CODESYS project saved.');
        }
      }else if(listing && (msg.action==='diagnose'||msg.action==='log')){
        await vscode.commands.executeCommand(msg.action==='log'?'codesysAnywhere.showOutput':'codesysAnywhere.diagnose');
      }else if(listing && msg.action==='reselect'){
        if(msg.gateway!==gateway || !recent())throw new OnlineAccessError('SELECTION_EXPIRED');
        openScan=true;
        status=tr('Last scan')+' · '+new Date(scannedAt).toLocaleTimeString();
      }else if(listing && msg.action==='scan'){
        const id=msg.gateway;
        if(!id || !listing.gateways.some(g=>g.guid===id))throw new OnlineAccessError('GATEWAY_CHANGED');
        gateway=id;scan=undefined;result='';response=undefined;
        progress('Scanning the selected gateway…');
        // Consume the listing ticket once. The Bridge revalidates it before scanning.
        const fresh=Date.now()-listedAt<90000 ? listing : await deviceGateways(root);
        listedAt=0;
        if(fresh.device!==listing.device || JSON.stringify(fresh.gateways.find(g=>g.guid===id))!==
           JSON.stringify(listing.gateways.find(g=>g.guid===id)))throw new OnlineAccessError('GATEWAY_CHANGED');
        ensure();
        scan=await scanDevices(root,fresh,id);
        scannedAt=Date.now();
        const beat=engine.transport.getHeartbeat(5000);
        if(beat)response={gateway:id,pid:beat.pid};
        const timing=(scan.scanMs===undefined?'':tr('Gateway scan')+' '+scan.scanMs+' ms · ')+
          tr('Total wait')+' '+Math.max(0,scannedAt-started)+' ms';
        openScan=!!scan.devices.length;
        result='<dialog aria-labelledby="choose"><h2 id="choose">'+tr('Select device')+'</h2><p>'+
          esc(listing.gateways.find(g=>g.guid===id)?.name||id)+' · '+esc(timing)+'</p><div class="picker"><div class="devices">'+
          scan.devices.map((d,i)=>'<label><input type="radio" name="target" value="'+i+'" '+(d.selectable?'':'disabled')+'>'+
            '<span>'+esc(d.name||'—')+'</span><code>'+esc(d.address||'—')+'</code></label>').join('')+
          '</div><div class="preview"><p>'+tr('Select a controller to review its address and model.')+'</p>'+
          scan.devices.map(d=>'<dl hidden>'+['Device name','CODESYS address','Vendor','Model'].map((key,i)=>
            '<dt>'+tr(key)+'</dt><dd>'+esc([d.name,d.address,d.vendor,d.model][i]||'—')+'</dd>').join('')+
          '</dl>').join('')+'</div></div><p>'+tr('Double-click or choose OK to use this device in the working copy. Login is separate.')+'</p><div class="actions">'+button('apply','OK',true)+
          '<button data-close>'+tr('Cancel')+'</button></div></dialog>';
        status=(openScan?tr('Devices found')+' · '+scan.devices.length:tr('No devices found.'))+' · '+timing;
        if(!openScan){result='';scan=undefined;}
      }else if(listing && msg.action==='apply'){
        if(!scan || !recent())throw new OnlineAccessError('SELECTION_EXPIRED');
        if(msg.gateway!==gateway)throw new OnlineAccessError('GATEWAY_CHANGED');
        if(typeof msg.index!=='number')throw new OnlineAccessError('SCAN_CHANGED');
        const index=msg.index;
        const selected=scan.devices[index];
        if(!selected?.selectable || !Number.isInteger(index))throw new OnlineAccessError('SCAN_CHANGED');
        ensure();
        progress('Checking the selected path…');
        const expectedGateway=gateway, expectedDevice=listing.device;
        const applied=await setDevicePath(root,expectedGateway,scan,index);
        await load();
        if(listing?.device!==expectedDevice || listing.current!==expectedGateway || report?.target!=='device'
          || report.address!==selected.address || report.gatewayGuid!==expectedGateway)
          throw new OnlineAccessError('ROUTE_READBACK_FAILED');
        if(report.tracking==='Dummy' && (!applied?.scanBound || !selected.name || report.configuredName!==selected.name))
          throw new OnlineAccessError('DEVICE_PATH_INACTIVE');
        pathFailed=false;
        if(response?.gateway===expectedGateway && selected.address)response.address=selected.address;
        record('apply · ROUTE_READBACK_OK');
        status=engine.transport.getHeartbeat(5000)?.projectDirty
          ?tr('Device selected. Save the working copy before login.')
          :applied?.scanBound?tr('Controller confirmed by scan. Log in within two minutes.'):tr('Path verified. Log in to open the application session.');
      }else if(listing && msg.action==='watch'){
        await vscode.commands.executeCommand('codesysAnywhere.liveWatch');
      }else if(listing && (msg.action==='login'||msg.action==='logout'||msg.action==='authenticate'||msg.action==='native')){
        progress('Reading communication settings…');
        if(pathFailed && msg.action!=='logout')throw new OnlineAccessError('ROUTE_READBACK_FAILED');
        if(msg.gateway!==listing.current)throw new OnlineAccessError('GATEWAY_CHANGED');
        listedAt=0;scan=undefined;result='';
        const fresh=await deviceGateways(root);
        if(fresh.device!==listing.device || fresh.current!==listing.current)throw new OnlineAccessError('ONLINE_TARGET_CHANGED');
        ensure();
        progress(msg.action==='logout'?'Logging out…':msg.action==='native'?'Waiting for CODESYS…':
          'Checking device access…');
        status=await access.manage(root,current,msg.action,
          ()=>progress('Waiting for CODESYS to confirm application login…'),
          ()=>progress(process.platform==='win32' && !vscode.env.remoteName?'Waiting for device sign-in in VS Code…':
            'Enter credentials in the Windows terminal on the IDE desktop.',true))||'';
      }
    }catch(err){
      status=errorHint(err);
      const code=err instanceof OnlineAccessError && /^[A-Z0-9_]{1,64}$/.test(err.code)?err.code:'COMMUNICATION_UNAVAILABLE';
      record(msg.action+' · '+code);
      if(msg.action==='apply')pathFailed=true;
      if(msg.action==='apply' || msg.action==='reselect'){result='';scan=undefined;}
    }finally{
      busy=false;
      if(!closed && msg.action!=='refresh')activity('');
      if(current()){
        const hb=engine.transport.getHeartbeat(5000);
        render(status,openScan,hb);
        bridgeLost=!hb || status.endsWith('BRIDGE_OFFLINE');
        misses=0;
        lastSession=sessionKey(hb);
      }
    }
  }
  const listener=panel.webview.onDidReceiveMessage(handle);
  // Observe the existing heartbeat only. Never poll the gateway or retry a login.
  function sessionKey(hb=engine.transport.getHeartbeat(5000)){
    const raw=hb?.onlineAccess;
    const a=raw && 'target' in raw ? raw : undefined;
    return JSON.stringify([!!hb,hb?.pid,hb?.projectOpen,hb?.openProjectPath,hb?.projectSaveStamp,hb?.projectDirty,hb?.onlineIssue,hb?.plcOnline,
      a?.editorOwned,a?.state,a?.readable,raw?.issue,freshReply()]);
  }
  let lastSession='',bridgeLost=false,misses=0;
  const poll=setInterval(()=>{
    if(!current() || busy || !panel.visible)return;
    const hb=engine.transport.getHeartbeat(5000);
    // Skip one transient missing read on a shared folder. Actions still
    // require their own fresh heartbeat and target checks in Core.
    misses=hb?0:misses+1;
    if(!hb){
      if(misses===1)return;
      bridgeLost=true;
      response=undefined;
    }else if(bridgeLost && hb.projectOpen){
      bridgeLost=false;
      void handle({action:'refresh'}); // passive only, never replay a user action
      return;
    }
    if(!listing)return;
    const expired=!!scan && (!recent() || !hb || hb.projectDirty!==false || hb.plcOnline!==false);
    if(expired){scan=undefined;result='';}
    const raw=hb?.onlineAccess;
    const a=raw && 'target' in raw ? raw : undefined;
    const key=sessionKey(hb);
    if(expired || key!==lastSession){
      const status=!hb ? tr('Bridge is currently offline.') : raw?.issue ? tr(onlineIssueHint(raw.issue)) :
        applicationState(a?.state || (hb.plcOnline===false?'offline':hb.plcOnline===true?'online':undefined));
      render(expired && hb?tr('Selection expired. Refresh and scan again.'):status,false,hb,true);
    }
    lastSession=key;
  },1000);
  panel.onDidDispose(()=>{closed=true;activity('');clearInterval(poll);listener.dispose();});
  panel.webview.html=communicationPage(nonce);
  return panel;
}
