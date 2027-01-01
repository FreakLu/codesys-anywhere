import * as vscode from 'vscode';
import fs from 'node:fs';
import path from 'node:path';
import { readCaptureFile, recordingFolder, safeFile, recordingTarget, recordingPlayback, captureSignalNames, watchSignals } from '@codesys-anywhere/core';
import { sampleChartHtml } from './ui/sampleChart';
import { tr } from './ui/language';

/** Playback is local. Show a frame only after its recorded read completed. */
export function watchReplay(input:unknown) {
  const replay=recordingPlayback(input);
  if(!replay.full.capture.receivedFrames) throw Error(tr('No samples in this file.'));
  return replay;
}

const lastKey='watch.lastReplay';
const titleKey=(file:string)=>'watch.title.'+file;
type Entry=vscode.QuickPickItem & {file:string;time:number;stamp:number};

async function recordings(workspace:string, state:vscode.Memento) {
  if(!fs.existsSync(path.join(workspace,'.codesys-anywhere','evidence'))) return [];
  const dir=recordingFolder(workspace);
  const items:Entry[]=[];
  const buttons=['Rename recording','Export CSV','Delete recording'].map((label,i)=>({
    iconPath:new vscode.ThemeIcon(['edit','export','trash'][i]),tooltip:tr(label),
  }));
  const last=state.get<string>(lastKey);
  for(const entry of await fs.promises.readdir(dir,{withFileTypes:true})) {
    const file=entry.name;
    if(!entry.isFile() || !/\.capture\.json$/i.test(file)) continue;
    try {
      const source=safeFile(dir,file,/\.capture\.json$/i);
      const stamp=(await fs.promises.stat(source)).mtimeMs;
      // New files store all list metadata before the sample array. Do not
      // decode thirty minutes of observations just to open the chooser.
      const handle=await fs.promises.open(source,'r');
      let header;
      try {
        const {buffer,bytesRead}=await handle.read(Buffer.alloc(16384),0,16384,0);
        const prefix=buffer.toString('utf8',0,bytesRead);
        const pos=prefix.indexOf(',"rows":');
        header=prefix.startsWith('{"format":"watch-v1",') && pos>0 ?
          JSON.parse(prefix.slice(0,pos)+'}') : readCaptureFile(workspace,file);
      } finally {await handle.close()}
      const names=header.signals ? watchSignals(header.signals).map(s=>s.name) : captureSignalNames(header);
      const duration=Number(header.elapsedMs??header.durationMs);
      if(!names.length||!Number.isFinite(duration)||duration<0) continue;
      const time=Date.parse(header.recordedAt)||stamp;
      const project=typeof header.project==='string' ? path.win32.basename(header.project) : '';
      const label=state.get<string>(titleKey(file)) || project || file;
      const seconds=Math.floor(duration/1000);
      const durationText=seconds<60 ? (duration/1000)+' s' : Math.floor(seconds/60)+' min '+seconds%60+' s';
      const target=recordingTarget(header);
      const description=[target==='device' ? 'PLC' : target==='simulation' ? tr('Simulation') : '',last===file?'$(history) '+tr('Last opened'):'',new Date(time).toLocaleString(),durationText].filter(Boolean).join(' · ');
      items.push({file,time,stamp,label,description,buttons,detail:[project!==label?project:'',names.length+' '+tr('variables'),
        names.join(', ')].filter(Boolean).join(' · ')});
    } catch { /* One invalid or concurrently removed file must not block other recordings. */ }
  }
  return items.sort((a,b)=>b.time-a.time);
}

function choose(items:Entry[]) {
  return new Promise<{entry:Entry; action:number}|undefined>(resolve=>{
    const picker=vscode.window.createQuickPick<Entry>();
    picker.title=tr('Watch recordings')+' · '+items.length;
    picker.placeholder=tr('Filter by project, variable or date');
    picker.matchOnDescription=picker.matchOnDetail=true;
    picker.items=items;
    picker.onDidAccept(()=>{
      const entry=picker.selectedItems[0]??picker.activeItems[0];
      if(entry){ resolve({entry,action:-1}); picker.hide(); }
    });
    picker.onDidTriggerItemButton(({item,button})=>{
      const action=item.buttons!.indexOf(button);
      if(action>=0){ resolve({entry:item,action});picker.hide(); }
    });
    picker.onDidHide(()=>{resolve(undefined);picker.dispose()});
    picker.show();
  });
}

async function exportRecording(workspace:string,file:string) {
  const {series}=watchReplay(readCaptureFile(workspace,file)).full;
  const uri=await vscode.window.showSaveDialog({defaultUri:vscode.Uri.file(
    path.join(workspace,file.replace(/\.capture\.json$/i,'.csv'))),filters:{CSV:['csv']}});
  if(!uri) return;
  if(uri.scheme!=='file'||!uri.fsPath.toLowerCase().endsWith('.csv')) throw Error(tr('Choose a new local CSV file.'));
  const lines=['time,signal,value'];
  for(let i=0;i<series[0].points.length;i++) for(const {name,points} of series)
    lines.push([points[i].timeMs,name,points[i].value??''].join(','));
  await fs.promises.writeFile(uri.fsPath,lines.join('\n')+'\n',{flag:'wx',mode:0o600});
  void vscode.window.showInformationMessage(tr('Watch history exported')+' · '+uri.fsPath);
}

async function manageRecordings(workspace:string,state:vscode.Memento) {
  while(true) {
    const items=await recordings(workspace,state);
    if(!items.length) {
      void vscode.window.showInformationMessage(tr('No Watch recordings in this workspace.'));
      return;
    }
    const chosen=await choose(items);
    if(!chosen) return;
    const {entry,action}=chosen;
    const {file,label,stamp}=entry;
    if(action===-1) return entry;
    if(action===0) {
      const name=await vscode.window.showInputBox({title:tr('Rename recording'),value:label,
        validateInput:s=>s.trim().length>0 && s.length<=100 ? undefined : tr('Enter 1–100 characters.')});
      if(name) await state.update(titleKey(file),name.trim());
    } else if(action===1) {
      await exportRecording(workspace,file);
    } else if(action===2 && vscode.workspace.isTrusted) {
      const remove=tr('Delete');
      if(await vscode.window.showWarningMessage(tr('Delete recording')+' · '+label+'?',
        {modal:true,detail:file+'\n'+entry.description+'\n'+entry.detail},remove)!==remove) continue;
      const source=safeFile(recordingFolder(workspace),file,/\.capture\.json$/i);
      if(fs.statSync(source).mtimeMs!==stamp) throw Error(tr('Recording changed. Reopen Replay.'));
      await vscode.workspace.fs.delete(vscode.Uri.file(source),{useTrash:true});
      await state.update(titleKey(file),undefined);
      if(state.get(lastKey)===file) await state.update(lastKey,undefined);
      if(items.length===1) return;
    }
  }
}

export async function openWatchReplay(workspace: string | null,state:vscode.Memento) {
  if (!workspace) return vscode.window.showInformationMessage(tr('Open a single workspace folder per window.'));
  const title = tr('Watch replay');
  try {
    const entry=await manageRecordings(workspace,state);
    if(!entry) return;
    const {file,label,time}=entry;
    const replay=watchReplay(readCaptureFile(workspace,file));
    await state.update(lastKey,file);
    const panel = vscode.window.createWebviewPanel('codesysAnywhere.watchReplay', title,
      vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let start = 0, pausedAt: number | undefined;
    // Wake for the next completed read, not for duplicate 100 ms snapshots.
    const tick = (initial = false) => {
      timer = undefined;
      if (!panel.visible || pausedAt !== undefined) return;
      const playbackMs = initial ? 0 : performance.now() - start;
      const value = replay.at(playbackMs);
      void panel.webview.postMessage({ type: 'preview', value, playbackMs });
      if (value !== replay.full) {
        const due = start + replay.next(playbackMs);
        timer = setTimeout(() => tick(), Math.max(1, Math.ceil(due - performance.now())));
      }
    };
    panel.onDidChangeViewState(() => {
      if (panel.visible && start && !timer) tick();
    });
    const listener = panel.webview.onDidReceiveMessage(message => {
      if(message?.type==='overview' || (message?.type==='ready' && replay.full.capture.durationMs>10000)) {
        clearTimeout(timer);
        timer=pausedAt=undefined;
        start=0;
        void panel.webview.postMessage({type:'preview',value:replay.full,playbackMs:replay.full.capture.elapsedMs});
        return;
      }
      if (message?.type === 'pause' && start && pausedAt === undefined) {
        clearTimeout(timer);
        timer = undefined;
        pausedAt = Math.min(performance.now() - start, replay.full.capture.elapsedMs);
        return;
      }
      if (message?.type === 'resume' && pausedAt !== undefined) {
        start = performance.now() - pausedAt;
        pausedAt = undefined;
        tick();
        return;
      }
      if (message?.type !== 'ready' && message?.type !== 'replay') return;
      pausedAt = undefined;
      clearTimeout(timer);
      start = performance.now();
      tick(true);
    });
    panel.onDidDispose(() => { clearTimeout(timer); listener.dispose(); });
    panel.webview.html = sampleChartHtml(label+' · '+new Date(time).toLocaleString(), replay.full.series.map(({ name, kind }) =>
      ({ name, kind, points: [] })), replay.full.gapMs, replay.full.capture, true, true, true, false, false, replay.target);
  } catch (e) {
    void vscode.window.showErrorMessage(title + ' · ' + (e instanceof Error ? e.message : String(e)));
  }
}
