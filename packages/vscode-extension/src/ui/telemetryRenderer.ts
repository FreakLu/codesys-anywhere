import path from 'node:path';
import {
  AgentHeartbeat,
  EngineRuntimeState,
  WorkspaceConfig,
} from '@codesys-anywhere/core';

export interface TelemetryViewSnapshot {
  nonce: string;
  cspSource?: string;
  hasWorkspace?: boolean;
  isConfigured: boolean;
  config: WorkspaceConfig;
  state: EngineRuntimeState;
  heartbeat: AgentHeartbeat | null;
  objectCount: number;
}

function esc(value: string | number | undefined | null): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderTelemetryHtml(snap: TelemetryViewSnapshot): string {
  const {
    nonce,
    cspSource = "'self'",
    hasWorkspace = true,
    isConfigured,
    config,
    state,
    heartbeat,
    objectCount,
  } = snap;
  const conflicts = Object.values(state.conflicts || {});
  const queuedCount = (state.queuedRelPaths || []).length;

  let ledClass = 'led-standby';
  let statusBadge = 'STANDBY';

  if (!hasWorkspace) {
    ledClass = 'led-standby';
    statusBadge = 'NO WORKSPACE';
  } else if (!isConfigured) {
    ledClass = 'led-standby';
    statusBadge = 'UNINITIALIZED';
  } else if (state.syncState === 'syncing') {
    ledClass = 'led-cyan';
    statusBadge = 'SYNCING';
  } else if (conflicts.length > 0 || state.syncState === 'conflict') {
    ledClass = 'led-rose';
    statusBadge = `CONFLICT · ${conflicts.length}`;
  } else if (heartbeat?.plcOnline || state.syncState === 'queued_plc_online') {
    ledClass = 'led-amber';
    statusBadge = 'PLC-ONLINE · LOCKED';
  } else if (!heartbeat || state.syncState === 'queued_offline') {
    ledClass = queuedCount > 0 ? 'led-amber' : 'led-standby';
    statusBadge = queuedCount > 0 ? `OFFLINE · ${queuedCount} QUEUED` : 'DAEMON STANDBY';
  } else if (state.syncState === 'error') {
    ledClass = 'led-rose';
    statusBadge = 'FAULT';
  } else {
    ledClass = 'led-emerald';
    statusBadge = 'SYNCED';
  }

  const rawTarget =
    heartbeat?.openProjectPath || state.activeProjectPath || config.projectFile || '';
  const targetBase = rawTarget
    ? path.win32.basename(rawTarget) || path.posix.basename(rawTarget)
    : 'NO TARGET';
  const targetKind = rawTarget.toLowerCase().endsWith('.library')
    ? 'LIBRARY'
    : rawTarget.toLowerCase().endsWith('.project')
      ? 'PROJECT'
      : 'IDLE';

  const shortSha = state.baseCommitSha
    ? `base@${state.baseCommitSha.slice(0, 7)}`
    : 'base@none';

  const daemonTag = heartbeat
    ? `ONLINE · ${heartbeat.xmlFormat === 'sp15_lines' ? 'SP15' : 'SP16+'}`
    : 'OFFLINE';

  const saveTag =
    state.projectSaveState === 'saved'
      ? 'SAVED'
      : state.projectSaveState === 'unsaved_in_memory'
        ? 'MEM-DIRTY'
        : '—';

  const compilerTag =
    state.buildState === 'never_built'
      ? 'NOT BUILT'
      : `${state.buildErrors}E · ${state.buildWarnings}W${state.buildState === 'stale' ? ' *' : ''}`;

  const compilerClass =
    state.buildErrors > 0 ? 'val-rose' : state.buildState === 'passed' ? 'val-emerald' : '';

  const noWorkspaceBody = `
    <div class="zero-card">
      <div class="zero-title">NO WORKSPACE MOUNTED</div>
      <div class="zero-sub">Open a PLC workspace folder (e.g. <code>codesys-anywhere-demo</code>) to activate 3-way Git synchronization &amp; live telemetry.</div>
      <button class="btn btn-primary" data-vscode-cmd="vscode.openFolder">OPEN WORKSPACE FOLDER</button>
      <button class="btn" data-cmd="copyMcpConfig">⚡ COPY AI AGENT MCP JSON</button>
    </div>
  `;

  const uninitializedBody = `
    <div class="zero-card">
      <div class="zero-title">CODESYS ANYWHERE // V0.1</div>
      <div class="zero-sub">Git-isolated 3-way ST synchronization &amp; AI Agent MCP bridge. Zero legacy IDE friction.</div>
      <button class="btn btn-primary" data-cmd="initWorkspace">INITIALIZE &amp; DEPLOY AGENT</button>
      <button class="btn" data-cmd="copyMcpConfig">⚡ COPY AI AGENT MCP JSON</button>
    </div>
  `;

  const conflictSection =
    conflicts.length > 0
      ? `
    <div class="conflict-panel">
      <div class="section-head">CONFLICT ISOLATION [${conflicts.length}]</div>
      ${conflicts
        .map(
          (c) => `
        <div class="conflict-row">
          <div class="conflict-path" title="${esc(c.relPath)}">${esc(c.name)} <span class="muted">(${esc(c.reason)})</span></div>
          <div class="conflict-actions">
            <button class="chip" data-cmd="openConflictDiff" data-arg="${esc(c.relPath)}">DIFF</button>
            <button class="chip chip-cyan" data-cmd="acceptLocal" data-arg="${esc(c.relPath)}">LOCAL</button>
            <button class="chip" data-cmd="acceptRemote" data-arg="${esc(c.relPath)}">REMOTE</button>
          </div>
        </div>
      `
        )
        .join('')}
    </div>
  `
      : '';

  const errorBanner = state.lastError
    ? `<div class="err-strip">${esc(state.lastError)}</div>`
    : '';

  const launchDaemonStrip =
    !heartbeat
      ? `
    <div style="margin-bottom:6px;">
      <button class="btn btn-primary" style="width:100%;" data-cmd="launchDaemon">▸ LAUNCH WINDOWS CODESYS DAEMON</button>
    </div>
  `
      : '';

  const configuredBody = `
    <div class="bento-grid">
      <div class="cell cell-wide">
        <span class="k">TARGET [${esc(targetKind)}]</span>
        <span class="v" title="${esc(rawTarget)}">${esc(targetBase)}</span>
      </div>
      <div class="cell">
        <span class="k">DAEMON</span>
        <span class="v">${esc(daemonTag)}</span>
      </div>
      <div class="cell">
        <span class="k">BASELINE</span>
        <span class="v val-cyan">${esc(shortSha)}</span>
      </div>
      <div class="cell">
        <span class="k">COMPILER</span>
        <span class="v ${compilerClass}">${esc(compilerTag)}</span>
      </div>
      <div class="cell">
        <span class="k">OBJECTS / DISK</span>
        <span class="v">${objectCount} · ${esc(saveTag)}</span>
      </div>
    </div>

    ${errorBanner}
    ${conflictSection}
    ${launchDaemonStrip}

    <div class="action-grid">
      <button class="btn btn-primary" data-cmd="syncNow">⇄ SYNC</button>
      <button class="btn" data-cmd="build">⌘ BUILD</button>
      <button class="btn" data-cmd="openProject">◈ TARGET</button>
      <button class="btn" data-cmd="saveProject">⛁ SAVE</button>
      <button class="btn" data-cmd="createObject">+ OBJECT</button>
      <button class="btn" data-cmd="copyMcpConfig">⚡ MCP</button>
    </div>

    <div class="safety-foot">
      <span class="shield-dot"></span> FIREWALL: OFFLINE-ONLY · PLC ACTUATION DISABLED
    </div>
  `;

  const mainBody = !hasWorkspace
    ? noWorkspaceBody
    : isConfigured
      ? configuredBody
      : uninitializedBody;

  // Note: style-src MUST allow 'unsafe-inline' (without a style nonce) so VS Code's own
  // <html style="--vscode-*: ..."> theme variable attributes are not blocked by Chromium CSP!
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${esc(cspSource)} 'unsafe-inline'; script-src 'nonce-${esc(nonce)}';" />
<style>
  :root {
    --mono: var(--vscode-editor-font-family, 'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace);
    --sans: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
    --bg: var(--vscode-sideBar-background, #18181b);
    --fg: var(--vscode-foreground, #e2e8f0);
    --muted: var(--vscode-descriptionForeground, #94a3b8);
    --line: rgba(148, 163, 184, 0.22);
    --surface: rgba(148, 163, 184, 0.06);
    --cyan: #38bdf8;
    --emerald: #34d399;
    --amber: #fbbf24;
    --rose: #fb7185;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 10px;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--sans);
    font-size: 11.5px;
    user-select: none;
  }
  code {
    font-family: var(--mono);
    font-size: 10.5px;
    color: var(--cyan);
  }
  .top-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-bottom: 8px;
    margin-bottom: 8px;
    border-bottom: 1px solid var(--line);
  }
  .brand {
    font-family: var(--mono);
    font-size: 10px;
    letter-spacing: 0.12em;
    color: var(--muted);
    font-weight: 600;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 7px;
    border: 1px solid var(--line);
    border-radius: 3px;
    font-family: var(--mono);
    font-size: 10px;
    letter-spacing: 0.06em;
    background: var(--surface);
  }
  .led {
    width: 6px;
    height: 6px;
    border-radius: 50%;
  }
  .led-emerald { background: var(--emerald); box-shadow: 0 0 6px var(--emerald); }
  .led-cyan { background: var(--cyan); box-shadow: 0 0 6px var(--cyan); }
  .led-amber { background: var(--amber); box-shadow: 0 0 6px var(--amber); }
  .led-rose { background: var(--rose); box-shadow: 0 0 6px var(--rose); }
  .led-standby { background: var(--muted); opacity: 0.6; }

  .bento-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 5px;
    margin-bottom: 8px;
  }
  .cell {
    padding: 6px 7px;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: var(--surface);
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .cell-wide {
    grid-column: span 2;
  }
  .k {
    font-family: var(--mono);
    font-size: 9px;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .v {
    font-family: var(--mono);
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .val-cyan { color: var(--cyan); }
  .val-emerald { color: var(--emerald); }
  .val-rose { color: var(--rose); }

  .action-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 5px;
  }
  .btn {
    appearance: none;
    background: var(--surface);
    color: var(--fg);
    border: 1px solid var(--line);
    border-radius: 4px;
    padding: 6px 8px;
    font-family: var(--mono);
    font-size: 10px;
    letter-spacing: 0.06em;
    cursor: pointer;
    transition: border-color 120ms ease, background 120ms ease;
    text-align: center;
  }
  .btn:hover {
    border-color: var(--cyan);
    background: rgba(56, 189, 248, 0.14);
  }
  .btn-primary {
    border-color: rgba(56, 189, 248, 0.55);
    background: rgba(56, 189, 248, 0.14);
    color: var(--fg);
  }
  .zero-card {
    border: 1px solid var(--line);
    border-radius: 4px;
    padding: 10px;
    background: var(--surface);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .zero-title {
    font-family: var(--mono);
    font-size: 10.5px;
    letter-spacing: 0.08em;
    color: var(--cyan);
    font-weight: 600;
  }
  .zero-sub {
    color: var(--muted);
    line-height: 1.45;
  }
  .conflict-panel {
    border: 1px solid rgba(251, 113, 133, 0.5);
    border-radius: 4px;
    padding: 6px;
    margin-bottom: 8px;
    background: rgba(251, 113, 133, 0.08);
  }
  .section-head {
    font-family: var(--mono);
    font-size: 9.5px;
    letter-spacing: 0.08em;
    color: var(--rose);
    margin-bottom: 5px;
    font-weight: 600;
  }
  .conflict-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding-top: 4px;
    border-top: 1px dashed var(--line);
  }
  .conflict-path {
    font-family: var(--mono);
    font-size: 10.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .muted { color: var(--muted); font-size: 9.5px; }
  .conflict-actions {
    display: flex;
    gap: 4px;
  }
  .chip {
    flex: 1;
    background: transparent;
    color: var(--fg);
    border: 1px solid var(--line);
    border-radius: 3px;
    padding: 2px 4px;
    font-family: var(--mono);
    font-size: 9.5px;
    cursor: pointer;
  }
  .chip:hover, .chip-cyan {
    border-color: var(--cyan);
  }
  .err-strip {
    border: 1px solid rgba(251, 113, 133, 0.55);
    background: rgba(251, 113, 133, 0.12);
    color: var(--rose);
    font-family: var(--mono);
    font-size: 10px;
    padding: 5px 6px;
    border-radius: 4px;
    margin-bottom: 8px;
    word-break: break-word;
  }
  .safety-foot {
    margin-top: 8px;
    padding-top: 6px;
    border-top: 1px solid var(--line);
    font-family: var(--mono);
    font-size: 8.8px;
    letter-spacing: 0.05em;
    color: var(--muted);
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .shield-dot {
    width: 5px;
    height: 5px;
    border-radius: 1px;
    background: var(--emerald);
    display: inline-block;
  }
</style>
</head>
<body>
  <div class="top-bar">
    <span class="brand">CDS // TELEMETRY</span>
    <span class="pill"><span class="led ${ledClass}"></span>${esc(statusBadge)}</span>
  </div>
  ${mainBody}
  <script nonce="${esc(nonce)}">
    const vscode = acquireVsCodeApi();
    document.addEventListener('click', (ev) => {
      const target = ev.target && ev.target.closest ? ev.target.closest('[data-cmd], [data-vscode-cmd]') : null;
      if (!target) return;
      const rawVsCmd = target.getAttribute('data-vscode-cmd');
      if (rawVsCmd) {
        vscode.postMessage({ vscodeCommand: rawVsCmd });
        return;
      }
      vscode.postMessage({
        command: target.getAttribute('data-cmd'),
        arg: target.getAttribute('data-arg') || undefined,
      });
    });
  </script>
</body>
</html>`;
}
