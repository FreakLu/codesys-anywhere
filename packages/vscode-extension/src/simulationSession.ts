import * as vscode from 'vscode';
import {ThreeWaySyncEngine, evaluateHeartbeatProtocol} from '@codesys-anywhere/core';
import {tr} from './ui/language';
import {confirmsSession} from './bridgeRefresh';

type Operation = 'connect' | 'replace' | 'disconnect';
interface SessionReport {
  success: boolean;
  stage: string;
  code?: string;
  detail?: string;
  messages: {severity:string; code?:string; text:string; objectName?:string}[];
}

const reasons: Record<string,string> = {
  SIMULATION_RELOAD_REQUIRED: 'Reload the interactive Bridge with the saved simulation project open and simulation enabled.',
  SIMULATION_REQUIRED: 'Enable simulation for the active device in CODESYS first.',
  SIMULATION_WORKSPACE_REQUIRED: 'Open the saved simulation project inside this workspace.',
  SAVE_SIMULATION_FIRST: 'Save the simulation project in CODESYS first.',
  SIMULATION_ALREADY_CONNECTED: 'Already logged in. Log out before replacing the simulation.',
  SIMULATION_NOT_CONNECTED: 'The simulation is already logged out.',
  SIMULATION_DOWNLOAD_REQUIRED: 'The simulation does not match the project. Log out before using Download and Run Simulation.',
  SIMULATION_LOGIN_FAILED: 'Simulation login failed. Check the application and download diagnostics.',
  SIMULATION_RUN_UNVERIFIED: 'Could not verify RUN. Check the simulation state before retrying.',
  AGENT_TIMEOUT: 'No final reply. Check the simulation state before retrying.',
  IDENTITY_CHANGED: 'Simulation identity changed. No further action was taken.',
};

let busy = false;

/** Only explicit VS Code commands enter this path. Watch and MCP never log in. */
export async function simulationSession(engine: ThreeWaySyncEngine | null, mode: Operation,
  dirty: boolean, output: vscode.OutputChannel) {
  if (busy) {
    vscode.window.setStatusBarMessage('$(sync~spin) ' + tr('A simulation command is still running.'), 4000);
    return;
  }
  busy = true;
  let stage = '';
  let detail = '';
  const label = tr(mode === 'disconnect' ? 'Log out of simulation' :
    mode === 'replace' ? 'Download and run simulation' : 'Log in and run simulation');
  try {
    if (!engine || !vscode.workspace.isTrusted) throw Error(tr('Simulation requires one trusted workspace.'));
    const queue = engine.transport;
    const beat = queue.getHeartbeat(3000);
    if (!beat || !evaluateHeartbeatProtocol(beat).protocolCompatible ||
        !beat.capabilities?.includes('simulation_session_v1') || beat.writeCompatible !== true)
      throw Error(tr('Start the interactive SP15 Bridge from version 0.9.0 or later.'));
    const project = engine.getConfig().projectFile;
    if (!project || beat.projectKind !== 'project' || !engine.sameProject(project,beat.openProjectPath))
      throw Error(tr(reasons.SIMULATION_WORKSPACE_REQUIRED));
    if (beat.projectDirty || !beat.projectSaveStamp) throw Error(tr(reasons.SAVE_SIMULATION_FIRST));
    const state = engine.getState();
    if (mode !== 'disconnect' && (dirty || state.queuedRelPaths.length || Object.keys(state.conflicts).length))
      throw Error(tr('Save local edits and resolve conflicts before simulation login.'));
    await vscode.window.withProgress({location:vscode.ProgressLocation.Window, title:label}, async () => {
      stage = 'prepare';
      const ready = await queue.sendRequest<{ticket:string}>('simulation_prepare',
        {mode, project:beat.openProjectPath, stamp:beat.projectSaveStamp}, 5000);
      if (!ready.ok || !ready.data?.ticket) throw Error(ready.code || 'SIMULATION_UNAVAILABLE');
      output.appendLine('[SP15] ' + label + ' · ' + beat.openProjectPath);
      stage = 'execute';
      const response = await queue.sendRequest<SessionReport>('simulation_execute', {ticket:ready.data.ticket}, 90000);
      const report = response.data;
      if (!response.ok || !report) throw Error(response.code || 'SIMULATION_UNAVAILABLE');
      for (const m of report.messages)
        output.appendLine([m.severity,m.code,m.objectName,m.text].filter(Boolean).join(' · '));
      if (report.success !== true) {
        stage = report.stage;
        detail = report.detail || report.messages.find(m => /error/i.test(m.severity))?.text || '';
        throw Error(report.code || 'SIMULATION_UNAVAILABLE');
      }
      // A shared drive may expose the reply before the new heartbeat. Keep
      // the command disabled while confirming it, without sending it again.
      const deadline=Date.now()+3000;
      while(!confirmsSession(beat,queue.getHeartbeat(3000),mode==='disconnect')) {
        if(Date.now()>=deadline) {
          const message=tr('Simulation command succeeded. State not confirmed. Check CODESYS before retrying.');
          output.appendLine('[SP15] '+message);
          void vscode.window.showWarningMessage(message);
          return;
        }
        await new Promise(resolve=>setTimeout(resolve,120));
      }
      const result = tr(mode === 'disconnect' ? 'Simulation logged out' : 'Simulation is running');
      output.appendLine('[SP15] ' + result);
      vscode.window.setStatusBarMessage('$(check) ' + result, 6000);
      if (report.messages.length) output.show(true);
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : String(error);
    const reason = reasons[code] ? tr(reasons[code]) + ' (' + code + ')' : code;
    const summary = [label, stage, reason].filter(Boolean).join(' · ');
    output.appendLine('[SP15] ' + summary);
    if (detail) output.appendLine(detail);
    const message = detail ? summary + ' — ' + detail.replace(/\s+/g, ' ').slice(0, 240) : summary;
    const log = tr('View log');
    void vscode.window.showErrorMessage(message, log).then(choice => {
      if (choice === log) output.show(true);
    });
    vscode.window.setStatusBarMessage('$(warning) ' + summary, 10000);
  } finally {
    busy = false;
  }
}
