import * as vscode from 'vscode';
import path from 'node:path';
import {liveWatchSession, watchReferences, watchScopes, WatchReference, WatchVariable} from '@codesys-anywhere/core';
import {liveEditorFrame} from './liveWatch';
import {tr} from './ui/language';

type Mode='smart'|'full'|'compact';
type Reading={ref:WatchReference;variable:WatchVariable};
type View={rows:Map<number,Reading[]>;values:Record<string,number|boolean>;mode:Mode;alignment:Map<number,number>};

function displayValue(value:number|boolean|undefined) {
  if(value===undefined) return '—';
  if(typeof value==='boolean') return value?'TRUE':'FALSE';
  if(Number.isInteger(value)) return String(value);
  const rounded=Number(value.toFixed(6));
  // Keep tiny nonzero values visible. The tooltip always uses the original sample.
  return rounded===0 || Math.abs(value)>=1e7 ? Number(value.toPrecision(7)).toExponential() : String(rounded);
}

function column(text:string,tabSize:number) {
  let width=0;
  for(const c of text) width+=c==='\t' ? tabSize-width%tabSize : 1;
  return width;
}

function layout(doc:vscode.TextDocument):Mode {
  if(vscode.workspace.getConfiguration('editor',doc).get('inlayHints.enabled')==='off') return 'compact';
  return vscode.workspace.getConfiguration('codesysAnywhere',doc).get<Mode>('inlineWatchMode','smart');
}

/** Only decorate a saved, active ST buffer while the verified simulation is running. */
export class InlineWatch implements vscode.Disposable {
  private readonly decoration=vscode.window.createTextEditorDecorationType({});
  private readonly changed=new vscode.EventEmitter<void>();
  private hints:vscode.InlayHint[]=[];
  private view?:View;
  private widths=new Map<string,number>();
  private probes=new Map<string,number>();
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
    this.subscriptions.push(vscode.languages.registerInlayHintsProvider({scheme:'file',pattern:'**/*.[sS][tT]'},{
      onDidChangeInlayHints:this.changed.event,
      provideInlayHints:(doc,range)=>doc===this.editor?.document && !doc.isDirty
        ? this.hints.filter(h=>range.contains(h.position)) : [],
    }),vscode.window.onDidChangeTextEditorSelection(e=>{
      if(e.textEditor===this.editor && this.view?.mode==='smart') this.render();
    }),vscode.window.onDidChangeActiveTextEditor(refresh),
      vscode.workspace.onDidChangeTextDocument(e=>{if(e.document===this.editor?.document) this.clear();}),
      vscode.workspace.onDidChangeConfiguration(e=>{if(e.affectsConfiguration('codesysAnywhere.inlineWatch') ||
        e.affectsConfiguration('codesysAnywhere.inlineWatchMode') || e.affectsConfiguration('editor.inlayHints.enabled')) refresh();}));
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
    this.editor=this.cache=this.view=undefined;
    this.widths.clear();
    this.probes.clear();
    this.hints=[];
    this.changed.fire();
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

  private alignedValue(variable:WatchVariable,value:number|boolean|undefined) {
    const text=displayValue(value);
    const minimum=variable.kind==='BOOL'?5:variable.kind.endsWith('REAL')?12:4;
    const width=Math.max(this.widths.get(variable.name)??minimum,text.length);
    this.widths.set(variable.name,width);
    const left=Math.floor((width-text.length)/2);
    return ('\u2007'.repeat(left)+text).padEnd(width,'\u2007');
  }

  private render() {
    const editor=this.editor;
    if(!editor || !this.view || editor.document.isDirty) return;
    const {rows,values,mode,alignment}=this.view;
    const marks:vscode.DecorationOptions[]=[],hints:vscode.InlayHint[]=[];
    for(const [line,items] of rows) {
      const row=editor.document.lineAt(line-1);
      const unique=[...new Map(items.map(i=>[i.variable.name,i.variable])).values()];
      const detail=new vscode.MarkdownString().appendCodeblock(unique.map(v=>
        v.name+' · '+v.kind+' = '+String(values[v.name]??'—')).join('\n'),'text');
      if(unique.some(v=>values[v.name]===undefined))
        detail.appendText('\n'+tr('CODESYS has not returned a fresh value. Retrying automatically.'));
      const target=items.find(i=>i.ref.role==='write')??items[0];
      const declaration=items.length===1 && target.ref.role==='declaration' && target.ref.declarationEnd!==undefined;
      if(mode==='compact' || (mode==='smart' && declaration)) {
        const pos=mode==='compact' ? row.text.length : target.ref.declarationEnd!;
        const count=unique.length;
        const value=values[target.variable.name];
        const main=mode==='compact' ? displayValue(value) : this.alignedValue(target.variable,value);
        const text=count===1 ? main : target.ref.role==='write' ? main+'  +'+(count-1) : '×'+count;
        const gap=mode==='smart' ? alignment.get(line)??2 : 2;
        marks.push({range:new vscode.Range(line-1,0,line-1,pos),hoverMessage:detail,
          renderOptions:{after:{contentText:'\u00a0'+text+'\u00a0',margin:'0 0 0 '+gap+'ch',
            color:new vscode.ThemeColor('editorInlayHint.foreground'),backgroundColor:new vscode.ThemeColor('editorInlayHint.background')}}});
        continue;
      }
      const expand=mode==='full' || editor.selection.active.line===line-1;
      for(const {ref,variable:v} of items) {
        if(!expand && ref.role==='read') {
          marks.push({range:new vscode.Range(line-1,ref.start,line-1,ref.end),hoverMessage:detail});
          continue;
        }
        const hint=new vscode.InlayHint(new vscode.Position(line-1,ref.end),this.alignedValue(v,values[v.name]));
        hint.paddingLeft=true;
        hint.tooltip=detail;
        hints.push(hint);
      }
    }
    editor.setDecorations(this.decoration,marks);
    this.hints=hints;
    this.changed.fire();
  }

  // Only split a batch after SP15 rejects a monitoring reference. Limit the
  // extra work per tick, and never carry a value over from an older sample.
  private async readVisible(client:Awaited<ReturnType<typeof liveWatchSession>>,names:string[],stale:()=>boolean) {
    const values:View['values']={};
    const missing=(error:unknown)=>error instanceof Error && error.message==='WATCH_VALUE_UNAVAILABLE';
    for(const name of this.probes.keys()) if(!names.includes(name)) this.probes.delete(name);
    const batch=names.filter(name=>!this.probes.has(name));
    if(batch.length) {
      try { Object.assign(values,await client.inlineValues(batch)); }
      catch(error) {
        if(!missing(error)) throw error;
        if(stale()) return values;
        for(const name of batch) this.probes.set(name,0);
      }
    }
    const now=Date.now();
    const pending=names.filter(name=>(this.probes.get(name)??Infinity)<=now)
      .sort((a,b)=>this.probes.get(a)!-this.probes.get(b)!);
    for(const name of pending.slice(0,2)) {
      if(stale()) break;
      try {
        const sample=await client.inlineValues([name]);
        if(stale()) break;
        this.probes.delete(name);
        Object.assign(values,sample);
      } catch(error) {
        if(!missing(error)) throw error;
        if(stale()) break;
        this.probes.set(name,Date.now()+4000);
      }
    }
    return values;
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
      const mode=layout(doc);
      const active=editor.selection.active.line+1;
      const visible=refs.filter(ref=>editor.visibleRanges.some(r=>ref.line-1>=r.start.line && ref.line-1<=r.end.line));
      const priority=(ref:WatchReference)=>ref.line===active ? 0 : mode==='smart' && ref.role==='read' ? 2 : 1;
      visible.sort((a,b)=>priority(a)-priority(b)||Math.abs(a.line-active)-Math.abs(b.line-active));
      const frame=liveEditorFrame();
      const rows=new Map<number,Reading[]>(), requested=new Set<string>();
      for(const ref of visible) {
        const variable=local.get(ref.name.toLowerCase());
        if(!variable || (frame && !Object.hasOwn(frame.values,variable.name)) ||
           (!requested.has(variable.name) && requested.size>=8)) continue;
        requested.add(variable.name);
        if(!rows.has(ref.line)) rows.set(ref.line,[]);
        rows.get(ref.line)!.push({ref,variable});
      }
      if(frame && frame.session!==client.session) throw Error('WATCH_SESSION_EXPIRED');
      const alignment=new Map<number,number>();
      if(mode==='smart') {
        const tabSize=Number(editor.options.tabSize)||4;
        const blocks=new Map<number,number>();
        const columns=new Map<number,number>();
        for(const r of refs) if(r.declarationEnd!==undefined && r.block!==undefined && local.has(r.name.toLowerCase())) {
          const width=column(doc.lineAt(r.line-1).text.slice(0,r.declarationEnd),tabSize);
          if(width>48) continue;
          columns.set(r.line,width);
          blocks.set(r.block,Math.max(blocks.get(r.block)??0,width));
        }
        for(const r of refs) if(r.block!==undefined && columns.has(r.line))
          alignment.set(r.line,2+blocks.get(r.block)!-columns.get(r.line)!);
      }
      if(frame && Date.now()-frame.time>1500) rows.clear();
      const values=!rows.size ? {} : frame ? frame.values : await this.readVisible(client,[...requested],stale);
      if(stale()) return;
      this.view={rows,values,mode,alignment};
      this.render();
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
    for(const item of [...this.subscriptions,this.changed,this.decoration,this.status]) item.dispose();
  }
}
