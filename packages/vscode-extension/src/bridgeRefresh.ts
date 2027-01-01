import fs from 'node:fs';
import path from 'node:path';
import { AgentHeartbeat, BridgeStatusReport, evaluateHeartbeatProtocol, inspectBridgeStatus } from '@codesys-anywhere/core';

export const BRIDGE_DISK_STAT_INTERVAL_MS = 10_000;

export interface ProjectWait {
  since:number;
  candidate?: {pid:number; timestamp:number; path:string};
}

// Presentation only. Opening a project can block the IDE's heartbeat timer.
// A second, newer sample distinguishes a settled project from an early pulse.
export function nextProjectWait(wait:ProjectWait|undefined, hb:AgentHeartbeat|null, now:number):ProjectWait|undefined {
  if(!wait && !hb?.projectActivity) return undefined;
  const since=wait?.since ?? now;
  if(now-since>=180000) return undefined;
  if(!hb?.projectOpen || hb.projectActivity) return {since};
  const prev=wait?.candidate;
  if(prev && prev.pid===hb.pid && prev.path===hb.openProjectPath && hb.timestamp>prev.timestamp) return undefined;
  return {since,candidate:{pid:hb.pid,timestamp:hb.timestamp,path:hb.openProjectPath}};
}

/** A confirmed read-only attachment never implies a sync or a successful PLC login. */
export function confirmsReadOnlyProject(before:AgentHeartbeat|null, current:AgentHeartbeat|undefined,
  matches:(file:string)=>boolean) {
  return !!before && !!current && before.projectOpen && current.projectOpen &&
    Number.isSafeInteger(before.pid) && before.pid===current.pid &&
    before.openProjectPath===current.openProjectPath && matches(current.openProjectPath) &&
    evaluateHeartbeatProtocol(before).protocolCompatible && evaluateHeartbeatProtocol(current).protocolCompatible &&
    (current.plcOnline===true || current.writeCompatible===false);
}

export function confirmsSession(before:AgentHeartbeat, hb:AgentHeartbeat|null, logout:boolean):boolean {
  return !!hb && hb.pid===before.pid && hb.timestamp>before.timestamp && hb.projectOpen &&
    hb.openProjectPath===before.openProjectPath && hb.projectSaveStamp===before.projectSaveStamp &&
    (logout ? hb.plcOnline===false && hb.simulationState==='ready' : hb.plcOnline===true && hb.simulationState==='run');
}

export interface BridgeRefreshTrackerState {
  lastHbSig: string;
  lastDiskStamp: string;
  lastDiskStatAt: number;
  lastProbeSig: string;
  lastNoticeKey: string;
}

export function createBridgeRefreshTrackerState(): BridgeRefreshTrackerState {
  return {
    lastHbSig: '',
    lastDiskStamp: '',
    lastDiskStatAt: 0,
    lastProbeSig: '',
    lastNoticeKey: '',
  };
}

export interface BridgeRefreshCheckOptions {
  workspaceRoot: string;
  heartbeat: AgentHeartbeat | null;
  clientVersion: string;
  explicitBridgeSourceDir?: string;
  now?: number;
  diskStatIntervalMs?: number;
  statFile?: (filePath: string) => { mtimeMs: number; size: number };
  inspect?: typeof inspectBridgeStatus;
}

export interface BridgeRefreshDecision {
  inspected: boolean;
  shouldNotify: boolean;
  status?: BridgeStatusReport;
  transientError?: string;
}

// Single-file stat on `.codesys-anywhere/bridge/codesys_anywhere_bridge/__init__.py` detects external
// CLI/MCP Bridge disk upgrades without walking the shared folder on every poll tick.
export function evaluateBridgeRefresh(
  tracker: BridgeRefreshTrackerState,
  options: BridgeRefreshCheckOptions
): BridgeRefreshDecision {
  const hb = options.heartbeat;
  if (!hb) {
    return { inspected: false, shouldNotify: false };
  }

  const now = options.now ?? Date.now();
  const intervalMs = options.diskStatIntervalMs ?? BRIDGE_DISK_STAT_INTERVAL_MS;
  const hbSig = `${options.workspaceRoot}|${hb.pid}|${hb.agentVersion}|${hb.protocolVersion ?? ''}|${String(hb.writeCompatible)}|${Array.isArray(hb.capabilities) ? hb.capabilities.join(',') : ''}`;
  const hbChanged = hbSig !== tracker.lastHbSig;
  const statDue = hbChanged || tracker.lastDiskStatAt === 0 || now - tracker.lastDiskStatAt >= intervalMs;

  let diskStamp = tracker.lastDiskStamp;
  if (statDue) {
    const versionFile = path.join(
      options.workspaceRoot,
      '.codesys-anywhere',
      'bridge',
      'codesys_anywhere_bridge',
      '__init__.py'
    );
    const statFn = options.statFile ?? ((p: string) => fs.statSync(p));
    try {
      const st = statFn(versionFile);
      diskStamp = `${Math.trunc(st.mtimeMs)}:${st.size}`;
      tracker.lastDiskStamp = diskStamp;
      tracker.lastDiskStatAt = now;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        diskStamp = 'missing';
        tracker.lastDiskStamp = diskStamp;
        tracker.lastDiskStatAt = now;
      } else {
        // Transient shared-folder read error (e.g. EIO / ESTALE): do not poison cache or crash poll loop.
        return {
          inspected: false,
          shouldNotify: false,
          transientError: err instanceof Error ? err.message : String(err),
        };
      }
    }
  }

  const probeSig = `${hbSig}|${diskStamp}`;
  if (probeSig === tracker.lastProbeSig) {
    return { inspected: false, shouldNotify: false };
  }

  const inspectFn = options.inspect ?? inspectBridgeStatus;
  let status: BridgeStatusReport;
  try {
    status = inspectFn(options.workspaceRoot, {
      clientVersion: options.clientVersion,
      explicitBridgeSourceDir: options.explicitBridgeSourceDir,
      heartbeat: hb,
    });
  } catch (err) {
    return {
      inspected: false,
      shouldNotify: false,
      transientError: err instanceof Error ? err.message : String(err),
    };
  }

  tracker.lastHbSig = hbSig;
  tracker.lastProbeSig = probeSig;

  if (
    status.state !== 'incompatible' &&
    status.state !== 'restart_required' &&
    status.state !== 'update_available'
  ) {
    // Clear prior actionable notice key once Bridge settles (e.g. up_to_date) so future transitions notify again.
    tracker.lastNoticeKey = '';
    return { inspected: true, shouldNotify: false, status };
  }

  const noticeKey = `${options.workspaceRoot}|${status.state}|${status.deployedVersion || ''}|${status.runningVersion || ''}`;
  if (noticeKey === tracker.lastNoticeKey) {
    return { inspected: true, shouldNotify: false, status };
  }

  tracker.lastNoticeKey = noticeKey;
  return { inspected: true, shouldNotify: true, status };
}
