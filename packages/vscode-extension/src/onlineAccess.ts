import * as vscode from 'vscode';
import { AgentHeartbeat, editorSession, onlineIssueHint, OnlineAccessError, supportsOnlineSession } from '@codesys-anywhere/core';
import { tr } from './ui/language';

export function readableTarget(h:AgentHeartbeat|null|undefined) {
  if(!h?.projectOpen || h.plcOnline!==true) return false;
  return (h.simulationState==='run' && !!h.capabilities?.includes('simulation_watch_v1')) ||
    (supportsOnlineSession(h) && h.onlineAccess?.readable===true && h.onlineAccess.state==='run' &&
      (h.onlineAccess.approved || h.onlineAccess.sessionRead===true) &&
      h.onlineAccess.programMatches && !!h.capabilities?.includes('online_watch_v1'));
}

export function applicationState(state?:string) {
  if(state==='run' || state==='stop')return tr('Online')+' · '+state.toUpperCase();
  if(state==='offline')return tr('Not logged in');
  return state==='online'?tr('Online'):tr('Connection error');
}

export class OnlineAccess {
  private busy=false;
  constructor(private context:vscode.ExtensionContext, private refresh:()=>void) {}

  async manage(root:string|null,current:()=>boolean,mode:'login'|'logout') {
    if(!root || !current() || !vscode.workspace.isTrusted || this.busy)return;
    this.busy=true;
    try {
      const key='onlineLease:'+root;
      const lease=mode==='logout'?await this.context.secrets.get(key):undefined;
      if(mode==='logout' && !lease)throw new OnlineAccessError('SESSION_NOT_OWNED');
      if(!current() || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath!==root || !vscode.workspace.isTrusted)return;
      const result=await editorSession(root,mode,lease);
      if(result.lease)await this.context.secrets.store(key,result.lease);
      if(mode==='logout')await this.context.secrets.delete(key);
      const state=applicationState(result.state);
      if(result.issue){
        const detail=state+' · '+tr(onlineIssueHint(result.issue));
        void vscode.window.showWarningMessage(detail);
        return detail;
      }
      return result.label+' · '+state;
    } catch(err) {
      const detail=err instanceof OnlineAccessError ? tr(onlineIssueHint(err.code)) : String(err);
      void vscode.window.showErrorMessage(tr('Connection error')+' · '+detail);
      return detail;
    } finally {
      this.busy=false;
      this.refresh();
    }
  }
}
