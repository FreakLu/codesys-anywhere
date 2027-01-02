import * as vscode from 'vscode';
import { enterDeviceCredentials } from './deviceCredentials';
import { AgentHeartbeat, editorSession, promptEditorSession, onlineIssueHint, OnlineAccessError, supportsOnlineSession } from '@codesys-anywhere/core';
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
  constructor(private context:vscode.ExtensionContext, private refresh:()=>void, private record:(status:string)=>void=()=>{}) {}

  async manage(root:string|null,current:()=>boolean,mode:'login'|'logout'|'authenticate'|'native', submitted?:()=>void, waiting?:()=>void) {
    if(!root || !current() || !vscode.workspace.isTrusted || this.busy)return;
    this.busy=true;
    try {
      const key='onlineLease:'+root;
      const lease=mode==='logout'?await this.context.secrets.get(key):undefined;
      if(mode==='logout' && !lease)throw new OnlineAccessError('SESSION_NOT_OWNED');
      if(!current() || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath!==root || !vscode.workspace.isTrusted)return;
      const interactive=mode==='login'||mode==='authenticate';
      const local=process.platform==='win32' && !vscode.env.remoteName;
      const result=interactive
        ? await promptEditorSession(root,mode,current,local
          ? async (label,pipe,pid,canSetup)=>{
              await enterDeviceCredentials(label,pipe,pid,current,canSetup);
              submitted?.();
            } : undefined,()=>{
              waiting?.();
              if(!local && !waiting)
                void vscode.window.showInformationMessage(tr('Enter credentials in the Windows terminal on the IDE desktop.'));
            })
        : await editorSession(root,mode==='native'?'login':mode,lease);
      if(!('state' in result))throw new OnlineAccessError('PROMPT_EXPIRED');
      const issue=result.issue && /^[A-Z0-9_]{1,64}$/.test(result.issue)?result.issue:undefined;
      this.record(mode+' · '+result.state+(issue?' · '+issue:''));
      if(mode==='authenticate')return tr('Device login verified. Application state unchanged.');
      if(result.lease)await this.context.secrets.store(key,result.lease);
      if(mode==='logout')await this.context.secrets.delete(key);
      const state=applicationState(result.state);
      if(issue){
        const detail=state+' · '+tr(onlineIssueHint(issue));
        void vscode.window.showWarningMessage(detail);
        return detail;
      }
      return result.label+' · '+state;
    } catch(err) {
      const code=err instanceof OnlineAccessError && /^[A-Z_0-9]{1,64}$/.test(err.code)?err.code:'DEVICE_LOGIN_FAILED';
      this.record(mode+' · '+code);
      const hint=tr(onlineIssueHint(code));
      const detail=hint===code?code:hint+' · '+code;
      if(code==='PROMPT_CANCELLED')return hint;
      void vscode.window.showErrorMessage(tr('Connection error')+' · '+detail);
      return detail;
    } finally {
      this.busy=false;
      this.refresh();
    }
  }
}
