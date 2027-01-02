import {GitPaused,worktreeIdentity} from '../git/worktreeGuard';
import { evaluateHeartbeatProtocol } from '../config/bridgeProtocol';
import fs from 'node:fs';
import path from 'node:path';
import { SyncRunSummary } from '../types';
import { ThreeWaySyncEngine } from './threeWaySyncEngine';

export interface AutoSyncSchedulerOptions {
  debounceMs?: number;
  reconnectPollMs?: number;
  projectOpening?: () => boolean;
  getDirtyBufferRelPaths?: () => Set<string>;
  onSyncCompleted?: (summary: SyncRunSummary) => void;
  onSyncError?: (error: Error) => void;
}

export class AutoSyncScheduler {
  private debounceTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private inFlightPromise: Promise<SyncRunSummary> | null = null;
  private rerunRequested = false;
  private observedConflict = false;
  private disposed = false;

  constructor(
    public readonly engine: ThreeWaySyncEngine,
    private readonly options?: AutoSyncSchedulerOptions
  ) {}

  private observedProject?: string;
  private initialStamp?: string;
  private dirtyAtSync?: string;
  private delayedByEditor = false;

  public startReconnectMonitor(): void {
    if (this.reconnectTimer || this.disposed) {
      return;
    }
    const intervalMs = this.options?.reconnectPollMs ?? 2500;
    this.reconnectTimer = setInterval(() => {
      void this.poll().catch(() => { /* sync errors already reported */ });
    }, intervalMs);
  }

  // A project open can legitimately own operation.lock for up to two minutes.
  // Don't compete with it or discard file saves received while it is opening.
  private automaticBlocked(): boolean {
    return !!this.options?.projectOpening?.() ||
      fs.existsSync(path.join(this.engine.workspaceRoot,'.codesys-anywhere','operation.lock'));
  }

  public async waitForActiveSync(): Promise<void> {
    if (this.inFlightPromise) await this.inFlightPromise;
    if (this.disposed) throw new Error('Workspace closed.');
  }

  public async poll(): Promise<void> {
    if (this.disposed || this.inFlightPromise || this.debounceTimer || this.automaticBlocked()) return;
    const hb = this.engine.transport.getHeartbeat();
    const state = this.engine.getState();
    if (!hb?.projectOpen || !state.activeProjectPath ||
        !this.engine.sameProject(state.activeProjectPath, hb.openProjectPath)) return;
    if (this.observedProject !== hb.openProjectPath) {
      this.observedConflict = false;
      this.observedProject = hb.openProjectPath;
      this.initialStamp = hb.projectSaveStamp ?? undefined;
      this.delayedByEditor = false;
      this.dirtyAtSync = undefined;
    }
    // Older workspaces/Bridges have no persisted marker until their first v0.5.4 sync.
    if (!this.initialStamp && hb.projectSaveStamp) this.initialStamp = hb.projectSaveStamp;
    if (hb.projectDirty) this.dirtyAtSync = state.lastSyncAt;
    if (
      hb.plcOnline !== false ||
      !evaluateHeartbeatProtocol(hb).protocolCompatible ||
      this.options?.getDirtyBufferRelPaths?.().size
    ) return;
    // Git can finish without emitting a final ST event (commit, abort or stage).
    // Recheck the whole worktree, never resume a destructive review or an
    // interrupted Bridge write in the background.
    try {
      worktreeIdentity(this.engine.workspaceRoot,true);
    } catch (error) {
      if (error instanceof GitPaused && error.reason==='conflict') this.observedConflict=true;
      return;
    }
    const resolved = this.observedConflict;
    this.observedConflict = false;
    if (state.syncState==='git_paused') {
      if (this.engine.getConfig().autoSyncOnSave && state.gitPause &&
          ['busy','changed','conflict','markers'].includes(state.gitPause.reason)) {
        await this.triggerNow(false,true);
      }
      return;
    }
    if (resolved && state.syncState==='synced' && state.baseCommitSha &&
        this.engine.getConfig().autoSyncOnSave && !Object.keys(state.conflicts).length) {
      const view = this.engine.presentationState(hb);
      if (view.syncState==='synced' && view.queuedRelPaths.length) await this.triggerNow(false,true);
      return;
    }
    const reconnect = state.syncState === 'queued_offline' || state.syncState === 'queued_plc_online';
    const previous = state.projectSaveStamp ?? this.initialStamp;
    const changed = hb.projectSaveStamp && previous && hb.projectSaveStamp !== previous;
    // A completed sync already consumed the transition if it also saved the project.
    const becameClean = this.dirtyAtSync !== undefined && this.dirtyAtSync === state.lastSyncAt;
    const saved = !hb.projectDirty && (changed || this.delayedByEditor || becameClean ||
      state.projectSaveState === 'unsaved_in_memory');
    if (!reconnect && !(saved && state.syncState === 'synced' && state.baseCommitSha &&
        this.engine.getConfig().autoSyncOnSave && !Object.keys(state.conflicts).length)) return;
    if (reconnect && hb.projectDirty && this.delayedByEditor) return;
    this.dirtyAtSync = undefined;
    await this.triggerNow(false, true);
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
      if (this.automaticBlocked()) {
        this.scheduleDebounced(1000);
        return;
      }
      void this.triggerNow(false, true).catch(() => { /* onSyncError already notified */ });
    }, waitMs);
  }

  public async verifyAndSave(): Promise<SyncRunSummary> {
    // Flush a pending debounce and wait for a previous save to settle first.
    while (this.inFlightPromise) await this.inFlightPromise;
    if (this.disposed) throw new Error('Workspace closed.');
    if (this.options?.getDirtyBufferRelPaths?.().size) throw new Error('Save your ST editor buffers first.');
    return this.triggerNow(true);
  }

  public async triggerNow(verify = false, automatic = false, reviewToken?:string): Promise<SyncRunSummary> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (this.inFlightPromise) {
      if (reviewToken) throw new Error('Workspace busy. Review object changes again.');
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
          automatic, reviewToken, currentDirtyBuffers: this.options?.getDirtyBufferRelPaths,
          ...(verify ? { buildAfterSync: true, saveProject: true } : {}),
        });
        reviewToken=undefined;
        this.delayedByEditor = !!lastSummary.waitingForSave;
        if (!this.delayedByEditor) {
          if (lastSummary.status === 'synced') this.dirtyAtSync = undefined;
          this.options?.onSyncCompleted?.(lastSummary);
        }
        if (verify && this.rerunRequested) {
          this.scheduleDebounced();
          throw new Error('New changes during verification. Check again after sync.');
        }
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
