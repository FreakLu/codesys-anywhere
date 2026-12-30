import {tr,translateStatus} from './language';
import { AgentHeartbeat, EngineRuntimeState, evaluateHeartbeatProtocol } from '@codesys-anywhere/core';

export interface StatusBarPresentation {
  syncText: string;
  syncTooltip: string;
  syncSeverity: 'normal' | 'warning' | 'error';
  buildText: string;
  buildTooltip: string;
  buildSeverity: 'normal' | 'warning' | 'error';
}

type Tone = 'standby' | 'cyan' | 'emerald' | 'amber' | 'orange' | 'rose';
function lamp(label: string, tone: Tone) { return {label, tone}; }

export function indicators(s: EngineRuntimeState, hb: AgentHeartbeat | null, building = false, connecting = false, wrongProject?:boolean) {
  const bridge = hb ? lamp(/mock/i.test(hb.codesysVersion) ? 'MOCK' : 'ONLINE', 'emerald')
    : connecting ? lamp('CONNECTING', 'cyan') : lamp('OFFLINE', 'standby');
  const count = Object.keys(s.conflicts).length;
  const pending = s.queuedRelPaths.length;
  const suffix = pending ? ' [' + pending + ']' : '';
  const mismatch = wrongProject ?? (hb?.projectOpen && s.activeProjectPath && hb.openProjectPath !== s.activeProjectPath);
  const changed = hb?.projectSaveStamp && s.projectSaveStamp && hb.projectSaveStamp !== s.projectSaveStamp;
  const pause=s.syncState==='git_paused' ? s.gitPause?.reason : undefined;
  const sync = pause ? lamp(pause==='review'?'REVIEW CHANGES':pause==='busy'||pause==='changed'?'WAITING FOR GIT':'SYNC PAUSED',
      pause==='baseline'||pause==='interrupted'||pause==='markers'||pause==='conflict'?'rose':'amber')
    : count || s.syncState === 'conflict' ? lamp('CONFLICT [' + count + ']', 'rose')
    : hb?.projectOpen && hb.plcOnline !== false ? lamp((hb.plcOnline ? 'PLC-LOCKED' : 'PLC UNKNOWN') + suffix, 'orange')
    : hb?.projectOpen && (hb.writeCompatible !== true || !evaluateHeartbeatProtocol(hb).protocolCompatible) ? lamp('READ ONLY', 'orange')
    : mismatch ? lamp('WRONG TARGET', 'rose')
    : s.syncState === 'error' ? lamp('ERROR', 'rose')
    : hb && s.syncState === 'syncing' ? lamp('SYNCING', 'cyan')
    : pending ? lamp('PENDING' + suffix, 'amber')
    : !hb ? lamp('OFFLINE', 'standby')
    : !hb.projectOpen || !s.baseCommitSha ? lamp('CONNECT', 'standby')
    : changed ? lamp('CHECK SYNC','amber')
    : s.syncState === 'synced' ? lamp('SYNCED', 'emerald') : lamp('CHECK SYNC', 'amber');
  const totals = s.buildErrors + 'E · ' + s.buildWarnings + 'W';
  const build = building ? lamp('BUILDING', 'cyan')
    : s.buildState === 'never_built' ? lamp('BUILD', 'standby')
    : s.buildState === 'stale' || pending || count || mismatch || changed || s.syncState !== 'synced' ? lamp(s.buildErrors || s.buildWarnings ? 'STALE · ' + totals : 'STALE', 'amber')
    : s.buildState === 'failed' || s.buildErrors ? lamp('FAILED · ' + totals, 'rose')
    : s.buildWarnings ? lamp(totals, 'amber') : lamp('PASSED', 'emerald');
  return {bridge, sync, build};
}

export function formatStatusBarPills(configured: boolean, state: EngineRuntimeState,
  heartbeat: AgentHeartbeat | null, building = false, connecting = false, mismatch?:boolean): StatusBarPresentation {
  const {bridge, sync, build} = indicators(state, heartbeat, building, connecting, mismatch);
  const severity = (tone: Tone) => tone === 'rose' ? 'error' : tone === 'amber' || tone === 'orange' ? 'warning' : 'normal';
  const icon = (tone: Tone) => ({emerald:'pulse', standby:'circle-outline', cyan:'sync~spin',
    amber:'warning', orange:'shield', rose:'error'})[tone];
  const prefix = bridge.label === 'ONLINE' || bridge.label === sync.label ? '' : translateStatus(bridge.label) + ' · ';
  return {
    syncText: configured ? '$(' + icon(sync.tone) + ') CDS · ' + prefix + translateStatus(sync.label) : '$(terminal) CDS · INIT',
    syncTooltip: configured ? 'Bridge ' + translateStatus(bridge.label) + ' / ' + translateStatus(sync.label) + (state.lastError ? '\n' + state.lastError : '') : 'Get Started',
    syncSeverity: severity(sync.tone),
    buildText: '$(' + icon(build.tone) + ') ' + translateStatus(build.label),
    buildTooltip: tr('Last build')+' · '+translateStatus(build.label),
    buildSeverity: severity(build.tone),
  };
}
