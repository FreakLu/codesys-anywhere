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
