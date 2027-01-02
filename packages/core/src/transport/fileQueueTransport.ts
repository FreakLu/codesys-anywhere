import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  AgentAction,
  AgentHeartbeat,
  AgentRequest,
  AgentResponse,
} from '../types';
import { evaluateHeartbeatProtocol } from '../config/bridgeProtocol';

export interface AgentTransport {
  readonly transportRoot: string;
  getHeartbeat(maxAgeMs?: number): AgentHeartbeat | null;
  isAgentOnline(maxAgeMs?: number): boolean;
  sendRequest<TData = unknown, TParams = Record<string, unknown>>(
    action: AgentAction,
    params?: TParams,
    timeoutMs?: number
  ): Promise<AgentResponse<TData>>;
}

export class FileQueueTransport implements AgentTransport {
  public readonly transportRoot: string;
  public readonly requestsDir: string;
  public readonly responsesDir: string;
  public readonly heartbeatFile: string;
  private seq = 0;

  constructor(
    workspaceRoot: string,
    private readonly options?: {
      pollIntervalMs?: number;
      defaultTimeoutMs?: number;
      heartbeatMaxAgeMs?: number;
    }
  ) {
    this.transportRoot = path.join(workspaceRoot, '.codesys-anywhere', 'transport');
    this.requestsDir = path.join(this.transportRoot, 'requests');
    this.responsesDir = path.join(this.transportRoot, 'responses');
    this.heartbeatFile = path.join(this.transportRoot, 'agent-heartbeat.json');
  }

  public ensureDirectories(): void {
    fs.mkdirSync(this.requestsDir, { recursive: true });
    fs.mkdirSync(this.responsesDir, { recursive: true });
  }

  public getHeartbeat(maxAgeMs?: number): AgentHeartbeat | null {
    const budget = maxAgeMs ?? this.options?.heartbeatMaxAgeMs ?? 8000;
    try {
      const raw = fs.readFileSync(this.heartbeatFile, 'utf8');
      const parsed = JSON.parse(raw) as AgentHeartbeat;
      if (typeof parsed.timestamp !== 'number') {
        return null;
      }
      const ageMs = Date.now() - parsed.timestamp * 1000;
      if (!Number.isFinite(ageMs) || ageMs < -2000 || ageMs > budget) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  // A version or PID alone cannot identify a same-version reload inside one IDE.
  public async waitForReload(previous: AgentHeartbeat, owner: string, phase: 'ready' | 'active',
    timeoutMs: number): Promise<AgentHeartbeat | null> {
    const deadline = Date.now() + timeoutMs;
    do {
      const beat = this.getHeartbeat();
      const reload = beat?.bridgeReload;
      if (beat && reload && reload.owner === owner && reload.key === previous.bridgeReload?.key &&
          beat.pid === previous.pid && beat.codesysVersion === previous.codesysVersion &&
          beat.openProjectPath === previous.openProjectPath && beat.projectSaveStamp === previous.projectSaveStamp) {
        const same = reload.instance === previous.bridgeReload?.instance;
        if (same && (reload.phase === 'failed' || reload.phase === 'busy')) return beat;
        if (beat.plcOnline === false && !beat.projectDirty && reload.phase === phase &&
            same === (phase === 'ready') && /^[0-9a-f]{32}$/.test(reload.instance)) return beat;
      }
      await new Promise(resolve => setTimeout(resolve, 125));
    } while (Date.now() < deadline);
    return null;
  }

  public isAgentOnline(maxAgeMs?: number): boolean {
    return this.getHeartbeat(maxAgeMs) !== null;
  }

  public async sendRequest<TData = unknown, TParams = Record<string, unknown>>(
    action: AgentAction,
    params?: TParams,
    timeoutMs?: number
  ): Promise<AgentResponse<TData>> {
    this.ensureDirectories();
    if (['apply_changes', 'save_project', 'open_project', 'build'].includes(action)) {
      const hb = this.getHeartbeat();
      const compat = evaluateHeartbeatProtocol(hb);
      if (!compat.protocolCompatible) {
        throw new Error('Read-only: check IDE compatibility and restart the current Bridge.');
      }
      if (
        action !== 'build' &&
        (hb?.writeCompatible === undefined || (action !== 'open_project' && hb.writeCompatible !== true))
      ) {
        throw new Error('Read-only: check IDE compatibility and restart the current Bridge.');
      }
    }
    this.seq += 1;
    const now = Date.now();
    const id = `${now}-${String(this.seq).padStart(5, '0')}-${crypto.randomUUID().slice(0, 8)}`;

    const requestPayload: AgentRequest<TParams> = {
      id,
      action,
      timestamp: now,
      params: (params ?? ({} as TParams)),
    };

    const reqTmpPath = path.join(this.requestsDir, `.req-${id}.json.tmp`);
    const reqFinalPath = path.join(this.requestsDir, `req-${id}.json`);
    const resFinalPath = path.join(this.responsesDir, `res-${id}.json`);

    fs.writeFileSync(reqTmpPath, JSON.stringify(requestPayload, null, 2), 'utf8');
    fs.renameSync(reqTmpPath, reqFinalPath);

    const budgetMs = timeoutMs ?? this.options?.defaultTimeoutMs ?? 30000;
    const pollMs = this.options?.pollIntervalMs ?? 35;
    const deadline = Date.now() + budgetMs;

    while (Date.now() <= deadline) {
      if (fs.existsSync(resFinalPath)) {
        try {
          const raw = fs.readFileSync(resFinalPath, 'utf8');
          const parsed = JSON.parse(raw) as AgentResponse<TData>;
          try {
            fs.unlinkSync(resFinalPath);
          } catch {
            // ignore unlink error
          }
          return parsed;
        } catch {
          // If file was caught mid-rename on SMB/Parallels FS, retry next tick
        }
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }

    // Clean up unconsumed request on timeout so stale requests don't pile up
    if (fs.existsSync(reqFinalPath)) {
      try {
        fs.unlinkSync(reqFinalPath);
      } catch {
        // ignore
      }
    }

    return {
      id,
      ok: false,
      code: 'AGENT_TIMEOUT',
      error: `CODESYS Bridge did not respond to "${action}" within ${budgetMs}ms`,
      timestamp: Date.now(),
    };
  }
}
