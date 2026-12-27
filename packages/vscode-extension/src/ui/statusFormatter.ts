import { AgentHeartbeat, EngineRuntimeState } from '@codesys-anywhere/core';

export interface StatusBarPresentation {
  syncText: string;
  syncTooltip: string;
  syncSeverity: 'normal' | 'warning' | 'error';
  buildText: string;
  buildTooltip: string;
  buildSeverity: 'normal' | 'warning' | 'error';
}

export function formatStatusBarPills(
  isConfigured: boolean,
  state: EngineRuntimeState,
  heartbeat: AgentHeartbeat | null
): StatusBarPresentation {
  if (!isConfigured) {
    return {
      syncText: '$(terminal) CDS · INIT',
      syncTooltip: 'Click to initialize CODESYS Anywhere workspace & deploy agent scripts',
      syncSeverity: 'normal',
      buildText: '$(dash) 0E · 0W',
      buildTooltip: 'Workspace not initialized yet',
      buildSeverity: 'normal',
    };
  }

  const conflictCount = Object.keys(state.conflicts || {}).length;
  const queuedCount = (state.queuedRelPaths || []).length;

  let syncText = '$(pulse) CDS · SYNCED';
  let syncTooltip = 'CODESYS Anywhere: Synchronized with CODESYS baseline';
  let syncSeverity: StatusBarPresentation['syncSeverity'] = 'normal';

  if (state.syncState === 'syncing') {
    syncText = '$(sync~spin) CDS · SYNCING';
    syncTooltip = 'Executing 3-way Git-backed sync...';
  } else if (conflictCount > 0 || state.syncState === 'conflict') {
    syncText = `$(warning) CDS · CONFLICT [${conflictCount}]`;
    syncTooltip = `${conflictCount} object(s) have overlapping edits. Click to resolve.`;
    syncSeverity = 'error';
  } else if (heartbeat?.plcOnline || state.syncState === 'queued_plc_online') {
    syncText = `$(shield) CDS · PLC-LOCKED${queuedCount ? ` [${queuedCount}]` : ''}`;
    syncTooltip = 'PLC is Online in CODESYS. Physical safety firewall active; local edits queued.';
    syncSeverity = 'warning';
  } else if (!heartbeat || state.syncState === 'queued_offline') {
    syncText = queuedCount > 0 ? `$(history) CDS · QUEUED [${queuedCount}]` : '$(circle-outline) CDS · STANDBY';
    syncTooltip =
      queuedCount > 0
        ? `CODESYS daemon offline; ${queuedCount} modified file(s) queued for auto-sync on reconnect.`
        : 'CODESYS daemon standby (start Windows daemon or edit offline).';
    syncSeverity = queuedCount > 0 ? 'warning' : 'normal';
  } else if (state.syncState === 'error') {
    syncText = '$(error) CDS · ERR';
    syncTooltip = state.lastError || 'Last sync encountered an error';
    syncSeverity = 'error';
  }

  const errs = state.buildErrors || 0;
  const warns = state.buildWarnings || 0;
  let buildText = `$(check) ${errs}E · ${warns}W`;
  let buildSeverity: StatusBarPresentation['buildSeverity'] = 'normal';
  let buildTooltip = 'Click to trigger CODESYS compiler check';

  if (state.buildState === 'never_built') {
    buildText = '$(play) BUILD';
  } else if (errs > 0 || state.buildState === 'failed') {
    buildText = `$(error) ${errs}E · ${warns}W`;
    buildSeverity = 'error';
    buildTooltip = `${errs} compiler error(s), ${warns} warning(s). Click to rebuild.`;
  } else if (state.buildState === 'stale') {
    buildText = `$(circle-filled) ${errs}E · ${warns}W`;
    buildTooltip = 'Code changed since last build. Click to rebuild.';
  } else if (warns > 0) {
    buildText = `$(warning) 0E · ${warns}W`;
  }

  return {
    syncText,
    syncTooltip,
    syncSeverity,
    buildText,
    buildTooltip,
    buildSeverity,
  };
}
