import {analyze} from '@codesys-anywhere/agent-tools/dist/analysis';
import {DialogMonitor, type DialogAction} from './dialogMonitor';
import {openDevicePanel} from './devicePanel';
import {safeFile,safeSourceRoot} from '@codesys-anywhere/core';
import {analysisHtml,requestFor,Page,Query} from './ui/analysis';
import {gitHelp} from './gitHelp';
import {createBridgeRefreshTrackerState, evaluateBridgeRefresh, confirmsReadOnlyProject, nextProjectWait, ProjectWait} from './bridgeRefresh';
import {sidebar,sidebarCommands,sidebarCss,sidebarScript} from './sidebar';
import {newObject} from './newObject';
import {identity,digest,draftStatus} from './draft';
import {actionsView} from './actionsView';
import { simulationSession } from './simulationSession';
import { OnlineAccess, readableTarget } from './onlineAccess';
import { InlineWatch } from './inlineWatch';
import { closeLiveWatch, endWatchSession, openLiveWatch } from './liveWatch';
import { openWatchReplay } from './watchReplay';
import { openSimulationWatch } from './simulationWatch';
import {openSampleChart} from './sampleView';
import {HistoryView} from './historyView';
import { configureLanguage, tr } from './ui/language';
import { renderReport } from './ui/report';
import { getStarted, StartMode } from './getStarted';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';
import {
  AutoSyncScheduler, GitPaused, type AgentHeartbeat, ReadOnlyReconnectError,
  previewStComments, type StCommentPreview,
  BridgeStatusReport,
  BridgeUpgradeError,
  checkGitEnvironment,
  checkGitEnvironmentAsync,
  ConflictRecord,
  CONFIG_REL_PATH,
  excludeWorkspaceRuntime, checkDestination, localChild,
  getGitInstallGuide,
  GitEnvironmentReport,
  inspectBridgeStatus,
  MappedDiagnostic,
  ThreeWaySyncEngine,
  createDefaultWorkspaceConfig,
  createInitialRuntimeState,
  launchWindowsCodesysDaemon, WindowsLauncherError, environmentFindings,
  updateRunningBridge, matchesReloadKey,
} from '@codesys-anywhere/core';
import { formatStatusBarPills } from './ui/statusFormatter';
import { ObjectTreeNode, buildObjectTreeNodes } from './ui/objectTreeModel';
import { renderTelemetryHtml, renderTelemetryBody, TelemetryViewSnapshot } from './ui/telemetryRenderer';


let connecting = false;
let settingUp = false;
let verifying = false;
let launching = false;
let opening = false;
let deviceActivity='';
let sessionAction: {label:string; button:'login'|'logout'} | undefined;
let activity: TelemetryViewSnapshot['activity'];
let creating = false;
let upgradingBridge = false;
function mismatch(engine:ThreeWaySyncEngine,hb=engine.transport.getHeartbeat()) {
  return !!(hb?.projectOpen && engine.getConfig().projectFile && !engine.sameProject(engine.getConfig().projectFile,hb.openProjectPath));
}

// Include unsaved source edits in all three views without adding drafts to the sync queue.
// Share the disk comparison only within one synchronous UI refresh. Never authorize writes here.
let frame: {engine:ThreeWaySyncEngine;state:ReturnType<ThreeWaySyncEngine['presentationState']>;hb:ReturnType<ThreeWaySyncEngine['transport']['getHeartbeat']>;checking:boolean}|undefined;
function displayState(engine: ThreeWaySyncEngine,hb=engine.transport.getHeartbeat()) {
  if (frame?.engine===engine) return frame.state;
  const state = engine.presentationState(hb);
  const paths = new Set(state.queuedRelPaths);
  for (const doc of vscode.workspace.textDocuments) {
    if (!doc.isDirty || doc.uri.scheme !== 'file' || !/\.st$/i.test(doc.uri.fsPath)) continue;
    const rel = path.relative(engine.getSourceRoot(), doc.uri.fsPath);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) paths.add(rel.split(path.sep).join('/'));
  }
  state.queuedRelPaths = [...paths];
  return state;
}

class ObjectsTreeDataProvider implements vscode.TreeDataProvider<ObjectTreeNode> {
  private readonly emitter = new vscode.EventEmitter<ObjectTreeNode | undefined | void>();
  public readonly onDidChangeTreeData = this.emitter.event;
  private lastTreeSignature = '';

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly getEngine: () => ThreeWaySyncEngine | null
  ) {}

  public refresh(onlyIfChanged = false): void {
    if (onlyIfChanged) {
      const nextSig = JSON.stringify(this.computeRootNodes());
      if (nextSig === this.lastTreeSignature) {
        return;
      }
      this.lastTreeSignature = nextSig;
    } else {
      this.lastTreeSignature = '';
    }
    this.emitter.fire();
  }

  private computeRootNodes(): ObjectTreeNode[] {
    const engine = this.getEngine();
    if (!engine) {
      return [];
    }
    try {
      return buildObjectTreeNodes(engine.getObjectMap(), frame?.engine===engine ? frame.state : displayState(engine));
    } catch {
      return [];
    }
  }

  public getTreeItem(element: ObjectTreeNode): vscode.TreeItem {
    const collapsibleState =
      element.children.length > 0
        ? element.nodeType === 'folder'
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None;

    const item = new vscode.TreeItem(element.label, collapsibleState);
    item.id = element.id;
    item.description = element.description;
    item.tooltip = element.tooltip;
    item.contextValue = element.contextValue;
    item.iconPath = {
      light: vscode.Uri.joinPath(
        this.extensionUri,
        'resources',
        'icons',
        'light',
        `${element.iconKey}.svg`
      ),
      dark: vscode.Uri.joinPath(
        this.extensionUri,
        'resources',
        'icons',
        'dark',
        `${element.iconKey}.svg`
      ),
    };

    const engine = this.getEngine();
    if (element.nodeType === 'object' && element.relPath && engine) {
      if (element.contextValue === 'stObjectConflict') {
        item.command = {command:'codesysAnywhere.review', title:'Review conflict', arguments:[element.relPath]};
        return item;
      }
      const absFile = path.join(engine.getSourceRoot(), element.relPath);
      item.command = {
        command: 'vscode.open',
        title: 'Open ST Source',
        arguments: [vscode.Uri.file(absFile)],
      };
    }

    return item;
  }

  public getChildren(element?: ObjectTreeNode): ObjectTreeNode[] {
    if (element) {
      return element.children;
    }
    const roots = this.computeRootNodes();
    this.lastTreeSignature = JSON.stringify(roots);
    return roots;
  }
}

function nativeSections() {
  return vscode.workspace.getConfiguration('codesysAnywhere').get<boolean>('nativeSections',false);
}

function findNode(nodes:ObjectTreeNode[], key:string):ObjectTreeNode|undefined {
  for (const node of nodes) {
    if (node.id===key) return node;
    const child = findNode(node.children,key);
    if (child) return child;
  }
}

class TelemetryWebviewProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private lastHeartbeat?:number;
  private readonly initialShare:number;
  private readonly session = crypto.randomBytes(8).toString('hex');
  private document?: {nonce:string; mode:string; main:string; tree?:string};
  private outline?: {engine:ThreeWaySyncEngine; target:string; pid?:number; key:string; rows:Record<string,unknown>[]};

  private projectOutline(engine:ThreeWaySyncEngine, hb:ReturnType<ThreeWaySyncEngine['transport']['getHeartbeat']>, count:number) {
    const target=engine.getConfig().projectFile;
    if(!hb && this.outline?.engine===engine && this.outline.target===target) return this.outline.rows;
    if (!target || mismatch(engine,hb) || !hb?.projectOpen || !hb.capabilities?.includes('project_tree_v1')) {
      if(hb) this.outline=undefined;
      return undefined;
    }
    const key=JSON.stringify([target,hb.pid,hb.projectSaveStamp,hb.projectDirty,count]);
    if(this.outline?.engine===engine && this.outline.key===key) return this.outline.rows;
    if(!vscode.workspace.isTrusted) return undefined;
    const prior=this.outline;
    const rows=prior?.engine===engine && prior.target===target && prior.pid===hb.pid ? prior.rows : [];
    if(hb.projectActivity) return rows;
    const entry={engine,target,key,pid:hb.pid,rows};
    this.outline=entry;
    void engine.inspectProject('tree').then(report=>{
      if(this.outline!==entry) return;
      const tree=report.sections.tree;
      if(tree.status==='ok' && Array.isArray(tree.items) && tree.items.every((item,i)=>
          item && typeof item.name==='string' && typeof item.parent==='number' &&
          Number.isInteger(item.parent) && item.parent>=-1 && item.parent<i)) {
        entry.rows=tree.items;
        this.refresh();
      }
    }).catch(()=>{ /* The local ST tree remains available on older or disconnected IDEs. */ });
    return entry.rows;
  }

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly getWorkspaceRoot: () => string | null,
    private readonly getEngine: () => ThreeWaySyncEngine | null,
    private readonly workspaceState:vscode.Memento,
    private readonly history:HistoryView,
    private readonly tree:ObjectsTreeDataProvider,
    private readonly dialogs: DialogMonitor,
    private readonly draftHint: (engine:ThreeWaySyncEngine)=>string|undefined
  ) {
    this.initialShare=workspaceState.get<number>('sidebar.objectShare',62);
  }

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    this.document = undefined;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };
    webviewView.webview.onDidReceiveMessage(
      (msg: { command?: string; arg?: string; key?:string; visible?:boolean; share?:number; sha?:string; index?:number }) => {
        if (this.view!==webviewView) return;
        // Hidden webviews may be recreated from the original HTML. Replay
        // the latest fragments only after the current document has listeners.
        if (msg?.command==='telemetryReady') {
          const doc=this.document;
          if(doc && msg.arg===doc.nonce)
            void webviewView.webview.postMessage({command:'telemetry',main:doc.main,tree:doc.tree});
          return;
        }
        if (msg?.command==='saveSplit') {
          if (typeof msg.share==='number' && msg.share>=10 && msg.share<=90)
            void this.workspaceState.update('sidebar.objectShare',msg.share);
          return;
        }
        if (msg?.command==='history') {
          this.history.embed(msg.visible ? html=>void webviewView.webview.postMessage({command:'records',html}) : undefined);
          return;
        }
        if (msg?.command==='diff' && msg.sha && msg.index!==undefined) {
          void this.history.open(msg.sha,msg.index);
          return;
        }
        if (msg?.command==='node' && msg.key) {
          const node=findNode(this.tree.getChildren(),msg.key);
          const action=node && this.tree.getTreeItem(node).command;
          if (action) void vscode.commands.executeCommand(action.command,...(action.arguments||[]));
          return;
        }
        if (msg?.command==='communicationInfo' && msg.arg) {
          if (typeof msg.arg==='string' && /^[a-f0-9-]{36}$/i.test(msg.arg))
            void vscode.commands.executeCommand('codesysAnywhere.communicationInfo',msg.arg);
          return;
        }
        if (msg?.command && sidebarCommands.has(msg.command)) {
          if(msg.command==='onlineAccess')void vscode.commands.executeCommand('codesysAnywhere.onlineAccess',msg.arg);
          else void vscode.commands.executeCommand(msg.command.includes('.')?msg.command:'codesysAnywhere.'+msg.command);
          return;
        }
        if (!msg?.command || !['dialogDetails','syncNow','createObject','search','openProject','getStarted','connect','review','applyMerge','capabilities','verifyAndSave','diagnose','problems'].includes(msg.command)) return;
        const cmdId = `codesysAnywhere.${msg.command}`;
        void vscode.commands.executeCommand(cmdId, msg.arg);
      }
    );
    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.history.embed();
        this.view = undefined;
        this.document = undefined;
      }
    });
    this.refresh(true);
  }

  public refresh(force = false): void {
    if (!this.view) {
      return;
    }
    const nonce = ''; // Assigned only when creating a document.
    const cspSource = this.view.webview.cspSource;
    let snapshot: TelemetryViewSnapshot;
    let heartbeatTime:number|undefined;
    let title=tr('Project');

    try {
      const ws = this.getWorkspaceRoot();
      const engine = this.getEngine();

      if (!ws || !engine) {
        snapshot = {
          nonce,
          cspSource,
          hasWorkspace: false,
          isConfigured: false,
          config: createDefaultWorkspaceConfig(''),
          state: createInitialRuntimeState(),
          heartbeat: null,
          objectCount: 0,
        };
      } else {
        const isConfigured = fs.existsSync(path.join(ws, CONFIG_REL_PATH));
        const file=isConfigured && engine.getConfig().projectFile;
        if(file) title=path.win32.basename(file);
        const heartbeat=frame?.engine===engine ? frame.hb : engine.transport.getHeartbeat();
        heartbeatTime=heartbeat?.timestamp;
        const objectCount = Object.keys(engine.getObjectMap().objectsByGuid || {}).length;

        snapshot = {
          nonce,
          cspSource,
          hasWorkspace: true,
          isConfigured,
          sidebar:isConfigured && !nativeSections() ? {
            session:this.session,share:this.initialShare,
            html:sidebar(this.tree.getChildren(), key=>this.view!.webview.asWebviewUri(vscode.Uri.joinPath(
              this.extensionUri,'resources','icons',vscode.window.activeColorTheme.kind===vscode.ColorThemeKind.Light?'light':'dark',key+'.svg')).toString(),
              this.projectOutline(engine,heartbeat,objectCount),engine.getConfig().projectFile),
            css:sidebarCss,script:sidebarScript
          }:undefined,
          config: engine.getConfig(),
          state: displayState(engine,heartbeat), checking:frame?.checking, activity,
          dialog:this.dialogs.current?.kind, heartbeat, building: engine.building, connecting:connecting||launching,
          draftHint:this.draftHint(engine),busy:verifying,mismatch:mismatch(engine,heartbeat),
          dirty:vscode.workspace.textDocuments.filter(d=>d.isDirty && d.uri.scheme==='file' && /\.st$/i.test(d.uri.fsPath) && d.uri.fsPath.startsWith(engine.getSourceRoot()+path.sep)).length,
          objectCount,
        };
      }
    } catch (err) {
      const fallbackState = createInitialRuntimeState();
      fallbackState.syncState = 'error';
      fallbackState.lastError = tr('Check your workspace configuration and reopen the folder.');
      snapshot = {
        nonce,
        cspSource,
        hasWorkspace: true,
        isConfigured: true,
        config: createDefaultWorkspaceConfig(''),
        state: fallbackState, invalid:true,
        heartbeat: null,
        objectCount: 0,
      };
    }

    if(this.view.title!==title) this.view.title=title;
    // Signal only a new Bridge sample. Never rerender the tree just to show a pulse.
    const advanced = heartbeatTime!==undefined && this.lastHeartbeat!==undefined && heartbeatTime>this.lastHeartbeat;
    this.lastHeartbeat=heartbeatTime;
    const main=renderTelemetryBody(snapshot);
    const tree=snapshot.sidebar?.html;
    const mode=snapshot.sidebar ? 'sidebar' : 'compact';
    const doc=this.document;
    if (!force && doc && mode===doc.mode) {
      const changedMain=doc.main!==main, changedTree=doc.tree!==tree;
      if (changedMain || changedTree) {
        doc.main=main;
        doc.tree=tree;
        void this.view.webview.postMessage({command:'telemetry',
          main:changedMain ? main : undefined,tree:changedTree ? tree : undefined});
      } else if (advanced && this.view.visible) {
        void this.view.webview.postMessage({command:'heartbeat'});
      }
      return;
    }
    this.history.embed();
    snapshot.nonce=crypto.randomBytes(16).toString('hex');
    this.document={nonce:snapshot.nonce,mode,main,tree};
    this.view.webview.html=renderTelemetryHtml(snapshot,main);
  }
}

function registerCommentPreview(context: vscode.ExtensionContext): void {
  const scheme = 'codesys-st-preview';
  const previews = new Map<string, string>();
  const cache = new WeakMap<vscode.TextDocument, { version: number; items: StCommentPreview[] }>();
  const decorated = new WeakSet<vscode.TextEditor>();
  const recovered = vscode.window.createTextEditorDecorationType({
    color: 'transparent', rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
  });
  const hint = vscode.window.createTextEditorDecorationType({ textDecoration: 'underline dotted' });
  const isSt = (doc: vscode.TextDocument) => doc.uri.scheme === 'file' && /\.st$/i.test(doc.fileName);
  const tooltip = tr('Recovered comment preview. Select the original text to inspect it. The source is unchanged.');

  function render(editor: vscode.TextEditor) {
    const doc = editor.document;
    if (!isSt(doc)) return;
    const show: vscode.DecorationOptions[] = [], inspect: vscode.DecorationOptions[] = [];
    if (vscode.workspace.getConfiguration('codesysAnywhere', doc.uri).get('previewStComments', true)) {
      let entry = cache.get(doc);
      if (!entry || entry.version !== doc.version) {
        entry = { version: doc.version, items: previewStComments(doc.getText()) };
        cache.set(doc, entry);
      }
      for (const item of entry.items) {
        const end = doc.positionAt(item.end);
        const suffix = doc.lineAt(end.line).text.slice(end.character);
        const closer = /^(?:\*\)|\*\/)\s*$/.test(suffix) ? suffix : '';
        const range = new vscode.Range(doc.positionAt(item.start), doc.positionAt(item.end + closer.length));
        const hoverMessage = new vscode.MarkdownString().appendText(tooltip + '\n\n' + item.text);
        // Never obscure editable text under the caret or displace code after block comments.
        if (editor.selections.some(s => s.intersection(range)) ||
            (suffix && !closer) || item.text.includes('\t')) {
          inspect.push({ range, hoverMessage });
        } else {
          show.push({ range, hoverMessage, renderOptions: {
            before: { contentText: item.text + closer, color: new vscode.ThemeColor('editor.foreground') },
          } });
        }
      }
    }
    if (show.length || inspect.length) decorated.add(editor);
    else if (!decorated.delete(editor)) return;
    editor.setDecorations(recovered, show);
    editor.setDecorations(hint, inspect);
  }

  async function openPreview() {
    const doc = vscode.window.activeTextEditor?.document;
    if (!doc || !isSt(doc)) {
      void vscode.window.showInformationMessage(tr('Open an ST file first.'));
      return;
    }
    let source = doc.getText();
    let label = 'ST';
    if (!doc.isDirty && (source.includes('\ufffd') || source.includes('\0') || !previewStComments(source).length)) {
      const bytes = await vscode.workspace.fs.readFile(doc.uri);
      const choices: { label: string; description: string; text: string }[] = [];
      for (const encoding of ['UTF-8', 'GB18030', 'Big5', 'UTF-16LE', 'UTF-16BE']) {
        try {
          const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
          if (text.includes('\0') || choices.some(c => c.text === text)) continue;
          // Even-length single-byte files often decode as meaningless UTF-16.
          if (encoding.startsWith('UTF-16') && !/[a-zA-Z_;/:()]/.test(text)) continue;
          const sample = text.split(/\r?\n/).find(line => /[^\x00-\x7f]/.test(line)) || text;
          choices.push({ label: encoding, description: sample.trim().slice(0, 90), text });
        } catch { /* Invalid byte sequences are not preview candidates. */ }
      }
      if (!choices.length) {
        void vscode.window.showWarningMessage(tr('No supported encoding could decode this file without loss.'));
        return;
      }
      const choice = await vscode.window.showQuickPick(choices, { title: tr('Preview encoding (read-only)') });
      if (!choice) return;
      source = choice.text;
      label = choice.label;
    }
    const chunks: string[] = [];
    let offset = 0;
    for (const item of previewStComments(source)) {
      chunks.push(source.slice(offset, item.start), item.text);
      offset = item.end;
    }
    chunks.push(source.slice(offset));
    const uri = vscode.Uri.from({ scheme, path: '/' + path.basename(doc.fileName) + ' (' + label + ').txt',
      query: crypto.randomUUID() });
    previews.set(uri.toString(), chunks.join(''));
    try {
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri),
        { viewColumn: vscode.ViewColumn.Beside, preview: true });
    } catch (err) {
      previews.delete(uri.toString());
      throw err;
    }
  }

  const refresh = () => vscode.window.visibleTextEditors.forEach(render);
  context.subscriptions.push(recovered, hint,
    vscode.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent: uri => previews.get(uri.toString()),
    }),
    vscode.workspace.onDidCloseTextDocument(doc => {
      if (doc.uri.scheme === scheme) previews.delete(doc.uri.toString());
    }),
    vscode.commands.registerCommand('codesysAnywhere.previewStEncoding', openPreview),
    vscode.window.onDidChangeVisibleTextEditors(refresh),
    vscode.window.onDidChangeTextEditorSelection(e => render(e.textEditor)),
    vscode.workspace.onDidChangeTextDocument(e => {
      if (e.contentChanges.length && isSt(e.document)) {
        for (const editor of vscode.window.visibleTextEditors) if (editor.document === e.document) render(editor);
      }
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('codesysAnywhere.previewStComments')) refresh();
    }),
  );
  refresh();
}

declare const __CA_PACKAGE_BUILD__: string;

export function activate(context: vscode.ExtensionContext): void {
  configureLanguage(vscode.env.language || Intl.DateTimeFormat().resolvedOptions().locale);
  registerCommentPreview(context);
  const output = vscode.window.createOutputChannel('CODESYS Anywhere');
  const extensionVersion = typeof __CA_PACKAGE_BUILD__ === 'string' ? __CA_PACKAGE_BUILD__ : String(context.extension.packageJSON.version || '0.0.0');
  const getBundledBridgeDir = (): string | undefined => {
    const dir = path.join(context.extensionPath, 'dist', 'bridge-bundle');
    return fs.existsSync(dir) ? dir : undefined;
  };
  let lastGitNotice='';
  let bridgeRefreshState = createBridgeRefreshTrackerState();
  function resetBridgeRefreshState(): void {
    bridgeRefreshState = createBridgeRefreshTrackerState();
  }
  function buildGitDetail(report: GitEnvironmentReport): string {
    const lines: string[] = [];
    if (report.detectedUnrefreshedPath) {
      lines.push(tr('Detected Git executable: ') + report.detectedUnrefreshedPath);
    }
    if (report.safeDirectoryCommand) {
      lines.push(tr('Verify ownership before running:'));
      lines.push(report.safeDirectoryCommand);
    }
    if (report.installGuide) {
      lines.push(...report.installGuide.steps.map(tr));
    } else if (report.nextStep) {
      lines.push(tr(report.nextStep));
    }
    return lines.join('\n');
  }
  async function showGitCheck(ws?: string, quietSuccess = false): Promise<GitEnvironmentReport> {
    lastGitNotice = '';
    const report = await checkGitEnvironmentAsync({ workspaceRoot: ws, forceRefresh: true });
    if (report.available) {
      if (quietSuccess) return report;
      refreshAllUi();
      void vscode.window.showInformationMessage(`Git ${report.version || ''} · ${tr('Git ready')}`);
      return report;
    }
    const actions: string[] = [];
    if (report.status === 'not_installed' && report.installGuide?.downloadUrl) {
      actions.push(tr('Download Git'));
    }
    if (report.safeDirectoryCommand) {
      actions.push(tr('Copy trust command'));
    }
    actions.push(tr('Recheck Git'));
    const choice = await vscode.window.showWarningMessage(
      tr(report.message),
      { modal: true, detail: buildGitDetail(report) },
      ...actions
    );
    if (choice === tr('Download Git') && report.installGuide?.downloadUrl) {
      await vscode.env.openExternal(vscode.Uri.parse(report.installGuide.downloadUrl));
    } else if (choice === tr('Copy trust command') && report.safeDirectoryCommand) {
      await vscode.env.clipboard.writeText(report.safeDirectoryCommand);
      void vscode.window.showInformationMessage(tr('Trust command copied. Run it after verifying ownership, then recheck.'));
    } else if (choice === tr('Recheck Git')) {
      return showGitCheck(ws, quietSuccess);
    }
    return report;
  }
  function gitNotice(error:unknown) {
    const ws = getWorkspaceRoot() || undefined;
    const help = gitHelp(error,process.platform==='win32');
    const shouldProbeAsync =
      (!help && error instanceof GitPaused && error.reason === 'unavailable') ||
      help?.status === 'not_installed';
    const notifyWith = (liveReport?: GitEnvironmentReport) => {
      if (!help && !liveReport) return;
      if (liveReport?.available && !help) return;
      const effectiveReport = liveReport && !liveReport.available ? liveReport : undefined;
      const key = effectiveReport
        ? `${effectiveReport.status}:${effectiveReport.detectedUnrefreshedPath || ''}:${effectiveReport.safeDirectoryCommand || ''}`
        : String(error);
      if (lastGitNotice === key) return;
      lastGitNotice = key;

      const status = effectiveReport?.status ?? help!.status;
      const message = effectiveReport ? tr(effectiveReport.message) : tr(help!.message);
      const trustCmd = effectiveReport?.safeDirectoryCommand ?? help?.command;
      const downloadUrl = effectiveReport?.installGuide?.downloadUrl || getGitInstallGuide(process.platform).downloadUrl;
      const actions: string[] = [];
      if (status === 'not_installed') actions.push(tr('Download Git'));
      if (trustCmd) actions.push(tr('Copy trust command'));
      actions.push(tr('Recheck Git'));

      void vscode.window.showWarningMessage(message, ...actions).then(choice=>{
        if (!choice) return;
        if (choice === tr('Download Git')) void vscode.env.openExternal(vscode.Uri.parse(downloadUrl));
        else if (choice === tr('Copy trust command') && trustCmd) {
          void vscode.env.clipboard.writeText(trustCmd);
          void vscode.window.showInformationMessage(tr('Trust command copied. Run it after verifying ownership, then recheck.'));
        } else if (choice === tr('Recheck Git')) {
          void showGitCheck(ws);
        }
      });
    };
    if (shouldProbeAsync) {
      void checkGitEnvironmentAsync({ workspaceRoot: ws }).then(notifyWith).catch(() => notifyWith());
      return;
    }
    notifyWith();
  }
  function recovery(err:unknown) {
    const message = err instanceof Error ? err.message : String(err);
    output.appendLine('[CODESYS] '+message);
    if (err instanceof BridgeUpgradeError || err instanceof WindowsLauncherError) return tr(err.message);
    const help=gitHelp(err,process.platform==='win32');
    if (help) { gitNotice(err); return tr(help.message); }
    if (err instanceof GitPaused) {
      if (err.reason === 'unavailable') {
        const live = checkGitEnvironment({ workspaceRoot: getWorkspaceRoot() || undefined });
        if (!live.available) {
          gitNotice(err);
          return tr(live.message);
        }
      }
      return tr('Sync paused. Check the CODESYS Anywhere sidebar.');
    }
    if (/PLC|queued_plc_online/i.test(message)) return tr('Check PLC status in CODESYS. Local editing remains available.');
    if (/baseline|project_mismatch|wrong project|unexpected project/i.test(message))
      return tr('Check the bound project and sync again. Keep local files until the baseline is verified.');
    if (/timeout|timed out|offline|parallels|no response|bridge|library|ENOENT/i.test(message))
      return tr('Check Windows, CODESYS installation, libraries and shared paths. You can still edit ST offline.');
    if (/^conflict$/i.test(message)) return tr('Review conflicts before continuing.');
    return tr(message);
  }
  const diagnostics = vscode.languages.createDiagnosticCollection('codesys-anywhere');

  const syncStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  syncStatusBar.command = 'codesysAnywhere.syncNow';
  const buildStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
  buildStatusBar.command = 'codesysAnywhere.build';

  context.subscriptions.push(output, diagnostics, syncStatusBar, buildStatusBar);

  const getWorkspaceRoot = (): string | null => {
    const folders = vscode.workspace.workspaceFolders;
    return folders?.length === 1 && folders[0].uri.scheme === 'file' ? folders[0].uri.fsPath : null;
  };

  let engine: ThreeWaySyncEngine | null = null;
  let scheduler: AutoSyncScheduler | null = null;

  const isWorkspaceConfigured = (): boolean => {
    const ws = getWorkspaceRoot();
    return Boolean(ws && fs.existsSync(path.join(ws, CONFIG_REL_PATH)));
  };

  const getDirtyBufferRelPaths = (): Set<string> => {
    const result = new Set<string>();
    if (!engine) {
      return result;
    }
    const srcRoot = path.resolve(engine.getSourceRoot());
    for (const doc of vscode.workspace.textDocuments) {
      if (!doc.isDirty || doc.uri.scheme !== 'file') {
        continue;
      }
      const absDoc = path.resolve(doc.uri.fsPath);
      if (absDoc.startsWith(`${srcRoot}${path.sep}`)) {
        result.add(path.relative(srcRoot, absDoc).replace(/\\/g, '/'));
      }
    }
    return result;
  };

  const applyDiagnosticsToEditor = (items: MappedDiagnostic[]): void => {
    diagnostics.clear();
    const byUri = new Map<string, { uri: vscode.Uri; list: vscode.Diagnostic[] }>();

    for (const item of items) {
      if (!item.absPath) {
        continue;
      }
      const uri = vscode.Uri.file(item.absPath);
      const key = uri.toString();
      if (!byUri.has(key)) {
        byUri.set(key, { uri, list: [] });
      }
      const zeroLine = Math.max(0, item.line - 1);
      const zeroCol = Math.max(0, item.column - 1);
      const range = new vscode.Range(zeroLine, zeroCol, zeroLine, 200);
      const severity =
        item.severity === 'error'
          ? vscode.DiagnosticSeverity.Error
          : item.severity === 'warning'
            ? vscode.DiagnosticSeverity.Warning
            : vscode.DiagnosticSeverity.Information;

      const vsDiag = new vscode.Diagnostic(range, item.message, severity);
      vsDiag.source = 'CODESYS';
      if (item.code) {
        vsDiag.code = item.code;
      }
      byUri.get(key)!.list.push(vsDiag);
    }

    for (const { uri, list } of byUri.values()) {
      diagnostics.set(uri, list);
    }
  };

  const history = new HistoryView(()=>engine,context,err=>{ if (err) gitNotice(err); else lastGitNotice=''; });
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('codesysAnywhere.history',history));
  const treeProvider = new ObjectsTreeDataProvider(context.extensionUri, () => engine);
  const resolveNode = (arg?:ObjectTreeNode & {objectKey?:string}) =>
    arg?.objectKey ? findNode(treeProvider.getChildren(),arg.objectKey) : arg;
  const dialogs=new DialogMonitor(context.extensionPath,()=>refreshAllUi(),extensionVersion);
  const monitorEnabled=()=>vscode.workspace.isTrusted &&
    vscode.workspace.getConfiguration('codesysAnywhere').get<boolean>('dialogMonitor',true);
  context.subscriptions.push(dialogs,vscode.commands.registerCommand('codesysAnywhere.dialogDetails',async()=>{
    const current=dialogs.current;
    const actions=new Map<string,DialogAction>();
    if(current?.kind==='about'){
      actions.set(tr('Version information…'),'open');
      actions.set(tr('Close About'),'dismiss');
    } else if(current?.kind==='version') actions.set(tr('Back to About'),'back');
    if(current?.kind==='simple') current.view?.buttons.forEach((name,i)=>actions.set(name,`pick${i}`));
    const copy=tr('Copy diagnostics');
    const title=current?.view?.title || (current?.kind==='about'?'About CODESYS':current?.kind==='version'?'Detailed version information':
      current?'CODESYS is waiting for input':'CODESYS dialog history');
    const detail=current?.view?.message || (current?.kind==='blocked' ? tr('Handle this dialog in CODESYS. Its contents are not collected.') :
      current ? 'CODESYS V3.5 SP18 Patch 6 + (64-bit)' : tr('No active dialog detected.'));
    const report=dialogs.report;
    // Closing the VS Code sheet must never click the IDE's Cancel button.
    const close={title:tr('Dismiss panel only'),isCloseAffordance:true};
    const choice=await vscode.window.showInformationMessage<vscode.MessageItem>(
      current?.view ? 'CODESYS · '+title : tr(title),
      {modal:true,detail:detail+'\n\n'+report.split('\n').slice(-4).join('\n')},
      ...[...actions.keys()].map(title=>({title})),{title:copy},close);
    if(!choice || choice.isCloseAffordance)return;
    if(choice.title===copy) return vscode.env.clipboard.writeText(report);
    const action=actions.get(choice.title);
    if(current && action && (!monitorEnabled() || !(await dialogs.act(current,action))))
      void vscode.window.showWarningMessage(tr('Dialog changed or action unconfirmed. Check CODESYS before retrying.'));
  }));
  const telemetryProvider = new TelemetryWebviewProvider(
    context.extensionUri,
    getWorkspaceRoot,
    () => engine,
    context.workspaceState,history,treeProvider,dialogs,
    active=>{ const conflicts=Object.values(active.getState().conflicts); return conflicts.length===1 ? statusFor(active,conflicts[0]) : undefined; }
  );

  const deviceLog=(status:string)=>output.appendLine('[DEVICE] '+new Date().toISOString()+' '+status);
  const access=new OnlineAccess(context,()=>refreshAllUi(),deviceLog);
  let communicationPanel:vscode.WebviewPanel|undefined;
  context.subscriptions.push(vscode.commands.registerCommand('codesysAnywhere.communicationInfo',(device?:string)=>{
    const root=getWorkspaceRoot(), active=engine;
    if(!root || !active || !vscode.workspace.isTrusted) return;
    communicationPanel?.dispose();
    const panel=communicationPanel=openDevicePanel(root,active,access,()=>engine===active && root===getWorkspaceRoot(),
      crypto.randomBytes(16).toString('hex'),typeof device==='string'?device:undefined,
      label=>{deviceActivity=label;refreshAllUi();},deviceLog);
    panel.onDidDispose(()=>{if(communicationPanel===panel)communicationPanel=undefined;});
  }),{dispose:()=>communicationPanel?.dispose()});
  context.subscriptions.push(vscode.commands.registerCommand('codesysAnywhere.onlineAccess',
    async (mode:'login'|'logout'='login')=>{
      const root=getWorkspaceRoot(), active=engine;
      if(!active || !root || deviceActivity || sessionAction || !['login','logout'].includes(mode))return;
      deviceActivity=tr(mode==='logout'?'Logging out…':'Logging in to application…');
      try {
        refreshAllUi();
        await access.manage(root,()=>active===engine && getWorkspaceRoot()===root,mode);
      } finally {deviceActivity='';refreshAllUi();}
    }));

  async function runSession(mode:'connect'|'disconnect'|'replace') {
    if (sessionAction) return;
    sessionAction = {
      button:mode==='disconnect' ? 'logout' : 'login',
      label:tr(mode==='disconnect' ? 'Logging out…' : mode==='replace' ? 'Downloading simulation…' : 'Logging in…'),
    };
    try {
      refreshAllUi();
      await simulationSession(engine, mode, getDirtyBufferRelPaths().size > 0, output);
    } finally {
      sessionAction = undefined;
      refreshAllUi();
    }
  }

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('codesysAnywhere.tools',actionsView(true)),
    vscode.window.registerTreeDataProvider('codesysAnywhere.checks',actionsView(false)),
    vscode.commands.registerCommand('codesysAnywhere.simulationLogin', () =>
      runSession('connect')),
    vscode.commands.registerCommand('codesysAnywhere.simulationDownload', () =>
      runSession('replace')),
    vscode.commands.registerCommand('codesysAnywhere.simulationLogout', () =>
      runSession('disconnect')),
    vscode.commands.registerCommand('codesysAnywhere.endWatchSession', () => {
      inlineWatch.enable(false);
      return endWatchSession(getWorkspaceRoot());
    }),
    vscode.commands.registerCommand('codesysAnywhere.liveWatch', () => openLiveWatch(getWorkspaceRoot())),
    vscode.commands.registerCommand('codesysAnywhere.addToWatch', () => {
      const hb=engine?.transport.getHeartbeat(3000);
      if(!watchEnabled || !engine || !hb?.projectOpen || mismatch(engine,hb) || !readableTarget(hb))
        return vscode.window.showWarningMessage(tr('A verified RUN session is required to monitor variables.'));
      return openLiveWatch(getWorkspaceRoot(), true);
    }),
    vscode.commands.registerCommand('codesysAnywhere.watchReplay', () => openWatchReplay(getWorkspaceRoot(),context.workspaceState)),
    vscode.commands.registerCommand('codesysAnywhere.projectWatch', () => openSimulationWatch(getWorkspaceRoot(), true)),
    vscode.commands.registerCommand('codesysAnywhere.simulationWatch', () => openSimulationWatch(getWorkspaceRoot())),
    vscode.commands.registerCommand('codesysAnywhere.sampleChart', () => openSampleChart(getWorkspaceRoot())),
    vscode.commands.registerCommand('codesysAnywhere.search',async()=>{
      const active=engine;
      if (!active) return;
      const items=Object.values(active.getObjectMap().objectsByGuid).map(o=>({
        label:o.name,description:o.relPath,rel:o.relPath,
      }));
      const choice=await vscode.window.showQuickPick(items,{placeHolder:tr('Find ST object'),matchOnDescription:true});
      if (choice && active===engine) await vscode.commands.executeCommand('vscode.open',vscode.Uri.file(localChild(active.getSourceRoot(),choice.rel)));
    }),
    vscode.commands.registerCommand('codesysAnywhere.settings',()=>
      vscode.commands.executeCommand('workbench.action.openSettings','@ext:freaklu.codesys-anywhere')),
    vscode.commands.registerCommand('codesysAnywhere.problems',()=>{
      if (engine?.getState().buildState==='never_built') return vscode.window.showInformationMessage(tr('No build results yet.'));
      return vscode.commands.executeCommand('workbench.actions.view.problems');
    }),
    vscode.commands.registerCommand('codesysAnywhere.bridgeInfo',async ()=>{
      const active = engine;
      if (!active) {
        return vscode.window.showInformationMessage('CODESYS Anywhere v' + extensionVersion + '\n' + tr('Open a single workspace folder per window.'), { modal: true });
      }
      const hb = active.transport.getHeartbeat();
      const status = inspectBridgeStatus(active.workspaceRoot, {
        clientVersion: extensionVersion,
        explicitBridgeSourceDir: getBundledBridgeDir(),
        heartbeat: hb,
      });
      const detail = [
        `${tr('Extension version')}: v${status.clientVersion} (${tr('Bundled Bridge')}: v${status.bundledVersion || '—'})`,
        `${tr('Workspace deployed Bridge')}: ${status.deployedVersion ? 'v' + status.deployedVersion : tr('Not deployed')}`,
        `${tr('CODESYS running Bridge')}: ${hb ? `v${hb.agentVersion} · CODESYS ${hb.codesysVersion} · PID ${hb.pid}` : tr('OFFLINE')}`,
        `${tr('Protocol compatibility')}: ${hb ? (status.protocolCompatible ? tr('Compatible') : tr('Incompatible')) + ` (v${status.runningProtocolVersion ?? '?'})` : `v${status.bundledProtocolVersion}`}`,
        hb ? `${hb.openProjectPath || tr('No working copy')}\n${hb.isoTime}` : '',
        deferred(status,hb) ? nextLaunch() : tr(status.nextStep),
      ].filter(Boolean).join('\n');
      const actions: string[] = [];
      if (!deferred(status,hb) && !status.bridgeNewer && (status.upgradeAvailable || status.state === 'not_deployed')) {
        actions.push(tr(status.state === 'not_deployed' ? 'Deploy Bridge' : 'Update Bridge'));
      }
      if (status.reloadRequired && !deferred(status,hb)) actions.push(tr('Copy reload script path'));
      if (status.launchRequired) actions.push(tr('Launch Bridge…'));
      const pick = await vscode.window.showInformationMessage('CODESYS Anywhere v' + extensionVersion, { modal: true, detail }, ...actions);
      if (pick === tr('Update Bridge') || pick === tr('Deploy Bridge')) {
        await performBridgeUpgrade(active);
      } else if (pick === tr('Copy reload script path')) {
        await copyReloadScriptPath(status);
      } else if (pick === tr('Launch Bridge…')) {
        await vscode.commands.executeCommand('codesysAnywhere.launchDaemon');
      }
    }),
    vscode.commands.registerCommand('codesysAnywhere.checkUpdateBridge', async (mode?: string) => {
      const active = engine;
      if (!active) {
        void vscode.window.showWarningMessage(tr('Open a single workspace folder per window.'));
        return;
      }
      await showBridgeCheckDialog(active, mode === 'watch');
    }),
    vscode.commands.registerCommand('codesysAnywhere.checkGit', async () => {
      await showGitCheck(getWorkspaceRoot() || undefined);
    }),
    vscode.commands.registerCommand('codesysAnywhere.toggleRuntime',async()=>{
      if (!isWorkspaceConfigured()) return;
      const files=vscode.workspace.getConfiguration('files');
      const key='.codesys-anywhere';
      const current=files.inspect<Record<string,boolean>>('exclude')?.workspaceValue || {};
      await files.update('exclude',{...current,[key]:!current[key]},vscode.ConfigurationTarget.Workspace);
    }),
    vscode.window.registerTreeDataProvider('codesysAnywhere.objectsView', treeProvider),
    vscode.window.registerWebviewViewProvider('codesysAnywhere.telemetryView', telemetryProvider),
  );

  async function copyReloadScriptPath(status: BridgeStatusReport): Promise<void> {
    const target = status.windowsDaemonScriptPath || status.daemonScriptPath;
    await vscode.env.clipboard.writeText(target);
    void vscode.window.showInformationMessage(
      tr('Reload script path copied. In Windows CODESYS choose Tools → Scripting → Execute Script File…') + ' ' + target
    );
  }

  const nextLaunch = () => tr('This Bridge will update automatically the next time VS Code starts CODESYS. Save and close the IDE when convenient, then reconnect here.');
  const deferred = (status:BridgeStatusReport,hb:AgentHeartbeat|null) =>
    !!hb && !status.bridgeNewer && status.deployedComplete && !hb.bridgeReload &&
    (status.reloadRequired || status.upgradeAvailable || status.state==='up_to_date');

  async function bridgeSigningKey(): Promise<crypto.KeyObject> {
    const id = 'codesysAnywhere.bridgeReload.rsa.v1';
    const stored = await context.secrets.get(id);
    if (stored) return crypto.createPrivateKey(stored);
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    await context.secrets.store(id, privateKey.export({type:'pkcs8', format:'pem'}).toString());
    return privateKey;
  }

  async function performBridgeUpgrade(active: ThreeWaySyncEngine): Promise<void> {
    if (upgradingBridge || engine !== active || !vscode.workspace.isTrusted) return;
    if (sessionAction || deviceActivity || active.building || verifying || opening || connecting || launching ||
        dialogs.current || mismatch(active)) {
      void vscode.window.showWarningMessage(tr('Finish the current operation and check the open project before updating Bridge.'));
      return;
    }
    upgradingBridge = true;
    try {
      const res = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: tr('Updating CODESYS Bridge…'),
        },
        async progress => {
          progress.report({message:tr('Waiting for workspace operations…')});
          await scheduler?.waitForActiveSync();
          const key = await bridgeSigningKey();
          if (engine !== active || !vscode.workspace.isTrusted) throw new Error(tr('Workspace changed.'));
          const running = active.transport.getHeartbeat();
          if (running && !matchesReloadKey(running,key)) {
            void vscode.window.showInformationMessage(nextLaunch());
            return;
          }
          const messages = {
            wait:tr('Waiting for workspace operations…'),
            prepare:tr('Waiting for Bridge to become idle…'),
            deploy:tr('Backing up and verifying Bridge files…'),
            verify:tr('Waiting for the new Bridge heartbeat…'),
          };
          return updateRunningBridge(active.workspaceRoot, key, {
            clientVersion: extensionVersion,
            explicitBridgeSourceDir: getBundledBridgeDir(),
          }, step => progress.report({message: messages[step]}), async (pid,started) => {
            const recover = tr('Recover and continue');
            const choice = await vscode.window.showWarningMessage(tr('Recover a legacy workspace lock?'), {
              modal:true, detail:[active.workspaceRoot, 'PID ' + pid + ' · ' + new Date(started).toLocaleString(),
                tr('This process has exited locally. The old lock has no computer ID. Continue only if no other computer is using this workspace.')
              ].join('\n'),
            }, recover);
            return choice === recover && engine === active && vscode.workspace.isTrusted;
          });
        }
      );
      if (!res) return;
      output.appendLine(
        `[BRIDGE UPGRADE] deployed=${res.deployedVersion} prev=${res.previousDeployedVersion || 'none'} running=${res.runningVersionAfter || 'offline'} reloadRequired=${res.reloadRequired} backup=${res.backupPath || 'none'}`
      );
      resetBridgeRefreshState();
      refreshAllUi();
      if (res.reloadRequired) {
        void vscode.window.showInformationMessage(nextLaunch());
      } else if (res.launchRequired) {
        const choice = await vscode.window.showInformationMessage(
          tr('Bridge files deployed and verified on disk: ') + 'v' + res.deployedVersion + '. ' + tr('Bridge is currently offline.'),
          tr('Launch Bridge…'),
          tr('Copy Windows launcher path')
        );
        if (choice === tr('Launch Bridge…')) {
          await vscode.commands.executeCommand('codesysAnywhere.launchDaemon');
        } else if (choice === tr('Copy Windows launcher path')) {
          await vscode.commands.executeCommand('codesysAnywhere.copyLauncher');
        }
      } else {
        void vscode.window.showInformationMessage(
          tr('Bridge updated and new heartbeat verified. ') + 'v' + res.deployedVersion + '.'
        );
      }
    } catch (err) {
      const backup = err instanceof BridgeUpgradeError && err.backupPath ? '\n' + tr('Backup') + ' · ' + err.backupPath : '';
      void vscode.window.showErrorMessage(tr('Bridge update stopped') + ' · ' + recovery(err) + backup);
    } finally {
      upgradingBridge = false;
      refreshAllUi();
    }
  }

  async function showBridgeCheckDialog(active: ThreeWaySyncEngine, watch = false): Promise<void> {
    const hb = active.transport.getHeartbeat();
    const status = inspectBridgeStatus(active.workspaceRoot, {
      clientVersion: extensionVersion,
      explicitBridgeSourceDir: getBundledBridgeDir(),
      heartbeat: hb,
    });
    const versionLines = [
      `${tr('Extension version')}: v${status.clientVersion} (${tr('Bundled Bridge')}: v${status.bundledVersion || '—'})`,
      `${tr('Workspace deployed Bridge')}: ${status.deployedVersion ? 'v' + status.deployedVersion : tr('Not deployed')}`,
      `${tr('CODESYS running Bridge')}: ${status.runningOnline ? 'v' + (status.runningVersion || '?') + (status.runningPid ? ' · PID ' + status.runningPid : '') : tr('OFFLINE')}`,
      `${tr('Protocol compatibility')}: ${status.runningOnline ? (status.protocolCompatible ? tr('Compatible') : tr('Incompatible')) + ` (v${status.runningProtocolVersion ?? '?'})` : `v${status.bundledProtocolVersion}`}`,
    ];
    if (status.compatibilityReasons.length) {
      versionLines.push(status.compatibilityReasons.join(' '));
    }
    const hot = hb?.capabilities?.includes('bridge_reload_v1') && hb.bridgeReload;
    const later = deferred(status,hb);
    versionLines.push('', later ? nextLaunch() : hot && !status.bridgeNewer
      ? tr('Update Bridge keeps the IDE and project open. Save and log out first.')
      : tr(status.nextStep));
    const detail = versionLines.join('\n');

    const titleByState: Record<BridgeStatusReport['state'], string> = {
      not_deployed: tr('Bridge not deployed'),
      deployed_offline: tr('Bridge deployed (offline)'),
      up_to_date: tr('Bridge up to date'),
      update_available: tr('Bridge update available (compatible)'),
      incompatible: tr('Bridge incompatible (writes paused)'),
      restart_required: tr('Bridge reload required in CODESYS'),
      bridge_newer: tr('Bridge newer than extension (compatible)'),
    };

    const actions: string[] = [];
    // A developmental build can add Watch without changing the published semver.
    if (!later && !status.bridgeNewer && status.bundledVersion) {
      actions.push(tr(status.state === 'not_deployed' ? 'Deploy Bridge' : 'Update Bridge'));
    }
    if (!later && (status.reloadRequired || watch)) {
      actions.push(tr('Copy reload script path'));
    }
    if (status.launchRequired) {
      actions.push(tr('Launch Bridge…'));
    }
    if (!later && (status.launchRequired || status.reloadRequired)) {
      actions.push(tr('Copy Windows launcher path'));
    }
    if (status.state === 'incompatible' && status.bridgeNewer) {
      actions.push(tr('Environment and compatibility'));
    }
    if (status.state !== 'up_to_date') {
      actions.push(tr('Recheck Bridge'));
    }

    const show =
      status.state === 'incompatible' || status.state === 'restart_required'
        ? vscode.window.showWarningMessage
        : vscode.window.showInformationMessage;
    const pick = await show(later ? tr('Bridge update on next launch') : titleByState[status.state], { modal: true, detail }, ...actions);
    if (pick === tr('Update Bridge') || pick === tr('Deploy Bridge')) {
      await performBridgeUpgrade(active);
    } else if (pick === tr('Copy reload script path')) {
      await copyReloadScriptPath(status);
    } else if (pick === tr('Launch Bridge…')) {
      await vscode.commands.executeCommand('codesysAnywhere.launchDaemon');
    } else if (pick === tr('Copy Windows launcher path')) {
      await vscode.commands.executeCommand('codesysAnywhere.copyLauncher');
    } else if (pick === tr('Environment and compatibility')) {
      await vscode.commands.executeCommand('codesysAnywhere.capabilities');
    } else if (pick === tr('Recheck Bridge')) {
      await showBridgeCheckDialog(active);
    }
  }

  function maybeNotifyBridgeStatus(active: ThreeWaySyncEngine, hb: ReturnType<ThreeWaySyncEngine['transport']['getHeartbeat']>): void {
    if (upgradingBridge) return;
    const decision = evaluateBridgeRefresh(bridgeRefreshState, {
      workspaceRoot: active.workspaceRoot,
      heartbeat: hb,
      clientVersion: extensionVersion,
      explicitBridgeSourceDir: getBundledBridgeDir(),
    });
    if (decision.transientError) {
      output.appendLine('[BRIDGE CHECK] ' + decision.transientError);
      return;
    }
    if (!decision.shouldNotify || !decision.status) {
      return;
    }
    const status = decision.status;
    if (deferred(status,hb)) {
      void vscode.window.showInformationMessage(nextLaunch());
      return;
    }

    if (status.state === 'incompatible') {
      const action = status.bridgeNewer
        ? tr('Environment and compatibility')
        : status.reloadRequired
          ? tr('Copy reload script path')
          : tr('Update Bridge');
      void vscode.window
        .showWarningMessage(
          `${tr('Bridge incompatible (writes paused)')} · ${tr('CODESYS running')}: v${status.runningVersion || '?'}`,
          action
        )
        .then((pick) => {
          if (pick === tr('Update Bridge')) void performBridgeUpgrade(active);
          else if (pick === tr('Copy reload script path')) void copyReloadScriptPath(status);
          else if (pick === tr('Environment and compatibility')) void vscode.commands.executeCommand('codesysAnywhere.capabilities');
        });
    } else if (status.state === 'restart_required') {
      void vscode.window
        .showWarningMessage(
          `${tr('Bridge reload required in CODESYS')} (${tr('Disk deployed')}: v${status.deployedVersion || '?'} · ${tr('CODESYS running')}: v${status.runningVersion || '?'})`,
          tr('Copy reload script path'),
          tr('Recheck Bridge')
        )
        .then((pick) => {
          if (pick === tr('Copy reload script path')) void copyReloadScriptPath(status);
          else if (pick === tr('Recheck Bridge')) void showBridgeCheckDialog(active);
        });
    } else if (status.state === 'update_available') {
      void vscode.window
        .showInformationMessage(
          `${tr('Bridge update available (compatible)')}: v${status.runningVersion || '?'} → v${status.bundledVersion || extensionVersion}`,
          tr('Update Bridge')
        )
        .then((pick) => {
          if (pick === tr('Update Bridge')) void performBridgeUpgrade(active);
        });
    }
  }

  let shown:boolean|undefined;
  const inlineWatch=new InlineWatch(getWorkspaceRoot);
  context.subscriptions.push(inlineWatch, vscode.commands.registerCommand('codesysAnywhere.inlineInstance',()=>inlineWatch.choose()));
  let watchEnabled=false;
  function enableEditorWatch(enabled:boolean) {
    if(watchEnabled===enabled) return;
    watchEnabled=enabled;
    inlineWatch.enable(enabled);
    void vscode.commands.executeCommand('setContext','codesysAnywhere.canAddToWatch',enabled);
  }
  let lastSeen:ThreeWaySyncEngine|undefined;
  let retry:ReturnType<typeof setTimeout>|undefined;
  let projectWait:ProjectWait|undefined;
  let settle:ReturnType<typeof setTimeout>|undefined;
  let lastButton:'login'|'logout'|undefined;
  context.subscriptions.push({dispose:()=>{clearTimeout(retry); clearTimeout(settle);}});
  const refreshAllUi = (isBackgroundPoll = false): void => {
    const ws = getWorkspaceRoot();
    const configured = isWorkspaceConfigured();
    if (shown!==configured) {
      shown=configured;
      void vscode.commands.executeCommand('setContext','codesysAnywhere.configured',configured);
    }
    if (!ws || !engine || !configured) {
      dialogs.dispose();
      enableEditorWatch(false);
      syncStatusBar.hide();
      buildStatusBar.hide();
      treeProvider.refresh(isBackgroundPoll);
      telemetryProvider.refresh();
      return;
    }

    try {
      engine.getConfig();
      engine.getSourceRoot();
      engine.getObjectMap();
    } catch {
      enableEditorWatch(false);
      dialogs.dispose();
      syncStatusBar.hide(); buildStatusBar.hide(); diagnostics.clear();
      telemetryProvider.refresh(); treeProvider.refresh(true);
      return;
    }
    void history.refresh();
    // Read once so progress, controls and status bar describe the same sample.
    const hb = engine.transport.getHeartbeat();
    const state = displayState(engine,hb);
    const now=Date.now();
    const target=engine.getConfig().projectFile;
    // Last Bridge identity remains useful while an IDE modal is blocking its timer.
    // Only the independently fresh worker snapshot can offer a dialog action.
    const identity=target && monitorEnabled() ? hb ?? engine.transport.getHeartbeat(Number.MAX_SAFE_INTEGER) : null;
    const bound=identity?.projectOpen && identity.openProjectPath && !mismatch(engine,identity);
    // The initial project-open dialog can precede the first matching project.
    // In that case show the interruption only, without subscribing to text.
    const openingOnly=identity?.projectOpen===false && !!identity.dialogSession;
    const link=(bound || openingOnly) && identity?.dialogSession ? {root:ws,pid:identity.pid,session:identity.dialogSession} : undefined;
    dialogs.update((bound || openingOnly || (!identity && !hb && target && monitorEnabled())) ? ws+'\0'+target : undefined,hb?.pid,hb?.timestamp,
      sessionAction?.button ?? (deviceActivity?'device':engine.building?'build':state.syncState==='syncing'?'sync':
      connecting || opening || launching?'connect':verifying?'verify':'idle'),
      state.syncState==='error'||state.buildState==='failed',identity?.codesysVersion,state.lastError,link,openingOnly);
    const previousWait=projectWait;
    projectWait=nextProjectWait(projectWait,hb,now);
    if(projectWait?.candidate && !previousWait?.candidate) {
      clearTimeout(settle);
      settle=setTimeout(()=>refreshAllUi(true),350);
    }
    if(previousWait && !projectWait && !hb && !dialogs.current) {
      void vscode.window.showWarningMessage(tr('Bridge did not respond within 3 minutes. Check Windows dialogs, then choose Connect Workspace again.'));
    }
    if (hb) {
      if (lastSeen !== engine) output.appendLine('[CODESYS] ' + tr('Bridge connected'));
      lastSeen=engine;
      if ((watchEnabled || lastButton==='logout') && hb.plcOnline===false && hb.projectOpen && !mismatch(engine,hb)) {
        // A logout in CODESYS has no corresponding VS Code command callback.
        closeLiveWatch();
        output.appendLine('[CODESYS] ' + tr('Logged out'));
      }
      lastButton=hb.plcOnline===true && !mismatch(engine,hb) && ['run','stop','online'].includes(hb.simulationState||'') ? 'logout' : 'login';
      clearTimeout(retry);
      retry=undefined;
    } else if (lastSeen===engine && !retry && !projectWait && !sessionAction && !deviceActivity && !connecting && !opening && !launching) {
      // Missing files and busy IDEs are not proof of a disconnect. Keep
      // controls locked and check a fresh sample before displaying offline.
      const since=Date.now();
      const checkAgain=()=>{
        if(Date.now()-since>=3000) {retry=undefined;lastSeen=undefined;}
        else retry=setTimeout(checkAgain,500);
        refreshAllUi(true);
      };
      retry=setTimeout(checkAgain,150);
      // Do not paint a transient Windows file lock as lost connectivity.
      if(isBackgroundPoll)return;
    }
    const checking=!hb && lastSeen===engine && !!retry;
    const waiting=!!projectWait || opening || connecting || launching;
    const button=sessionAction?.button ?? (checking ? lastButton : undefined);
    const label = sessionAction?.label || deviceActivity || (hb?.projectActivity === 'libraries' ? tr('Loading project libraries…')
      : hb?.projectActivity === 'opening' ? tr('Opening project…')
      : waiting && !hb?.projectOpen ? tr('Waiting for CODESYS…')
      : projectWait?.candidate || checking ? tr('Checking connection…')
      : engine.building ? tr('Building…')
      : state.syncState === 'syncing' && hb ? tr('Syncing…')
      : opening || connecting ? tr('Opening project and checking ST…')
      : verifying ? tr('Checking working copy…') : '');
    if(label && label!==activity?.label) output.appendLine('[CODESYS] ' + label);
    activity=label ? {label,since:activity?.since ?? projectWait?.since ?? now,
      pendingLink:waiting || checking || !!sessionAction || !!deviceActivity,button} : undefined;
    enableEditorWatch(!activity && !!engine.getConfig().projectFile && !!hb?.projectOpen && !mismatch(engine,hb) &&
      readableTarget(hb));
    frame={engine,state,hb,checking};
    try {
    const pills = formatStatusBarPills(configured, state, hb, engine.building, checking||waiting,mismatch(engine,hb));

    syncStatusBar.text = activity ? '$(sync~spin) CDS · '+activity.label : pills.syncText;
    syncStatusBar.tooltip = activity?.label || pills.syncTooltip;
    syncStatusBar.command = state.gitPause?.reason==='conflict' ? 'workbench.view.scm' : Object.keys(state.conflicts).length ? 'codesysAnywhere.review' : !configured ? 'codesysAnywhere.getStarted' :
      (!hb?.projectOpen || !state.baseCommitSha) ? 'codesysAnywhere.connect' : 'codesysAnywhere.syncNow';
    syncStatusBar.backgroundColor =
      pills.syncSeverity === 'error'
        ? new vscode.ThemeColor('statusBarItem.errorBackground')
        : pills.syncSeverity === 'warning'
          ? new vscode.ThemeColor('statusBarItem.warningBackground')
          : undefined;
    if(dialogs.current) {
      syncStatusBar.text='$(warning) CDS · '+tr('Waiting for input');
      syncStatusBar.tooltip=tr('CODESYS is waiting for input');
      syncStatusBar.command='codesysAnywhere.dialogDetails';
      syncStatusBar.backgroundColor=new vscode.ThemeColor('statusBarItem.warningBackground');
    }
    syncStatusBar.show();

    buildStatusBar.text = pills.buildText;
    buildStatusBar.tooltip = pills.buildTooltip;
    buildStatusBar.backgroundColor =
      pills.buildSeverity === 'error'
        ? new vscode.ThemeColor('statusBarItem.errorBackground')
        : undefined;
    if (configured) {
      buildStatusBar.show();
    } else {
      buildStatusBar.hide();
    }

    applyDiagnosticsToEditor(state.diagnostics || []);
    treeProvider.refresh(isBackgroundPoll);
    telemetryProvider.refresh();
    maybeNotifyBridgeStatus(engine, hb);
    } finally { frame=undefined; }
  };

  const syncSettingsFromVsCodeConfig = (): void => {
    if (!engine || !isWorkspaceConfigured()) {
      return;
    }
    const vsCfg = vscode.workspace.getConfiguration('codesysAnywhere');
    engine.updateConfig({
      autoSyncOnSave: vsCfg.get<boolean>('autoSyncOnSave', true),
      debounceMs: vsCfg.get<number>('debounceMs', 300),
      autoSaveProject: vsCfg.get<boolean>('autoSaveProject', false),
      autoBuildOnSync: vsCfg.get<boolean>('autoBuildOnSync', false),
      ...(vsCfg.get<string>('macWorkspacePath')
        ? { macWorkspacePath: vsCfg.get<string>('macWorkspacePath')! }
        : {}),
      ...(vsCfg.get<string>('windowsWorkspacePath')
        ? { windowsWorkspacePath: vsCfg.get<string>('windowsWorkspacePath')! }
        : {}),
    });
  };

  const attachWorkspaceEngine = (): void => {
    if (scheduler) {
      scheduler.dispose();
      scheduler = null;
    }
    resetBridgeRefreshState();
    activity = undefined;
    projectWait = undefined;
    clearTimeout(retry);
    clearTimeout(settle);
    retry=undefined;
    settle=undefined;
    lastSeen=undefined;
    lastButton=undefined;
    const ws = getWorkspaceRoot();
    if (!ws) {
      engine = null;
      diagnostics.clear();
      refreshAllUi();
      return;
    }
    engine = new ThreeWaySyncEngine(ws);
    // A launcher can start the IDE before the extension activates. Its marker
    // affects presentation only and never substitutes for a live heartbeat.
    try {
      const stamp = fs.statSync(path.join(engine.transport.transportRoot,'ide-launch')).mtimeMs;
      if (stamp <= Date.now() && Date.now()-stamp < 180000) projectWait = {since:Math.floor(stamp)};
    } catch { /* no pending external launch */ }
    engine.onStateChanged(() => refreshAllUi());
    scheduler = new AutoSyncScheduler(engine, {
      projectOpening: () => connecting || opening || launching || upgradingBridge,
      getDirtyBufferRelPaths,
      onSyncCompleted: (summary) => {
        output.appendLine(
          `[SYNC] status=${summary.status} ↑${summary.pushed.length} ↓${summary.pulled.length} ⇄${summary.merged.length} conflicts=${summary.conflicts.length}`
        );
        refreshAllUi();
      },
      onSyncError: (err) => {
        output.appendLine(`[SYNC ERROR] ${err.message}`);
        refreshAllUi();
      },
    });
    if (isWorkspaceConfigured()) {
      if (vscode.workspace.isTrusted && fs.existsSync(path.join(ws,'.git'))) {
        try { excludeWorkspaceRuntime(ws, engine.getConfig().projectFile, false); }
        catch (err) { output.appendLine('[Git] ' + String(err)); }
      }
      scheduler.startReconnectMonitor();
    }
    refreshAllUi();
  };

  // Periodic lightweight UI heartbeat & external CLI/MCP state refresh (diff-guarded, zero DOM flicker)
  const uiPollTimer = setInterval(() => {
    if (engine) {
      refreshAllUi(true);
    }
  }, 2500);
  context.subscriptions.push({ dispose: () => clearInterval(uiPollTimer) },
    vscode.window.onDidChangeWindowState(({focused}) => {
      if (focused && engine && !sessionAction) refreshAllUi(true);
    }));

  // Hook save & file watcher events
  const handlePossibleStChange = (uri: vscode.Uri): void => {
    if (!engine || !scheduler || !isWorkspaceConfigured() || uri.scheme !== 'file') {
      return;
    }
    if (!uri.fsPath.toLowerCase().endsWith('.st')) {
      return;
    }
    const srcRoot = path.resolve(engine.getSourceRoot());
    const absFile = path.resolve(uri.fsPath);
    if (!absFile.startsWith(`${srcRoot}${path.sep}`)) {
      return;
    }
    const relPath = path.relative(srcRoot, absFile).replace(/\\/g, '/');
    scheduler.notifyFileSavedOrChanged(relPath);
  };

  const stWatcher = vscode.workspace.createFileSystemWatcher('**/*.st');
  context.subscriptions.push(
    stWatcher,
    vscode.workspace.onDidSaveTextDocument((doc) => handlePossibleStChange(doc.uri)),
    stWatcher.onDidChange((uri) => handlePossibleStChange(uri)),
    stWatcher.onDidCreate((uri) => handlePossibleStChange(uri)),
    stWatcher.onDidDelete((uri) => handlePossibleStChange(uri)),
    vscode.workspace.onDidChangeConfiguration((ev) => {
      if (ev.affectsConfiguration('codesysAnywhere.nativeSections') || ev.affectsConfiguration('codesysAnywhere.showOnStartup')) {
        telemetryProvider.refresh(true);
      } else if (ev.affectsConfiguration('codesysAnywhere')) {
        syncSettingsFromVsCodeConfig();
        refreshAllUi();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => attachWorkspaceEngine())
  );

  const resolveConflictTargetArg = async (arg?: string | ObjectTreeNode): Promise<string | undefined> => {
    if (typeof arg === 'string' && arg) {
      return arg;
    }
    if (typeof arg==='object') {
      arg=resolveNode(arg);
      if (!arg) return;
    }
    if (arg && typeof arg === 'object' && arg.relPath) {
      return arg.relPath;
    }
    if (!engine) {
      return undefined;
    }
    const conflicts = Object.values(engine.getState().conflicts || {});
    if (conflicts.length === 0) {
      void vscode.window.showInformationMessage(tr('No active CODESYS sync conflicts.'));
      return undefined;
    }
    if (conflicts.length === 1) {
      return conflicts[0].relPath;
    }
    const picked = await vscode.window.showQuickPick(
      conflicts.map((c) => ({ label: c.name, description: c.relPath, relPath: c.relPath })),
      { placeHolder: tr('Select conflicted ST object') }
    );
    return picked?.relPath;
  };

  const draftPath = (active:ThreeWaySyncEngine,c:ConflictRecord) =>
    path.join(active.workspaceRoot,'.codesys-anywhere','conflicts',identity(c),'result.st');
  const statusFor=(active:ThreeWaySyncEngine,c:ConflictRecord)=>{
    const file=draftPath(active,c);
    const dirty=vscode.workspace.textDocuments.some(doc=>doc.uri.fsPath===file && doc.isDirty);
    let text:string|undefined;
    try {
      if (fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()) text=fs.readFileSync(file,'utf8');
    } catch { return 'Review and save result.st first.'; }
    return draftStatus(c,text,dirty,context.workspaceState.get<string>('draft:'+identity(c)));
  };
  const ready='Draft saved · awaiting application';
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(async doc=>{
    const active=engine;
    if (!active || doc.uri.scheme!=='file' || path.basename(doc.uri.fsPath)!=='result.st') return;
    const c=Object.values(active.getState().conflicts).find(c=>draftPath(active,c)===doc.uri.fsPath);
    if (!c) return;
    await context.workspaceState.update('draft:'+identity(c),digest(doc.getText()));
    refreshAllUi();
    if (statusFor(active,c)!==ready) {
      void vscode.window.showWarningMessage(tr(statusFor(active,c)));
      return;
    }
    const apply=tr('Apply merge result');
    if (await vscode.window.showInformationMessage(tr(ready)+' · '+c.name,apply)===apply &&
        active===engine && active.getState().conflicts[c.relPath] && identity(active.getState().conflicts[c.relPath])===identity(c))
      await vscode.commands.executeCommand('codesysAnywhere.applyMerge',c.relPath);
  }));
  context.subscriptions.push(vscode.commands.registerCommand('codesysAnywhere.review',async(arg?:ObjectTreeNode)=>{
    const active=engine;
    const rel=await resolveConflictTargetArg(arg);
    if (!active || active!==engine || !rel) return;
    const c=active.getState().conflicts[rel];
    if (!c) return;
    const status=statusFor(active,c);
    const structural=['modify_delete','delete_modify'].includes(c.reason);
    const items=[{label:tr(structural?'Compare versions':'Open Merge Editor'),id:'openConflictDiff'}];
    if (status===ready) items.unshift({label:tr('Apply merge result'),id:'applyMerge'});
    if (c.reason!=='modify_delete') items.push({label:tr('Keep VS Code version'),id:'acceptLocal'});
    items.push({label:tr('Keep CODESYS version'),id:'acceptRemote'});
    const pick=await vscode.window.showQuickPick(items,{title:c.name,placeHolder:tr(status)});
    const current=active.getState().conflicts[rel];
    if (pick && active===engine && current && identity(c)===identity(current))
      await vscode.commands.executeCommand('codesysAnywhere.'+pick.id,rel);
  }));
  let applying=false;

  attachWorkspaceEngine();
  let inspecting=false;
  let reviewingStructure=false;
  // Register Commands
  context.subscriptions.push(
    ...['traceVariable','libraryParameters'].map(id=>vscode.commands.registerCommand('codesysAnywhere.'+id,()=>{
      const active=engine;
      if(!active||!isWorkspaceConfigured())return vscode.window.showWarningMessage(tr('Connect Workspace before verification.'));
      const library=id==='libraryParameters';
      const editor=vscode.window.activeTextEditor;
      const word=editor?.document.getWordRangeAtPosition(editor.selection.active);
      const term=!library&&editor&&word&&/\.st$/i.test(editor.document.fileName)?editor.document.getText(word):'';
      const panel=vscode.window.createWebviewPanel('codesysAnywhere.'+id,tr(library?'Library parameters':'Trace variable'),
        vscode.ViewColumn.Active,{enableScripts:true,localResourceRoots:[]});
      let busy=false,closed=false,last:Page|undefined;
      const render=(q:Query)=>{panel.webview.html=analysisHtml(q,last,getDirtyBufferRelPaths().size)};
      const listener=panel.webview.onDidReceiveMessage(async message=>{
        if(busy||closed||!message||typeof message!=='object')return;
        busy=true;
        try {
          if(active!==engine)throw Error(tr('Reopen this view for the current workspace.'));
          if(!library&&Number.isInteger(message.open)){
            const row=last?.items[message.open];
            if(!row?.file||!row.line)return;
            const file=safeFile(safeSourceRoot(active.workspaceRoot,active.getSourceRoot()),row.file);
            const pos=new vscode.Position(row.line-1,0);
            await vscode.window.showTextDocument(vscode.Uri.file(file),{viewColumn:vscode.ViewColumn.Beside,selection:new vscode.Range(pos,pos)});
            return;
          }
          const q:Query={mode:library?'parameters':message.mode,term:message.term,scope:library?'':message.scope,offset:message.offset};
          const {command,args}=requestFor(q,library);
          const data=await analyze(command,active.workspaceRoot,args);
          if(closed)return;
          if(active!==engine)throw Error(tr('Reopen this view for the current workspace.'));
          last=data as Page;
          render(q);
        } catch(err){
          if(!closed){
            const reason=library&&/restart the workspace Bridge/i.test(String(err))
              ?tr('Deploy the updated Bridge and restart it in CODESYS.'):recovery(err);
            void panel.webview.postMessage({error:tr('Inspection stopped')+' · '+reason});
          }
        } finally {busy=false}
      });
      panel.onDidDispose(()=>{closed=true;listener.dispose()});
      render({mode:library?'parameters':'upstream',term,scope:'',offset:0});
    })),
    ...Object.entries({inspectTasks:'tasks',inspectLibraries:'libraries',inspectDevices:'devices',inspectIO:'io'})
      .map(([id,section])=>vscode.commands.registerCommand('codesysAnywhere.'+id,()=>
        vscode.commands.executeCommand('codesysAnywhere.inspect',section))),
    ...(['inspect','integrity','capabilities','diagnose'] as const).map(action =>
      vscode.commands.registerCommand('codesysAnywhere.' + action, async (section?:string) => {
        const active = engine;
        if (!active || !isWorkspaceConfigured()) {
          void vscode.window.showWarningMessage(tr('Connect Workspace before verification.'));
          return;
        }
        if(action==='inspect'){
          if(inspecting)return;
          inspecting=true;
        }
        try {
          const capOptions = { clientVersion: extensionVersion, explicitBridgeSourceDir: getBundledBridgeDir() };
          const report = action === 'diagnose' ? await active.diagnoseProject()
            : action === 'inspect' ? await vscode.window.withProgress(
              {location:vscode.ProgressLocation.Notification,title:tr('Reading project configuration…')},
              ()=>active.inspectProject(undefined,true))
            : action === 'integrity' ? await active.checkIntegrity()
            : active.capabilities({
                ...capOptions,
                git: await checkGitEnvironmentAsync({ workspaceRoot: active.workspaceRoot, forceRefresh: true }),
              });
          if (active !== engine) return;
          const panel = vscode.window.createWebviewPanel('codesysAnywhere.report', tr(action),
            vscode.ViewColumn.Active, {enableScripts:action==='inspect' || action==='capabilities', localResourceRoots:[]});
          panel.webview.html = renderReport(action, report, getDirtyBufferRelPaths().size,section);
          if (action === 'capabilities') {
            const sub = panel.webview.onDidReceiveMessage(async (msg: { action?: string }) => {
              if (!msg || typeof msg !== 'object' || active !== engine) return;
              if (msg.action === 'upgradeBridge') {
                await performBridgeUpgrade(active);
              } else if (msg.action === 'copyReloadScript') {
                const st = inspectBridgeStatus(active.workspaceRoot, capOptions);
                await copyReloadScriptPath(st);
              } else if (msg.action === 'copyLauncher') {
                await vscode.commands.executeCommand('codesysAnywhere.copyLauncher');
              } else if (msg.action === 'copyTrustCommand') {
                const git = await checkGitEnvironmentAsync({ workspaceRoot: active.workspaceRoot, forceRefresh: true });
                if (git.safeDirectoryCommand) {
                  await vscode.env.clipboard.writeText(git.safeDirectoryCommand);
                  void vscode.window.showInformationMessage(tr('Trust command copied. Run it after verifying ownership, then recheck.'));
                }
              } else if (msg.action === 'downloadGit') {
                await vscode.env.openExternal(vscode.Uri.parse(getGitInstallGuide(process.platform).downloadUrl));
              }
              if (msg.action === 'recheck' || msg.action === 'upgradeBridge') {
                const fresh = active.capabilities({
                  ...capOptions,
                  git: await checkGitEnvironmentAsync({ workspaceRoot: active.workspaceRoot, forceRefresh: true }),
                });
                panel.webview.html = renderReport('capabilities', fresh, getDirtyBufferRelPaths().size);
              }
            });
            panel.onDidDispose(() => sub.dispose());
          }
        } catch (err) {
          void vscode.window.showErrorMessage(tr('Inspection stopped') + ' · ' + recovery(err));
        } finally {
          if(action==='inspect') inspecting=false;
        }
      })
    ),
    vscode.commands.registerCommand('codesysAnywhere.getStarted', async (mode?: StartMode) => {
      if (settingUp) return;
      if (typeof mode!=='string') mode=undefined;
      settingUp = true;
      try {
        const ready = await getStarted(context,mode);
        if (ready) {
          attachWorkspaceEngine();
          if (ready.connect) await vscode.commands.executeCommand('codesysAnywhere.connect');
        }
      } catch (err) {
        void vscode.window.showErrorMessage(tr('Setup stopped. Original unchanged. Check Git, folder permissions and any partial copy before retrying. ') + recovery(err));
      } finally { settingUp = false; }
    }),
    vscode.commands.registerCommand('codesysAnywhere.copyLauncher', async ()=>{
      if (!engine || !isWorkspaceConfigured()) return;
      const root=engine.getConfig().windowsWorkspacePath;
      const launcher='start_codesys_daemon.bat';
      if (!root || !path.win32.isAbsolute(root) || !fs.existsSync(path.join(engine.workspaceRoot,'.codesys-anywhere','bridge',launcher))) {
        void vscode.window.showWarningMessage(tr('Check the Windows path and deploy Bridge first.'));
        return;
      }
      const target=path.win32.join(root,'.codesys-anywhere','bridge',launcher);
      await vscode.env.clipboard.writeText(target);
      void vscode.window.showInformationMessage(tr('Launcher path copied. Open in Windows Explorer only if Bridge is offline.')+' '+target);
    }),
    vscode.commands.registerCommand('codesysAnywhere.excludeRuntime', () => {
      if (!engine || !isWorkspaceConfigured()) return;
      excludeWorkspaceRuntime(engine.workspaceRoot,engine.getConfig().projectFile);
      void vscode.window.showInformationMessage(tr('Local Git exclusions updated. Tracked files remain tracked.'));
    }),
    vscode.commands.registerCommand('codesysAnywhere.connect', async () => {
      if (connecting || opening || launching) return;
      const current = engine;
      if (!current || !isWorkspaceConfigured() || !current.getConfig().projectFile) {
        await vscode.commands.executeCommand('codesysAnywhere.getStarted');
        return;
      }
      try {
        if (getDirtyBufferRelPaths().size) throw new Error(tr('Save local ST buffers first.'));
        connecting = true;
        refreshAllUi();
        await scheduler?.waitForActiveSync();
        if (current!==engine) return;
        const target = current.getConfig().projectFile;
        if (!current.transport.isAgentOnline()) {
          if (process.platform === 'linux') {
            throw new Error(tr('Start .codesys-anywhere/bridge/start_codesys_daemon.bat in Windows, then reconnect.'));
          }
          await vscode.commands.executeCommand('codesysAnywhere.launchDaemon','interactive');
          if (!current.transport.isAgentOnline()) return;
        }
        if (current !== engine || getDirtyBufferRelPaths().size) throw new Error(tr('Editor changed. Reconnect.'));
        const result = await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification, title: tr('Connecting to ') + target,
        }, async () => {
          // Reuse an operator's open session. open_project would reject an
          // online IDE and must never be used to switch it or force a logout.
          if (current.transport.getHeartbeat()?.plcOnline!==true) {
            try { return await current.openAndInitializeProject(target); }
            catch (error) { if (!(error instanceof ReadOnlyReconnectError)) throw error; }
          }
          const before=current.transport.getHeartbeat();
          const status=await current.transport.sendRequest<AgentHeartbeat>('get_status',{},10000);
          if (current!==engine || current.getConfig().projectFile!==target || !status.ok ||
              !confirmsReadOnlyProject(before,status.data,file=>current.sameProject(target,file)))
            throw new Error(tr('Check the open project in Windows.'));
          return undefined;
        });
        // The message store is quick to read and can contain historical entries.
        // Only request a full inspection when the user opens the diagnosis.
        const checkHeartbeat = current.transport.getHeartbeat();
        if (checkHeartbeat?.capabilities?.includes('read_messages')) {
          void current.readIdeMessages().then(async messages => {
            const stillCurrent = () => current === engine && current.getConfig().projectFile === target &&
              current.transport.getHeartbeat()?.pid === checkHeartbeat.pid &&
              current.sameProject(target, current.transport.getHeartbeat()?.openProjectPath || '');
            const findings = environmentFindings(messages);
            if (!findings.length || !stillCurrent()) return;
            const review = tr('Review dependencies');
            const hint = findings[0].code === 'DEVICE_DESCRIPTION_MISSING'
              ? tr('CODESYS reported a missing device description. Check the model and version before rebuilding.')
              : tr('CODESYS reported unresolved libraries. Review placeholders and compiler compatibility.');
            if (await vscode.window.showWarningMessage(hint, review) === review && stillCurrent()) {
              await vscode.commands.executeCommand('codesysAnywhere.diagnose');
            }
          }).catch(err => output.appendLine('[Dependencies] ' + String(err)));
        }
        if (!result) {
          void vscode.window.showInformationMessage(tr('Connected in read-only mode. ST files have not been synchronized.'));
          return;
        }
        if (result.syncSummary.status==='conflict') {
          void vscode.window.showWarningMessage(tr('Review conflicts before continuing.'));
          return;
        }
        if (result.syncSummary.status !== 'synced') throw new Error(result.syncSummary.message || result.syncSummary.status);
        refreshAllUi();
        void vscode.window.showInformationMessage(current.transport.getHeartbeat()?.writeCompatible===false
          ? tr('Connected in read-only mode. Automatic sync is disabled.')
          : tr('Connected to ') + target + tr('. Edit the ST files in src.'));
      } catch (err) {
        projectWait=undefined;
        void vscode.window.showErrorMessage(tr('Connect stopped. ') + recovery(err));
      } finally { connecting = false; refreshAllUi(); }
    }),
    vscode.commands.registerCommand('codesysAnywhere.initWorkspace', async () => {
      const ws = getWorkspaceRoot();
      if (!ws || !engine) {
        void vscode.window.showErrorMessage(tr('Open a single workspace folder per window.'));
        return;
      }

      let deployedOnDisk = false;
      try {
        if (!isWorkspaceConfigured()) checkDestination(ws);
        const defaultWinPath = ws.startsWith('/Users/')
          ? `Z:\\${ws.split('/').slice(3).join('\\')}`
          : ws;

        const winPath = await vscode.window.showInputBox({
          title: tr('CODESYS Anywhere — Windows Mapped Workspace Path'),
          prompt: tr('Path to this workspace inside your Windows VM / CODESYS host'),
          value: engine.getConfig().windowsWorkspacePath !== ws ? engine.getConfig().windowsWorkspacePath : defaultWinPath,
        });
        if (winPath === undefined) {
          return;
        }

        const sourceDir = await vscode.window.showInputBox({
          title: tr('CODESYS Anywhere — Structured Text Source Directory'),
          prompt: tr('Relative folder where projected .st files live'),
          value: engine.getConfig().sourceDir || 'src',
        });
        if (!sourceDir) {
          return;
        }

        localChild(ws,sourceDir);
        if (isWorkspaceConfigured() && sourceDir !== engine.getConfig().sourceDir && engine.gitStore.hasBaseline())
          throw new Error(tr('Keep the existing source directory for this baseline.'));
        const current = engine;
        const git = await showGitCheck(ws, true);
        if (!git.available || engine !== current || getWorkspaceRoot() !== ws) return;
        const deployed = await updateRunningBridge(ws, await bridgeSigningKey(), {
          clientVersion: extensionVersion,
          explicitBridgeSourceDir: getBundledBridgeDir(),
        });

        deployedOnDisk = true;
        current.gitStore.ensureGitRepo();
        excludeWorkspaceRuntime(ws, current.getConfig().projectFile);
        current.updateConfig({
          sourceDir,
          macWorkspacePath: ws,
          windowsWorkspacePath: winPath,
        });

        scheduler?.startReconnectMonitor();
        resetBridgeRefreshState();
        output.appendLine(`[INIT] Deployed CODESYS Bridge v${deployed.deployedVersion} to ${deployed.targetBridgeDir}`);
        refreshAllUi();
        if (deployed.reloadRequired) {
          void vscode.window.showInformationMessage(nextLaunch());
        } else {
          void vscode.window.showInformationMessage(
            tr('Bridge deployed. Run in Windows: ')+path.basename(deployed.windowsLauncherPath)
          );
        }
      } catch (err) {
        void vscode.window.showErrorMessage((deployedOnDisk ? tr('Disk deployed') : tr('Deploy Bridge failed')) + ' · ' + recovery(err));
      }
    }),

    vscode.commands.registerCommand('codesysAnywhere.openProject', async () => {
      const ws = getWorkspaceRoot();
      if (!ws || !engine) {
        return;
      }
      if (!isWorkspaceConfigured()) {
        await vscode.commands.executeCommand('codesysAnywhere.getStarted');
        return;
      }
      if (getDirtyBufferRelPaths().size) {
        void vscode.window.showWarningMessage(tr('Save local edits before switching projects.'));
        return;
      }
      const uris = await vscode.window.showOpenDialog({
        defaultUri: vscode.Uri.file(ws),
        canSelectMany: false,
        openLabel: tr('Open Working Copy in CODESYS'),
        filters: {
          'CODESYS Projects & Libraries': ['project', 'library'],
        },
      });
      if (!uris?.length) return;
      const relative = path.relative(ws, uris[0].fsPath);
      if (relative.startsWith('..') || path.isAbsolute(relative) || relative.startsWith('.codesys-anywhere')) {
        void vscode.window.showWarningMessage(tr('Use Get Started to import an external project. Select a working copy in this workspace.'));
        return;
      }
      if (connecting || launching || opening || ws!==getWorkspaceRoot()) return;
      if (!engine.transport.isAgentOnline()) {
        void vscode.window.showWarningMessage(tr('Launch CODESYS Bridge before switching projects.'));
        return;
      }
      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: tr('Opening target in CODESYS & exporting ST baseline...'),
          },
          async () => {
            opening = true;
            refreshAllUi();
            const active=engine;
            await scheduler?.waitForActiveSync();
            if (!active || active!==engine || ws!==getWorkspaceRoot() || getDirtyBufferRelPaths().size)
              throw new Error(tr('Editor changed. Reconnect.'));
            const res = await active.openAndInitializeProject(uris[0].fsPath);
            output.appendLine(
              `[OPEN] Opened ${res.openResult.openProjectPath} (${res.openResult.objectCount} ST objects)`
            );
          }
        );
        refreshAllUi();
      } catch (err) {
        projectWait=undefined;
        void vscode.window.showErrorMessage(tr('Open Project failed')+' · '+recovery(err));
      } finally { opening = false; refreshAllUi(); }
    }),

    vscode.commands.registerCommand('codesysAnywhere.syncNow', async () => {
      if (!scheduler || !engine || !isWorkspaceConfigured()) {
        return;
      }
      try {
        if(reviewingStructure)return;
        const active=engine;
        const review=active.getState().gitPause?.review;
        if(review){
          reviewingStructure=true;
          try {
            const apply=tr('Apply and sync');
            const lines=[...review.remove.map(file=>'− '+JSON.stringify(file)),...review.create.map(file=>'+ '+JSON.stringify(file))];
            const answer=await vscode.window.showWarningMessage(tr('Apply these object changes in CODESYS?'),
              {modal:true,detail:[tr('Recreating objects can change their identifiers. Check the current Git branch first.'),
                tr('Delete')+' '+review.remove.length+' · '+tr('Create')+' '+review.create.length,...lines].join('\n')},apply);
            if(answer!==apply||active!==engine||!scheduler)return;
            if(getDirtyBufferRelPaths().size) return vscode.window.showWarningMessage(tr('Save local ST buffers first.'));
          } finally {reviewingStructure=false}
        }
        const summary = await scheduler.triggerNow(false,false,review?.token);
        refreshAllUi();
        if (summary.status === 'conflict') {
          void vscode.window.showWarningMessage(
            tr('Review conflicts before continuing.')
          );
        }
      } catch (err) {
        void vscode.window.showErrorMessage(tr('Sync failed')+' · '+recovery(err));
      }
    }),

    vscode.commands.registerCommand('codesysAnywhere.verifyAndSave', async () => {
      if (!scheduler || !engine || !engine.getState().baseCommitSha) {
        void vscode.window.showWarningMessage(tr('Connect Workspace before verification.'));
        return;
      }
      if (verifying || connecting || launching || engine.building) return;
      if (getDirtyBufferRelPaths().size) return vscode.window.showWarningMessage(tr('Save local ST buffers first.'));
      verifying=true;
      telemetryProvider.refresh();
      const active = scheduler;
      try {
        const summary = await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification, title: tr('Syncing, checking and saving working copy...'),
        }, () => active.verifyAndSave());
        if (active !== scheduler) return;
        refreshAllUi();
        if (summary.status !== 'synced' || !summary.buildResult) {
          void vscode.window.showWarningMessage(tr('Save paused. ') + recovery(summary.message || summary.status));
        } else if (summary.buildResult.errors) {
          void vscode.window.showErrorMessage(tr('Build failed. Changes are in CODESYS memory, working copy not saved.'));
          void vscode.commands.executeCommand('workbench.actions.view.problems');
        } else {
          void vscode.window.showInformationMessage(tr('Working copy saved. Warnings: ') + summary.buildResult.warnings);
        }
      } catch (err) {
        void vscode.window.showErrorMessage(tr(tr('Verification stopped. ')) + recovery(err));
      } finally { verifying=false; refreshAllUi(); }
    }),

    vscode.commands.registerCommand('codesysAnywhere.build', async () => {
      if (!engine) {
        return;
      }
      try {
        if (getDirtyBufferRelPaths().size) throw new Error(tr('Save your ST editor buffers first.'));
        const res = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: tr('Running CODESYS compiler check...'),
          },
          () => engine!.build()
        );
        output.appendLine(`[BUILD] mode=${res.mode} errors=${res.errors} warnings=${res.warnings}`);
        refreshAllUi();
        if (res.errors > 0) {
          void vscode.commands.executeCommand('workbench.actions.view.problems');
        }
      } catch (err) {
        void vscode.window.showErrorMessage(tr('Build failed')+' · '+recovery(err));
      }
    }),

    vscode.commands.registerCommand('codesysAnywhere.saveProject', async () => {
      if (!engine) {
        return;
      }
      try {
        if (getDirtyBufferRelPaths().size) throw new Error(tr('Save your ST editor buffers first.'));
        await engine.saveProject(true);
        output.appendLine('[SAVE] Saved CODESYS project with rolling backup.');
        refreshAllUi();
        void vscode.window.showInformationMessage(tr('CODESYS project saved.'));
        return true;
      } catch (err) {
        void vscode.window.showErrorMessage(tr('Save failed')+' · '+recovery(err));
      }
    }),

    vscode.commands.registerCommand('codesysAnywhere.createObject', async (node?: ObjectTreeNode) => {
      if (creating) return;
      const active = engine;
      if (!active || !isWorkspaceConfigured() || !active.getState().baseCommitSha) {
        return vscode.window.showWarningMessage(tr('Open your CODESYS project and finish the first sync before adding objects.'));
      }
      creating = true;
      try {
        await newObject(active, resolveNode(node), () => active === engine && !getDirtyBufferRelPaths().size);
      } catch (err) {
        void vscode.window.showErrorMessage(tr('Create Object failed')+' · '+recovery(err));
      } finally {
        creating = false;
        refreshAllUi();
      }
    }),

    vscode.commands.registerCommand('codesysAnywhere.deleteObject', async (node?: ObjectTreeNode) => {
      node=resolveNode(node);
      if (!engine || !node?.relPath) {
        return;
      }
      const confirm = await vscode.window.showWarningMessage(
        tr(tr('Delete from disk and CODESYS?')) + ' ' + node.label,
        { modal: true },
        tr('Delete')
      );
      if (confirm !== tr('Delete')) {
        return;
      }
      try {
        await engine.deleteStObject(node.relPath);
        refreshAllUi();
      } catch (err) {
        void vscode.window.showErrorMessage(tr('Delete failed')+' · '+recovery(err));
      }
    }),

    ...(['openConflictDiff', 'applyMerge', 'acceptLocal', 'acceptRemote'] as const).map(action =>
      vscode.commands.registerCommand('codesysAnywhere.' + action, async (arg?: string | ObjectTreeNode) => {
        const active = engine;
        if (!active) return;
        try {
          const rel = await resolveConflictTargetArg(arg);
          if (!rel || engine !== active) return;
          const c = active.getState().conflicts[rel];
          if (!c) throw new Error(tr('Conflict already changed. Refresh and retry.'));
          const key = identity(c);
          const structural = c.reason === 'modify_delete' || c.reason === 'delete_modify';
          if (action === 'acceptLocal' && c.reason === 'modify_delete') {
            throw new Error('Copy the local source outside src before accepting the deletion. Recreate the object explicitly.');
          }
          const merging = action === 'applyMerge';
          if (merging && statusFor(active,c)!==ready) throw new Error(tr(statusFor(active,c)));
          const project = active.getState().activeProjectPath;
          const folder = path.join(active.workspaceRoot, '.codesys-anywhere', 'conflicts', key);
          const result = vscode.Uri.file(path.join(folder, 'result.st'));
          const check = (current: ConflictRecord) => {
            if (active !== engine || active.getState().activeProjectPath !== project || identity(current) !== key)
              throw new Error(tr('Conflict changed. Review the new versions first.'));
            if (getDirtyBufferRelPaths().has(rel)) throw new Error(tr('Save your source buffer and sync first.'));
          };
          check(c);
          if (action === 'openConflictDiff' || merging) {
            // Never overwrite an earlier draft, even after reopening VS Code.
            let dir = active.workspaceRoot;
            for (const part of ['.codesys-anywhere', 'conflicts', key]) {
              dir = path.join(dir, part);
              if (!fs.existsSync(dir)) fs.mkdirSync(dir);
              if (!fs.lstatSync(dir).isDirectory()) throw new Error('Unsafe merge folder');
            }
            const snapshot = (file: string, text: string, draft = false) => {
              const name = path.join(folder, file);
              if (!fs.existsSync(name)) {
                if (merging) throw new Error('Open MERGE and save the result first.');
                fs.writeFileSync(name, text, {flag:'wx'});
              }
              if (!fs.lstatSync(name).isFile() || (!draft && fs.readFileSync(name,'utf8') !== text))
                throw new Error('Invalid merge snapshot ' + file);
              return vscode.Uri.file(name);
            };
            const remote = snapshot('codesys.st', c.remoteContent);
            const local = snapshot('local.st', c.localContent);
            if (structural) {
              if (merging) throw new Error(tr('Choose the whole file for deletion conflicts.'));
              await vscode.commands.executeCommand('vscode.diff', remote, local, 'CODESYS ↔ VS Code · ' + rel);
              return;
            }
            const base = snapshot('base.st', c.baseContent);
            snapshot('result.st', c.previewDiff || c.localContent, true);
            if (!merging) {
              try {
                if (!(await vscode.commands.getCommands(false)).includes('_open.mergeEditor')) throw new Error('Unsupported');
                await vscode.commands.executeCommand('_open.mergeEditor', {
                  base, input1:{uri:remote,title:'CODESYS',description:rel},
                  input2:{uri:local,title:'VS Code',description:rel}, output:result,
                });
              } catch {
                await vscode.commands.executeCommand('vscode.diff', remote, result, 'CODESYS ↔ result.st · ' + rel);
              }
              void vscode.window.showInformationMessage(tr('Save result.st, then apply the merge result to both sides.'));
              return;
            }
          }
          const local = action === 'acceptLocal';
          const deletion = local ? c.reason === 'delete_modify' : c.reason === 'modify_delete';
          const readDraft = () => {
            if (vscode.workspace.textDocuments.some(doc => doc.uri.fsPath === result.fsPath && doc.isDirty))
              throw new Error(tr('Save result.st before applying.'));
            return fs.readFileSync(result.fsPath, 'utf8');
          };
          const text = merging ? readDraft() : undefined;
          if (applying) return;
          applying=true;
          try {
          const description = deletion ? tr('Confirm deletion of ') : merging ? tr('Apply the saved draft to VS Code and CODESYS for ') :
            local ? tr('Keep entire local version of ') : tr('Keep entire CODESYS version of ');
          if (!await vscode.window.showWarningMessage(description + rel + '?', {modal:true}, tr(merging?'Apply merge result':'Apply'))) return;
          await vscode.window.withProgress({
            location:vscode.ProgressLocation.Notification,title:tr('Applying resolution to both sides…')
          }, async () => {
          await active.resolveConflict(rel, merging ? 'merged-text' : local ? 'accept-local' : 'accept-remote',
            text, current => {
              check(current);
              if (merging && readDraft() !== text) throw new Error(tr('Merge draft changed during review.'));
            });
          });
          refreshAllUi();
          void context.workspaceState.update('draft:'+key,undefined);
          void vscode.window.showInformationMessage(tr('Resolution applied to both sides.')+' · '+rel);
          // Only close an unambiguously identified, clean result tab. Some hosts expose no merge input.
          const tabs=vscode.window.tabGroups;
          for (const tab of tabs.all.flatMap(group=>group.tabs)) {
            const input=tab.input as {result?:vscode.Uri;output?:vscode.Uri}|undefined;
            const uri=input instanceof vscode.TabInputTextDiff?input.modified:input?.result??input?.output;
            if (uri?.fsPath===result.fsPath && !tab.isDirty &&
                !vscode.workspace.textDocuments.some(doc=>doc.isDirty && path.dirname(doc.uri.fsPath)===folder))
              await tabs.close(tab,true);
          }
          const source=localChild(active.getSourceRoot(),rel);
          if (active===engine && fs.existsSync(source)) await vscode.commands.executeCommand('vscode.open',vscode.Uri.file(source));
          } finally { applying=false; }
        } catch (err) {
          void vscode.window.showErrorMessage(tr('Conflict review stopped. ') + recovery(err));
        }
      })
    ),

    vscode.commands.registerCommand('codesysAnywhere.copyMcpConfig', async () => {
      const ws = getWorkspaceRoot() || '${workspaceFolder}';
      const mcpBin = path.join(context.extensionPath, 'dist', 'codesys-anywhere.cjs');
      const snippet = JSON.stringify(
        {
          mcpServers: {
            'codesys-anywhere': {
              command: 'node',
              args: [mcpBin, 'mcp', '--workspace', ws],
            },
          },
        },
        null,
        2
      );
      await vscode.env.clipboard.writeText(snippet);
      void vscode.window.showInformationMessage(tr('Copied AI Agent MCP Server JSON configuration to clipboard.'));
    }),

    vscode.commands.registerCommand('codesysAnywhere.showOutput', () => {
      output.show();
    }),

    vscode.commands.registerCommand('codesysAnywhere.launchDaemon', async (mode?:string) => {
      if (launching || opening || (connecting && mode!=='interactive')) return;
      if (engine?.transport.isAgentOnline()) return vscode.window.showInformationMessage(tr('Bridge is already connected.'));
      launching=true;
      try {
      const ws = getWorkspaceRoot();
      if (!ws || !engine) {
        void vscode.window.showErrorMessage(tr('Open a single workspace folder per window.'));
        return;
      }
      if (!isWorkspaceConfigured()) {
        await vscode.commands.executeCommand('codesysAnywhere.getStarted');
        return;
      }
      const modePick = mode==='interactive' ? {headless:false,background:vscode.workspace.getConfiguration('codesysAnywhere').get<boolean>('backgroundLaunch',true)} : await vscode.window.showQuickPick(
        [
          {
            label: tr('Start minimized'),
            description: tr('Keep the interactive IDE on the Windows taskbar.'),
            headless: false, background: true,
          },
          {
            label: tr('Interactive CODESYS IDE Mode'),
            description: tr('Opens visible CODESYS V3.5 window in Windows + live UI sync daemon'),
            headless: false,
          },
          {
            label: tr('Headless Background Engine (--noUI)'),
            description: tr('Runs invisible CODESYS V3.5 compiler & sync daemon in background'),
            headless: true,
          },
        ],
        { placeHolder: tr('Select Windows CODESYS V3.5 Daemon Launch Mode') }
      );
      if (!modePick) {
        return;
      }
      refreshAllUi();
      const bundledBridgeDir = path.join(context.extensionPath, 'dist', 'bridge-bundle');
      try {
        const signingKey = await bridgeSigningKey();
        if (ws !== getWorkspaceRoot() || !vscode.workspace.isTrusted) return;
        const launch = (windowsExecutable?: string) => vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: tr('Launching Windows CODESYS Bridge…'),
          },
          progress => launchWindowsCodesysDaemon(ws, {
            signingKey,
            onDeployed:(version,backup)=>{
              progress.report({message:tr('Bridge files verified. Starting CODESYS…')+' '+version});
              output.appendLine('[BRIDGE] '+version+' · '+(backup || tr('No previous Bridge')));
            },
            headless: modePick.headless,
            background: modePick.background===true,
            waitOnlineMs: 180000,
            windowsExecutable,
            explicitBridgeSourceDir: fs.existsSync(bundledBridgeDir) ? bundledBridgeDir : undefined,
          })
        );
        const exeKey = 'bridge.windowsExecutable';
        const preferred = process.platform === 'win32' ? context.workspaceState.get<string>(exeKey) : undefined;
        let res;
        try {
          res = await launch(preferred);
        } catch (err) {
          if (!(err instanceof WindowsLauncherError) || err.exitCode !== 12) throw err;
          output.appendLine('[LAUNCH] ' + err.message);
          const pick = tr('Locate CODESYS.exe');
          if (await vscode.window.showErrorMessage(tr(err.message), pick) !== pick) return;
          const selected = await vscode.window.showOpenDialog({
            title: pick, canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
            filters: { 'CODESYS.exe': ['exe'] },
          });
          if (!selected?.length || getWorkspaceRoot() !== ws) return;
          const exe = selected[0].fsPath;
          res = await launch(exe);
          if (res.online && res.launched) await context.workspaceState.update(exeKey, exe);
        }
        output.appendLine(
          `[LAUNCH] method=${res.method} online=${res.online} launcher=${res.launcherBatPath}`
        );
        refreshAllUi();
        if (connecting && res.online) return;
        if (res.online) {
          void vscode.window.showInformationMessage(
            'Bridge · '+tr('ONLINE')+' · '+res.heartbeat?.codesysVersion
          );
        } else {
          const script = path.join(path.dirname(res.launcherBatPath), 'codesys_anywhere_daemon.py');
          output.appendLine('[LAUNCH] ' + script);
          const copy = tr('Copy Bridge script path');
          void vscode.window.showWarningMessage(
            tr('No Bridge heartbeat. Check Windows dialogs. If CODESYS is already open, run the workspace Bridge via Tools → Scripting → Execute Script File, then reconnect.'),
            copy
          ).then(choice => {
            if (choice === copy) return vscode.env.clipboard.writeText(script);
          });
        }
      } catch (err) {
        void vscode.window.showErrorMessage(
          tr('Launch Bridge failed')+' · '+recovery(err)
        );
      }
      } finally { launching=false;refreshAllUi(); }
    })
  );
  if (isWorkspaceConfigured() && vscode.workspace.getConfiguration('codesysAnywhere').get('showOnStartup',true)) {
    void (async()=>{
      await vscode.commands.executeCommand('codesysAnywhere.telemetryView.focus',{preserveFocus:true});
      if (nativeSections()) {
        await vscode.commands.executeCommand('codesysAnywhere.history.focus',{preserveFocus:true});
        await vscode.commands.executeCommand('codesysAnywhere.objectsView.focus',{preserveFocus:true});
      }
    })().catch(error=>output.appendLine('[Sidebar] '+String(error)));
  }
  const once = 'openOnce:' + getWorkspaceRoot();
  const requested = context.globalState.get<number>(once);
  if (requested && isWorkspaceConfigured()) {
    void context.globalState.update(once,undefined).then(() => {
      // Trust review can outlast automatic startup. Leave a deliberate way to resume.
      if (Date.now() - requested < 120000) return vscode.commands.executeCommand('codesysAnywhere.connect');
      const open = tr('Open CODESYS project');
      void vscode.window.showInformationMessage(
        tr('Workspace ready. Open the working copy in CODESYS to load ST files.'), open
      ).then(choice => {
        if (choice === open && vscode.workspace.isTrusted && once === 'openOnce:' + getWorkspaceRoot())
          void vscode.commands.executeCommand('codesysAnywhere.connect');
      });
    });
  }
}

export function deactivate(): void {
  closeLiveWatch();
}
