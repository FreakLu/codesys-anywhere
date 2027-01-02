import type { EngineRuntimeState, Inspection } from '../types';

export interface Finding {
  code: string;
  severity: 'error' | 'review' | 'info';
  evidence: string;
  manual: string;
}

// IDE messages can outlive the open project. Surface them as review items,
// and prefer a fresh repository lookup when this ScriptEngine provides one.
export function environmentFindings(
  categories: ReadonlyArray<{category:string; messages:ReadonlyArray<{message:string}>}>,
  snapshot?: Inspection
): Finding[] {
  const devices = snapshot?.sections.devices?.items ?? [];
  const missing = devices.filter(d => d.descriptionInstalled === false);
  const verified = snapshot?.sections.devices?.status === 'ok' && devices.length > 0 &&
    devices.every(d => d.descriptionInstalled === true);
  const deviceMessages = new Set<string>();
  const libraryMessages = new Set<string>();
  for (const group of categories) {
    for (const {message} of group.messages) {
      if (/^(devices?|设备|裝置|设备管理器)$/i.test(group.category) &&
          /缺少.{0,160}设备描述|设备描述.{0,64}(缺失|未安装|找不到)|(?:missing|cannot find|could not find).{0,160}device description|device description.{0,160}(?:missing|not (?:found|installed|available))/i.test(message)) {
        deviceMessages.add(message);
      }
      if (/^(library manager|库管理器|庫管理員)$/i.test(group.category) &&
          /不能打开库|无法打开库|占位符库.{0,120}不能被解析|(?:cannot|could not|unable to) open (?:the )?library|(?:library|placeholder).{0,160}(?:not installed|not resolved|cannot be resolved|could not be resolved|not been installed)/i.test(message)) {
        libraryMessages.add(message);
      }
    }
  }
  const findings: Finding[] = [];
  if (missing.length || (!verified && deviceMessages.size)) {
    const rows = missing.length ? missing : devices;
    const ids = rows.slice(0, 6).map(d => [d.path, d.type, d.id, d.version].filter(Boolean).join(' · '));
    findings.push({
      code:'DEVICE_DESCRIPTION_MISSING', severity:'review',
      evidence:[...ids, ...Array.from(deviceMessages).slice(0, 3)].join('\n'),
      manual:'Check Device Repository for the exact model and version. Install the matching description or use Update Device on a copy with the same model. Review the compiler and libraries, then rebuild.',
    });
  }
  if (libraryMessages.size) {
    findings.push({
      code:'LIBRARY_RESOLUTION_FAILED', severity:'review',
      evidence:Array.from(libraryMessages).slice(0, 8).join('\n'),
      manual:'Check Library Manager and Placeholders after resolving device descriptions. Verify the compiler version and rebuild a copy. IDE messages may be historical.',
    });
  }
  return findings;
}

export function diagnose(state: EngineRuntimeState, projectPath: string, snapshot?: Inspection, gap?: string) {
  const findings: Finding[] = [];
  const add = (code: string, evidence: string, manual: string, severity: Finding['severity'] = 'review') =>
    findings.push({code, evidence, manual, severity});
  const sections = snapshot?.sections ?? {};
  if (!snapshot) add('NO_LIVE_DATA', gap || 'Offline', 'Connect the matching Bridge and run diagnosis again.');
  for (const [name, section] of Object.entries(sections)) {
    if (!['ok','empty'].includes(section.status)) {
      add('LIMITED_READ', [name, section.status, ...section.issues].join(' · '), section.manual);
    }
  }

  const conflicts = Object.keys(state.conflicts);
  if (conflicts.length) add('CONFLICT', conflicts.join(', '), 'Review each merge before applying.', 'error');
  if (state.queuedRelPaths.length) add('LOCAL_CHANGES', state.queuedRelPaths.join(', '), 'Review saved edits against the baseline.');
  if (state.lastError) add('LAST_SYNC_ERROR', state.lastError, 'Check the workspace and target before retrying.');
  const stale = !state.lastBuildAt || !state.builtProjectPath || state.builtProjectPath !== state.activeProjectPath ||
    state.builtBaseCommitSha !== state.baseCommitSha || state.buildState === 'stale' ||
    state.queuedRelPaths.length > 0 || conflicts.length > 0;
  if (stale) add('BUILD_UNVERIFIED', state.lastBuildAt || '—', 'Review changes, then rebuild the working copy.');
  else {
    const groups = new Map<string, typeof state.diagnostics>();
    for (const d of state.diagnostics) {
      if (d.severity === 'info') continue;
      const key = d.severity + ' ' + (d.code || d.message);
      const group = groups.get(key) ?? [];
      group.push(d);
      groups.set(key, group);
    }
    for (const [key, group] of groups) {
      const examples = group.slice(0,3).map(d => (d.relPath || d.objectName || '?') + ':' + d.line + ' ' + d.message);
      add('LAST_BUILD', key + ' × ' + group.length + '\n' + examples.join('\n'),
        'Review the last build in Problems and verify the first reported location.', group[0].severity === 'error' ? 'error' : 'review');
    }
    if (!groups.size && (state.buildErrors || state.buildWarnings || state.buildState === 'failed')) {
      add('LAST_BUILD', state.buildErrors + 'E / ' + state.buildWarnings + 'W', 'Review compiler messages in CODESYS.', state.buildErrors ? 'error' : 'review');
    }
  }

  const dependencies: {scope:string; library:string; version:string; direct:string[]}[] = [];
  const versions = new Map<string, Set<string>>();
  for (const lib of sections.libraries?.items ?? []) {
    const scope = String(lib.path || '?');
    const library = String(lib.title || lib.name || '?');
    const version = String(lib.version || '');
    const direct = Array.isArray(lib.dependencies) ? lib.dependencies.map(d => String(d?.name || '?')) : [];
    dependencies.push({scope, library, version, direct});
    if (!version) add('UNKNOWN_RESOLUTION', scope + ' / ' + library, sections.libraries.manual);
    else {
      const key = [scope, library, lib.company].join(' / ');
      const known = versions.get(key) ?? new Set<string>();
      known.add(version);
      versions.set(key, known);
    }
  }
  for (const [key, known] of versions) {
    if (known.size > 1) add('MULTIPLE_VERSIONS', key + ' → ' + [...known].join(', '), sections.libraries.manual);
  }
  const addresses = new Map<string, Set<string>>();
  for (const row of sections.io?.items ?? []) {
    const address = String(row.manual_iec_address ?? '').trim().toUpperCase();
    if (!address.startsWith('%') || !row.variable) continue;
    const uses = addresses.get(address) ?? new Set<string>();
    uses.add(String(row.path) + ' → ' + row.variable);
    addresses.set(address, uses);
  }
  for (const [address,uses] of addresses) {
    if (uses.size > 1) add('SHARED_ADDRESS', address + ' · ' + [...uses].join(', '), sections.io.manual);
  }
  if (sections.tasks?.status === 'ok') {
    for (const task of sections.tasks.items) {
      if (Array.isArray(task.calls) && !task.calls.length) add('NO_TASK_CALLS', String(task.path), sections.tasks.manual);
    }
  }
  return {projectPath, capturedAt: new Date().toISOString(), configurationAt: snapshot?.capturedAt,
    lastBuildAt: state.lastBuildAt, source: snapshot?.source ?? 'Local workspace',
    findings, dependencies, readOnly: true, buildCurrentForBaseline: !stale};
}
