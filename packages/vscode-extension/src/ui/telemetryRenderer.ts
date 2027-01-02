import type {DialogKind} from '../dialogMonitor';
import {tr, translateStatus} from './language';
import { indicators } from './statusFormatter';
import path from 'node:path';
import {
  AgentHeartbeat,
  EngineRuntimeState,
  evaluateHeartbeatProtocol,
  onlineIssueHint,
  supportsOnlineSession,
  WorkspaceConfig,
} from '@codesys-anywhere/core';

export interface TelemetryViewSnapshot {
  nonce: string;
  sidebar?: {session:string;share?:number;html:string;css:string;script:string};
  cspSource?: string;
  hasWorkspace?: boolean;
  isConfigured: boolean;
  config: WorkspaceConfig;
  state: EngineRuntimeState;
  heartbeat: AgentHeartbeat | null;
  building?: boolean;
  invalid?: boolean;
  busy?: boolean;
  dirty?: number;
  mismatch?: boolean;
  draftHint?: string;
  activity?: {label:string; since:number; pendingLink?:boolean; button?:'login'|'logout'};
  checking?:boolean;
  dialog?:DialogKind;
  connecting?: boolean;
  objectCount: number;
}

export function esc(value: string | number | undefined | null): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function button(command:string,label:string,primary=false,arg='',title=label) {
  return `<button class="${primary?'primary':'link'}" data-command="${command}" data-arg="${esc(arg)}"
    title="${esc(tr(title))}" ${command?'':'disabled'}>${esc(tr(label))}</button>`;
}

export function primaryAction(snap:TelemetryViewSnapshot):[string,string] {
  const {state:s,heartbeat:h} = snap;
  if (snap.checking) return ['','Checking connection…'];
  if (snap.connecting) return ['','Connecting…'];
  if (snap.building) return ['','Building…'];
  if (snap.busy || (h && s.syncState==='syncing')) return ['','Syncing…'];
  if (s.syncState==='git_paused') {
    if(!h?.projectOpen||snap.mismatch)return ['connect','Open CODESYS project'];
    if(h.plcOnline!==false||h.writeCompatible!==true||!evaluateHeartbeatProtocol(h).protocolCompatible)return ['capabilities','Check environment'];
    if(snap.dirty)return ['','Save ST to continue'];
    if(s.gitPause?.reason==='review')return ['syncNow','Review object changes'];
    if(s.gitPause?.reason==='conflict')return ['workbench.view.scm','Resolve in Source Control'];
    if(s.gitPause?.reason==='busy'&&snap.config.autoSyncOnSave)return ['','Waiting for Git…'];
    return ['syncNow','Check and retry'];
  }
  const count=Object.keys(s.conflicts).length;
  if (count===1 && snap.draftHint==='Draft saved · awaiting application' &&
      h?.projectOpen && h.plcOnline===false && h.writeCompatible===true && evaluateHeartbeatProtocol(h).protocolCompatible && !snap.mismatch &&
      s.baseCommitSha && snap.config.projectFile && !snap.dirty) return ['applyMerge','Apply merge result'];
  if (count) return ['review','Review conflicts'];
  if (!snap.config.projectFile) return ['openProject','Choose working copy'];
  if (!h) return ['connect','Open CODESYS project'];
  if (h.projectOpen && h.plcOnline===true) return ['','Writes paused · edit offline'];
  if (h.projectOpen && (h.plcOnline!==false || h.writeCompatible!==true || !evaluateHeartbeatProtocol(h).protocolCompatible)) return ['capabilities','Check environment'];
  if (!h.projectOpen || !s.baseCommitSha || snap.mismatch) return ['connect','Open CODESYS project'];
  if (snap.dirty) return ['','Save ST to continue'];
  if (s.syncState==='error') return ['diagnose','Diagnose project'];
  if (indicators(s,h,false,false,snap.mismatch).build.tone==='rose') return ['problems','View build problems'];
  return ['verifyAndSave','Build and save'];
}

// A ~1.1 unit seam leaves a hairline of negative space after the 0.8 unit strokes.
export const facets = [
  'M12 2.13 16.86 4.8 12 7.47 7.14 4.8Z',
  'M18 5.43 22.86 8.1 18 10.77 13.14 8.1Z',
  'M23.45 9.03V15L18.55 17.7V11.73Z',
  'M17.45 12.33V18.3L12.55 21V15.03Z',
  'M6.55 12.33V18.3L11.45 21V15.03Z',
  'M.55 9.03V15L5.45 17.7V11.73Z',
  'M6 5.43 10.86 8.1 6 10.77 1.14 8.1Z',
];
export const centerFace = 'M12 8.63 17.04 11.4 12 14.17 6.96 11.4Z';

export const editorMark = `<svg class="editorMark" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M1 5 3 3.5 5.8 5.7 11.8 1 15 2.5V13.5L11.8 15 5.8 10.3 3 12.5 1 11 4 8Z M7.6 8 11.8 5V11Z M11.8 1V15"/></svg>`;

export function bridgeMark(tone:string, syncing:boolean) {
  return `<svg class="ideMark" viewBox="0 0 24 24" aria-hidden="true" data-syncing="${syncing}">
    ${facets.map(d=>'<path class="facet" d="'+d+'"/>').join('')}
    <path class="centerFace ${tone}" d="${centerFace}"/></svg>`;
}

function statusGlyph(label:string, tone:string) {
  const glyph = label==='SYNCED' ? 'M2.5 8.5 6 12 13.5 4'
    : label==='OFFLINE' ? 'M2 2l12 12M3 8H1m14 0h-2M5 6a3 3 0 0 0 4 5M7 5a3 3 0 0 1 4 4'
    : tone==='orange' ? 'M3.5 7h9v7h-9ZM5 7V5a3 3 0 0 1 6 0v2'
    : tone==='rose' ? 'M8 1.5 15 14H1ZM8 6v3m0 2.5v.1'
    : tone==='amber' ? 'M14.5 8a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0M8 4v4l3 2'
    : 'M2 5h12l-3-3m3 9H2l3 3';
  return `<svg class="statusGlyph" viewBox="0 0 16 16" aria-hidden="true"><path d="${glyph}"/></svg>`;
}

const marks = {
  route:'M2 2h4v4H2zM10 10h4v4h-4zM4 6v6h6M6 4h6v3',
  folder:'M1.5 12.8V3h5l1.6 2h5.5v1.6M1.5 12.8l2.2-6.2h11l-2.1 6.2Z',
  sync:'M2 7a6 6 0 0 1 10-3l2 2m0-4v4h-4M14 9a6 6 0 0 1-10 3l-2-2m0 4v-4h4',
  build:'M2 5l4-3 5 4-2 2-2-1.6L4 9 1.5 7l2-2M8 7l6 6-1.5 1.5-6-6',
  download:'M8 1v9m-3-3 3 3 3-3M2 10v4h12v-4',
  leave:'M7 2H3v12h4m-1-6h8m-3-3 3 3-3 3',
  watch:'M1 8h3l2-5 3 10 2-5h4',
  replay:'M2 6a6 6 0 1 1 .6 5M2 2v4h4M8 5v3l2 1.5',
  next:'M2 8h11m-4-4 4 4-4 4',
  log:'M3 2h10v12H3zM6 5h4M6 8h4M6 11h2',
};

function mark(id:keyof typeof marks) {
  return `<svg aria-hidden="true" viewBox="0 0 16 16"><path d="${marks[id]}"/></svg>`;
}

function control(cmd:string, icon:keyof typeof marks, text:string, title:string, disabled:boolean, primary=false, intent='') {
  return `<button class="${primary?'primary':'action'}" data-command="${cmd}"${intent?' data-arg="'+esc(intent)+'"':''} title="${esc(title)}"
    aria-label="${esc(title)}" ${disabled?'disabled':''}>${mark(icon)}<span>${esc(tr(text))}</span></button>`;
}

type MenuAction = [command:string, label:string, reason:string];

function splitButton(id:string, title:string, main:string, actions:MenuAction[], primary:boolean) {
  const disabled = actions.every(([, , reason])=>!!reason);
  const help = disabled ? actions[0][2] : tr(title);
  const items = actions.map(([command,label,reason],i)=>
    `<button role="menuitem" tabindex="-1" data-command="${command}" title="${esc(reason||tr(label))}" ${reason?'disabled':''}>
      <span>${esc(tr(label))}</span>${i===0?'<small>'+tr('Default')+'</small>':''}</button>`).join('');
  return `<div class="actionSplit">${main}
    <button class="arrow ${primary?'accent':'action'}" aria-haspopup="menu" aria-expanded="false" aria-controls="${id}"
      title="${esc(help)}" aria-label="${esc(tr(title))}" ${disabled?'disabled':''}></button>
    <div class="choices" id="${id}" role="menu" aria-label="${esc(tr(title))}" hidden>${items}</div>
  </div>`;
}

function project(snap:TelemetryViewSnapshot) {
  const {state:s,heartbeat:h,config} = snap;
  const {bridge,sync,build} = indicators(s,h,snap.building,snap.connecting || snap.checking,snap.mismatch);
  const target = config.projectFile || h?.openProjectPath || s.activeProjectPath || tr('No working copy');
  const [cmd,label] = primaryAction(snap);
  const conflicts = Object.values(s.conflicts);
  const saved = !config.projectFile || !h?.projectOpen || snap.mismatch || typeof h.projectDirty!=='boolean'
    ? 'Save unknown' : h.projectDirty ? 'Project unsaved' : 'Project saved';
  const working = !!(snap.dialog || snap.activity || snap.checking || snap.connecting || snap.busy || snap.building || (h && s.syncState==='syncing'));
  const local = snap.dirty ? tr('Unsaved ST')+' · '+snap.dirty
    : s.queuedRelPaths.length ? tr('PENDING')+' · '+s.queuedRelPaths.length
    : !s.baseCommitSha ? tr('Not initialized') : tr('Local files');
  const syncText = sync.label==='OFFLINE' ? tr(s.baseCommitSha?'Offline editing':'Not initialized')
    : translateStatus(sync.label);
  const pendingLink = !snap.dialog && !!(snap.activity?.pendingLink || snap.connecting || snap.checking);
  const connection = pendingLink ? snap.activity?.label || tr('Checking connection…') : translateStatus(bridge.label);
  const linkLabel = 'VS Code · '+local+' ↔ CODESYS · '+connection+
    (s.baseCommitSha ? '\n'+tr('Sync baseline')+' · '+s.baseCommitSha : '');
  const urgent = sync.tone==='orange' || sync.tone==='rose';
  const activity = snap.checking ? tr("Checking connection…") : !h && sync.label!=='OFFLINE' || bridge.label==='MOCK' ? connection+' · '+syncText
    : snap.dirty && !urgent && sync.label!=='SYNCING' ? local : syncText;
  const healthy = !pendingLink && bridge.label==='ONLINE' && h?.projectOpen && config.projectFile && !snap.mismatch &&
    (sync.tone==='emerald' || sync.tone==='cyan' || sync.tone==='amber');
  const syncing = !!healthy && sync.label==='SYNCING' && !snap.building;
  const tone = snap.dirty && !urgent && sync.label!=='SYNCING' ? 'amber' : sync.tone;
  // Online, one sync tone drives the whole link. Offline, keep local edits distinct from the absent peer.
  const remoteTone = pendingLink ? 'cyan' : h ? tone : 'disconnected';
  const localTone = pendingLink ? 'cyan' : h || tone!=='standby' ? tone : s.baseCommitSha ? 'local' : 'standby';
  const switchLabel = tr(config.projectFile?'Switch project':'Choose project');
  const pause=s.gitPause;
  const hints={
    busy:'Finish or abort the operation in Git.',
    conflict:'Resolve Git conflicts and stage the files.',
    baseline:'Check the resolved ST, then sync manually to repair the baseline.',
    markers:'Remove ST conflict markers and save.',
    changed:'Files changed during sync. Wait for edits to finish.',
    interrupted:'IDE changes may have landed. Compare both sides before retrying.',
    unavailable:'Check Git access and the source folder.',
    ambiguous:'Check filename casing and object paths.',
    review:'Review object changes',
  };
  const hint = pause ? (pause.review?tr('Create')+' '+pause.review.create.length+' · '+tr('Delete')+' '+pause.review.remove.length:tr(hints[pause.reason]))
    : conflicts.length ? (snap.draftHint && tr(snap.draftHint)) || tr('Choose an object to review.')
    : snap.mismatch ? tr('Check the open project in Windows.') :
      s.syncState==='error' ? tr('Sync stopped. Check the log before retrying.') :
      h?.projectOpen && h.plcOnline!==false ? tr('Writes paused. Check PLC status in CODESYS.') : '';
  // Keep intermediate samples from changing the webview template mid-command.
  // A template change reloads the entire sidebar, including the command buttons.
  const state = snap.activity?.button ? undefined : h?.simulationState;
  const simulation = !snap.mismatch && h?.plcOnline === true && (state==='run'||state==='stop'||state==='online');
  // Only the disabled button keeps its layout. All permissions use the live sample.
  const showLogout = snap.activity?.button ? snap.activity.button==='logout' : simulation;
  const online = !snap.activity?.button && h?.plcOnline === true;
  const ideIssue = snap.dialog ? tr('CODESYS is waiting for input') : working ? snap.activity?.label || tr('Wait for the current operation to finish.')
    : !config.projectFile || !h?.projectOpen ? tr('Connect the workspace first.')
    : snap.mismatch ? tr('Check the open project in Windows.')
    : !evaluateHeartbeatProtocol(h).protocolCompatible ? tr('Read-only connection. Check Bridge compatibility.') : '';
  const connectionIssue = ideIssue || (h?.writeCompatible!==true ? tr('Local ST editing is available. This IDE version does not support project write-back.') : '');
  const offlineIssue = connectionIssue || (simulation ? tr('Log out of simulation') : h?.plcOnline!==false ? tr('Writes paused. Check PLC status in CODESYS.') : '');
  const editIssue = snap.dirty ? tr('Save local ST buffers first.')
    : pause || s.syncState==='git_paused' || conflicts.length ? hint || tr('Review conflicts before continuing.') : '';
  const syncIssue = offlineIssue || editIssue || (!s.baseCommitSha ? tr('Connect the workspace first.') : '');
  const pending = s.queuedRelPaths.length ? tr('Sync pending ST changes first.') : '';
  const supports = h?.projectKind==='project' && h.capabilities?.includes('simulation_session_v1');
  const sessionIssue = connectionIssue || (!supports ? tr('Start the interactive SP15 Bridge with a simulation project.')
    : h.projectDirty!==false || !h.projectSaveStamp ? tr('Save the simulation project in CODESYS first.')
    : simulation ? '' : h.plcOnline!==false ? tr('Check the active simulation in CODESYS.')
    : state!=='ready' ? tr('Enable simulation, then restart the interactive Bridge with this project open.')
    : editIssue || pending || (s.syncState==='error' ? hint : ''));
  const sessionEnabled = !sessionIssue;
  const access = !snap.mismatch && h?.projectOpen && h.onlineAccess && 'target' in h.onlineAccess
    && supportsOnlineSession(h) ? h.onlineAccess : undefined;
  const useAccess = access && (access.target==='device' || !supports);
  // A failed capability probe is not evidence that this is a simulation.
  const blockedAccess = !access && !snap.mismatch && h?.projectOpen && !state && !snap.activity?.button
    ? h.onlineAccess?.issue || h.onlineIssue || (h.onlineAccess ? 'ONLINE_BRIDGE_UPDATE_REQUIRED' : undefined) : undefined;
  const blockedHint = blockedAccess ? tr(onlineIssueHint(blockedAccess)) : '';
  const externalLogin = online && !simulation && !snap.mismatch && !access?.editorOwned;
  const isDevice = !!(blockedHint || useAccess || externalLogin ||
    (h?.projectOpen && h.projectKind==='project' && !supports && !state && !snap.mismatch && !snap.activity?.button));
  const readReady = access && (access.approved || access.sessionRead===true) && access.readable && access.programMatches && access.state==='run' &&
    h?.plcOnline===true && h.capabilities?.includes('online_watch_v1');
  const canWatch = !working && (!!readReady || (simulation && state==='run' && !!h?.capabilities?.includes('simulation_watch_v1')));
  const interactive=!!h?.capabilities?.includes('editor_session_v1');
  const accessLabel = access?.issue ? tr(onlineIssueHint(access.issue))
    : !interactive ? tr(onlineIssueHint('ONLINE_BRIDGE_UPDATE_REQUIRED'))
    : h?.projectDirty!==false ? tr('Save the working copy first.')
    : access?.state==='offline' ? tr('Log in without download') : tr('Manage the current application session');
  const canSignIn = useAccess && interactive && access?.issue!=='SELECTION_EXPIRED';
  const deviceButton = externalLogin
    ? control('communicationInfo','route','Online',tr('Application logged in outside VS Code.'),working)
    : access?.editorOwned
      ? control('onlineAccess','leave','Log out',tr('Log out'),working || h?.projectDirty!==false,false,'logout')
      : control(canSignIn ? 'onlineAccess' : 'communicationInfo','next','Log in',
        useAccess ? accessLabel : tr('Open communication settings to prepare login.'),
        working || !!(useAccess && interactive && (h?.projectDirty!==false || h.plcOnline!==false)),false,canSignIn?'login':'');
  const targetLabel = access?.target==='device' ? 'PLC' : tr('Simulation');
  const buildInfo = tr('Last build')+' · '+translateStatus(build.label);
  const checkOnly = !ideIssue && h?.writeCompatible===false && h.plcOnline===false &&
    !!s.baseCommitSha && cmd==='capabilities' && !pause;
  const contextAction = !!cmd && cmd!=='verifyAndSave' && !working && !checkOnly;
  const canBuild = cmd==='verifyAndSave' && !syncIssue;
  const emphasizeSession = sessionEnabled && !pause && !online && (!contextAction || cmd==='connect');
  const shortAction:Record<string,string> = {
    connect: h?.projectOpen && !snap.mismatch ? 'Load ST' : 'Connect',
    review:'Review', applyMerge:'Apply', capabilities:'Check', diagnose:'Inspect',
    problems:'Issues', syncNow:'Review', 'workbench.view.scm':'Resolve', openProject:'Choose',
  };
  const buildLabel = checkOnly ? 'Build' : contextAction ? shortAction[cmd] || label : pause ? 'Waiting' : 'Build';
  const buildIssue = syncIssue || (canBuild ? '' : tr(label));
  const rebuildIssue = checkOnly ? editIssue || pending || (s.syncState==='error' ? hint : '') : syncIssue || pending;
  const buildButton = checkOnly ? control('build','build','Build',rebuildIssue || tr('Rebuild without saving'),!!rebuildIssue,true)
    : control('verifyAndSave','build',buildLabel,buildIssue || tr('Build and save'),!canBuild,!emphasizeSession && !online);
  const buildActions:MenuAction[] = [
    ...(checkOnly ? [] : [['verifyAndSave','Build and save',buildIssue] as MenuAction]),
    ['build','Rebuild without saving',rebuildIssue],
    ['diagnose','Check project',ideIssue],
    ['capabilities','Check environment',''],
  ];
  const loginActions:MenuAction[] = [
    ['simulationDownload','Download, log in and run',sessionIssue],
    ['simulationLogin','Log in without download',sessionIssue],
  ];
  const loginButton = control('simulationDownload','download','Log in',sessionIssue || tr(loginActions[0][1]),!sessionEnabled,emphasizeSession);
  const loggedOut = !snap.mismatch && h?.projectOpen && h.plcOnline===false && state==='ready';
  const visibleHint = hint && !(simulation && !pause && !conflicts.length && s.syncState!=='error') ? hint
    : !working && h?.projectOpen && !online ? editIssue || connectionIssue : '';
  const notice = simulation && sync.label.startsWith('PLC-LOCKED')
    ? tr('Writes paused') + (s.queuedRelPaths.length ? ' · '+s.queuedRelPaths.length+' '+tr('pending') : '') : activity;
  const stage = snap.dialog ? undefined : snap.activity;
  const dialogTitle=snap.dialog==='about'?'About CODESYS':snap.dialog==='version'?'Detailed version information':'CODESYS is waiting for input';
  const routeLabel=tr('Communication details');
  return `<div class="projectRow">
    <button class="target" data-command="openProject" aria-label="${esc(switchLabel+' · '+target)}"
      title="${esc(switchLabel+' · '+target)}" ${working?'disabled':''}>${mark('folder')}<span class="switchLabel">${esc(switchLabel)}</span><span class="fileLabel">${esc(path.win32.basename(target))}</span></button>
    <button class="route" data-command="communicationInfo" title="${esc(routeLabel)}" aria-label="${esc(routeLabel)}"
      ${working?'disabled':''}>${mark('route')}<span>${tr('Communication')}</span></button>
    ${s.lastBuildAt || s.buildErrors || s.buildWarnings ? `<button class="build ${build.tone}" data-command="problems"
      title="${esc([buildInfo,s.lastBuildAt].filter(Boolean).join(' · '))}">${esc(translateStatus(build.label))}</button>` : ''}
  </div>
  <div class="channel ${working?'working':''} ${pendingLink?'pending':!h?'offline':''}" role="group" aria-label="${esc(linkLabel)}" title="${esc(linkLabel)}">
    <span class="endpoint">${editorMark}VS Code</span>
    <div class="track ${pendingLink?'cyan':h?tone:'standby'}" aria-hidden="true">
      <i class="light ${localTone} lit"></i>
      <div class="wire">${healthy && !snap.dialog?'<i class="signal"></i>':''}</div>
      <i class="light ${remoteTone} ${h||pendingLink?'lit':''}"></i>
    </div>
    <span class="endpoint">${bridgeMark(remoteTone,!snap.dialog && (pendingLink || syncing || !!stage))}CODESYS</span>
  </div>
  ${snap.dialog ? `<div class="dialogNotice" role="alert"><span>${esc(tr(dialogTitle))}</span>
    ${button('dialogDetails','View dialog')}</div>${snap.dialog==='blocked' ? `<div class="hint">${esc(tr('Please return to CODESYS on Windows to handle this dialog manually.'))}</div>` : ''}` : stage ? `<div class="progress" role="status" title="${esc(stage.label)}"><span>${esc(stage.label)}</span><time data-start="${stage.since}"></time>
    <button data-command="showOutput" title="${tr('View log')}" aria-label="${tr('View log')}">${mark('log')}</button></div>`
    : `<div class="status" role="status"><span class="${tone}" title="${esc(syncText)}">${statusGlyph(tone==='amber'?'PENDING':sync.label,tone)}${esc(notice)}</span> · ${tr(saved)}</div>`}
  ${visibleHint && !stage && !snap.dialog ? `<div class="hint">${esc(visibleHint)}</div>` : ''}
  <div class="commandBar">
    <div class="editActions" role="group" aria-label="${tr('Project actions')}">
      ${control('syncNow','sync','Sync',syncIssue || tr('Sync now')+' · '+tr('Sync saved ST changes between VS Code and CODESYS'),!!syncIssue)}
      ${contextAction ? control(cmd,'next',buildLabel,tr(label),false,!emphasizeSession && !online)
        : pause ? buildButton : splitButton('buildOptions','Build options',buildButton,buildActions,!emphasizeSession && !online)}
    </div>
    ${isDevice ? deviceButton
      : showLogout ? control('simulationLogout','leave','Log out',sessionIssue || tr('Log out of simulation'),!sessionEnabled)
      : splitButton('loginOptions','Login options',loginButton,loginActions,emphasizeSession)}
  </div>
  <div class="debugBar" role="group" aria-label="${tr('Online debugging')}">
    <span class="mode ${simulation || readReady?'live':''}${blockedHint || useAccess?' deviceMode':''}" data-state="${esc(useAccess ? access.state : state)}">${useAccess ?
      targetLabel+' · '+(access.state==='offline'?tr('Not logged in'):access.state==='online'?tr('Online'):
        access.state==='unknown'?tr('Connection error'):esc(access.state.toUpperCase())) : simulation ?
      (state==='run'?'RUN':state==='stop'?'STOP':tr('Online')) : externalLogin ? tr('Online') : loggedOut ? tr('Logged out') : tr('Debug')}</span>
    ${blockedHint ? control('communicationInfo','route','Device',blockedHint+' · '+blockedAccess,working)
      : ''}
    ${control('liveWatch','watch','Watch',canWatch ? tr('Live Watch') : blockedHint || (useAccess ? accessLabel : sessionIssue) || tr('Run the simulation to monitor variables.'),!canWatch,!!online)}
    ${control('watchReplay','replay','Replay',tr('Replay Watch recording'),false)}
  </div>`;
}

export function renderTelemetryBody(snap:TelemetryViewSnapshot):string {
  return snap.invalid ? esc(snap.state.lastError) : snap.isConfigured ? project(snap) : `<div class="welcome">
    <p>${tr('Import a saved project or library. The original stays unchanged.')}</p>
    ${button('getStarted','Import CODESYS project',true,'copy')}
    ${snap.hasWorkspace?button('getStarted','Create a separate workspace',false,'separate'):''}
    ${button('getStarted','Open existing workspace',false,'resume')}
    ${button('getStarted','Start from a template',false,'template')}
    ${button('getStarted','No project yet?',false,'new')}</div>`;
}

export function renderTelemetryHtml(snap:TelemetryViewSnapshot,body=renderTelemetryBody(snap)):string {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${snap.cspSource||"'none'"}; style-src 'nonce-${snap.nonce}'; script-src 'nonce-${snap.nonce}'">
  <style nonce="${snap.nonce}">
  body{margin:0;padding:4px 12px;color:var(--vscode-foreground);font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);line-height:1.45;overflow-wrap:anywhere}
  button{background:none;color:inherit;font:inherit;cursor:pointer;border:1px solid transparent;border-radius:3px;padding:2px 0;max-width:100%;overflow-wrap:anywhere}
  button:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:1px}
  .primary{width:100%;background:var(--vscode-button-background);color:var(--vscode-button-foreground);border-color:var(--vscode-button-border,transparent);padding:3px 5px;margin:5px 0 2px}
  .primary:hover:enabled{background:var(--vscode-button-hoverBackground)}
  button:disabled{cursor:default;color:var(--vscode-foreground);background:var(--vscode-button-secondaryBackground)}
  .dialogNotice{display:flex;align-items:center;justify-content:space-between;gap:6px;color:var(--vscode-editorWarning-foreground);border-left:2px solid currentColor;padding:2px 6px;margin:4px 0}
  .dialogNotice button{flex-shrink:0;color:var(--vscode-textLink-foreground)}
  .link:hover{text-decoration:underline}
  .welcome .link{display:block;color:var(--vscode-textLink-foreground);text-align:left;margin:4px 0}
  .projectRow,.commandBar,.editActions,.debugBar,.progress,.channel,.endpoint,.track{display:flex;align-items:center}
  svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5;flex:none}
  main button svg{stroke-linecap:round;stroke-linejoin:round;width:15px;height:15px;flex:none}
  .projectRow{gap:6px;justify-content:space-between;min-height:24px}
  .projectRow button,.progress button{display:flex;align-items:center;gap:5px;min-width:24px;min-height:24px;padding:1px 3px}
  .projectRow .target,.projectRow .route{font-size:.92em;text-align:left}
  .projectRow .route{margin-left:auto}
  .route span{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
  .fileLabel{display:none}
  @media(max-width:320px){
    .switchLabel{display:none}.fileLabel{display:inline;font-weight:600}
    .projectRow:has(.build) .route span{display:none}
    .projectRow:has(.build) .route{flex:none}
  }
  @media(max-width:245px){.route span{display:none}.projectRow .route{flex:none}}
  .target span,.build,.progress span{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
  .target svg,.status,.mode,.progress time{color:var(--vscode-descriptionForeground)}
  .projectRow .build{font-size:.82em;display:block;max-width:40%;flex:none}
  .route:hover:enabled,.target:hover:enabled,.build:hover,.progress button:hover{background:var(--vscode-toolbar-hoverBackground)}
  .commandBar{margin:4px 0 6px;gap:10px;justify-content:space-between}
  .editActions,.actionSplit{display:flex;min-width:0;align-items:stretch}
  .editActions{gap:6px}
  .commandBar button,.debugBar button{border:1px solid transparent;min-width:0;display:flex;justify-content:center;
    align-items:center;gap:4px;font-size:.9em;line-height:1.25;min-height:27px;margin:0;padding:4px 7px;width:auto}
  .commandBar button{border-color:var(--vscode-contrastBorder,color-mix(in srgb,currentColor 22%,transparent));border-radius:5px}
  .actionSplit>button:first-child{border-radius:5px 0 0 5px}
  .actionSplit>.arrow{border-radius:0 5px 5px 0;padding:0;width:24px;flex:none;border-left:0}
  .actionSplit>.arrow::after{content:'';border:4px solid transparent;border-bottom:0;border-top:5px solid currentColor}
  .commandBar button:focus-visible{z-index:1}
  .commandBar :is(.primary,.accent):enabled,.debugBar .primary:enabled{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border-color:var(--vscode-button-border,transparent)}
  .commandBar .accent:enabled{box-shadow:inset 1px 0 color-mix(in srgb,currentColor 26%,transparent)}
  .commandBar :is(.primary,.accent):hover:enabled,.debugBar .primary:hover:enabled{background:var(--vscode-button-hoverBackground)}
  .commandBar .action:hover:enabled,.debugBar .action:hover:enabled{background:var(--vscode-toolbar-hoverBackground)}
  .commandBar button:disabled,.debugBar button:disabled,.route:disabled,.target:disabled{background:transparent;color:var(--vscode-disabledForeground);cursor:default}
  .choices{position:fixed;z-index:10;padding:4px;box-sizing:border-box;width:max-content;max-width:calc(100vw - 12px);
    max-height:calc(100vh - 12px);overflow:auto;border:1px solid var(--vscode-menu-border,var(--vscode-contrastBorder,transparent));
    background:var(--vscode-menu-background,var(--vscode-editorWidget-background,#292929));color:var(--vscode-menu-foreground,inherit);
    box-shadow:0 3px 12px var(--vscode-widget-shadow,#0005);border-radius:6px}
  .choices button{width:100%;border:0;justify-content:space-between;gap:12px;text-align:left}
  .choices button:is(:hover,:focus):enabled{background:var(--vscode-menu-selectionBackground,var(--vscode-button-background));color:var(--vscode-menu-selectionForeground,var(--vscode-button-foreground))}
  .choices small{opacity:.8}
  .debugBar{flex-wrap:wrap;gap:5px;padding:3px 0;border-top:1px solid var(--vscode-contrastBorder,color-mix(in srgb,currentColor 12%,transparent))}
  .debugBar button{padding-inline:8px;min-height:26px;border-radius:4px}
  .mode{display:flex;gap:6px;align-items:center;margin-right:auto;font-size:.86em;font-weight:500}
  @media(max-width:310px){.deviceMode{flex-basis:100%}}
  .mode.live::before{content:"";border:1px solid currentColor;border-radius:50%;width:5px;height:5px;background:currentColor}
  .mode.live{color:var(--vscode-foreground);font-weight:600}
  .commandBar button[data-command=simulationLogout]:enabled{border-color:color-mix(in srgb,currentColor 33%,transparent)}
  .projectRow .target:hover span{text-decoration:underline;text-underline-offset:3px}
  @media(max-width:240px){.progress button{padding:1px}.progress{font-size:.83em}}
  .mode[data-state=run]::before{color:var(--vscode-testing-iconPassed,#4bb787)}
  .mode[data-state=stop]::before{color:var(--vscode-editorWarning-foreground)}
  .commandBar button span,.debugBar button span{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
  .progress{font-size:.86em;gap:5px;min-height:23px}
  .progress time{margin-left:auto;flex:none;font-variant-numeric:tabular-nums;white-space:nowrap}
  .progress button{padding:3px}
  .choices button span{white-space:normal}
  @media(max-width:290px){.commandBar,.editActions{gap:5px}.commandBar button,.debugBar button{padding-inline:4px}.debugBar{gap:3px}}
  @media(max-width:255px){.commandBar button svg,.debugBar button svg{display:none}.actionSplit>.arrow{width:24px}}
  @media(max-width:210px){.commandBar,.debugBar{flex-wrap:wrap}.editActions{flex-basis:100%}.commandBar>.actionSplit{margin-left:auto}}
  .channel{gap:8px;margin:3px 0 1px;cursor:default}
  .endpoint{gap:5px;font-weight:500;font-size:.93em;white-space:nowrap}
  .editorMark,.ideMark,.statusGlyph{stroke-linecap:round;stroke-linejoin:round}
  .editorMark{color:var(--vscode-button-background,#385996);stroke-width:1.12}
  .endpoint .ideMark{width:23px;height:23px;stroke-width:.8;color:var(--vscode-foreground)}
  .facet{fill:currentColor;fill-opacity:0;stroke-opacity:.94}
  .centerFace{fill:currentColor;stroke:currentColor;stroke-width:.55}
  .disconnected{color:#e03239}
  .statusGlyph{width:14px;height:14px;margin-right:4px;vertical-align:-2px;stroke-width:1.8}
  @keyframes orbit{0%,32%,100%{fill-opacity:0}9%{fill-opacity:1}19%{fill-opacity:.46}}
  @media(prefers-reduced-motion:no-preference) and (forced-colors:none){
    body:not(.vscode-reduce-motion) [data-syncing=true] .facet{fill:#fff;animation:orbit 1.96s linear var(--delay,0ms) infinite}
    body.vscode-light [data-syncing=true] .facet,body.vscode-high-contrast-light [data-syncing=true] .facet{fill:currentColor}
    ${facets.map((_,i)=>'.facet:nth-child('+(i+1)+'){--delay:'+i*280+'ms}').join('')}
  }
  @media(max-width:250px){.endpoint{gap:3px;font-size:.86em}.channel{gap:5px}.endpoint svg{width:14px;height:14px}}
  .light{box-sizing:border-box;width:5px;height:5px;border:1px solid currentColor;border-radius:50%;position:relative}
  .local{color:var(--vscode-textLink-foreground,#61b6ff)}
  .lit{background:currentColor}
  .lit::before{content:"";position:absolute;inset:-1px;background:currentColor;filter:blur(2px);opacity:.42;border-radius:50%}
  .track{flex:1;min-width:18px}
  .wire{flex:1;position:relative;overflow:hidden;height:6px}
  .wire::before{content:"";position:absolute;inset:50% 0 auto;border-top:1px solid currentColor;opacity:.58}
  .offline .wire::before{border-top-style:dashed}
  .signal{position:absolute;inset:2px 0 1px;opacity:0;background:linear-gradient(90deg,transparent,currentColor 45%,transparent)}
  @media(forced-colors:active){.lit{background:CanvasText}.lit::before,.signal{display:none}}
  @media(max-width:195px){.channel{gap:3px}.endpoint{font-size:.79em}.endpoint svg{width:12px;height:12px}}
  .status,.hint{text-align:center;font-size:.86em;line-height:1.45}
  .status .statusGlyph{height:12px;width:12px}
  .progress button svg{width:14px;height:14px}
  .status{min-height:21px;align-content:center}
  .hint{margin:2px 0;color:var(--vscode-foreground)}
  .standby{color:var(--vscode-descriptionForeground)}
  .emerald{color:var(--vscode-testing-iconPassed,#4bb787)}
  .cyan{color:var(--vscode-terminal-ansiCyan,var(--vscode-charts-blue,#3bbdd1))}
  .amber{color:var(--vscode-editorWarning-foreground)}
  .orange{color:var(--vscode-charts-orange,#df920c)}
  .rose{color:var(--vscode-errorForeground,#ff8088)}
  body.vscode-dark main .rose{color:#ff8088}
  body.vscode-light main .rose{color:#b42332}
  @media(max-width:240px){body{padding:3px 8px}}
  @media(min-width:360px){body{padding-inline:18px}}
  ${snap.sidebar?.css||''}
  </style></head><body><main>${body}</main>${snap.sidebar?'<nav data-share="'+esc(snap.sidebar.share)+'" data-session="'+esc(snap.sidebar.session)+'">'+snap.sidebar.html+'</nav>':''}
  <script nonce="${snap.nonce}">
  const api=acquireVsCodeApi();
  let pop;
  function closeChoices(restore=false) {
    if(!pop) return;
    const {list,trigger}=pop;
    pop=undefined;
    list.hidden=true;
    trigger.setAttribute('aria-expanded','false');
    if(restore) trigger.focus();
  }
  function openChoices(trigger) {
    const list=document.getElementById(trigger.getAttribute('aria-controls'));
    closeChoices();
    list.hidden=false;
    trigger.setAttribute('aria-expanded','true');
    const rect=trigger.parentElement.getBoundingClientRect();
    const x=Math.max(6,Math.min(innerWidth-list.offsetWidth-6,rect.right-list.offsetWidth));
    list.style.left=x+'px';
    list.style.top=Math.max(6,rect.bottom+list.offsetHeight+10<=innerHeight?rect.bottom+4:rect.top-list.offsetHeight-4)+'px';
    const items=Array.from(list.querySelectorAll('button:enabled'));
    pop={list,trigger,items};
    items[0]?.focus({preventScroll:true});
  }
  const main=document.querySelector('main');
  function bindMenus(){
    for(const arrow of main.querySelectorAll('button[aria-haspopup="menu"]')) {
      arrow.onclick=()=>pop?.trigger===arrow?closeChoices(true):openChoices(arrow);
      arrow.onkeydown=e=>{if(e.key==='ArrowDown'){e.preventDefault();openChoices(arrow)}};
    }
  }
  bindMenus();
  document.addEventListener('pointerdown',e=>{
    if(pop && !pop.trigger.contains(e.target) && !pop.list.contains(e.target)) closeChoices();
  });
  document.addEventListener('keydown',e=>{
    if(!pop) return;
    if(e.key==='Tab'){closeChoices(true);return}
    if(e.key==='Escape'){e.preventDefault();closeChoices(true);return}
    const {items}=pop;
    const i=items.indexOf(document.activeElement);
    const next={ArrowUp:i-1,ArrowDown:i+1,Home:0,End:items.length-1}[e.key];
    if(typeof next==='number'){e.preventDefault();items[(next+items.length)%items.length]?.focus()}
  });
  window.addEventListener('resize',()=>closeChoices());
  window.addEventListener('blur',()=>closeChoices());
  document.querySelector('main').addEventListener('scroll',()=>closeChoices());
  document.addEventListener('click',e=>{
    const b=e.target.closest('button[data-command]');
    if(!b || b.disabled) return;
    closeChoices(true);
    api.postMessage({command:b.dataset.command,arg:b.dataset.arg||undefined});
  });
  let clockTimer;
  function bindClock(){
    clearInterval(clockTimer);
    const clock=main.querySelector('time[data-start]');
    if(!clock) return;
    const update=()=>{clock.textContent=Math.max(0,Math.floor((Date.now()-Number(clock.dataset.start))/1000))+' s'};
    update();clockTimer=setInterval(update,1000);
  }
  bindClock();
  let lastMain;
  window.addEventListener('message',({data})=>{
    if(data?.command!=='telemetry' || typeof data.main!=='string' || data.main===lastMain)return;
    lastMain=data.main;
    const focus=document.activeElement;
    const key=main.contains(focus) && focus.dataset.command;
    const scroll=main.scrollTop;
    closeChoices();
    main.innerHTML=data.main;
    bindMenus();bindClock();
    main.scrollTop=scroll;
    if(key)Array.from(main.querySelectorAll('button[data-command]:enabled'))
      .find(b=>b.dataset.command===key && b.getClientRects().length)?.focus({preventScroll:true});
  });
  // Sample fresh heartbeats without stacking animations or changing Bridge polling.
  let nextPulseAt=0;
  window.addEventListener('message',({data})=>{
    const signal=main.querySelector('.signal');
    if(!signal)return;
    if(data?.command!=='heartbeat' || document.hidden || document.body.classList.contains('vscode-reduce-motion') ||
       !matchMedia('(prefers-reduced-motion:no-preference)').matches) return;
    const now=performance.now();
    if(now<nextPulseAt) return;
    nextPulseAt=now+4600;
    signal.animate([{transform:'translateX(80%)',opacity:0},{opacity:1,offset:.3},
      {opacity:.85,offset:.68},{transform:'translateX(-80%)',opacity:0}],{duration:3850,easing:'ease-in-out'});
    for(const lamp of document.querySelectorAll('.track .lit')){
      lamp.animate([{boxShadow:'0 0 0 transparent'},{boxShadow:'0 0 5px currentColor'},{boxShadow:'0 0 0 transparent'}],
        {duration:3200,delay:lamp.previousElementSibling?0:900,easing:'ease-in-out'});
    }
  });
  ${snap.sidebar?.script||''}
  api.postMessage({command:'telemetryReady',arg:document.currentScript.nonce});
  </script></body></html>`;
}
