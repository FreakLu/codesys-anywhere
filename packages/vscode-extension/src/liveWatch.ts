import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { WatchRecorder, loadWorkspaceConfig, editorCandidates, safeFile, searchWatchVariables, variableLine, WatchVariable, FileQueueTransport, liveWatchSession, summarizeSamples, WatchConnectionError, WatchRange } from '@codesys-anywhere/core';
import { sampleChartHtml } from './ui/sampleChart';
import { tr } from './ui/language';

type WatchClient = Awaited<ReturnType<typeof liveWatchSession>>;

type HistoryWindow = Awaited<ReturnType<WatchClient['history']>>;

/** Work on the displayed snapshot, even if the live selection has already changed. */
async function findEvent(snapshot: HistoryWindow) {
  const title = tr('Find event');
  const options = snapshot.series.map(series => ({label: series.name, description: series.iecType, series}));
  const selected = options.length === 1 ? options[0] : await vscode.window.showQuickPick(options, {title});
  if (!selected) return;
  const {name, kind, points} = selected.series;
  const {events, summary} = summarizeSamples(points, kind, snapshot.gapMs);
  const items = events.reverse().map(event => {
    const gap = event.kind === 'gap';
    const from = gap ? event.previousValidMs ?? snapshot.startMs : event.afterMs;
    const to = gap ? event.nextValidMs ?? snapshot.endExclusiveMs : event.byMs;
    const label = gap ? tr(event.missing ? 'Missing samples' : 'Sampling delay') :
      tr(event.kind === 'rising' ? 'Rising edge' : 'Falling edge');
    return {label, description: from/1000 + ' – ' + to/1000 + ' s', from, to,
      time: gap ? event.nextValidMs ?? event.previousValidMs ?? points[0].timeMs : event.byMs};
  });
  if (summary.numeric) {
    for (const [label, point] of [[tr('Minimum'), summary.numeric.min], [tr('Maximum'), summary.numeric.max]] as const) {
      if (point) items.unshift({label: label + ' · ' + point.value, description: point.timeMs/1000 + ' s',
        from: point.timeMs, to: point.timeMs, time: point.timeMs});
    }
  }
  if (!items.length) {
    void vscode.window.showInformationMessage(tr('No events in this interval.'));
    return;
  }
  const event = await vscode.window.showQuickPick(items, {title: title + ' · ' + name, matchOnDescription: true});
  if (event) return {type: 'locate', lane: options.indexOf(selected), time: event.time,
    from: event.from, to: event.to};
}

async function reviewHistory(client: WatchClient, workspace: string, signal: AbortSignal, paused?: WatchRange) {
  const duration = paused ? {seconds: 1800} : await vscode.window.showQuickPick([1, 5, 15, 30].map(minutes => ({
    label: minutes + ' min', seconds: minutes * 60,
  })), { title: tr('Watch history'), placeHolder: tr('Review recent samples while monitoring continues') });
  if (!duration || signal.aborted) return;
  const window = await vscode.window.withProgress({
    location: vscode.ProgressLocation.Window, title: tr('Loading Watch history…'),
  }, () => client.history(duration.seconds, signal, paused));
  if (signal.aborted) return;
  if (paused && window.truncated)
    void vscode.window.showWarningMessage(tr('Only the retained part of this interval is available.'));
  const title = tr(paused ? 'Review pause' : 'Watch history');
  const view = vscode.window.createWebviewPanel('codesysAnywhere.watchHistory', title,
    vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [] });
  const range = window.startMs/1000 + ' – ' + window.endExclusiveMs/1000 + ' s · ' +
    tr('Missed') + ' ' + window.missedSlots;
  view.webview.onDidReceiveMessage(async event => {
    try {
      if (event?.type === 'findEvent') {
        const target = await findEvent(window);
        if (target && view.visible) await view.webview.postMessage(target);
        return;
      }
      if (event?.type !== 'export') return;
      const file = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.join(workspace, 'Watch-' + Date.now() + '.csv')),
        filters: { CSV: ['csv'] },
      });
      if (!file) return;
      if (file.scheme !== 'file' || !file.fsPath.toLowerCase().endsWith('.csv'))
        throw Error(tr('Choose a new local CSV file.'));
      const lines = ['time,signal,value'];
      for (let i = 0; i < window.series[0].points.length; i++) {
        for (const {name, points} of window.series) {
          const {timeMs, value} = points[i];
          lines.push([timeMs, name, value ?? ''].join(','));
        }
      }
      await writeFile(file.fsPath, lines.join('\n') + '\n', {flag:'wx'});
      void vscode.window.showInformationMessage(tr('Watch history exported') + ' · ' + file.fsPath);
    } catch (error) {
      void vscode.window.showErrorMessage(String(error));
    }
  });
  view.webview.html = sampleChartHtml(range, window.series, window.gapMs, undefined,
    false, false, false, false, true);
}

function watchError(error: unknown) {
  const code = error instanceof Error ? error.message : String(error);
  if (code === 'WATCH_VALUE_UNAVAILABLE') return tr('CODESYS still has no monitoring value after 2 s. Use Choose variables to retry or change the selection.');
  if (code === 'AGENT_TIMEOUT') return tr('Watch did not receive a reply. Check the target status and reopen Live Watch.');
  return String(error);
}

type EditorFrame={session:string;time:number;values:Record<string,number|boolean>};
let latest:EditorFrame|undefined;
export function liveEditorFrame() {
  return running && current ? latest : undefined;
}

let running = false;
let choosing = false;
let current: vscode.WebviewPanel | undefined;

export function closeLiveWatch() { current?.dispose(); }
let remembered = { session: '', names: [] as string[] };
let released = Promise.resolve();

// Closing the tab releases its subscription. This command also closes the current reader.
export async function endWatchSession(workspace: string | null) {
  if (choosing) return;
  if (!workspace) return vscode.window.showInformationMessage(tr('Open a single workspace folder per window.'));
  if (!vscode.workspace.isTrusted) return vscode.window.showWarningMessage(tr('Simulation Watch requires a trusted workspace.'));
  choosing = true;
  try {
    const client = await liveWatchSession(workspace, false);
    current?.dispose();
    await released;
    await client.end();
    void vscode.window.showInformationMessage(tr('Watch session ended'));
  } catch (error) {
    void vscode.window.showErrorMessage(String(error));
  } finally {
    choosing = false;
  }
}

async function prepareLiveWatch(workspace: string) {
  const connect = () => vscode.window.withProgress({
    location: vscode.ProgressLocation.Window,
    title: tr('Preparing Live Watch…'),
  }, () => liveWatchSession(workspace));
  const check = tr('Check Bridge');
  try {
    return await connect();
  } catch (error) {
    if (!(error instanceof WatchConnectionError)) throw error;
    if (error.code === 'SELECTION_CANCELLED') return;
    if (error.code === 'LOCAL_APPROVAL_REQUIRED') {
      await vscode.commands.executeCommand('codesysAnywhere.communicationInfo');
      return;
    }
    if (error.code === 'SIMULATION_REQUIRED') throw Error(tr('A verified RUN session is required to monitor variables.'));
    if (error.code === 'WATCH_UNSUPPORTED') {
      const choice = await vscode.window.showWarningMessage(tr('Live Watch needs the updated interactive Bridge.'), check);
      if (choice === check) await vscode.commands.executeCommand('codesysAnywhere.checkUpdateBridge', 'watch');
      return;
    }
    if (error.code === 'BRIDGE_OFFLINE') {
      const launch = tr('Start interactive Bridge');
      const choice = await vscode.window.showInformationMessage(
        tr('No Bridge is connected. Starting one opens a new IDE. To use an existing IDE, load the workspace Bridge there once.'),
        launch, check);
      if (choice === check) await vscode.commands.executeCommand('codesysAnywhere.checkUpdateBridge', 'watch');
      if (choice !== launch) return;
      await vscode.commands.executeCommand('codesysAnywhere.launchDaemon', 'interactive');
    } else if (!['NO_PROJECT_OPEN','LOGIN_NOT_UNIQUE','PROGRAM_NOT_RUNNING_OR_STALE'].includes(error.code)) {
      throw error;
    }
    return vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, cancellable: true,
      title: tr('Waiting for you to open the saved project and verify RUN in CODESYS…'),
    }, async (_progress, token) => {
      const bridge = new FileQueueTransport(workspace);
      const until = performance.now() + 120000;
      while (!token.isCancellationRequested && performance.now() < until) {
        const beat = bridge.getHeartbeat();
        if (!beat || !beat.capabilities?.some(c=>c==='simulation_watch_v1'||c==='online_watch_v1'))
          throw Error(tr('Live Watch needs the updated interactive Bridge.'));
        if (beat.projectOpen && beat.plcOnline === true && beat.projectDirty === false) {
          try { return await connect(); }
          catch (cause) {
            if (!(cause instanceof WatchConnectionError)) throw cause;
            if (cause.code === 'SELECTION_CANCELLED') return;
            if (cause.code !== 'PROGRAM_NOT_RUNNING_OR_STALE') throw cause;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      if (!token.isCancellationRequested) throw Error(tr('Check that the target is running and its project is saved.'));
    });
  }
}

async function revealVariable(workspace:string, v:WatchVariable) {
  if(!v.sourceFile) return;
  const file=safeFile(workspace,v.sourceFile);
  const doc=await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const line=variableLine(doc.getText(),v.name.split('.').at(-1)!.split('[')[0]);
  const selection=line ? doc.lineAt(line-1).range : undefined;
  await vscode.window.showTextDocument(doc,{preview:true,selection});
}

function pickVariables(workspace:string, catalog:WatchVariable[], previous:string[]) {
  const jump=new vscode.ThemeIcon('go-to-file');
  const items=catalog.map(v=>({label:v.name,description:v.kind,detail:v.sourceFile || v.declaration,
    buttons:v.sourceFile?[{iconPath:jump,tooltip:tr('Open declaration')}]:[],variable:v}));
  return new Promise<string[]|undefined>(resolve=>{
    const picker=vscode.window.createQuickPick<typeof items[number]>();
    picker.title=tr('Live Watch');
    picker.placeholder=tr('Search variables or paste a path · Space to select · Enter to monitor');
    picker.canSelectMany=true;
    picker.matchOnDescription=true;
    picker.matchOnDetail=true;
    picker.ignoreFocusOut=true;
    picker.items=items;
    picker.selectedItems=items.filter(item=>previous.includes(item.label));
    picker.onDidTriggerItemButton(({item})=>void revealVariable(workspace,item.variable).catch(err=>vscode.window.showErrorMessage(String(err))));
    picker.onDidAccept(()=>{
      const names=new Set(picker.selectedItems.map(i=>i.label));
      const typed=picker.value.trim().toLowerCase();
      const exact=typed && catalog.find(v=>v.name.toLowerCase()===typed);
      if(exact) names.add(exact.name);
      else if(!names.size && picker.activeItems[0]) names.add(picker.activeItems[0].label);
      if(!names.size || names.size>8) {
        void vscode.window.showWarningMessage(tr('Select 1–8 variables'));
        return;
      }
      resolve([...names]);
      picker.hide();
    });
    picker.onDidHide(()=>{resolve(undefined);picker.dispose()});
    picker.show();
  });
}

export async function openLiveWatch(workspace: string | null, fromEditor = false,
  add?:{session:string;name:string}) {
  if (choosing) return;
  if (!workspace) return vscode.window.showInformationMessage(tr('Open a single workspace folder per window.'));
  if (!vscode.workspace.isTrusted) return vscode.window.showWarningMessage(tr('Simulation Watch requires a trusted workspace.'));
  const editor=fromEditor ? vscode.window.activeTextEditor : undefined;
  const range=editor && (editor.selection.isEmpty ? editor.document.getWordRangeAtPosition(
    editor.selection.active,/[a-zA-Z_]\w*(?:[ \t]*\[[ \t]*-?\d+[ \t]*\])?(?:[ \t]*\.[ \t]*[a-zA-Z_]\w*(?:[ \t]*\[[ \t]*-?\d+[ \t]*\])?)*/) : editor.selection);
  const word=range && editor?.document.getText(range).trim();
  const file=editor && path.relative(workspace,editor.document.uri.fsPath).split(path.sep).join('/');
  if(fromEditor && (!word || !file || file.startsWith('..') || path.isAbsolute(file) || !/\.st$/i.test(file)))
    return vscode.window.showWarningMessage(tr('Select a variable in a workspace ST file.'));
  choosing = true;
  try {
    const client = fromEditor || add ? await liveWatchSession(workspace,!add) : await prepareLiveWatch(workspace);
    if (!client) return;
    const available = new Set(client.signals.map(v=>v.name));
    const previous = remembered.session === client.session ? remembered.names.filter(n=>available.has(n)) : [];
    let requested:string[]|undefined;
    if(add) {
      if(add.session!==client.session || !client.signals.some(v=>v.name===add.name))
        throw Error(tr('Watch session changed. Reopen Live Watch.'));
      requested=[...new Set([...previous,add.name])];
    } else if(word && file) {
      const matches=editorCandidates(client.signals,word,file);
      if(!matches.length) return vscode.window.showWarningMessage(tr('No readable instance matches this variable.')+' '+word);
      // A unique suffix from a different file can still refer to an unrelated local.
      const resolved=matches.length===1 && (matches[0].name.toLowerCase()===word.toLowerCase() ||
        (matches[0].sourceFile===file && matches[0].name.toLowerCase().endsWith('.'+word.toLowerCase())));
      const selected=resolved ? matches[0].name :
        (await vscode.window.showQuickPick(matches.map(v=>({label:v.name,description:v.kind,detail:v.sourceFile})),
          {title:tr('Choose a runtime instance'),matchOnDetail:true}))?.label;
      if(!selected) return;
      requested=[...new Set([...previous,selected])];
    } else requested=await pickVariables(workspace,client.signals,previous);
    if(!requested) return;
    if(!requested.length || requested.length>8) return vscode.window.showWarningMessage(tr('Select 1–8 variables'));
    const names=requested;
    const choice=names.map(name=>client.signals.find(v=>v.name===name)!);
    if (current && running && previous.length === names.length && names.every(n => previous.includes(n))) {
      current.reveal();
      return;
    }
    current?.dispose();
    await released;
    remembered = { session: client.session, names };
    const panel = vscode.window.createWebviewPanel('codesysAnywhere.liveWatch', tr('Live Watch')+(client.target==='device'?' · PLC':''),
      vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: true });
    current = panel;
    latest=undefined;
    running = true;
    const controller = new AbortController();
    const project=loadWorkspaceConfig(workspace).projectFile;
    const autoSave=()=>vscode.workspace.getConfiguration('codesysAnywhere').get<boolean>('autoSaveWatchRecordings',true);
    let recorder=autoSave() ? new WatchRecorder(choice,project,client.target) : undefined;
    let finalized=false;
    const finishRecording=()=>{
      if(finalized) return;
      finalized=true;
      try {
        if(autoSave() && recorder?.save(workspace))
          vscode.window.setStatusBarMessage('$(history) '+tr('Watch saved to Replay'),5000);
      } catch(error) {
        void vscode.window.showErrorMessage(tr('Could not save Watch recording.')+' '+String(error));
      } finally {recorder=undefined;}
    };
    let started = false;
    let last: object | undefined;
    const send = (message: object) => {
      last = message;
      if (current === panel && panel.visible) void panel.webview.postMessage(message);
    };
    panel.onDidDispose(() => {
      controller.abort();
      finishRecording();
      if (current === panel) current = undefined;
    });
    panel.onDidChangeViewState(() => { if (last) send(last); });
    let loading = false;
    const report = (error: unknown) => {
      if (current === panel && !controller.signal.aborted) void vscode.window.showErrorMessage(watchError(error));
    };
    panel.webview.onDidReceiveMessage(async event => {
      if (current!==panel) return;
      if (event?.type === 'stop') return panel.dispose();
      if (event?.type === 'edit') return openLiveWatch(workspace);
      if (controller.signal.aborted) return;
      if(event?.type==='lookup' && typeof event.query==='string' && event.query.length<=256) {
        const hits=searchWatchVariables(client.signals,event.query);
        await panel.webview.postMessage({type:'matches',query:event.query,total:hits.length,
          items:hits.slice(0,30).map(v=>({...v,selected:names.includes(v.name)}))});
        return;
      }
      if(event?.type==='exact' && typeof event.name==='string') {
        const matches=editorCandidates(client.signals,event.name,'');
        if(matches.length===1) return openLiveWatch(workspace,false,{session:client.session,name:matches[0].name});
        return;
      }
      if(event?.type==='source' || event?.type==='add') {
        const selected=client.signals.find(v=>v.name===event.name);
        if(!selected) return;
        if(event.type==='source') return revealVariable(workspace,selected).catch(report);
        return openLiveWatch(workspace,false,{session:client.session,name:selected.name});
      }
      if (event?.type === 'history' && !loading) {
        loading = true;
        try { await reviewHistory(client, workspace, controller.signal, event.range); }
        catch (error) {
          report(error instanceof Error && error.message === 'WATCH_HISTORY_EXPIRED'
            ? tr('This interval has expired from Watch history.') : error);
        }
        finally { loading = false; }
        return;
      }
      if (event?.type !== 'ready' || started) return;
      started = true;
      // Apply the user preference only to this subscription. Serialize rapid settings changes.
      let sharing = Promise.resolve();
      const syncSharing = () => {
        sharing = sharing.then(async () => {
          if (controller.signal.aborted) return;
          const enabled = vscode.workspace.getConfiguration('codesysAnywhere').get<boolean>('shareWatchHistory', true);
          await client.share(enabled);
        }).catch(error => {
          report(error);
          controller.abort();
        });
        return sharing;
      };
      let settings: vscode.Disposable | undefined;
      released = client.monitor(names, controller.signal, value => {
        if(current===panel) {
          const values:EditorFrame['values']={};
          for(const s of value.series) {
            const point=s.points.at(-1);
            if(point && point.value!==null) values[s.name]=point.value;
          }
          latest={session:client.session,time:Date.now(),values};
        }
        send({ type: 'preview', value });
      }, () => {
        settings = vscode.workspace.onDidChangeConfiguration(change => {
          if (change.affectsConfiguration('codesysAnywhere.shareWatchHistory')) void syncSharing();
          if (change.affectsConfiguration('codesysAnywhere.autoSaveWatchRecordings')) {
            if(!autoSave()) recorder=undefined;
            else recorder ??= new WatchRecorder(choice,project,client.target,'nextSlot');
          }
        });
        return syncSharing();
      },(offset,capture)=>recorder?.append(offset,capture))
        .then(() => send({ type: 'end', text: tr('Watch stopped') }))
        .catch(error => send({ type: 'end', failed: !controller.signal.aborted,
          text: controller.signal.aborted ? tr('Watch stopped') : watchError(error) }))
        .finally(() => { settings?.dispose(); finishRecording(); if (current === panel) running = false; });
    });
    panel.webview.html = sampleChartHtml('', choice.map(s => ({
      name: s.name, kind: s.kind === 'BOOL' ? 'bool' : 'number', points: [],
    })), 375, undefined, true, true, false, true, false, client.target);
  } catch (error) {
    void vscode.window.showErrorMessage(watchError(error));
  } finally {
    choosing = false;
  }
}
