import crypto from 'node:crypto';
import { inspectionHtml } from './inspection';
import type {
  BridgeStatusReport,
  BridgeVersionState,
  GitEnvironmentReport,
  GitEnvironmentStatus,
  Inspection,
  diagnose,
} from '@codesys-anywhere/core';
import { tr } from './language';

function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fields(obj: Record<string, unknown>): string {
  return (
    '<dl>' +
    Object.entries(obj)
      .map(
        ([key, value]) =>
          '<dt>' +
          esc(tr(key)) +
          '</dt><dd>' +
          esc(
            typeof value === 'object' && value !== null
              ? JSON.stringify(value)
              : key === 'manual' || key === 'scope'
                ? tr(String(value))
                : value ?? '—'
          ) +
          '</dd>'
      )
      .join('') +
    '</dl>'
  );
}

const BRIDGE_STATE_LABELS: Record<BridgeVersionState, string> = {
  not_deployed: 'Bridge not deployed',
  deployed_offline: 'Bridge deployed (offline)',
  up_to_date: 'Bridge up to date',
  update_available: 'Bridge update available (compatible)',
  incompatible: 'Bridge incompatible (writes paused)',
  restart_required: 'Bridge reload required in CODESYS',
  bridge_newer: 'Bridge newer than extension (compatible)',
};

const GIT_STATUS_LABELS: Record<GitEnvironmentStatus, string> = {
  ok: 'Git ready',
  not_installed: 'Git not installed',
  path_not_refreshed: 'Git installed, PATH not refreshed',
  dubious_ownership: 'Git dubious ownership',
  permission_error: 'Git permission error',
  error: 'Git check failed',
};

function renderCapabilitiesHtml(report: Record<string, unknown>, dirtyCount: number): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  const { bridgeStatus, git, ...meta } = report as Record<string, unknown> & {
    bridgeStatus?: BridgeStatusReport;
    git?: GitEnvironmentReport;
  };

  let html =
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">` +
    `<style nonce="${nonce}">` +
    'body{max-width:960px;margin:auto;padding:24px;color:var(--vscode-foreground);font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);line-height:1.5;overflow-wrap:anywhere}' +
    'h1,h2{margin:16px 0 8px}h2{font-size:1.1em;padding-top:12px;border-top:1px solid var(--vscode-panel-border)}' +
    'dl{display:grid;grid-template-columns:minmax(160px,28%) 1fr;gap:6px 12px;padding:8px 0;margin:0}dd{margin:0;white-space:pre-wrap}dt{color:var(--vscode-descriptionForeground)}' +
    'aside{color:var(--vscode-editorWarning-foreground);margin:8px 0}' +
    '.actions{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0 4px}' +
    'button{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground,var(--vscode-foreground));border:1px solid var(--vscode-button-border,transparent);border-radius:3px;padding:4px 10px;cursor:pointer;font:inherit}' +
    'button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}' +
    'button:hover{background:var(--vscode-button-secondaryHoverBackground)}button.primary:hover{background:var(--vscode-button-hoverBackground)}' +
    'code,pre{font-family:var(--vscode-editor-font-family,monospace);background:var(--vscode-textCodeBlock-background);border-radius:3px}code{padding:1px 4px}pre{padding:8px 10px;overflow:auto;white-space:pre-wrap}' +
    'ol{margin:6px 0 8px 20px;padding:0}.badge{display:inline-block;padding:1px 7px;border-radius:3px;font-weight:600;font-size:.92em}' +
    '.ok{color:var(--vscode-testing-iconPassed,#4bb787)}.warn{color:var(--vscode-editorWarning-foreground)}.err{color:var(--vscode-errorForeground)}' +
    '</style></head><body>' +
    '<h1>' +
    esc(tr('capabilities')) +
    '</h1><p>' +
    esc(tr('Snapshot only. Run again to refresh.')) +
    '</p>';

  if (dirtyCount) {
    html += '<aside>' + esc(tr('Unsaved editors excluded')) + ' · ' + dirtyCount + '</aside>';
  }

  html += fields(meta);

  if (bridgeStatus) {
    const tone =
      bridgeStatus.state === 'up_to_date' || bridgeStatus.state === 'bridge_newer'
        ? 'ok'
        : bridgeStatus.state === 'incompatible'
          ? 'err'
          : 'warn';
    const protoText =
      bridgeStatus.runningOnline
        ? `v${bridgeStatus.runningProtocolVersion ?? '?'} (${tr(bridgeStatus.protocolCompatible ? 'Compatible' : 'Incompatible')})`
        : `v${bridgeStatus.bundledProtocolVersion} (${tr('Bundled')})`;
    html += `<h2>${esc(tr('Bridge version and compatibility'))} · <span class="badge ${tone}">${esc(tr(BRIDGE_STATE_LABELS[bridgeStatus.state]))}</span></h2>`;
    html += fields({
      extensionVersion: bridgeStatus.clientVersion,
      bundledBridgeVersion: bridgeStatus.bundledVersion || '—',
      deployedBridgeVersion: bridgeStatus.deployedVersion
        ? `${bridgeStatus.deployedVersion}${bridgeStatus.deployedComplete ? '' : ' (' + tr('Incomplete') + ')'}`
        : tr('Not deployed'),
      runningBridgeVersion: bridgeStatus.runningOnline
        ? `${bridgeStatus.runningVersion || '—'}${bridgeStatus.runningPid ? ' · PID ' + bridgeStatus.runningPid : ''}`
        : tr('OFFLINE'),
      protocolCompatibility: protoText,
      nextStep: bridgeStatus.nextStep,
    });
    if (bridgeStatus.compatibilityReasons.length) {
      html += '<aside>' + esc(bridgeStatus.compatibilityReasons.join(' ')) + '</aside>';
    }
    if (bridgeStatus.reloadRequired && bridgeStatus.reloadSteps.length) {
      html +=
        '<h3>' +
        esc(tr('Reload Bridge in Windows CODESYS')) +
        '</h3><ol>' +
        bridgeStatus.reloadSteps.map((step) => '<li>' + esc(step) + '</li>').join('') +
        '</ol>';
    }
    const buttons: string[] = [];
    if (
      !bridgeStatus.bridgeNewer &&
      (bridgeStatus.upgradeAvailable || bridgeStatus.state === 'not_deployed')
    ) {
      buttons.push(
        `<button class="primary" data-action="upgradeBridge">${esc(
          tr(bridgeStatus.state === 'not_deployed' ? 'Deploy Bridge' : 'Update Bridge')
        )}</button>`
      );
    }
    if (bridgeStatus.reloadRequired) {
      buttons.push(
        `<button class="primary" data-action="copyReloadScript">${esc(tr('Copy reload script path'))}</button>`
      );
    }
    if (bridgeStatus.launchRequired || bridgeStatus.reloadRequired) {
      buttons.push(
        `<button data-action="copyLauncher">${esc(tr('Copy Windows launcher path'))}</button>`
      );
    }
    buttons.push(`<button data-action="recheck">${esc(tr('Recheck'))}</button>`);
    html += '<div class="actions">' + buttons.join('') + '</div>';
  }

  if (git) {
    const tone = git.available ? 'ok' : git.status === 'path_not_refreshed' ? 'warn' : 'err';
    html += `<h2>${esc(tr('Git environment'))} · <span class="badge ${tone}">${esc(tr(GIT_STATUS_LABELS[git.status]))}</span></h2>`;
    const gitFields: Record<string, unknown> = {
      status: tr(GIT_STATUS_LABELS[git.status]),
      version: git.version || '—',
      platform: git.platform,
    };
    if (git.detectedUnrefreshedPath) {
      gitFields.detectedPath = git.detectedUnrefreshedPath;
    }
    if (git.repositoryPath) {
      gitFields.repositoryPath = git.repositoryPath;
    }
    gitFields.nextStep = tr(git.nextStep);
    html += fields(gitFields);

    if (git.safeDirectoryCommand) {
      html += `<pre><code>${esc(git.safeDirectoryCommand)}</code></pre>`;
    }
    if (git.installGuide && !git.available) {
      html +=
        '<h3>' +
        esc(tr('Install guide')) +
        ` (${esc(git.installGuide.platform)})</h3><ol>` +
        git.installGuide.steps.map((s) => '<li>' + esc(tr(s)) + '</li>').join('') +
        '</ol>';
    }
    const gitButtons: string[] = [];
    if (git.status === 'not_installed' && git.installGuide?.downloadUrl) {
      gitButtons.push(
        `<button class="primary" data-action="downloadGit" data-arg="${esc(git.installGuide.downloadUrl)}">${esc(tr('Download Git'))}</button>`
      );
    }
    if (git.safeDirectoryCommand) {
      gitButtons.push(
        `<button class="primary" data-action="copyTrustCommand" data-arg="${esc(git.safeDirectoryCommand)}">${esc(tr('Copy trust command'))}</button>`
      );
    }
    gitButtons.push(`<button data-action="recheck">${esc(tr('Recheck Git'))}</button>`);
    html += '<div class="actions">' + gitButtons.join('') + '</div>';
  }

  html +=
    `<script nonce="${nonce}">` +
    'const api=typeof acquireVsCodeApi==="function"?acquireVsCodeApi():null;' +
    'if(api){for(const b of document.querySelectorAll("button[data-action]")){b.onclick=()=>api.postMessage({action:b.dataset.action,arg:b.dataset.arg||""});}}' +
    '</script></body></html>';
  return html;
}

export function renderReport(action: string, report: object, dirtyCount = 0, section?: string) {
  if (action === 'inspect') return inspectionHtml(report as Inspection, dirtyCount, section);
  if (action === 'capabilities') return renderCapabilitiesHtml(report as Record<string, unknown>, dirtyCount);
  let html =
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
    '<style>body{max-width:960px;margin:auto;padding:24px;overflow-wrap:anywhere}summary{cursor:pointer;font-weight:bold;padding:12px 0}details,dl{border-top:1px solid var(--vscode-panel-border)}dl{display:grid;grid-template-columns: minmax(120px,25%) 1fr;gap:6px;padding:12px 0}dd{margin:0;white-space:pre-wrap}dt{opacity:.75}aside{color:var(--vscode-editorWarning-foreground)}</style>' +
    '<h1>' +
    esc(tr(action)) +
    '</h1><p>' +
    esc(tr('Snapshot only. Run again to refresh.')) +
    '</p>';
  if (dirtyCount) html += '<aside>' + esc(tr('Unsaved editors excluded')) + ' · ' + dirtyCount + '</aside>';
  if (action === 'diagnose') {
    const { findings, dependencies, ...meta } = report as ReturnType<typeof diagnose>;
    html += fields(meta) + '<h2>' + esc(tr('Review items')) + ' · ' + findings.length + '</h2>';
    html += '<p>' + esc(tr('Review hints only. No new build or repair.')) + '</p>';
    for (const item of findings) {
      html +=
        '<article><h3>' +
        esc(tr(item.code)) +
        '</h3>' +
        fields({ severity: tr(item.severity), evidence: item.evidence, manual: item.manual }) +
        '</article>';
    }
    html += '<h2>' + esc(tr('Direct library references')) + ' · ' + dependencies.length + '</h2>';
    for (const item of dependencies) {
      html +=
        '<details><summary>' +
        esc(item.library + ' · ' + (item.version || '?')) +
        '</summary>' +
        fields({ path: item.scope, dependencies: item.direct.join(', ') || '—' }) +
        '</details>';
    }
    return html;
  }
  return html + fields(report as Record<string, unknown>);
}
