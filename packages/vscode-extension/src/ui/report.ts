import {inspectionHtml} from './inspection';
import type { Inspection, diagnose } from '@codesys-anywhere/core';
import { tr } from './language';

function esc(v: unknown): string {
  return String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function fields(obj: Record<string,unknown>): string {
  return '<dl>' + Object.entries(obj).map(([key,value]) =>
    '<dt>' + esc(tr(key)) + '</dt><dd>' +
    esc(typeof value === 'object' ? JSON.stringify(value) : key === 'manual' || key === 'scope' ? tr(String(value)) : value ?? '—') + '</dd>').join('') + '</dl>';
}

export function renderReport(action:string, report: object, dirtyCount = 0, section?:string) {
  if (action === 'inspect') return inspectionHtml(report as Inspection,dirtyCount,section);
  let html = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
    '<style>body{max-width:960px;margin:auto;padding:24px;overflow-wrap:anywhere}summary{cursor:pointer;font-weight:bold;padding:12px 0}details,dl{border-top:1px solid var(--vscode-panel-border)}dl{display:grid;grid-template-columns: minmax(120px,25%) 1fr;gap:6px;padding:12px 0}dd{margin:0;white-space:pre-wrap}dt{opacity:.75}aside{color:var(--vscode-editorWarning-foreground)}</style>' +
    '<h1>' + esc(tr(action)) + '</h1><p>' + esc(tr('Snapshot only. Run again to refresh.')) + '</p>';
  if (dirtyCount) html += '<aside>' + esc(tr('Unsaved editors excluded')) + ' · ' + dirtyCount + '</aside>';
  if (action === 'diagnose') {
    const {findings, dependencies, ...meta} = report as ReturnType<typeof diagnose>;
    html += fields(meta) + '<h2>' + esc(tr('Review items')) + ' · ' + findings.length + '</h2>';
    html += '<p>' + esc(tr('Review hints only. No new build or repair.')) + '</p>';
    for (const item of findings) {
      html += '<article><h3>' + esc(tr(item.code)) + '</h3>' +
        fields({severity:tr(item.severity), evidence:item.evidence, manual:item.manual}) + '</article>';
    }
    html += '<h2>' + esc(tr('Direct library references')) + ' · ' + dependencies.length + '</h2>';
    for (const item of dependencies) {
      html += '<details><summary>' + esc(item.library + ' · ' + (item.version || '?')) +
        '</summary>' + fields({path:item.scope, dependencies:item.direct.join(', ') || '—'}) + '</details>';
    }
    return html;
  }
  return html + fields(report as Record<string, unknown>);
}
