import fs from 'node:fs';
import path from 'node:path';
import {
  captureSimulation,
  summarizeWatchCapture,
  summarizeLiveWatch,
  liveWatchSession,
  onlineSession, promptDeviceLogin,
  communicationInfo, dialogStatus,
  searchWatchVariables,
  watchDiagnosis,
  sampleLiveWatch,
  beginWatchTask,
  watchTaskProgress,
  watchTaskResult,
  compareFrames,
  frameCandidates,
  ThreeWaySyncEngine,
  callChain,
  indexSources,
  safeFile,
  safeSourceRoot,
  readCaptureFile,
  readEvidenceRows,
  signalSamples,
  summarizeSamples,
  summarizeCapture,
  traceIndex,
} from '@codesys-anywhere/core';

const commands = [
  ['dialog-status','dialog_status','Read the independent Windows dialog heartbeat and blocking state. No text, button invocation, login or IDE request.', ''],
  ['communication-info','communication_info','Read saved project communication settings, gateway and previous scan records from the active IDE. Cache may be stale. No network scan, login, device verification or configuration changes.', ''],
  ['online-status','online_status','Check the bound IDE target, program match and RUN state. readable permits observation of the current session. approved permits autonomous login. No login or prompt.', ''],
  ['online-request','online_request','Ask once for autonomous agent login to this workspace and target. Skip when an existing session is readable. Returns immediately. Check online_status for approval. Never self-approve.', ''],
  ['online-login-prompt','online_login_prompt','For an approved device, try the current session or passwordless login first. If waiting=true, a private 90-second terminal on the Windows IDE desktop lets the operator sign in or explicitly confirm first administrator setup after device selection when supported. Never request credentials in chat or choose setup for the user. Poll with the prompt ID every 2 seconds until waiting=false. Keep the resulting lease for online_logout. No download or start.', 'prompt'],
  ['online-login','online_login','Log in to the approved target with Keep. For devices needing credentials use online_login_prompt instead. Never download, change or start a program. Reuse a manual session without taking ownership. Use watch_signals and watch_snapshot only if readable. Save any returned lease for online_logout.', ''],
  ['online-logout','online_logout','Release only the session created by online_login. Requires its lease. Never releases a manual session or stops the application.', 'lease!'],
  ['online-revoke','online_revoke','Revoke local read permission and end monitoring. Does not log out. Release an owned session separately.', ''],
  ['watch-signals', 'watch_signals',
    'Search online variables by instance path, leaf, IEC type or declaration file. Returns runtime names and mapped ST locations. Requires a running simulation or a verified readable device session. Does not log in.',
    'query'],
  ['watch-diagnose','watch_diagnose',
    'Read-only variable diagnosis. Choose ONE: query (instance or variable search), signals (1–8 comma-separated exact names), task (partial/final), or file (offline .capture.json). ' +
    'For a new sample only: seconds 1–1800, default 10. Above 30 seconds returns a task immediately; call again with task. ' +
    'Reports statistics, gaps, bounded edge intervals and possible write sites from saved ST. Simultaneous observations do not prove causality. No login or download.',
    'query signals task file seconds'],
  ['watch-snapshot', 'watch_snapshot',
    'Read a fresh simultaneous online batch. Supply 1–8 comma-separated names from watch_signals. Reuses a shared Watch when active.',
    'signals!'],
  ['watch-sample', 'watch_sample',
    'Sample 1–1800 seconds (default 10), 1–8 comma-separated names from watch_signals. Up to 30 s returns rows and statistics. ' +
      'Longer windows return a task immediately. Use codesys_watch_progress, codesys_watch_result or codesys_watch_cancel with task. ' +
      'One task per session. Shared sampling requires the same shared Watch to stay open. Independent tasks reserve the reader. ' +
      'Results expire at session end, on replacement or 30 minutes after completion. For long tasks pass evidence or scope to watch_result instead. ' +
      'Only when requested, set evidence to csv to save under .codesys-anywhere/evidence for Open offline sample chart. ' +
      'Optional scope (saved ST object or file) includes candidate write sites for a single signal.',
    'signals! seconds evidence scope'],
  ['watch-progress', 'watch_progress',
    'Read current task state, elapsed time, coverage and latest row by task ID. Does not extend sampling.', 'task!'],
  ['watch-result', 'watch_result',
    'Summarize partial or final samples by task ID. Includes recent events. Set offset for raw rows (limit 1–100), evidence=csv for a local snapshot, scope for single-signal source review.',
    'task! evidence scope'],
  ['watch-cancel', 'watch_cancel',
    'Cancel a background sample by task ID. Keeps partial results. Does not stop the shared Watch or the simulation.', 'task!'],
  [
    'watch-history',
    'watch_history',
    'Summarize the active Live Watch selection when VS Code user setting codesysAnywhere.shareWatchHistory allows it. ' +
      'Use the last 1–1800 seconds (default 60), optionally one exact variable. Times relative to subscription. ' +
      'Alternatively supply from-ms inclusive and to-ms exclusive on 250 ms boundaries instead of seconds. Check truncated. Includes up to 12 most recent events per signal. ' +
      'With variable, optional scope (saved ST object or file) lists possible writers. Not proof of runtime execution. Does not start sampling, log in or renew access.',
    'seconds variable from-ms to-ms scope',
  ],
  [
    'capture-project',
    'capture_project',
    'Claim one 10 s SP15 simulation window explicitly assigned to MCP / CLI in watch_project.py. ' +
      'The user selects the variables in the IDE. Save locally and return signal statistics, edge bounds and gaps. ' +
      'Optional wait-ms waits for the manual selection. Never logs in or changes the program.',
    'wait-ms',
  ],
  [
    'read-watch-capture',
    'read_watch_capture',
    'Read one saved project Watch .capture.json by relative file name under .codesys-anywhere/evidence. ' +
      'Report IEC types, numeric summaries, edge intervals and gaps. No connection, no fresh sampling.',
    'file!',
  ],
  [
    'capture-simulation',
    'capture_simulation',
    'Use one manual SP15 WatchSimulation authorization to sample five synthetic signals for 10 s. ' +
      'Save a local .capture.json under .codesys-anywhere/evidence and report statistics and fault observations.',
    '',
  ],
  [
    'variables',
    'search_variables',
    'Find declarations, types, initializers, RETAIN and addresses in saved ST.',
    'query scope',
  ],
  [
    'references',
    'find_references',
    'Find candidate reads and writes. Use scope for ambiguous names.',
    'variable! scope',
  ],
  [
    'trace',
    'trace_signal',
    'Trace direct assignment dependencies, with branch context. Members aggregate under their root variable.',
    'variable! scope direction depth',
  ],
  [
    'calls',
    'get_call_chain',
    'Follow static POU and local function block calls from an entry name or file.',
    'entry! depth',
  ],
  [
    'source',
    'read_source_range',
    'Read saved ST by source-relative file and one-based start line.',
    'file! start',
  ],
  [
    'libraries',
    'get_library_tree',
    'Read bounded nested references and version risks from the open IDE project.',
    'query',
  ],
  [
    'defaults',
    'get_parameter_declarations',
    'Find parameterlist declarations in exported library ST. Defaults only, not compiled values.',
    'query',
  ],
  [
    'parameters',
    'get_library_parameters',
    'Report every matching reference value with its chain and version. Check valueReview, coverage and nextOffset. Never choose a compiled value by reference order, depth or previous field experience.',
    'query',
  ],
  [
    'addresses',
    'analyze_addresses',
    'Review explicit AT declarations and repeated literal addresses.',
    'query',
  ],
  [
    'compare',
    'compare_projects',
    'Compare saved ST by relative path against a second workspace.',
    'other! query',
  ],
  ['can', 'analyze_can', 'Find candidate CAN calls and indexed bit accesses. Filter with query.', 'query'],
  [
    'frames',
    'compare_protocols',
    'Compare named CAN send calls here with receive calls in another workspace. Review hints only.',
    'other! query',
  ],
  [
    'execution',
    'analyze_execution',
    'Join IDE task call order to candidate paths and saved ST calls.',
    'query depth',
  ],
  ['io', 'trace_io', 'Join IDE I/O mappings to saved variable candidates and explicit addresses.', 'query'],
  [
    'history',
    'query_history',
    'Read offline time,signal,value CSV or candump log under workspace .codesys-anywhere/evidence/.',
    'file! query',
  ],
  [
    'summarize-samples',
    'summarize_samples',
    'Summarize one exact signal from offline time,signal,value CSV or .capture.json (ms only) in .codesys-anywhere/evidence/. ' +
      'Choose time unit ms or s, kind bool (true/false or 1/0) or number, and maximum gap in ms. ' +
      'Blank values break continuity. Pagination applies only to edge intervals and gaps. ' +
      'Optional scope (saved ST object or file) adds possible writer locations, never proof of execution.',
    'file! variable! kind! unit! gap-ms! scope',
  ],
] as const;
const string = { type: 'string', minLength: 1 };
const fields: Record<string, object> = {
  'from-ms': { type: 'integer', minimum: 0 },
  'to-ms': { type: 'integer', minimum: 250 },
  evidence: {type: 'string', enum: ['csv']},
  seconds: { type: 'integer', minimum: 1, maximum: 1800 },
  direction: { type: 'string', enum: ['upstream', 'downstream'] },
  depth: { type: 'integer', minimum: 1, maximum: 8 },
  start: { type: 'integer', minimum: 1 },
  query: { type: 'string' },
  kind: { type: 'string', enum: ['bool', 'number'] },
  unit: { type: 'string', enum: ['ms', 's'] },
  'gap-ms': { type: 'integer', minimum: 1 },
  'wait-ms': { type: 'integer', minimum: 0, maximum: 30000 },
};
export const analysisTools = commands.map(([command, suffix, description, options]) => {
  const keys = options.split(' ').filter(Boolean);
  const properties: Record<string, object> = {
    workspace: string,
    limit: { type: 'integer', minimum: 1, maximum: 100 },
    offset: { type: 'integer', minimum: 0 },
  };
  if (command === 'dialog-status' || command === 'communication-info' || command.startsWith('online-') || command === 'watch-diagnose' || command === 'watch-progress' || command === 'watch-cancel' || command === 'watch-sample' || command === 'watch-snapshot' || command === 'watch-history' || command === 'capture-simulation' || command === 'capture-project' || command === 'read-watch-capture') {
    delete properties.limit;
    delete properties.offset;
  }
  for (const key of keys) {
    const k = key.replace('!', '');
    properties[k] = fields[k] || string;
  }
  const required = keys.filter((k) => k.endsWith('!')).map((k) => k.slice(0, -1));
  return {
    command,
    name: 'codesys_' + suffix,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
  };
});

function workspaceIndex(workspace: string) {
  const engine = new ThreeWaySyncEngine(workspace);
  const map = engine.getObjectMap();
  const root = safeSourceRoot(workspace, engine.getSourceRoot());
  return indexSources(
    root,
    new Map(Object.values(map.objectsByGuid).map((o) => [o.relPath.replace(/\\/g, '/'), o.name])),
  );
}

// An optional source cross-check is separate from the timed evidence. Never infer
// an instance binding from a partial path or return source text with the summary.
function sampleWriters(workspace: string, variable: string, scope: string) {
  const parts = variable.split('.');
  if (parts.length > 2 || parts.some(p => !p || /[\[\]]/.test(p)))
    return { status: 'unsupported-path', writers: [] };
  const units = workspaceIndex(workspace);
  const roots = units.flatMap(u => u.declarations).filter(d =>
    (d.file === scope || d.object.toUpperCase() === scope.toUpperCase()) &&
    (parts.length === 1 || d.object.toUpperCase() === parts[0].toUpperCase()) &&
    d.name.toUpperCase() === parts[parts.length - 1].toUpperCase());
  if (roots.length !== 1)
    return { status: roots.length ? 'ambiguous' : 'not-found', writers: [] };
  const root = roots[0];
  const traced = traceIndex(units, root.object + '.' + root.name, root.file, 'references', 1);
  const writers = traced.items.filter(hit => 'access' in hit && hit.access === 'write');
  return {
    status: traced.status,
    source: 'saved ST',
    executionVerified: false,
    total: writers.length,
    writers: writers.slice(0, 12).map(hit => ({ file: hit.file, line: hit.line })),
    truncated: writers.length > 12,
  };
}

export async function analyze(command: string, workspace: string, args: Record<string, unknown>) {
  const tool = analysisTools.find((t) => t.command === command)!;
  for (const k of tool.inputSchema.required) if (!(k in args)) throw Error('Missing ' + k);
  for (const [k, v] of Object.entries(args)) {
    if (!Object.hasOwn(tool.inputSchema.properties, k)) throw Error('Unknown argument ' + k);
    const spec = tool.inputSchema.properties[k] as {
      type: string;
      minimum?: number;
      maximum?: number;
      enum?: string[];
    };
    if (
      spec.type === 'integer'
        ? !Number.isSafeInteger(v) ||
          Number(v) < spec.minimum! ||
          Number(v) > (spec.maximum ?? Number.MAX_SAFE_INTEGER)
        : typeof v !== 'string' || (!v.trim() && k !== 'query') || (!!spec.enum && !spec.enum.includes(v))
    )
      throw Error('Invalid ' + k);
  }
  if (command==='dialog-status') return dialogStatus(workspace);
  if (command==='communication-info') return communicationInfo(workspace);
  if (command==='online-login-prompt') return promptDeviceLogin(workspace,args.prompt as string|undefined);
  if (command.startsWith('online-')) return onlineSession(workspace,
    command.slice(7) as Parameters<typeof onlineSession>[1], args.lease as string|undefined);
  function withWriters<T extends {signals: {name: string}[]}>(report: T) {
    if (!args.scope || !report.signals.length) return report;
    if (report.signals.length !== 1) throw Error('Choose one signal for source review');
    try {
      const sourceReview = sampleWriters(workspace, report.signals[0].name, String(args.scope));
      return { ...report, sourceReview };
    } catch {
      // A Watch-only workspace can lack a saved ST projection. Keep the observations usable.
      return { ...report, sourceReview: { status: 'unavailable', executionVerified: false, writers: [] } };
    }
  }
  if(command==='watch-diagnose') {
    const choices=[args.file,args.task,args.signals,args.query].filter(x=>x!==undefined);
    if(choices.length!==1 || ((args.file || args.task) && args.seconds!==undefined))
      throw Error('Choose exactly one of signals, query, task or file. Only a new sample accepts seconds.');
    function review(signals:Parameters<typeof watchDiagnosis>[0]) {
      let units:ReturnType<typeof workspaceIndex>|undefined;
      try {units=workspaceIndex(workspace);} catch { /* Keep observations without a saved ST projection. */ }
      return watchDiagnosis(signals,units);
    }
    if(args.file) {
      const file=String(args.file);
      const saved=summarizeWatchCapture(readCaptureFile(workspace,file));
      const signals=saved.signals.map(({events,...s})=>({...s,eventCount:events.length,recentEvents:events.slice(-12)}));
      return {source:'saved Watch',file,target:saved.target,capture:saved.capture,signals,diagnosis:review(signals)};
    }
    if(args.task) {
      const result=await watchTaskResult(workspace,String(args.task));
      return {...result,diagnosis:review(result.signals)};
    }
    let names:string[];
    let selection:Awaited<ReturnType<typeof liveWatchSession>>|undefined;
    if(args.query!==undefined) {
      const query=String(args.query).trim();
      if(!query) throw Error('Specify an instance or variable');
      selection=await liveWatchSession(workspace);
      const matches=searchWatchVariables(selection.signals,query);
      const exact=matches.find(v=>v.name.toLowerCase()===query.toLowerCase());
      const subtree=matches.filter(v=>v.name.toLowerCase().startsWith(query.toLowerCase()+'.'));
      const selected=exact?[exact]:subtree.length?subtree:matches;
      if(!selected.length || selected.length>8) return {state:'selection-required',total:selected.length,
        candidates:selected.slice(0,20).map(v=>v.name),next:'Refine query or pass 1–8 exact names as signals.'};
      names=selected.map(v=>v.name);
    } else names=String(args.signals).split(',').map(v=>v.trim());
    const seconds=Number(args.seconds??10);
    if(seconds>30) {
      const task=await beginWatchTask(workspace,names,seconds,selection?.session);
      return {...task,next:{tool:'codesys_watch_diagnose',arguments:{task:task.task}}};
    }
    const result=await sampleLiveWatch(workspace,names,seconds,false,selection);
    if(!('rows' in result) || !result.rows) throw Error('Expected a timed sample');
    const {rows,...summary}=result;
    return {...summary,diagnosis:review(result.signals)};
  }
  if (command === 'watch-progress' || command === 'watch-cancel')
    return watchTaskProgress(workspace, String(args.task), command === 'watch-cancel');
  if (command === 'watch-result')
    return withWriters(await watchTaskResult(workspace, String(args.task), args.evidence === 'csv',
      args.limit !== undefined || args.offset !== undefined ? Number(args.offset ?? 0) : undefined, Number(args.limit ?? 100)));
  if (command === 'watch-sample' || command === 'watch-snapshot') {
    const names = String(args.signals).split(',').map(n => n.trim());
    if (args.scope && names.length !== 1) throw Error('Choose one signal for source review');
    if (command === 'watch-sample' && Number(args.seconds) > 30) {
      if (args.scope || args.evidence) throw Error('Pass scope or evidence to watch-result for background samples');
      return beginWatchTask(workspace, names, Number(args.seconds));
    }
    return withWriters(await sampleLiveWatch(workspace, names,
      command === 'watch-sample' ? Number(args.seconds ?? 10) : undefined, args.evidence === 'csv'));
  }
  if (command === 'watch-history') {
    const bounded = 'from-ms' in args || 'to-ms' in args;
    if (bounded && ('seconds' in args || !('from-ms' in args && 'to-ms' in args)))
      throw Error('Use seconds or a pair of from-ms and to-ms');
    if (args.scope && !args.variable) throw Error('Specify a Watch variable for source review');
    const report = await summarizeLiveWatch(workspace, Number(args.seconds ?? 60), args.variable as string | undefined,
      bounded ? {fromMs: Number(args['from-ms']), toMs: Number(args['to-ms'])} : undefined);
    return withWriters(report);
  }
  if (command === 'capture-simulation') return captureSimulation(workspace);
  if (command === 'capture-project')
    return captureSimulation(workspace, undefined, {
      projectWatch: true, forAgent: true, waitForScriptMs: Number(args['wait-ms'] ?? 0),
    });
  if (command === 'read-watch-capture') {
    const file = String(args.file);
    return { source: 'saved project Watch', file, ...summarizeWatchCapture(readCaptureFile(workspace, file)) };
  }
  const offset = Number(args.offset ?? 0),
    limit = Number(args.limit ?? 25),
    depth = Number(args.depth ?? 3);
  const query = String(args.query ?? '').toLowerCase(),
    file = String(args.file ?? '');
  const capturedAt = new Date().toISOString();
  function page(rows: unknown[], source: string, details: object = {}, filtered=false) {
    const found = query && !filtered ? rows.filter((row) => JSON.stringify(row).toLowerCase().includes(query)) : rows;
    const items: unknown[] = [];
    let size = 0;
    for (const item of found.slice(offset, offset + limit)) {
      size += JSON.stringify(item).length;
      if (size > 32000 && items.length) break;
      if (size > 32000) throw Error('Record exceeds 32000 characters. Narrow the source input.');
      items.push(item);
    }
    return {
      source,
      capturedAt,
      readOnly: true,
      ...details,
      total: found.length,
      offset,
      items,
      nextOffset: offset + items.length < found.length ? offset + items.length : null,
    };
  }
  if (command === 'watch-signals') {
    const client=await liveWatchSession(workspace);
    return page(searchWatchVariables(client.signals,query), 'CODESYS '+client.target+' scalar declarations', {}, true);
  }
  if (command === 'summarize-samples') {
    const review = () => args.scope ?
      { sourceReview: sampleWriters(workspace, String(args.variable), String(args.scope)) } : {};
    const kind = args.kind === 'bool' ? 'bool' : 'number';
    if (/\.capture\.json$/i.test(file)) {
      if (args.unit !== 'ms') throw Error('Capture time unit must be ms');
      const capture = readCaptureFile(workspace, file);
      const { summary, events } = summarizeCapture(capture, String(args.variable), kind, Number(args['gap-ms']));
      return page(events, 'offline capture', { file, variable: args.variable, timeUnit: 'ms', summary, ...review() });
    }
    if (!/\.csv$/i.test(file)) throw Error('Expected time,signal,value CSV or .capture.json');
    const samples = signalSamples(readEvidenceRows(workspace, file), String(args.variable), kind,
      args.unit === 's' ? 's' : 'ms');
    const { summary, events } = summarizeSamples(samples, kind, Number(args['gap-ms']));
    return page(events, 'offline CSV', {
      file, variable: args.variable, inputTimeUnit: args.unit, timeUnit: 'ms', summary, ...review(),
    });
  }
  if (command === 'history')
    return page(readEvidenceRows(workspace, file), 'user export', { file, order: 'file order, time as supplied' });
  const engine = new ThreeWaySyncEngine(workspace);
  if (command === 'source') {
    const root = safeSourceRoot(workspace, engine.getSourceRoot());
    const lines = fs.readFileSync(safeFile(root, file), 'utf8').split(/\r\n?|\n/);
    const start = Number(args.start ?? 1);
    return page(
      lines
        .slice(start - 1)
        .map((text, i) => ({ line: start + i, text: text.slice(0, 1500), truncated: text.length > 1500 })),
      'saved ST',
      { file },
    );
  }
  if (command === 'libraries' || command === 'parameters') {
    const report = await engine.inspectProject('libraries', false, true);
    const section = report.sections.libraries;
    const rows = section.items;
    if (rows.some((r) => !Array.isArray(r.chain)))
      throw Error('Update and restart the workspace Bridge for nested library inspection.');
    const versions = new Map<string, Set<string>>();
    for (const r of rows) {
      if (!r.title || !r.version) continue;
      const key = [r.path, r.company, r.title].join(' / ');
      if (!versions.has(key)) versions.set(key, new Set());
      versions.get(key)!.add(String(r.version));
    }
    const versionReview = [...versions]
      .filter(([, set]) => set.size > 1)
      .map(([key, set]) => ({ key, versions: [...set] }));
    // Keep occurrences even when direct and nested references have the same version.
    type Evidence = {chain: unknown; version: unknown; referenceValue: string};
    const groups = new Map<string, Evidence[]>();
    for (const row of rows) {
      if (!Array.isArray(row.parameters)) continue;
      for (const p of row.parameters) {
        if (p?.status !== 'read' || p.referenceValue == null) continue;
        const key = [row.path, row.company, row.title || row.name, p.name].join(' / ');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push({chain: row.chain, version: row.version ?? null, referenceValue: p.referenceValue});
      }
    }
    const differences = [...groups].flatMap(([key, refs]) => {
      const values = [...new Set(refs.map(ref => ref.referenceValue))];
      if (values.length < 2) return [];
      return [{key, values, references: refs.slice(0, 8), referencesTruncated: refs.length > 8}];
    });
    // Prioritize the requested parameter even if the snapshot contains many differences.
    const relevant = differences.filter(d => !query || JSON.stringify(d).toLowerCase().includes(query));
    const valueReview = relevant.slice(0, 30);
    const result = rows.flatMap<Record<string, unknown>>((r) => {
      const { parameters, ...lib } = r;
      if (command === 'libraries') return [lib];
      return Array.isArray(parameters) && parameters.length
        ? parameters.map((parameter) => ({ ...lib, parameter }))
        : [{ ...lib, parameter: null }];
    });
    return page(result, report.source, {
      capturedAt: report.capturedAt,
      project: report.projectPath,
      coverage: section.status,
      issues: section.issues,
      manual: section.manual,
      versionReview,
      valueReview,
      valueReviewTruncated: relevant.length > valueReview.length,
      interpretation: 'Report each reference value with its dependency path. Compiled value unknown. Do not select a winner. Partial coverage can omit other references.',
      compiledValuesVerified: false,
    });
  }
  const units = workspaceIndex(workspace);
  const info = {
    files: units.length,
    issues: units.flatMap((u) => u.issues.map((issue) => ({ file: u.file, issue }))).slice(0, 25),
    limits:
      'Static candidates only. No execution evidence. Members and indices grouped by root. Aliases, pointers, external libraries and indirect calls may be incomplete.',
  };
  const result = (rows: unknown[], details: object = {}) => page(rows, 'saved ST', { ...info, ...details });
  const scope = String(args.scope ?? '');
  if (command === 'frames')
    return result(compareFrames(units, workspaceIndex(path.resolve(String(args.other)))));
  if (command === 'compare') {
    const other = workspaceIndex(path.resolve(String(args.other)));
    const left = new Map(units.map((u) => [u.file, u.hash])),
      right = new Map(other.map((u) => [u.file, u.hash]));
    return result(
      [...new Set([...left.keys(), ...right.keys()])]
        .filter((k) => left.get(k) !== right.get(k))
        .map((file) => ({
          file,
          change: !left.has(file) ? 'only-other' : !right.has(file) ? 'only-current' : 'content-changed',
        })),
    );
  }
  if (command === 'calls') return result(callChain(units, String(args.entry), depth));
  if (command === 'can') return result(frameCandidates(units));
  const declarations = units.flatMap((u) => u.declarations);
  if (command === 'io' || command === 'execution') {
    const key = command === 'io' ? 'io' : 'tasks';
    const report = await engine.inspectProject(key, true);
    const section = report.sections[key];
    const rows = section.items.flatMap<Record<string, unknown>>((r) => {
      if (key === 'io') {
        const variable = String(r.variable || '').toUpperCase();
        const address = String(r.manual_iec_address || '').toUpperCase();
        const candidates = declarations.filter(
          (d) =>
            [d.name, d.object + '.' + d.name].some((n) => n.toUpperCase() === variable) ||
            (address && d.address?.toUpperCase() === address),
        );
        return [{ ...r, candidates: candidates.slice(0, 10), matches: candidates.length }];
      }
      const programs = Array.isArray(r.programCandidates) ? r.programCandidates : [];
      if (!programs.length) return [{ ...r, entry: null }];
      return programs.map(({ call, paths }, i) => {
        const entry = paths?.length === 1 && units.some((u) => u.file === paths[0]) ? paths[0] : null;
        const calls = entry ? callChain(units, entry, depth) : [];
        return {
          task: r.path,
          order: i + 1,
          call,
          entry,
          calls: calls.slice(0, 30),
          limited: calls.length > 30,
        };
      });
    });
    return page(rows, 'IDE configuration and saved ST', {
      ...info,
      coverage: section.status,
      configurationAt: report.capturedAt,
      issues: section.issues,
    });
  }
  if (command === 'defaults')
    return result(
      declarations
        .filter((d) => d.parameterList)
        .map((d) => ({
          ...d,
          initial: /password|secret|token|credential|key|passwd|pwd/i.test(d.name) ? 'redacted' : d.initial,
          compiledValue: null,
        })),
    );
  if (command === 'variables')
    return result(declarations.filter((d) => !scope || scope === d.file || scope === d.object));
  if (command === 'addresses') {
    const addresses = declarations.filter((d) => d.address && !d.address.includes('*'));
    const counts = new Map<string, number>();
    for (const d of addresses)
      counts.set(d.address.toUpperCase(), (counts.get(d.address.toUpperCase()) || 0) + 1);
    return result(addresses.map((d) => ({ ...d, repeated: counts.get(d.address.toUpperCase())! > 1 })));
  }
  const { items, status, ...details } = traceIndex(
    units,
    String(args.variable),
    scope,
    command === 'references' ? 'references' : String(args.direction ?? 'upstream'),
    depth,
  );
  return result(items, { resolution: status, ...details });
}
