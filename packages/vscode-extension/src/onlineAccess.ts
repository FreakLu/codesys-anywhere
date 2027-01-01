import * as vscode from 'vscode';
import { AgentHeartbeat, onlineSession, onlineIssueHint, OnlineAccessError, supportsOnlineSession } from '@codesys-anywhere/core';
import { tr } from './ui/language';

export function readableTarget(h:AgentHeartbeat|null|undefined) {
  if(!h?.projectOpen || h.plcOnline!==true) return false;
  return (h.simulationState==='run' && !!h.capabilities?.includes('simulation_watch_v1')) ||
    (supportsOnlineSession(h) && h.onlineAccess?.readable===true && h.onlineAccess.state==='run' && h.onlineAccess.approved &&
      h.onlineAccess.programMatches && !!h.capabilities?.includes('online_watch_v1'));
}

/** A VS Code prompt can request access. Only the local IDE operator can grant it. */
export class OnlineAccess {
  private busy=false;
  private readonly offered=new Set<string>();
  constructor(private context:vscode.ExtensionContext, private refresh:()=>void) {}

  offer(root:string,h:AgentHeartbeat) {
    const key='offerOnline:'+root;
    if(this.busy || this.offered.has(root) || !vscode.workspace.isTrusted ||
       !this.context.globalState.get(key) || !supportsOnlineSession(h) || !h.onlineAccess || !('approved' in h.onlineAccess)) return;
    this.offered.add(root);
    void this.context.globalState.update(key,undefined);
    if(!h.onlineAccess.approved && !h.onlineAccess.pending) void this.manage(root,true);
  }

  async manage(root:string|null,offer=false) {
    if(!root || !vscode.workspace.isTrusted || this.busy) return;
    this.busy=true;
    try {
      const info=await onlineSession(root,'status');
      const target=(info.target==='device'?tr('Device'):tr('Simulation'))+' · '+info.label;
      const key='onlineLease:'+root;
      const lease=await this.context.secrets.get(key);
      if(info.state==='unknown') {
        if(offer || (!info.approved && !info.pending)) throw new OnlineAccessError(info.issue!);
      } else if(!info.owned && lease) await this.context.secrets.delete(key);
      const request=tr('Request read access'), revoke=tr('Revoke read access');
      const login=tr('Log in without download'), logout=tr('Log out');
      const options:string[]=[];
      if(info.owned && lease) options.push(logout);
      if(!info.approved && !info.pending) options.push(request);
      if(info.approved && info.state==='offline') options.push(login);
      if(info.approved || info.pending) options.push(revoke);
      const title=target+' · '+(info.pending?tr('Check CODESYS for approval'):info.approved?tr('Read access enabled'):tr('Read access disabled'));
      const choice=offer ? await vscode.window.showInformationMessage(
        tr('Allow Agent login and read-only monitoring for this target?')+' '+target,request,tr('Not now'))
        : await vscode.window.showQuickPick(options,{title,placeHolder:info.issue ? tr(onlineIssueHint(info.issue)) : tr('No download, start or variable writes.')});
      if(!choice || choice===tr('Not now')) return;
      if(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath!==root || !vscode.workspace.isTrusted) return;
      const op=choice===request?'request':choice===login?'login':choice===logout?'logout':'revoke';
      if(op==='revoke' && await vscode.window.showWarningMessage(tr('Revoke read access and end monitoring?'),
        {modal:true}, revoke)!==revoke) return;
      const result=await onlineSession(root,op,op==='logout'?lease:undefined);
      if(result.lease) await this.context.secrets.store(key,result.lease);
      if(op==='logout') await this.context.secrets.delete(key);
      if(op==='revoke' && !result.approved && !result.pending)
        void vscode.window.showInformationMessage(target+' · '+tr('Read access disabled'));
      else if(result.issue) void vscode.window.showWarningMessage(target+' · '+tr(onlineIssueHint(result.issue)));
      else if(result.pending) void vscode.window.showInformationMessage(tr('Check CODESYS for approval'));
    } catch(err) {
      const detail=err instanceof OnlineAccessError ? tr(onlineIssueHint(err.code)) : String(err);
      void vscode.window.showErrorMessage(tr('Online access unavailable')+' · '+detail);
    } finally {
      this.busy=false;
      this.refresh();
    }
  }
}
