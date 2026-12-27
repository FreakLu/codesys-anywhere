import fs from 'node:fs';
import path from 'node:path';
import { SyncRunSummary } from '../types';
import { ThreeWaySyncEngine } from './threeWaySyncEngine';

export interface AutoSyncSchedulerOptions {
  debounceMs?: number;
  reconnectPollMs?: number;
  getDirtyBufferRelPaths?: () => Set<string>;
  onSyncCompleted?: (summary: SyncRunSummary) => void;
  onSyncError?: (error: Error) => void;
}

export class AutoSyncScheduler {
  private debounceTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private inFlightPromise: Promise<SyncRunSummary> | null = null;
  private rerunRequested = false;
  private disposed = false;

  constructor(
    public readonly engine: ThreeWaySyncEngine,
    private readonly options?: AutoSyncSchedulerOptions
  ) {}

  public startReconnectMonitor(): void {
    if (this.reconnectTimer || this.disposed) {
      return;
    }
    const intervalMs = this.options?.reconnectPollMs ?? 2500;
    this.reconnectTimer = setInterval(() => {
      if (this.disposed || this.inFlightPromise) {
        return;
      }
      const state = this.engine.getState();
      if (
        (state.syncState === 'queued_offline' ||
          state.syncState === 'queued_plc_online') &&
        this.engine.transport.isAgentOnline()
      ) {
        const hb = this.engine.transport.getHeartbeat();
        if (hb && !hb.plcOnline && hb.projectOpen) {
          void this.triggerNow();
        }
      }
    }, intervalMs);
  }

  public notifyFileSavedOrChanged(relPathUnderSource: string): boolean {
    if (this.disposed) {
      return false;
    }
    const config = this.engine.getConfig();
    if (!config.autoSyncOnSave) {
      return false;
    }

    const absPath = path.join(this.engine.getSourceRoot(config), relPathUnderSource);
    const currentContent = fs.existsSync(absPath)
      ? fs.readFileSync(absPath, 'utf8')
      : undefined;

    if (this.engine.echoGuard.shouldIgnoreDiskEvent(relPathUnderSource, currentContent)) {
      return false;
    }

    this.scheduleDebounced(this.options?.debounceMs ?? config.debounceMs);
    return true;
  }

  public scheduleDebounced(delayMs?: number): void {
    if (this.disposed) {
      return;
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    const waitMs = Math.max(20, delayMs ?? this.engine.getConfig().debounceMs ?? 300);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.triggerNow();
    }, waitMs);
  }

  public async triggerNow(): Promise<SyncRunSummary> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (this.inFlightPromise) {
      this.rerunRequested = true;
      return this.inFlightPromise;
    }

    const executeLoop = async (): Promise<SyncRunSummary> => {
      let lastSummary: SyncRunSummary;
      do {
        this.rerunRequested = false;
        const dirtyBuffers = this.options?.getDirtyBufferRelPaths?.() ?? new Set<string>();
        lastSummary = await this.engine.sync({
          dirtyBufferRelPaths: dirtyBuffers,
        });
        this.options?.onSyncCompleted?.(lastSummary);
      } while (this.rerunRequested && !this.disposed);
      return lastSummary;
    };

    this.inFlightPromise = executeLoop()
      .catch((err) => {
        const errorObj = err instanceof Error ? err : new Error(String(err));
        this.options?.onSyncError?.(errorObj);
        throw errorObj;
      })
      .finally(() => {
        this.inFlightPromise = null;
      });

    return this.inFlightPromise;
  }

  public dispose(): void {
    this.disposed = true;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.reconnectTimer) {
      clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
