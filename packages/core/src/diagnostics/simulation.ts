import { ThreeWaySyncEngine } from '../sync/threeWaySyncEngine';
import type { AgentHeartbeat, OnlineAccessStatus } from '../types';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { evaluateHeartbeatProtocol } from '../config/bridgeProtocol';
import { FileQueueTransport } from '../transport/fileQueueTransport';
import { captureSamples, summarizeCapture, summarizeSamples } from './monitorSamples';
import { watchVariables } from './watchVariables';
import { safeSourceRoot } from './sourceIndex';

export const simulationSignals = ['Main.caSimEnable', 'Main.caSimCounter', 'Main.caSimWave', 'Main.caSimFault', 'Main.caSimOutput'] as const;
const signals = simulationSignals;
const gapMs = 375;

export interface WatchSignal { name: string; kind: string }
const fixtureSignals: WatchSignal[] = simulationSignals.map((name, i) =>
  ({ name, kind: ['BOOL', 'DINT', 'REAL', 'BOOL', 'BOOL'][i] }));

function validWatchPath(name:unknown):name is string {
  return typeof name==='string' && name.length<=256 && /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*(?:\[-?\d{1,10}\])?){1,8}$/.test(name);
}

/** Only accept the exact name/type pairs selected in the IDE, never expressions. */
export function watchSignals(input: unknown): WatchSignal[] {
  if (!Array.isArray(input) || !input.length || input.length > 8) throw Error('Invalid Watch selection');
  const seen = new Set<string>();
  return input.map(item => {
    const { name, kind } = item ?? {};
    if (!validWatchPath(name) || seen.has(name.toLowerCase()) ||
        typeof kind !== 'string' || !/^(BOOL|U?[SD]?INT|L?REAL|BYTE|D?WORD)$/.test(kind))
      throw Error('Invalid Watch signal or type');
    seen.add(name.toLowerCase());
    return { name, kind };
  });
}

/** Compare only simultaneous observations. Never bridge a missing slot or infer causality. */
export function diagnoseSimulation(input: unknown) {
  const [enable, counter, wave, fault, output] = signals.map(name => captureSamples(input, name));
  const { capture } = enable;
  if (capture.durationMs !== 10000 || capture.intervalMs !== 250 ||
      !['complete', 'read_timeout'].includes(capture.endReason) || !capture.receivedFrames)
    throw Error('Expected a non-empty SP15 simulation capture');
  const columns = [enable, counter, wave, fault, output];
  const summaries = Object.fromEntries(signals.map((name, index) => {
    const numeric = index === 1 || index === 2;
    return [name, summarizeCapture(input, name, numeric ? 'number' : 'bool', gapMs)];
  }));
  const blockedMs: number[] = [];
  const unexpectedOutputMs: number[] = [];
  let unknownSlots = 0;
  for (const [i, point] of fault.points.entries()) {
    if (columns.some(col => col.points[i].value === null)) {
      unknownSlots++;
      continue;
    }
    if (point.value && output.points[i].value) unexpectedOutputMs.push(point.timeMs);
    if (point.value && enable.points[i].value && !output.points[i].value) blockedMs.push(point.timeMs);
  }
  return {
    capture, gapMs, summaries,
    observations: {
      counterChanges: summaries[signals[1]].summary.changes,
      enabledFaultWithOutputOffMs: blockedMs,
      faultWithOutputOnMs: unexpectedOutputMs,
      unknownSlots,
    },
  };
}

function subfolder(parent: string, name: string) {
  return safeSourceRoot(parent, path.join(parent, name));
}

/** A fresh, validated view over at most 40 slots. No raw queue objects enter the webview. */
export function simulationPreview(input: unknown, finished = false, selected = fixtureSignals) {
  const archive=!!input && typeof input==='object' && 'format' in input && input.format==='watch-v1';
  const schema = watchSignals(selected);
  const series = schema.map(({ name, kind: iecType }) => {
    const kind = iecType === 'BOOL' ? 'bool' as const : 'number' as const;
    const { points, capture } = captureSamples(input, name);
    if ((!archive && capture.durationMs !== 10000) || capture.intervalMs !== 250 ||
        !(finished ? ['complete', 'read_timeout'] : ['running']).includes(capture.endReason))
      throw Error('Unexpected simulation window');
    const { summary, events } = summarizeSamples(points, kind, gapMs);
    const gaps = events.filter(e => e.kind === 'gap').map(e =>
      [e.previousValidMs ?? 0, e.nextValidMs ?? capture.elapsedMs]);
    return { name, kind, iecType, points, capture, gaps, changes: summary.changes, valid: summary.valid,
      min: summary.numeric?.min?.value, max: summary.numeric?.max?.value, mean: summary.numeric?.mean };
  });
  // captureSamples above validated every requested column. Reject additional channels too.
  for (const frame of (input as { frames: { values: object }[] }).frames)
    if (Object.keys(frame.values).length !== schema.length) throw Error('Unexpected Watch signal');
  return { series, capture: series[0].capture, gapMs };
}

export function recordingTarget(input:unknown): 'device' | 'simulation' | undefined {
  if(input && typeof input==='object' && 'target' in input &&
    (input.target==='simulation' || input.target==='device')) return input.target;
  // Legacy files do not carry a target. Do not infer one from the open IDE.
  return undefined;
}

/** Same bounded report for a claimed project window and explicit saved evidence. */
export function summarizeWatchCapture(input: unknown) {
  if (!input || typeof input !== 'object' || !('signals' in input))
    throw Error('Expected a project Watch recording with IEC signal types');
  const selected = watchSignals(input.signals);
  const { capture } = simulationPreview(input, true, selected);
  if (!capture.receivedFrames) throw Error('Empty project Watch recording');
  const signals = selected.map(({ name, kind }) => {
    const { summary, events } = summarizeCapture(input, name, kind === 'BOOL' ? 'bool' : 'number', gapMs);
    const { capture: _window, kind: valueKind, ...stats } = summary;
    return { name, kind, valueKind, ...stats, events };
  });
  return { target:recordingTarget(input), capture, gapMs, signals };
}

export type SimulationPreview = ReturnType<typeof simulationPreview>;

export interface SimulationOptions {
  projectWatch?: boolean;
  forAgent?: boolean;
  onSignals?: (signals: WatchSignal[]) => void;
  onPreview?: (value: SimulationPreview) => void;
  /** Let a user open Watch before manually starting the IDE script. */
  waitForScriptMs?: number;
}

/** Separate fixture queue. Only manual IDE execution can arm one fixed window. */
export async function captureSimulation(workspace: string, signal?: AbortSignal, options: SimulationOptions = {}) {
  const meta = subfolder(workspace, '.codesys-anywhere');
  const project = options.projectWatch;
  const directory = project ? 'project-watch' : 'sp15-check';
  const script = project ? 'watch_project.py' : 'arm_simulation.py';
  const wait = options.waitForScriptMs ?? 0;
  if (!Number.isSafeInteger(wait) || wait < 0 || wait > 120000) throw Error('Invalid simulation wait');
  const until = performance.now() + wait;
  while (!fs.existsSync(path.join(meta, directory)) && performance.now() < until)
    await delay(300, undefined, { signal });
  if (!fs.existsSync(path.join(meta, directory))) throw Error('Run ' + script + ' in the simulation IDE.');
  const fixture = subfolder(meta, directory);
  const queue = new FileQueueTransport(fixture);
  const forAgent = !!(project && options.forAgent);
  const currentArm = () => {
    const beat = queue.getHeartbeat(2500);
    if (project && beat?.simulationArm) {
      if (forAgent && beat.simulationConsumer !== 'agent')
        throw Error('This selection is for Watch. Select MCP / CLI in watch_project.py for an Agent capture.');
      if (!forAgent && beat.simulationConsumer === 'agent')
        throw Error('This selection is reserved for MCP / CLI.');
    }
    return beat?.simulationArm;
  };
  let arm = currentArm();
  while (!arm && performance.now() < until) {
    await delay(300, undefined, { signal });
    arm = currentArm();
  }
  if (!arm) throw Error('Run ' + script + ' in the SP15 simulation IDE before sampling.');
  const transport = subfolder(subfolder(fixture, '.codesys-anywhere'), 'transport');
  subfolder(transport, 'requests');
  subfolder(transport, 'responses');
  const evidence = path.join(meta, 'evidence');
  if (!fs.existsSync(evidence)) fs.mkdirSync(evidence);
  const folder = subfolder(meta, 'evidence');
  signal?.throwIfAborted();
  const start = await queue.sendRequest<{ jobId: string; signals?: unknown }>('capture_simulation',
    forAgent ? { arm, consumer: 'agent' } : { arm }, 3000);
  const jobId = start.data?.jobId;
  if (!start.ok || !jobId) throw Error(start.code || 'Simulation capture unavailable');
  let finished = false;
  try {
    const selected = project ? watchSignals(start.data?.signals) : fixtureSignals;
    options.onSignals?.(selected);
    const deadline = performance.now() + 16000;
    while (performance.now() < deadline) {
      await delay(options.onPreview ? 150 : 350, undefined, { signal });
      const reply = await queue.sendRequest<{ state: string; capture?: unknown }>(
        'poll_simulation', { jobId }, 3000,
      );
      if (!reply.ok) throw Error(reply.code || 'Simulation poll failed');
      signal?.throwIfAborted();
      if (reply.data?.state === 'running') {
        options.onPreview?.(simulationPreview(reply.data.capture, false, selected));
        continue;
      }
      if (reply.data?.state !== 'finished') throw Error('Invalid simulation response');
      finished = true;
      const input = reply.data.capture;
      const preview = simulationPreview(input, true, selected);
      if (!preview.capture.receivedFrames) throw Error('Empty simulation window');
      const evidenceData = project ? { ...(input as object), signals: selected } : input;
      const report = project ? summarizeWatchCapture(evidenceData) : diagnoseSimulation(input);
      const file = 'simulation-' + randomUUID() + '.capture.json';
      fs.writeFileSync(path.join(folder, file), JSON.stringify(evidenceData), { flag: 'wx', mode: 0o600 });
      options.onPreview?.(preview);
      return { source: 'SP15 IDE simulation', file, ...report };
    }
    throw Error('Simulation capture timed out');
  } finally {
    if (!finished) await queue.sendRequest('cancel_simulation', { jobId }, 1500).catch(() => undefined);
  }
}

export class WatchConnectionError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export function checkQueue(root: string) {
  const transport = subfolder(subfolder(root, '.codesys-anywhere'), 'transport');
  subfolder(transport, 'requests');
  subfolder(transport, 'responses');
}

const onlineHints:Record<string,string> = {
  DEVICE_UNREACHABLE: 'The device did not respond. Check the gateway and device address.',
  SETUP_UNAVAILABLE: 'Scan and select the device first. If initial setup is unavailable, use CODESYS.',
  SETUP_WEAK_PASSWORD: 'Choose at least 8 characters with uppercase, lowercase, a digit and a symbol. Avoid the username.',
  SETUP_NOT_CONFIRMED: 'Creation was not confirmed. Check the device user list and password policy in CODESYS before retrying.',
  SETUP_APPLICATION_FAILED: 'Device connected. Application login failed. Check the account before retrying. Do not repeat setup.',
  PROMPT_INVALID: 'The device sign-in channel could not be verified. Try again.',
  PROMPT_UNAVAILABLE: 'Device sign-in is unavailable. Use the CODESYS login window.',
  PROMPT_CANCELLED: 'Device sign-in cancelled.',
  PROMPT_EXPIRED: 'Device sign-in expired. Log in again.',
  ONLINE_STATE_UNKNOWN: 'Application status is unknown. Update Bridge and refresh the device page.',
  DEVICE_PATH_INACTIVE: 'The IDE still reports an untracked path. Activate the device in CODESYS and refresh.',
  DEVICE_LOGIN_FAILED: 'Device login failed. Check the credentials, device permissions and application in CODESYS.',
  ONLINE_LOGIN_FAILED: 'CODESYS did not establish an application session. Check the device login and installed program.',
  CREDENTIAL_CLEAR_FAILED: 'Close CODESYS to clear the script credentials before another login.',
  DEVICE_BUSY: 'Finish the current device operation before trying again.',
  LOCAL_APPROVAL_REQUIRED: 'Use online-request to approve this device first.',
  SCAN_CHANGED: 'The gateway cannot confirm the selected device. Check its address and scan again.',
  SELECTION_EXPIRED: 'Selection expired. Refresh and scan again.',
  ONLINE_BRIDGE_UPDATE_REQUIRED: 'Update the interactive Bridge and reload it in CODESYS.',
  ONLINE_RELOAD_REQUIRED: 'Reload the Bridge with the saved project open.',
  ONLINE_TARGET_CHANGED: 'Project or target changed. Verify it and reload the Bridge.',
  ONLINE_VERSION_UNVERIFIED: 'This IDE version has no verified online adapter.',
  MONITOR_API_UNAVAILABLE: 'This IDE lacks the required monitoring interfaces.',
  ONLINE_API_UNAVAILABLE: 'The IDE could not initialize its online interfaces.',
  DEVICE_ROUTE_UNVERIFIED: 'Check the gateway and device address in CODESYS.',
  PROGRAM_MISMATCH: 'The running program differs from the saved application.',
  PROGRAM_NOT_RUNNING: 'The application is not in RUN. Check its state in CODESYS.',
  PROJECT_MISMATCH: 'Open the project bound to this workspace.',
  SAVE_PROJECT_FIRST: 'Save the project in CODESYS, then reload the Bridge.',
  NO_ACTIVE_APPLICATION: 'Select an active application and reload the Bridge.',
  APPROVAL_NOT_SAVED: 'Check the Windows user profile and request access again.',
  APPROVAL_COOLDOWN: 'Wait 30 seconds before requesting access again.',
  KEEP_UNAVAILABLE: 'The IDE cannot guarantee a login without download.',
  ONLINE_OPERATION_FAILED: 'Check authentication and session state in CODESYS before retrying.',
  AGENT_TIMEOUT: 'No final reply. Check the session status before retrying.',
  ALREADY_LOGGED_IN: 'Application already logged in. Refresh the device page.',
  SESSION_NOT_OWNED: 'Only the client holding the original login lease can log out.',
  LOGIN_NOT_UNIQUE: 'Check that only the selected application is logged in.',
};

export function onlineIssueHint(code:string):string {
  return Object.prototype.hasOwnProperty.call(onlineHints,code) ? onlineHints[code] : code;
}

export class OnlineAccessError extends Error {
  constructor(readonly code:string) {
    const hint=onlineIssueHint(code);
    super(hint===code ? code : code+': '+hint);
  }
}

export function supportsOnlineSession(beat:AgentHeartbeat) {
  return beat.safetyFirewall==='approved_online_read_only' &&
    evaluateHeartbeatProtocol(beat).protocolCompatible && !!beat.capabilities?.includes('online_session_v1');
}

export type OnlineOperation = 'authenticate'|'status'|'request'|'login'|'logout'|'revoke';
type AccessReply = OnlineAccessStatus & { ticket?: string; lease?: string };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** The IDE supplies the target. A short-lived ticket prevents delayed queue entries from logging in. */
export function onlineSession(workspace:string, mode:OnlineOperation, lease?:string) {
  return runOnlineSession(workspace,mode,lease,false);
}

// Only explicit editor actions use this path. The CLI/MCP surface is limited to onlineSession.
export function editorSession(workspace:string, mode:'login'|'logout'|'authenticate', lease?:string) {
  return runOnlineSession(workspace,mode,lease,true);
}

async function runOnlineSession(workspace:string, mode:OnlineOperation, lease:string|undefined, editor:boolean) {
  if (!['status','request','login','logout','revoke','authenticate'].includes(mode) ||
      (mode==='logout' ? !lease || !uuid.test(lease) : lease!==undefined)) throw Error('INVALID_ONLINE_REQUEST');
  const engine=new ThreeWaySyncEngine(workspace);
  const beat=engine.transport.getHeartbeat(3000);
  if(!beat) throw Error('BRIDGE_OFFLINE');
  if(!supportsOnlineSession(beat) || (editor && !beat.capabilities?.includes('editor_session_v1')))
    throw new OnlineAccessError(beat.onlineIssue || 'ONLINE_BRIDGE_UPDATE_REQUIRED');
  if(!beat.projectOpen || beat.projectKind!=='project' || !engine.sameProject(engine.getConfig().projectFile,beat.openProjectPath))
    throw new OnlineAccessError('PROJECT_MISMATCH');
  checkQueue(workspace);
  const call=async(params:Record<string,string>)=>{
    const res=await engine.transport.sendRequest<AccessReply>(editor?'device_editor':'online_access',params,
      params.mode==='authenticate' || params.mode==='login'?120000:10000);
    if(!res.ok || !res.data) throw new OnlineAccessError(res.code || 'ONLINE_ACCESS_FAILED');
    const a=res.data;
    validateSessionReply(a,params.mode);
    return a;
  };
  const initial=await call({mode:'status'});
  let result=initial;
  if(mode!=='status') {
    if(initial.state==='unknown' && mode!=='revoke') throw new OnlineAccessError(initial.issue!);
    if(!initial.ticket || !uuid.test(initial.ticket)) throw Error('ONLINE_REQUEST_EXPIRED');
    if(editor) {
      const latest=engine.transport.getHeartbeat(5000);
      if (!latest || latest.pid!==beat.pid || latest.openProjectPath!==beat.openProjectPath ||
          latest.projectSaveStamp!==beat.projectSaveStamp) throw new OnlineAccessError('ONLINE_TARGET_CHANGED');
      if (mode==='logout' && !initial.editorOwned) throw new OnlineAccessError('SESSION_NOT_OWNED');
      if (mode!=='logout' && initial.state!=='offline') throw new OnlineAccessError('ALREADY_LOGGED_IN');
    }
    if(!editor && (mode==='login' || mode==='authenticate') && !initial.approved) throw Error('LOCAL_APPROVAL_REQUIRED: use online-request first');
    result=await call({mode,ticket:initial.ticket,...(lease ? {lease} : {})});
    if(result.target!==initial.target) throw new OnlineAccessError('ONLINE_TARGET_CHANGED');
  }
  return publicSession(result,mode);
}

function validateSessionReply(a:AccessReply,mode:string) {
  if(!['simulation','device'].includes(a.target) || !['offline','online','run','stop','unknown'].includes(a.state) ||
      (a.state==='unknown' && (a.readable || a.owned || a.programMatches || typeof a.issue!=='string' || !a.issue)) ||
      typeof a.label!=='string' || ![a.approved,a.pending,a.readable,a.programMatches,a.owned].every(v=>typeof v==='boolean') ||
      (a.sessionRead!==undefined && typeof a.sessionRead!=='boolean') ||
      (a.editorOwned!==undefined && (typeof a.editorOwned!=='boolean' || (a.editorOwned && !a.owned))) ||
      (a.readable && (!(a.approved || a.sessionRead===true) || !a.programMatches || a.state!=='run')) ||
      (a.lease!==undefined && (mode!=='login' || !a.owned || !uuid.test(a.lease))))
    throw Error('INVALID_SESSION_REPLY');
}

function publicSession(result:AccessReply,mode:string) {
  // The action ticket is private to this transaction. Only the caller that created
  // a login receives the corresponding logout lease.
  const {target,label,approved,pending,state,readable,owned,programMatches,issue,sessionRead,editorOwned}=result;
  return {target,label,approved,pending,state,readable,owned,programMatches,issue,sessionRead,editorOwned,
    ...(mode==='login' && result.lease ? {lease:result.lease} : {})};
}

type DeviceInput = (label:string, pipe:string, pid:number, canSetup:boolean)=>Promise<void>;
type DevicePrompt = {prompt:string;waiting:true;label?:string;pipe?:string;canSetup?:boolean};

// Only prompt IDs cross the file queue. The MCP surface cannot select the editor channel.
export function promptDeviceLogin(workspace:string, prompt?:string) {
  return promptedSession(workspace,false,'login',prompt);
}

export function promptEditorSession(workspace:string, mode:'login'|'authenticate',
  current:()=>boolean, input?:DeviceInput, waiting?:()=>void) {
  return promptedSession(workspace,true,mode,undefined,current,input,waiting);
}

async function promptedSession(workspace:string, editor:boolean, operation:'login'|'authenticate',
  existing?:string, current=()=>true, input?:DeviceInput, waiting?:()=>void) {
  if(existing!==undefined && !uuid.test(existing)) throw new OnlineAccessError('PROMPT_INVALID');
  const engine=new ThreeWaySyncEngine(workspace);
  const initial=engine.transport.getHeartbeat(5000);
  if(!initial) throw new OnlineAccessError('BRIDGE_OFFLINE');
  if(!supportsOnlineSession(initial) || !initial.capabilities?.includes('device_prompt_v1') ||
    (editor && !initial.capabilities.includes('editor_session_v1')))
    throw new OnlineAccessError('ONLINE_BRIDGE_UPDATE_REQUIRED');
  const request=async<T>(params:Record<string,string>)=>{
    const beat=engine.transport.getHeartbeat(5000);
    if(!beat || !current() || beat.pid!==initial.pid || !beat.projectOpen || beat.projectKind!=='project' ||
      !engine.sameProject(engine.getConfig().projectFile,beat.openProjectPath) ||
      beat.openProjectPath!==initial.openProjectPath || beat.projectSaveStamp!==initial.projectSaveStamp)
      throw new OnlineAccessError('ONLINE_TARGET_CHANGED');
    if(beat.projectDirty!==false) throw new OnlineAccessError('SAVE_PROJECT_FIRST');
    if(beat.plcOnline!==false) throw new OnlineAccessError('ALREADY_LOGGED_IN');
    checkQueue(workspace);
    const res=await engine.transport.sendRequest<T>(editor?'device_editor':'online_access',params,
      params.mode==='finish' || params.operation?.startsWith('auto_')?120000:10000);
    if(!res.ok || !res.data) throw new OnlineAccessError(res.code || 'DEVICE_LOGIN_FAILED');
    return res.data;
  };
  function complete(answer:AccessReply) {
    validateSessionReply(answer,operation);
    if(answer.target!=='device' || (operation==='login' && (!answer.lease || answer.editorOwned!==editor)))
      throw new OnlineAccessError('ONLINE_TARGET_CHANGED');
    return {waiting:false as const,...publicSession(answer,operation)};
  }
  let prompt=existing;
  if(!prompt){
    const status=await request<AccessReply>({mode:'status'});
    if(status.target!=='device' || status.state!=='offline' || !uuid.test(status.ticket||''))
      throw new OnlineAccessError(status.issue || 'DEVICE_ROUTE_UNVERIFIED');
    if(!editor && !status.approved) throw new OnlineAccessError('LOCAL_APPROVAL_REQUIRED');
    const automatic=initial.capabilities?.includes('device_prompt_v2');
    const begin=await request<DevicePrompt|AccessReply>({mode:'prompt',operation:automatic?'auto_'+operation:operation,
      ticket:status.ticket!,channel:input?'editor':'terminal'});
    if(!('waiting' in begin))return complete(begin);
    waiting?.();
    if(!begin.waiting || !uuid.test(begin.prompt) || typeof begin.label!=='string' ||
        !begin.label || begin.label.length>1024 || /[\x00-\x1f\x7f-\x9f]/.test(begin.label))
      throw new OnlineAccessError('PROMPT_INVALID');
    prompt=begin.prompt;
    if(!editor) return {waiting:true as const,prompt,expiresInSeconds:90};
    if(input) {
      try {
        if(!current() || !begin.pipe || !/^[a-f0-9]{32}$/.test(begin.pipe))throw new OnlineAccessError('PROMPT_INVALID');
        await input(begin.label,begin.pipe,initial.pid,automatic===true && begin.canSetup===true);
      } catch(e) {
        try { await request({mode:'cancel',prompt}); } catch { /* Bridge expires abandoned prompts. */ }
        throw e instanceof OnlineAccessError ? e : new OnlineAccessError('PROMPT_UNAVAILABLE');
      }
    }
  }
  const deadline=Date.now()+90000;
  do {
    const answer:DevicePrompt|AccessReply=await request<DevicePrompt|AccessReply>({mode:'finish',prompt});
    if('waiting' in answer) {
      if(answer.waiting!==true || answer.prompt!==prompt) throw new OnlineAccessError('PROMPT_INVALID');
      if(!editor) return {waiting:true as const,prompt};
      await delay(500);
      continue;
    }
    return complete(answer);
  } while(Date.now()<deadline);
  throw new OnlineAccessError('PROMPT_EXPIRED');
}

function currentWatch(workspace: string) {
  if (!fs.existsSync(path.join(workspace, '.codesys-anywhere'))) return;
  const meta = subfolder(workspace, '.codesys-anywhere');
  if (!fs.existsSync(path.join(meta, 'resident-watch'))) return;
  const folder = subfolder(meta, 'resident-watch');
  const queue = new FileQueueTransport(folder);
  const beat = queue.getHeartbeat(3000);
  const session = beat?.watchSession;
  if (typeof session !== 'string' || !session) return;
  checkQueue(folder);
  if (beat.watchTarget !== undefined && beat.watchTarget !== 'simulation' && beat.watchTarget !== 'device')
    throw new WatchConnectionError('ONLINE_TARGET_CHANGED',onlineIssueHint('ONLINE_TARGET_CHANGED'));
  const target=beat.watchTarget==='device' ? 'device' as const : 'simulation' as const;
  const daemon=new FileQueueTransport(workspace).getHeartbeat(3000);
  if (target==='device' || (daemon?.onlineAccess && 'target' in daemon.onlineAccess && daemon.onlineAccess.target==='device')) {
    const access=daemon?.onlineAccess;
    if(target!=='device' || !daemon || !supportsOnlineSession(daemon) || daemon.watchSession!==session ||
        !daemon.projectOpen || daemon.projectKind!=='project' || daemon.plcOnline!==true ||
        !access?.readable || access.target!=='device' || !(access.approved || access.sessionRead===true) || !access.programMatches || access.state!=='run')
      throw new WatchConnectionError('ONLINE_TARGET_CHANGED',onlineIssueHint('ONLINE_TARGET_CHANGED'));
    const engine=new ThreeWaySyncEngine(workspace);
    if(!engine.sameProject(engine.getConfig().projectFile,daemon.openProjectPath))
      throw new WatchConnectionError('PROJECT_MISMATCH',onlineIssueHint('PROJECT_MISMATCH'));
  }
  return { queue, session, target };
}

function residentTransport(workspace: string) {
  const active = currentWatch(workspace);
  if (!active) throw new WatchConnectionError('WATCH_OFFLINE', 'No active Watch session in this workspace.');
  return active;
}

/** Use only a running interactive Bridge. A second IDE cannot inherit the first IDE's login. */
async function connectWatch(workspace: string) {
  const active = currentWatch(workspace);
  if (active) return active;
  const daemon = new FileQueueTransport(workspace);
  const beat = daemon.getHeartbeat();
  if (!beat) throw new WatchConnectionError('BRIDGE_OFFLINE',
    'No interactive Bridge in this workspace. Start the Bridge in the IDE with the saved project.');
  if (beat.onlineIssue && Object.prototype.hasOwnProperty.call(onlineHints,beat.onlineIssue) &&
      !beat.capabilities?.some(c=>c==='simulation_watch_v1'||c==='online_watch_v1'))
    throw new WatchConnectionError(beat.onlineIssue,onlineIssueHint(beat.onlineIssue));
  if (!evaluateHeartbeatProtocol(beat).protocolCompatible ||
      !beat.capabilities?.some(c=>c==='simulation_watch_v1'||c==='online_watch_v1') || !beat.watchTicket)
    throw new WatchConnectionError('WATCH_UNSUPPORTED',
      'Use the updated interactive Bridge. A headless or older Bridge cannot prepare Live Watch.');
  if (!beat.projectOpen || beat.projectKind !== 'project')
    throw new WatchConnectionError('NO_PROJECT_OPEN', 'Open the saved project in the connected IDE.');
  checkQueue(workspace);
  const reply = await daemon.sendRequest<{session: string}>('prepare_watch', {ticket: beat.watchTicket}, 60000);
  if (!reply.ok || !reply.data?.session) {
    if (reply.code === 'SIMULATION_BUSY' || reply.code === 'WATCH_REQUEST_EXPIRED') {
      const concurrent = currentWatch(workspace);
      if (concurrent) return concurrent;
    }
    const code = reply.code || 'WATCH_UNAVAILABLE';
    if (code === 'WATCH_INITIALIZATION_FAILED' || code === 'INTERNAL_ERROR') {
      const detail = code === 'WATCH_INITIALIZATION_FAILED' && typeof reply.error === 'string' &&
        /^(?:[a-z_]+\.py|runtime):\d+ [A-Za-z0-9_]+$/.test(reply.error) ? reply.error : code;
      throw new WatchConnectionError(code, 'The Bridge could not initialize Live Watch (' + detail + ').');
    }
    const reasons: Record<string, string> = {
      SELECTION_CANCELLED: 'Watch access declined in CODESYS.',
      PROJECT_CHANGED: 'The current project has changed. Check the saved project.',
      SIMULATION_REQUIRED: 'Use the interactive Bridge for this target and verify its capabilities.',
      LOCAL_APPROVAL_REQUIRED: 'Check the application login and reload the updated Bridge.',
      ONLINE_TARGET_CHANGED: 'The target changed. Reload the Bridge and check the active device.',
      LOGIN_NOT_UNIQUE: 'Live Watch needs exactly one logged-in application.',
      PROGRAM_NOT_RUNNING_OR_STALE: 'The target must be in RUN and match the saved application.',
      MONITOR_SUSPENDED: 'Monitoring updates are suspended in CODESYS.',
      NO_SIMPLE_SIGNALS: 'No supported scalar signals were found in the active application.',
      SIMULATION_BUSY: 'A simulation capture is already active in this IDE.',
    };
    throw new WatchConnectionError(code, reasons[code] || 'Live Watch unavailable (' + code + ').');
  }
  for (let i = 0; i < 20; i++) {
    const ready = currentWatch(workspace);
    if (ready?.session === reply.data.session) return ready;
    await delay(100);
  }
  throw new WatchConnectionError('WATCH_OFFLINE', 'The Watch heartbeat did not match the requested session.');
}

interface HistoryPage {
  history: string;
  start: number;
  end: number;
  signals: unknown;
  rows: unknown[];
}

/** Slot-aligned, half-open range in milliseconds since subscription. */
export interface WatchRange { fromMs: number; toMs: number }

/** Pin one selection and one ending slot across pages. Times are relative to subscription. */
async function historyWindow({queue, session}: ReturnType<typeof residentTransport>, seconds: number,
  stream?: string, signal?: AbortSignal, range?: WatchRange, identity?: {id?: string},
  background?: {task: string; end: number}) {
  if (range && (!Number.isSafeInteger(range.fromMs) || !Number.isSafeInteger(range.toMs) ||
      range.fromMs < 0 || range.toMs <= range.fromMs || range.fromMs % 250 || range.toMs % 250))
    throw Error('Expected fromMs < toMs on 250 ms slot boundaries');
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 1800) throw Error('Invalid history duration');
  const read = async (cursor: object) => {
    signal?.throwIfAborted();
    const result = await queue.sendRequest<HistoryPage>(background ? 'watch_rows' : 'watch_history',
      { session, seconds, stream, ...background, ...cursor }, 3000);
    signal?.throwIfAborted();
    if (!result.ok || !result.data) throw Error(result.code === 'WATCH_HISTORY_PRIVATE'
      ? 'Start Live Watch and check codesysAnywhere.shareWatchHistory in VS Code user settings.' : result.code || 'Watch history unavailable');
    return result.data;
  };
  // Resolve the current selection before requesting an older range. An ID change
  // between requests must fail rather than mixing two monitoring sessions.
  let page = await read(range ? {seconds: 1} : {});
  const { history, end: latest } = page;
  const end = range ? range.toMs / 250 - 1 : latest;
  if (typeof history !== 'string' || !history || history.length > 64 ||
      (background && latest !== background.end) || !Number.isSafeInteger(latest) || latest < end || end < 0 || !Number.isSafeInteger((latest + 1) * 250))
    throw Error('Invalid Watch timeline');
  if (identity) {
    if (identity.id && identity.id !== history) throw Error('Watch selection changed during sampling');
    identity.id = history;
  }
  const first = range ? Math.max(range.fromMs / 250, latest - 7199) : Math.max(0, end - seconds * 4 + 1);
  if (first > end) throw Error('WATCH_HISTORY_EXPIRED');
  if (range) page = await read({history, start: first, end});
  const signals = watchSignals(page.signals);
  const series = signals.map(({name, kind: iecType}) => ({
    name, iecType, kind: iecType === 'BOOL' ? 'bool' as const : 'number' as const,
    points: [] as {timeMs: number; value: boolean | number | null}[],
  }));
  let missedSlots = 0;
  for (let slot = first; ; ) {
    if (page.history !== history || page.end !== end || page.start !== slot ||
        JSON.stringify(watchSignals(page.signals)) !== JSON.stringify(signals) ||
        !Array.isArray(page.rows) || page.rows.length !== Math.min(600, end-slot+1))
      throw Error('Inconsistent Watch history');
    for (const row of page.rows) {
      if (row !== null && (!Array.isArray(row) || row.length !== signals.length+1 ||
          !Number.isSafeInteger(row[0]) || Math.floor(row[0] / 250) !== slot))
        throw Error('Invalid Watch observation');
      if (row === null) missedSlots++;
      series.forEach(({points,kind},i) => {
        const value = row === null ? null : row[i+1];
        if (row !== null && (kind === 'bool' ? typeof value !== 'boolean' : !Number.isFinite(value)))
          throw Error('Invalid Watch value');
        points.push({timeMs: row === null ? slot * 250 : row[0], value});
      });
      slot++;
    }
    if (slot > end) break;
    page = await read({ history, end, start: slot });
  }
  return { requestedSeconds: range ? (range.toMs-range.fromMs)/1000 : seconds,
    truncated: range ? first*250 > range.fromMs : first === 0 && end+1 < seconds*4,
    startMs: first*250, endExclusiveMs: (end+1)*250,
    intervalMs: 250, gapMs, missedSlots, series };
}

/** Never subscribe, renew the owner's lease, or expose queue/session identifiers to tools. */
export async function summarizeLiveWatch(workspace: string, seconds = 60, variable?: string, range?: WatchRange) {
  const transport = residentTransport(workspace);
  const { series, ...window } = await historyWindow(transport, range ? 1800 : seconds, undefined, undefined, range);
  const selected = series.filter(s => !variable || s.name === variable);
  if (!selected.length) throw Error('Signal is not in the shared Watch selection');
  return { source: transport.target==='device' ? 'CODESYS device Live Watch' : 'CODESYS simulation Live Watch', timeOrigin: 'subscription start (ms)', ...window,
    signals: selected.map(({name, iecType, points, kind}) => {
      const {summary, events} = summarizeSamples(points, kind, gapMs);
      return {name, iecType, ...summary, eventCount: events.length, recentEvents: events.slice(-12)};
    }) };
}

function saveWatchCsv(workspace: string, columns: Awaited<ReturnType<typeof historyWindow>>['series']) {
  const meta = subfolder(workspace, '.codesys-anywhere');
  const evidence = path.join(meta, 'evidence');
  if (!fs.existsSync(evidence)) fs.mkdirSync(evidence);
  const folder = subfolder(meta, 'evidence');
  const file = 'watch-' + randomUUID() + '.csv';
  const lines = ['time,signal,value'];
  for (let i = 0; i < columns[0].points.length; i++) {
    for (const {name,points} of columns) {
      const {timeMs,value} = points[i];
      lines.push([timeMs,name,value ?? ''].join(','));
    }
  }
  fs.writeFileSync(path.join(folder, file), lines.join('\n') + '\n', {flag:'wx',mode:0o600});
  return file;
}

interface TaskProgress {
  task: string;
  state: 'running'|'complete'|'cancelled';
  shared: boolean;
  durationMs: number;
  elapsedMs: number;
  slots: number;
  received: number;
  missedSlots: number;
  names: string[];
  latest: (number|boolean)[] | null;
}

function validateTask(id: string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw Error('Invalid Watch task ID');
}

async function taskRequest(transport: ReturnType<typeof residentTransport>,
  action: 'watch_begin'|'watch_progress'|'watch_cancel', params: {task: string}|{names: string[]; seconds: number}) {
  if ('task' in params) validateTask(params.task);
  const {queue, session} = transport;
  const reply = await queue.sendRequest<TaskProgress>(action, {session, ...params}, 3000);
  const p = reply.data;
  if (!reply.ok || !p) throw Error(reply.code === 'UNKNOWN_ACTION' ?
    'Background sampling requires the 0.9.0 simulation Bridge.' : reply.code || 'Watch task unavailable');
  validateTask(p.task);
  if (('task' in params && p.task !== params.task) || !['running','complete','cancelled'].includes(p.state) ||
      typeof p.shared !== 'boolean' || ![p.durationMs,p.elapsedMs,p.slots,p.received,p.missedSlots]
        .every(x => Number.isSafeInteger(x) && x >= 0) ||
      p.durationMs < 31000 || p.durationMs > 1800000 || p.durationMs % 1000 || p.elapsedMs > p.durationMs ||
      p.slots > p.durationMs/250 || p.missedSlots+p.received !== p.slots ||
      !Array.isArray(p.names) || ('names' in params && (p.durationMs !== params.seconds*1000 ||
        JSON.stringify(p.names) !== JSON.stringify(params.names)))) throw Error('Invalid Watch task progress');
  validateNames(p.names);
  const latest = p.latest;
  if (p.received ? !Array.isArray(latest) || latest.length !== p.names.length+1 ||
      !Number.isSafeInteger(latest[0]) || !latest.slice(1).every(v => typeof v === 'boolean' || Number.isFinite(v))
      : latest !== null) throw Error('Invalid Watch task sample');
  return {target:transport.target, task:p.task, state:p.state, shared:p.shared, durationMs:p.durationMs, elapsedMs:p.elapsedMs,
    progressPercent:Math.floor(100*p.elapsedMs/p.durationMs), intervalMs:250, slots:p.slots,
    received:p.received, missedSlots:p.missedSlots, columns:['timeMs', ...p.names], latest,
    timeOrigin:'task start (ms)'};
}

/** The Bridge owns the deadline, even when the CLI exits immediately. */
export async function beginWatchTask(workspace: string, names: string[], seconds: number, selectedSession?: string) {
  if (!Number.isSafeInteger(seconds) || seconds < 31 || seconds > 1800) throw Error('Choose 31–1800 seconds');
  validateNames(names);
  const transport = selectedSession ? residentTransport(workspace) : await connectWatch(workspace);
  if (selectedSession && selectedSession !== transport.session) throw Error('Watch session changed');
  return taskRequest(transport, 'watch_begin', {names, seconds});
}

export async function watchTaskProgress(workspace: string, task: string, cancel = false) {
  return taskRequest(residentTransport(workspace), cancel ? 'watch_cancel' : 'watch_progress', {task});
}

/** Freeze a prefix before paging. Neither polling nor exporting extends sampling. */
export async function watchTaskResult(workspace: string, task: string, saveCsv = false, offset?: number, limit = 100) {
  const transport = residentTransport(workspace);
  const progress = await taskRequest(transport, 'watch_progress', {task});
  if (!progress.slots) return {...progress, signals: []};
  const {series,missedSlots} = await historyWindow(transport, 1800, undefined, undefined, undefined,
    {id:task}, {task, end:progress.slots-1});
  if (missedSlots !== progress.missedSlots ||
      series.some((s,i) => s.name !== progress.columns[i+1]) || series.length+1 !== progress.columns.length)
    throw Error('Inconsistent Watch task data');
  const signals = series.map(({name,iecType,points,kind}) => {
    const {summary,events} = summarizeSamples(points,kind,gapMs);
    return {name,iecType,...summary,eventCount:events.length,recentEvents:events.slice(-12)};
  });
  const page = offset === undefined ? {} : {
    offset, nextOffset:offset+limit < progress.slots ? offset+limit : null,
    rows:series[0].points.slice(offset,offset+limit).map((p,i) => [p.timeMs,...series.map(s => s.points[offset+i].value)])};
  return {...progress, signals, ...page, ...(saveCsv ? {file:saveWatchCsv(workspace,series), timeUnit:'ms'} : {})};
}

function validateNames(names: string[]) {
  if (!names.length || names.length > 8 || new Set(names).size !== names.length ||
      names.some(n => !validWatchPath(n)))
    throw Error('Select 1–8 unique qualified scalar names');
}

/** A short independent sample, or a new interval on an existing shared stream.
 * Never change another client's selection, sharing preference or lease. */
export async function sampleLiveWatch(workspace: string, names: string[], seconds?: number, saveCsv = false,
  selection?: {session:string; signals:WatchSignal[]}) {
  if (seconds !== undefined && (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 30))
    throw Error('Choose 1–30 seconds');
  validateNames(names);
  const client = selection ?? await liveWatchSession(workspace);
  const transport = residentTransport(workspace);
  if (client.session !== transport.session) throw Error('Watch session changed');
  const signals = watchSignals(names.map(n => client.signals.find(s => s.name === n)));
  const {queue, session} = transport;
  const sub = await queue.sendRequest<{stream?:string; history?:string; firstSlot?:number}>(
    'watch_subscribe', {session, names, allowShared:true}, 3000);
  const stream = sub.ok ? sub.data?.stream : undefined;
  if (!sub.ok && sub.code !== 'WATCH_BUSY') throw Error(sub.code || 'Watch subscription failed');
  const source = 'CODESYS '+transport.target+(stream ? ' · independent' : ' · shared Watch');
  const identity: {id?: string} = {};
  const read = (span: number, range?: WatchRange) =>
    historyWindow(transport, span, stream, undefined, range, identity);
  const select = (window: Awaited<ReturnType<typeof read>>) => signals.map(({name,kind}) => {
    const found = window.series.find(s => s.name === name && s.iecType === kind);
    if (!found) throw Error('Watch busy. Add the requested signals in VS Code or close the Live Watch tab.');
    return found;
  });
  try {
    let fromMs = 0;
    if (!stream && sub.ok) {
      // Short and background sampling start at the next whole Bridge slot.
      // A shared client receives a history ID only, never the owner's stream.
      const {history,firstSlot}=sub.data ?? {};
      if(typeof history!=='string' || !history || history.length>64 || typeof firstSlot!=='number' ||
         !Number.isSafeInteger(firstSlot*250) || firstSlot<1) throw Error('Invalid shared Watch timeline');
      identity.id=history;
      fromMs=firstSlot*250;
    } else if (!stream) {
      // Older resident scripts report WATCH_BUSY even for a shared stream.
      const existing = await read(1);
      select(existing);
      fromMs = existing.endExclusiveMs;
    }
    const duration = seconds ? seconds * 1000 : 250;
    const toMs = fromMs + duration;
    const deadline = performance.now() + duration + 4000;
    let wait = seconds ? Math.min(1000, duration) : 100;
    while (performance.now() < deadline) {
      await delay(wait);
      if (stream) {
        const poll = await queue.sendRequest('watch_poll', {session, stream}, 2500);
        if (!poll.ok) throw Error(poll.code || 'Watch disconnected');
      }
      let latest;
      try { latest = await read(1); }
      catch (error) {
        if (error instanceof Error && error.message === 'WATCH_HISTORY_EMPTY') { wait = 150; continue; }
        throw error;
      }
      const rows = select(latest);
      if (!seconds && latest.endExclusiveMs > fromMs) {
        return {source, timeOrigin: 'subscription start (ms)', timeMs: rows[0].points.at(-1)!.timeMs,
          signals: rows.map(({name,iecType,points}) => ({name,iecType,value:points.at(-1)!.value}))};
      }
      if (latest.endExclusiveMs < toMs) {
        wait = Math.min(1000, Math.max(100, toMs - latest.endExclusiveMs));
        continue;
      }
      const window = await read(seconds!, {fromMs,toMs});
      if (window.truncated) throw Error('Requested Watch interval expired');
      const columns = select(window);
      const file = saveCsv ? saveWatchCsv(workspace, columns) : undefined;
      return { ...(file ? {file, timeUnit: 'ms'} : {}), source, timeOrigin: 'subscription start (ms)', startMs: fromMs, endExclusiveMs: toMs,
        intervalMs: window.intervalMs, missedSlots: window.missedSlots, gapMs,
        signals: columns.map(({name,iecType,points,kind}) => {
          const {summary,events} = summarizeSamples(points,kind,gapMs);
          return {name,iecType,...summary,eventCount:events.length,recentEvents:events.slice(-12)};
        }),
        columns: ['timeMs', ...names],
        rows: columns[0].points.map((p,i) => [p.timeMs,...columns.map(s => s.points[i].value)]) };
    }
    throw Error('Watch sampling timed out');
  } finally {
    if (stream) await queue.sendRequest('watch_release', {session, stream}, 1500).catch(() => undefined);
  }
}

/** One immutable IDE catalog, paged so large projects don't monopolize the IDE timer. */
async function watchCatalog(queue:FileQueueTransport, session:string) {
  const limit=2048;
  const rows:{ownerGuid?:unknown;owners?:unknown}[]=[];
  let total:number|undefined;
  do {
    const offset=rows.length;
    const reply=await queue.sendRequest<{signals:unknown;offset?:number;total?:number}>(
      'watch_catalog',{session,offset,limit},3000);
    const page=reply.data;
    if(!reply.ok || !page || !Array.isArray(page.signals) || !page.signals.length)
      throw Error(reply.code || 'Watch catalog unavailable');
    // Pre-pagination versions ignore the cursor and return all signals once.
    if(!offset && page.offset===undefined && page.total===undefined && page.signals.length<=100000)
      return page.signals as typeof rows;
    if(page.offset!==offset || !Number.isSafeInteger(page.total) || !page.total || page.total>100000 ||
        (total!==undefined && page.total!==total) || page.signals.length!==Math.min(limit,page.total-offset))
      throw Error('Inconsistent Watch catalog page');
    total=page.total;
    rows.push(...page.signals);
  } while(rows.length<total);
  return rows;
}

/** A session is created and scoped by the IDE. The host can only select catalog entries. */
export async function liveWatchSession(workspace: string, prepare = true) {
  const { queue, session, target } = prepare ? await connectWatch(workspace) : residentTransport(workspace);
  const rows = await watchCatalog(queue,session);
  const signals = watchVariables(workspace, rows.map(item => watchSignals([item])[0]),
    rows.map(item=>item.ownerGuid),rows.map(item=>item.owners));
  const catalog = new Map(signals.map(item => [item.name, item]));
  if (!signals.length || catalog.size !== signals.length) throw Error('Invalid Watch catalog');
  let active: string | undefined;
  return {
    session, signals, target,
    async inlineValues(names:string[]) {
      const selected=watchSignals(names.map(n=>catalog.get(n)));
      const response=await queue.sendRequest<{values:Record<string,number|boolean>}>('watch_inline',{session,names},2000);
      if(!response.ok) throw Error(response.code || 'WATCH_OFFLINE');
      const values=response.data?.values;
      if(!values || Object.keys(values).length!==selected.length ||
          selected.some(s=>s.kind==='BOOL' ? typeof values[s.name]!=='boolean' : !Number.isFinite(values[s.name])))
        throw Error('Invalid inline values');
      return values;
    },
    async history(seconds: number, signal?: AbortSignal, range?: WatchRange) {
      if (!active) throw Error('Watch stopped');
      return historyWindow({queue, session, target}, range ? 1800 : seconds, active, signal, range);
    },
    async share(enabled: boolean) {
      if (!active) throw Error('Watch stopped');
      const response = await queue.sendRequest<{shared: boolean}>('watch_share', {session, stream: active, enabled}, 3000);
      if (!response.ok || response.data?.shared !== enabled) throw Error(response.code || 'Watch sharing failed');
    },
    async end() {
      const response = await queue.sendRequest('watch_end', {session, stream: active}, 3000);
      if (!response.ok) throw Error(response.code || 'Watch session unavailable');
    },
    async monitor(names: string[], signal: AbortSignal,
      preview: (value: ReturnType<typeof simulationPreview> & { offset: number }) => void,
      onSubscribed?: () => Promise<void>, record?: (offset:number,capture:unknown)=>void) {
      const selected = watchSignals(names.map(name => catalog.get(name)));
      signal.throwIfAborted();
      const sub = await queue.sendRequest<{ stream: string }>('watch_subscribe', { session, names }, 3000);
      const stream = sub.data?.stream;
      if (!sub.ok || !stream) throw new WatchConnectionError(sub.code || 'WATCH_UNAVAILABLE',
        sub.code === 'WATCH_BUSY' ? 'A Watch subscription is already active.' : sub.code || 'Watch subscription unavailable');
      active = stream;
      let previous = -1;
      try {
        signal.throwIfAborted();
        await onSubscribed?.();
        while (!signal.aborted) {
          const poll = await queue.sendRequest<{ offset: number; capture?: unknown }>(
            'watch_poll', { session, stream }, 3000);
          signal.throwIfAborted();
          if (!poll.ok || !poll.data) throw Error(poll.code || 'Watch disconnected');
          const { capture, offset } = poll.data;
          if (capture) {
            if (!Number.isSafeInteger(offset) || offset < 0 || offset % 250) throw Error('Invalid Watch offset');
            const value = simulationPreview(capture, false, selected);
            const elapsed = offset + value.capture.elapsedMs;
            if (elapsed > previous) {
              record?.(offset,capture);
              preview({ ...value, offset });
            }
            previous = elapsed;
          }
          await delay(125, undefined, { signal });
        }
      } finally {
        active = undefined;
        await queue.sendRequest('watch_release', { session, stream }, 1500).catch(() => undefined);
      }
    },
  };
}
