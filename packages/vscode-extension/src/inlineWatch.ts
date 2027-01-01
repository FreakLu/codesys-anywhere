import * as vscode from 'vscode';
import path from 'node:path';
import {liveWatchSession, watchReferences, watchScopes} from '@codesys-anywhere/core';
import {liveEditorFrame} from './liveWatch';
import {tr} from './ui/language';

/** Only decorate a saved, active ST buffer while the verified simulation is running. */
export class InlineWatch implements vscode.Disposable {
  private readonly decoration=vscode.window.createTextEditorDecorationType({
    after:{margin:'0 0 0 1.5em',color:new vscode.ThemeColor('editorCodeLens.foreground')},
  });
  private readonly status=vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right,101);
  private readonly subscriptions:vscode.Disposable[]=[];
  private readonly timer:ReturnType<typeof setInterval>;
  private client?:Awaited<ReturnType<typeof liveWatchSession>>;
  private editor?:vscode.TextEditor;
  private cache?:{file:string;version:number;scopes:ReturnType<typeof watchScopes>;refs:ReturnType<typeof watchReferences>};
  private choices=new Map<string,string>();
  private busy=false;
  private enabled=false;
  private epoch=0;
  private nextAttempt=0;

  constructor(private workspace:()=>string|null) {
    this.status.command='codesysAnywhere.inlineInstance';
    this.status.tooltip=tr('Choose inline Watch instance');
    const refresh=()=>{this.clear();void this.tick();};
    this.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(refresh),
      vscode.workspace.onDidChangeTextDocument(e=>{if(e.document===this.editor?.document) this.clear();}),
      vscode.workspace.onDidChangeConfiguration(e=>{if(e.affectsConfiguration('codesysAnywhere.inlineWatch')) refresh();}));
    this.timer=setInterval(()=>void this.tick(),1000);
  }

  enable(enabled:boolean) {
    this.enabled=enabled;
    this.clear();
    this.client=undefined;
    this.choices.clear();
    this.nextAttempt=0;
    if(enabled) void this.tick();
  }

  private clear() {
    this.epoch++;
    this.editor?.setDecorations(this.decoration,[]);
    this.editor=this.cache=undefined;
    this.status.hide();
  }

  async choose() {
    const cache=this.cache;
    if(!cache) return;
    const name=await vscode.window.showQuickPick([...cache.scopes.keys()],{title:tr('Choose inline Watch instance')});
    if(name && this.cache===cache) {
      this.choices.set(cache.file,name);
      this.clear();
      void this.tick();
    }
  }

  private async tick() {
    if(!this.enabled || this.busy || Date.now()<this.nextAttempt) return;
    const root=this.workspace(), editor=vscode.window.activeTextEditor, doc=editor?.document;
    if(!root || !editor || !doc || !vscode.workspace.isTrusted || doc.isDirty || doc.uri.scheme!=='file' ||
       !/\.st$/i.test(doc.fileName) || !vscode.workspace.getConfiguration('codesysAnywhere').get('inlineWatch',true)) {
      if(this.editor) this.clear();
      return;
    }
    const file=path.relative(root,doc.fileName).split(path.sep).join('/');
    if(file.startsWith('..') || path.isAbsolute(file)) return;
    const epoch=this.epoch, version=doc.version;
    const stale=()=>epoch!==this.epoch || editor!==vscode.window.activeTextEditor || doc.version!==version || doc.isDirty;
    this.busy=true;
    try {
      const client=this.client??await liveWatchSession(root);
      if(stale()) return;
      this.client=client;
      this.editor=editor;
      if(!this.cache || this.cache.file!==file || this.cache.version!==version) {
        const scopes=watchScopes(client.signals,file);
        this.cache={file,version,scopes,refs:scopes.size ? watchReferences(doc.getText()) : []};
      }
      const {scopes,refs}=this.cache;
      const prefix=scopes.size===1 ? [...scopes.keys()][0] : this.choices.get(file);
      if(scopes.size>1) {
        this.status.text='$(eye) '+(prefix??tr('Choose inline Watch instance'));
        this.status.show();
      }
      if(!prefix) return;
      const local=scopes.get(prefix);
      if(!local) return;
      const visible=refs.filter(ref=>editor.visibleRanges.some(r=>ref.line-1>=r.start.line && ref.line-1<=r.end.line));
      visible.sort((a,b)=>Math.abs(a.line-1-editor.selection.active.line)-Math.abs(b.line-1-editor.selection.active.line));
      const frame=liveEditorFrame();
      const lines=new Map<number,Set<string>>();
      const requested=new Set<string>();
      for(const ref of visible) {
        const v=local.get(ref.name.toLowerCase());
        if(!v || (frame && !Object.hasOwn(frame.values,v.name)) || (!requested.has(v.name) && requested.size>=8)) continue;
        requested.add(v.name);
        if(!lines.has(ref.line)) lines.set(ref.line,new Set());
        lines.get(ref.line)!.add(v.name);
      }
      if(!requested.size || (frame && Date.now()-frame.time>1500)) {
        editor.setDecorations(this.decoration,[]);
        return;
      }
      if(frame && frame.session!==client.session) throw Error('WATCH_SESSION_EXPIRED');
      const values=frame ? frame.values : await client.inlineValues([...requested]);
      if(stale()) return;
      const marks:vscode.DecorationOptions[]=[];
      for(const [line,names] of lines) {
        const detail=[...names].map(n=>n+' · '+local.get(n.slice(prefix.length+1).toLowerCase())!.kind+' = '+values[n]);
        const text=[...names].slice(0,3).map(n=>n.slice(prefix.length+1)+' = '+values[n]).join('   ');
        marks.push({range:doc.lineAt(line-1).range,hoverMessage:new vscode.MarkdownString().appendCodeblock(detail.join('\n'),'text'),
          renderOptions:{after:{contentText:text+(names.size>3?' …':'')}}});
      }
      editor.setDecorations(this.decoration,marks);
    } catch(error) {
      if(epoch===this.epoch) {
        this.clear();
        if(!(error instanceof Error && ['WATCH_BUSY','WATCH_VALUE_UNAVAILABLE'].includes(error.message))) {
          this.client=undefined;
          this.nextAttempt=Date.now()+4000;
        }
      }
    } finally {this.busy=false;}
  }

  dispose() {
    clearInterval(this.timer);
    this.enable(false);
    for(const item of [...this.subscriptions,this.decoration,this.status]) item.dispose();
  }
}
