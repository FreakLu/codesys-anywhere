import * as vscode from 'vscode';
import {tr} from './ui/language';

type Entry = [string,string,string?,string?];

export function actionEntries(tools:boolean) {
  const entries:Entry[] = tools ? [
    ['Log in and run simulation','debug-start','simulationLogin'],
    ['Live Watch','pulse','liveWatch'],
    ['Log out of simulation','debug-disconnect','simulationLogout'],
    ['Bridge information','plug','bridgeInfo'],
    ['Check and update Bridge','cloud-download','checkUpdateBridge'],
    ['Check Git environment','git-branch','checkGit'],
    ['View log','output','showOutput'],
    ['Copy MCP configuration','copy','copyMcpConfig'],
    ['Sync settings','settings-gear','settings'],
    ['Source Control','source-control','workbench.view.scm'],
    ['Advanced','tools'],
  ] : [
    ['Project configuration','list-tree','inspect'],
    ['Trace variable','references','traceVariable'],
    ['Library parameters','symbol-parameter','libraryParameters'],
    ['Tasks and calls','symbol-method','inspectTasks'],
    ['Libraries','library','inspectLibraries'],
    ['Devices and connectors','circuit-board','inspectDevices'],
    ['I/O mappings','symbol-interface','inspectIO'],
    ['Diagnose project','pulse','diagnose'],
    ['Compare ST on both sides','diff','integrity'],
    ['Environment and compatibility','verified','capabilities'],
  ];
  const advanced:Entry[] = [
    ['Download and run simulation','cloud-download','simulationDownload'],
    ['Build only','play','build'],['Save project','save','saveProject'],
    ['Launch Bridge…','vm-running','launchDaemon'],
    ['Copy Windows launcher path','copy','copyLauncher'],
    ['Deploy Bridge…','package','initWorkspace'],
    ['Exclude runtime files locally','git-commit','excludeRuntime'],
    ['Show or hide runtime files','eye','toggleRuntime'],
  ];
  return {entries,advanced};
}

export function actionsView(tools:boolean):vscode.TreeDataProvider<vscode.TreeItem> {
  const {entries,advanced}=actionEntries(tools);
  return {
    getTreeItem:item=>item,
    getChildren:parent=>(parent?advanced:entries).map(([title,icon,command])=>{
      const item = new vscode.TreeItem(tr(title),command?vscode.TreeItemCollapsibleState.None:vscode.TreeItemCollapsibleState.Collapsed);
      item.iconPath=new vscode.ThemeIcon(icon);
      item.tooltip=tr(title);
      if (command) item.command={title:tr(title),command:command.includes('.')?command:'codesysAnywhere.'+command};
      return item;
    })
  };
}
