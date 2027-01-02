import { ThreeWaySyncEngine } from '../sync/threeWaySyncEngine';
import { evaluateHeartbeatProtocol } from '../config/bridgeProtocol';
import { checkQueue, OnlineAccessError } from './simulation';

type Label = string | null;
export interface CachedDevice {name:Label; vendor:Label; model:Label; address:Label}
type Gateway = {status:'unavailable'|'missing'|'ambiguous'} | {
  status:'configured'; name:Label; driver:Label; host:Label; port:number|null;
  cache:{devices:CachedDevice[]; truncated:boolean}|null;
};
export type CommunicationInfo = {
  application:Label; device:Label; ideVersion:Label; verifiedOnline:false;
} & ({target:'simulation'} | {
  target:'device'; gatewayGuid:string; address:Label; tracking:Label; configuredName:Label;
  gateway:Gateway;
  lastScan:{name:Label; endpoint:Label; model:Label; vendor:Label; version:Label; targetId:Label};
});

function requireField(test:unknown):asserts test {
  if (!test) throw Error('INVALID_COMMUNICATION_REPLY');
}
function label(v:unknown):Label {
  requireField(v===null || (typeof v==='string' && v.length>0 && v.length<=256 && !/[\x00-\x1f\x7f-\x9f]/.test(v)));
  return v;
}

// Only project the public fields, even if a vendor-specific response includes other parameters.
function decode(data:CommunicationInfo):CommunicationInfo {
  requireField(data && data.verifiedOnline===false);
  const base = {application:label(data.application), device:label(data.device),
    ideVersion:label(data.ideVersion), verifiedOnline:false as const};
  if (data.target==='simulation') return {...base,target:'simulation'};
  requireField(data.target==='device' && typeof data.gatewayGuid==='string' &&
    /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.gatewayGuid) &&
    data.gatewayGuid!=='00000000-0000-0000-0000-000000000000' &&
    (label(data.address) || (data.tracking==='Name' && label(data.configuredName))));
  const g=data.gateway, scan=data.lastScan;
  requireField(g && scan);
  let gateway:Gateway;
  if (g.status==='configured') {
    requireField(g.port===null || (Number.isInteger(g.port) && g.port>0 && g.port<=65535));
    const cache=g.cache;
    requireField(cache===null || (cache && typeof cache.truncated==='boolean' &&
      Array.isArray(cache.devices) && cache.devices.length<=64));
    gateway={status:g.status, name:label(g.name), host:label(g.host), driver:label(g.driver), port:g.port,
      cache:cache && {truncated:cache.truncated, devices:cache.devices.map(d=>{
        requireField(d);
        return {name:label(d.name),vendor:label(d.vendor),model:label(d.model),address:label(d.address)};
      })}};
  } else {
    requireField(['missing','ambiguous','unavailable'].includes(g.status));
    gateway={status:g.status};
  }
  return {...base,target:'device',gateway,gatewayGuid:data.gatewayGuid,address:data.address,
    configuredName:label(data.configuredName),tracking:label(data.tracking),
    lastScan:{name:label(scan.name),endpoint:label(scan.endpoint),model:label(scan.model),
      vendor:label(scan.vendor),version:label(scan.version),targetId:label(scan.targetId)}};
}

/** Passive inspection works without monitoring contracts or an online login. */
export async function communicationInfo(workspace:string):Promise<CommunicationInfo> {
  const engine=new ThreeWaySyncEngine(workspace);
  const current=()=>{
    const h=engine.transport.getHeartbeat(5000);
    if(!h) throw new OnlineAccessError('BRIDGE_OFFLINE');
    if(!evaluateHeartbeatProtocol(h).protocolCompatible || !h.capabilities?.includes('communication_info_v1'))
      throw new OnlineAccessError('ONLINE_BRIDGE_UPDATE_REQUIRED');
    if(!h.projectOpen || h.projectKind!=='project' || !engine.sameProject(engine.getConfig().projectFile,h.openProjectPath))
      throw new OnlineAccessError('PROJECT_MISMATCH');
    return h;
  };
  const before=current();
  checkQueue(workspace);
  const result=await engine.transport.sendRequest<CommunicationInfo>('communication_info',{},10000);
  if (!result.ok || !result.data) throw new OnlineAccessError(result.code || 'COMMUNICATION_UNAVAILABLE');
  const after=current();
  if (before.pid!==after.pid || before.projectSaveStamp!==after.projectSaveStamp ||
      before.openProjectPath!==after.openProjectPath) throw new OnlineAccessError('ONLINE_TARGET_CHANGED');
  return decode(result.data);
}

/** Operator-driven actions only. The passive MCP query above cannot trigger discovery. */
export type GatewayChoice={guid:string;name:Label;driver:Label;host:Label;port:number|null};
export type DeviceChoice=CachedDevice & {selectable:boolean};
export type DeviceListing={device:string;label:Label;current:string;gateways:GatewayChoice[];ticket:string};
export type DeviceDiscovery={devices:DeviceChoice[];ticket:string;scanMs?:number};
const deviceGuid=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

async function editorCall<T>(workspace:string, params:Record<string,string|number>):Promise<T> {
  const engine=new ThreeWaySyncEngine(workspace);
  const hb=engine.transport.getHeartbeat(5000);
  if(!hb) throw new OnlineAccessError('BRIDGE_OFFLINE');
  if(!evaluateHeartbeatProtocol(hb).protocolCompatible || !hb.capabilities?.includes('device_editor_v1'))
    throw new OnlineAccessError('ONLINE_BRIDGE_UPDATE_REQUIRED');
  if(!hb.projectOpen || hb.projectKind!=='project' || !engine.sameProject(engine.getConfig().projectFile,hb.openProjectPath))
    throw new OnlineAccessError('PROJECT_MISMATCH');
  if(params.mode!=='list' && hb.projectDirty!==false) throw new OnlineAccessError('SAVE_PROJECT_FIRST');
  if(params.mode!=='list' && hb.plcOnline!==false) throw new OnlineAccessError('DEVICE_BUSY');
  checkQueue(workspace);
  const result=await engine.transport.sendRequest<T>('device_editor',params,params.mode==='scan'?60000:15000);
  if(!result.ok || !result.data) throw new OnlineAccessError(result.code||'DEVICE_EDITOR_FAILED');
  const after=engine.transport.getHeartbeat(5000);
  if(!after || after.pid!==hb.pid || after.openProjectPath!==hb.openProjectPath ||
     after.projectSaveStamp!==hb.projectSaveStamp) throw new OnlineAccessError('ONLINE_TARGET_CHANGED');
  return result.data;
}

export async function deviceGateways(workspace:string):Promise<DeviceListing> {
  const d=await editorCall<DeviceListing>(workspace,{mode:'list'});
  requireField(deviceGuid.test(d.ticket) && deviceGuid.test(d.device) && deviceGuid.test(d.current) &&
    Array.isArray(d.gateways) && d.gateways.length<=128);
  const gateways=d.gateways.map(g=>{
    requireField(deviceGuid.test(g.guid) && (g.port===null || (Number.isInteger(g.port) && g.port>0 && g.port<=65535)));
    return {guid:g.guid,name:label(g.name),host:label(g.host),driver:label(g.driver),port:g.port};
  });
  return {device:d.device,label:label(d.label),current:d.current,ticket:d.ticket,gateways};
}

export async function scanDevices(workspace:string, listing:DeviceListing, gateway:string):Promise<DeviceDiscovery> {
  requireField(listing.gateways.some(g=>g.guid===gateway));
  const d=await editorCall<DeviceDiscovery>(workspace,{mode:'scan',ticket:listing.ticket,gateway});
  requireField(deviceGuid.test(d.ticket) && Array.isArray(d.devices) && d.devices.length<=256);
  const devices=d.devices.map(item=>{
    requireField(typeof item.selectable==='boolean' && (!item.selectable || !!item.address));
    return {address:label(item.address),name:label(item.name),model:label(item.model),
      vendor:label(item.vendor),selectable:item.selectable};
  });
  requireField(d.scanMs===undefined || (Number.isSafeInteger(d.scanMs) && d.scanMs>=0));
  return {devices,ticket:d.ticket,scanMs:d.scanMs};
}

export async function setDevicePath(workspace:string,gateway:string, scan:DeviceDiscovery,index:number) {
  requireField(Number.isInteger(index) && scan.devices[index]?.selectable);
  const d=await editorCall<{address:string;gateway:string;reload:boolean;scanBound?:boolean}>(workspace,
    {mode:'apply',ticket:scan.ticket,index});
  requireField(d.gateway===gateway && d.address===scan.devices[index].address && d.reload===true);
  requireField(d.scanBound===undefined || typeof d.scanBound==='boolean');
  return {scanBound:d.scanBound===true};
}
