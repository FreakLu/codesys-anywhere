import {tr, translateStatus} from './language';
import { indicators } from './statusFormatter';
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
  building?: boolean;
  invalid?: boolean;
  busy?: boolean;
  dirty?: number;
  mismatch?: boolean;
  draftHint?: string;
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
  if (snap.connecting) return ['','Connecting…'];
  if (snap.building) return ['','Building…'];
  if (snap.busy || (h && s.syncState==='syncing')) return ['','Syncing…'];
  if (Object.keys(s.conflicts).length) return ['review','Review conflicts'];
  if (!snap.config.projectFile) return ['openProject','Choose working copy'];
  if (!h) return ['connect','Open CODESYS project'];
  if (h.projectOpen && h.plcOnline===true) return ['','Writes paused · edit offline'];
  if (h.projectOpen && (h.plcOnline!==false || h.writeCompatible!==true)) return ['capabilities','Check environment'];
  if (!h.projectOpen || !s.baseCommitSha || snap.mismatch) return ['connect','Open CODESYS project'];
  if (snap.dirty) return ['','Save ST to continue'];
  if (s.syncState==='error') return ['diagnose','Diagnose project'];
  if (indicators(s,h,false,false,snap.mismatch).build.tone==='rose') return ['problems','View build problems'];
  return ['verifyAndSave','Build and save'];
}

function project(snap:TelemetryViewSnapshot) {
  const {state:s,heartbeat:h,config} = snap;
  const {bridge,sync,build} = indicators(s,h,snap.building,snap.connecting,snap.mismatch);
  const target = config.projectFile || h?.openProjectPath || s.activeProjectPath || tr('No working copy');
  const [cmd,label] = primaryAction(snap);
  const conflicts = Object.values(s.conflicts);
  const saved = !config.projectFile || !h?.projectOpen || snap.mismatch || typeof h.projectDirty!=='boolean'
    ? 'Save unknown' : h.projectDirty ? 'Project unsaved' : 'Project saved';
  const syncText = snap.dirty && !conflicts.length && sync.tone!=='orange' && sync.tone!=='rose' ? tr('Unsaved ST')+' · '+snap.dirty : translateStatus(sync.label);
  const glyph = sync.tone==='emerald' ? 'M3 8l3 3 7-7' : sync.tone==='rose' || sync.tone==='orange'
    ? 'M8 2v7M8 12v2' : 'M2 6h12l-3-3m3 7H2l3 3';
  const hint = conflicts.length ? snap.draftHint || tr('Choose an object to review.')
    : snap.mismatch ? tr('Check the open project in Windows.') :
      s.syncState==='error' ? tr('Sync stopped. Check the log before retrying.') :
      h?.projectOpen && h.plcOnline!==false ? tr('Writes paused. Check PLC status in CODESYS.') : '';
  return `<div class="target">${button('openProject',path.win32.basename(target),false,'',target+' · '+tr('Switch project'))}
    <svg viewBox="0 0 16 16"><path d="M4 6l4 4 4-4"/></svg></div>
  <div class="ends"><span>VS Code</span><span class="${bridge.tone}">${translateStatus(bridge.label)}</span><span>CODESYS</span></div>
  <div aria-hidden="true" class="track ${sync.tone} ${h?'':'offline'}"><i></i><b></b>
    <svg viewBox="0 0 16 16"><path d="${glyph}"/></svg><b></b><i class="${bridge.tone}"></i></div>
  <div class="status" role="status"><span class="${sync.tone}">${esc(syncText)}</span> · ${tr(saved)}</div>
  ${hint?`<div class="hint">${esc(hint)}</div>`:''}
  ${button(cmd,label,true)}
  <div class="build ${build.tone}" title="${esc([s.lastBuildAt,s.baseCommitSha].filter(Boolean).join(' · '))}">
    ${button('problems',tr('Last build')+' · '+translateStatus(build.label))}</div>`;
}

export function renderTelemetryHtml(snap:TelemetryViewSnapshot):string {
  const body = snap.invalid ? esc(snap.state.lastError) : snap.isConfigured ? project(snap) : `<div class="welcome">
    <p>${tr('Import a saved project or library. The original stays unchanged.')}</p>
    ${button('getStarted','Import CODESYS project',true,'copy')}
    ${snap.hasWorkspace?button('getStarted','Create a separate workspace',false,'separate'):''}
    ${button('getStarted','Open existing workspace',false,'resume')}
    ${button('getStarted','Start from a template',false,'template')}
    ${button('getStarted','No project yet?',false,'new')}</div>`;
  return `<!DOCTYPE html><html><head><meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${snap.nonce}'; script-src 'nonce-${snap.nonce}'">
  <style nonce="${snap.nonce}">
  body{margin:0;padding:4px 12px;color:var(--vscode-foreground);font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);line-height:1.45;overflow-wrap:anywhere}
  button{background:none;color:inherit;font:inherit;cursor:pointer;border:1px solid transparent;border-radius:3px;padding:2px 0;max-width:100%;overflow-wrap:anywhere}
  button:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:1px}
  .primary{width:100%;background:var(--vscode-button-background);color:var(--vscode-button-foreground);border-color:var(--vscode-button-border,transparent);padding:3px 5px;margin:5px 0 2px}
  .primary:hover:enabled{background:var(--vscode-button-hoverBackground)}
  button:disabled{cursor:default;color:var(--vscode-foreground);background:var(--vscode-button-secondaryBackground)}
  .link:hover{text-decoration:underline}
  .welcome .link{display:block;color:var(--vscode-textLink-foreground);text-align:left;margin:4px 0}
  .target,.ends,.track{display:flex;align-items:center;justify-content:space-between}
  .target button{flex:1;min-width:0;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;text-align:left;font-weight:600;padding-right:16px}
  svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.65;flex:none}
  .target svg{pointer-events:none;margin-left:-16px}
  .ends{gap:4px;margin-top:4px;font-size:.94em}
  .ends span:nth-child(2){font-size:.92em;text-align:center}
  .track{margin:0 1.65em;gap:4px}
  i{width:6px;height:6px;background:currentColor;border:1px solid currentColor;border-radius:50%}
  i:first-child{color:var(--vscode-foreground)}
  b{flex:1;border-top:1px solid currentColor}
  .offline b{border-top-style:dashed}
  .offline i:last-child{background:none}
  .status,.hint,.build{text-align:center;font-size:.95em}
  .hint{margin:2px 0;color:var(--vscode-foreground)}
  .standby{color:var(--vscode-descriptionForeground)}
  .emerald{color:var(--vscode-testing-iconPassed)}
  .cyan{color:var(--vscode-terminal-ansiCyan,var(--vscode-charts-blue))}
  .amber{color:var(--vscode-editorWarning-foreground)}
  .orange{color:var(--vscode-charts-orange)}
  .rose{color:var(--vscode-errorForeground)}
  @media(max-width:240px){body{padding:3px 8px}.ends{font-size:.9em}}
  @media(min-width:360px){body{padding-inline:18px}.track{margin-inline:2em}}
  </style></head><body>${body}
  <script nonce="${snap.nonce}">
  const api=acquireVsCodeApi();
  document.querySelectorAll('button').forEach(b=>b.onclick=()=>api.postMessage({command:b.dataset.command,arg:b.dataset.arg||undefined}));
  </script></body></html>`;
}
