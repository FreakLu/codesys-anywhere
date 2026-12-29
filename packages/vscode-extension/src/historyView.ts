import * as vscode from 'vscode';
import {randomBytes} from 'node:crypto';
import path from 'node:path';
import {ThreeWaySyncEngine} from '@codesys-anywhere/core';
import {readHistory,readBlob,RecordEntry} from './history';
import {tr} from './ui/language';
import {esc} from './ui/telemetryRenderer';

function track(kind:RecordEntry['kind']) {
  const out = kind === 'VS Code → CODESYS';
  const incoming = kind === 'CODESYS → VS Code' || kind === 'Initial export';
  const both = kind === 'Automatic merge' || kind === 'Mixed sync';
  const glyph = out ? 'M14 8l4 4-4 4' : incoming ? 'M20 8l-4 4 4 4'
    : both ? 'M13 8l8 8m0-8-8 8' : kind === 'Conflict resolved' ? 'M13 12l3 3 5-6' : '';
  return `<svg width="36" height="24" aria-hidden="true" stroke="currentColor" fill="none">
    <path opacity=".42" d="M5 0v24M29 0v24"/>
    <path d="M8 12h4m10 0h4${out || incoming ? ' M12 12h10' : ''}"/>
    <circle cx="5" cy="12" r="2.25" fill="${out || both ? 'currentColor':'var(--bg)'}"/>
    <circle cx="29" cy="12" r="2.25" fill="${incoming || both ? 'currentColor':'var(--bg)'}"/>
    <path d="${glyph}" stroke-width="1.5"/></svg>`;
}

function row(r:RecordEntry) {
  const time = new Date(r.time);
  const kind = tr(r.kind);
  const count = r.files.length + ' ' + tr('ST files');
  const title = [time.toLocaleString(),kind,count,'+'+r.files.reduce((a,f)=>a+f.added,0)+
    ' −'+r.files.reduce((a,f)=>a+f.removed,0),tr('Baseline recorded')+' · '+r.sha].join('\n');
  const label = r.files.length === 1 ? path.posix.basename(r.files[0].file) : kind+' · '+count;
  return `<details id="${r.sha}"><summary title="${esc(title)}" aria-label="${esc(title+' '+label)}">
    ${track(r.kind)}<span>${esc(label)}</span><time>${time.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hour12:false})}</time></summary>
    ${r.files.map((f,i)=>`<button data-file="${i}" title="${esc(f.file)}"><span>${esc(path.posix.basename(f.file))}</span>+${f.added} −${f.removed}</button>`).join('')}</details>`;
}

export const historyCss = `
      summary,button{display:flex;align-items:center;gap:6px;cursor:pointer;padding:0 10px 0 8px}
      button{background:none;border:none;color:inherit;font:inherit;width:100%;padding-left:50px;height:24px}
      span{flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;text-align:left}
      svg{color:var(--vscode-charts-blue);flex:none;overflow:visible}
      @media(forced-colors:none){circle[fill="currentColor"]{filter:drop-shadow(0 0 2px color-mix(in srgb,currentColor 42%,transparent))}}
      time,header{color:var(--vscode-descriptionForeground);font-variant-numeric:tabular-nums}
      header{padding:3px 9px;font-size:.92em}
      summary:hover,button:hover{background:var(--vscode-list-hoverBackground)}
      summary:focus-visible,button:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:-1px}
      details[open] summary{background:var(--vscode-list-inactiveSelectionBackground);color:var(--vscode-list-inactiveSelectionForeground)}
`;

export class HistoryView implements vscode.WebviewViewProvider {
  private view?:vscode.WebviewView;
  private revision?:string;
  private records:RecordEntry[] = [];
  private blobs = new Map<string,string>();
  constructor(private engine:()=>ThreeWaySyncEngine|null, context:vscode.ExtensionContext) {
    context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider('codesys-baseline',{
      provideTextDocumentContent:uri=>{
        const root = this.blobs.get(uri.query);
        return root ? readBlob(root,uri.query) : '';
      }
    }));
  }

  resolveWebviewView(view:vscode.WebviewView) {
    this.view = view;
    view.webview.options = {enableScripts:true,localResourceRoots:[]};
    view.onDidDispose(()=>{ if (view===this.view) this.view=undefined; });
    view.onDidChangeVisibility(()=>void this.refresh(true));
    view.webview.onDidReceiveMessage(({sha,index})=>this.open(sha,index));
    void this.refresh(true);
  }

  async open(sha:string,index:number) {
      const file = this.records.find(r=>r.sha===sha)?.files[index];
      const engine = this.engine();
      if (!file || !engine || !Number.isInteger(index)) return;
      const uri = (id:string) => {
        this.blobs.set(id,engine.workspaceRoot);
        return vscode.Uri.from({scheme:'codesys-baseline',path:'/'+file.file,query:id});
      };
      await vscode.commands.executeCommand('vscode.diff',uri(file.before),uri(file.after),
        path.basename(file.file)+' · '+sha.slice(0,8));
  }

  private rendered?:string|null;
  private embedded?: (html:string)=>void;
  embed(update?: (html:string)=>void) {
    this.embedded = update;
    if (update) void this.refresh(this.rendered===null,true);
  }

  async refresh(force=false,replay=false) {
    const view = this.view;
    const engine = this.engine();
    if ((!view?.visible && !this.embedded) || !engine) return;
    const revision = JSON.stringify([engine.workspaceRoot,engine.getConfig().sourceDir,engine.getState().baseCommitSha]);
    if (!force && this.revision===revision) {
      if (replay && this.rendered) this.embedded?.(this.rendered);
      return;
    }
    this.rendered=undefined;
    this.revision=revision;
    const nonce=randomBytes(16).toString('hex');
    try {
      const records = engine.gitStore.hasBaseline() ? await readHistory(engine.workspaceRoot,engine.getConfig().sourceDir) : [];
      if (view!==this.view || revision!==this.revision) return;
      this.records = records;
      const content = `<header>${records.length?'VS Code · CODESYS':tr('ST changes appear after sync.')}</header>
      ${records.map(row).join('')}
`;
      this.rendered=content;
      this.embedded?.(content);
      if (!view?.visible) return;
      view.webview.html = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
      <style nonce="${nonce}">
      body{--bg:var(--vscode-sideBar-background);padding:0;font:var(--vscode-font-size) var(--vscode-font-family)}
      ${historyCss}
      </style></head><body>${content}
      <script nonce="${nonce}">
      const api=acquireVsCodeApi();
      for(const d of document.querySelectorAll('details')){
        d.open=!!api.getState()?.includes(d.id);
        d.ontoggle=()=>api.setState([...document.querySelectorAll('details[open]')].map(x=>x.id));
      }
      for(const b of document.querySelectorAll('button')) b.onclick=()=>api.postMessage({sha:b.parentElement.id,index:Number(b.dataset.file)});
      </script></body></html>`;
    } catch {
      if (view!==this.view || revision!==this.revision) return;
      const message = esc(tr('History unavailable. Check Git and reopen this view.'));
      this.rendered=null;
      this.embedded?.(message);
      if (view?.visible) view.webview.html=message;
    }
  }
}
