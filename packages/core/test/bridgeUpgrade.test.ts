import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AgentHeartbeat,
  BridgeUpgradeError,
  FileQueueTransport,
  GitBaselineStore,
  GitPaused,
  ThreeWaySyncEngine,
  AutoSyncScheduler,
  checkGitEnvironment,
  createDefaultWorkspaceConfig,
  createInitialRuntimeState,
  deployCodesysBridgeToWorkspace,
  evaluateHeartbeatProtocol,
  inspectBridgeStatus,
  resolveLauncherForOfflineStart,
  launchWindowsCodesysDaemon,
  saveObjectMap,
  saveRuntimeState,
  saveWorkspaceConfig,
  upgradeCodesysBridge,
  updateRunningBridge,
  acquireSyncOperation,
  workspaceOperationBusy,
} from '../src';

function writeHeartbeat(workspaceRoot: string, patch: Partial<AgentHeartbeat>): AgentHeartbeat {
  const hb: AgentHeartbeat = {
    pid: 12345,
    timestamp: Date.now() / 1000,
    isoTime: new Date().toISOString(),
    agentVersion: '0.7.1',
    protocolVersion: 1,
    capabilities: [
      'sync_v1',
      'read_messages',
      'inspect_project',
      'library_details',
      'plc_probe',
      'write_guard',
    ],
    writeCompatible: true,
    codesysVersion: '3.5.15.40 (MockRuntime)',
    xmlFormat: 'sp15_lines',
    projectOpen: true,
    openProjectPath: path.join(workspaceRoot, 'project', 'Demo.project'),
    projectKind: 'project',
    projectDirty: false,
    plcOnline: false,
    plcProbe: 'verified',
    safetyFirewall: 'offline_only_no_plc_execution',
    ...patch,
  };
  const dir = path.join(workspaceRoot, '.codesys-anywhere', 'transport');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agent-heartbeat.json'), JSON.stringify(hb, null, 2), 'utf8');
  return hb;
}

function setDeployedBridgeVersion(workspaceRoot: string, version: string, protocolVersion?: number): void {
  const initPath = path.join(
    workspaceRoot,
    '.codesys-anywhere',
    'bridge',
    'codesys_anywhere_bridge',
    '__init__.py'
  );
  const lines = [
    '# -*- coding: utf-8 -*-',
    `__version__ = "${version}"`,
  ];
  if (protocolVersion !== undefined) {
    lines.push(`__protocol_version__ = ${protocolVersion}`);
  }
  fs.writeFileSync(initPath, lines.join('\n') + '\n', 'utf8');
}

describe('Bridge version detection, atomic upgrade, rollback, and legacy workspace compatibility (P0-2/P0-3/P0-4)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      const restorePerms = (p: string) => {
        try {
          fs.chmodSync(p, 0o755);
          for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
            if (entry.isDirectory()) restorePerms(path.join(p, entry.name));
          }
        } catch {
          // ignore
        }
      };
      restorePerms(d);
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  function makeTempWorkspace(prefix = 'cds-bridge-test-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it('recovers only confirmed local dead owners and respects a pending Bridge handoff', async () => {
    const ws = makeTempWorkspace();
    const file = path.join(ws,'.codesys-anywhere','operation.lock');
    const release = await acquireSyncOperation(ws);
    const live = JSON.parse(fs.readFileSync(file,'utf8'));
    release();
    const past = new Date(Date.now()-180000);
    // Use an actual exited process, never a guessed PID.
    const pid = Number(execFileSync(process.execPath,['-p','process.pid'],{encoding:'utf8'}));
    const dead = {...live,pid,owner:pid+'-'+crypto.randomUUID(),started:past.toISOString()};
    for (const lock of [{...live,started:past.toISOString()}, {...dead,host:'different-host'},
        {...dead,operation:'bridge_upgrade',expires:Date.now()/1000+30}]) {
      fs.writeFileSync(file,JSON.stringify(lock));
      fs.utimesSync(file,past,past);
      expect(workspaceOperationBusy(ws)).toBe(true);
      expect(()=>upgradeCodesysBridge(ws)).toThrow(BridgeUpgradeError);
      expect(JSON.parse(fs.readFileSync(file,'utf8'))).toEqual(lock);
    }
    fs.writeFileSync(file,JSON.stringify(dead));
    fs.utimesSync(file,past,past);
    expect(workspaceOperationBusy(ws)).toBe(false);
    expect(upgradeCodesysBridge(ws).diskDeployed).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readdirSync(path.dirname(file)).some(n=>n.startsWith('operation.lock'))).toBe(false);
  });

  it('waits for an active writer and checks the PLC again before deployment', async () => {
    const ws = makeTempWorkspace();
    const key = crypto.generateKeyPairSync('rsa',{modulusLength:2048}).privateKey;
    const lock = path.join(ws,'.codesys-anywhere','operation.lock');
    const release = await acquireSyncOperation(ws);
    const progress:string[] = [];
    const run = updateRunningBridge(ws,key,{},step=>{
      progress.push(step);
      if (step === 'wait') setTimeout(release,30);
    });
    expect((await run).diskDeployed).toBe(true);
    expect(progress).toEqual(['wait','deploy']);
    writeHeartbeat(ws,{plcOnline:false});
    const finish = await acquireSyncOperation(ws);
    await expect(updateRunningBridge(ws,key,{},step=>{
      if (step === 'wait') {
        writeHeartbeat(ws,{plcOnline:true});
        finish();
      }
    })).rejects.toMatchObject({code:'OPERATION_IN_PROGRESS'});
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('requires user approval for the exact old PID-only lock and never reaps a replacement', async () => {
    const ws = makeTempWorkspace();
    const file = path.join(ws,'.codesys-anywhere','operation.lock');
    const key = crypto.generateKeyPairSync('rsa',{modulusLength:2048}).privateKey;
    const pid = Number(execFileSync(process.execPath,['-p','process.pid'],{encoding:'utf8'}));
    const past = new Date(Date.now()-180000);
    const raw = JSON.stringify({pid,started:past.toISOString()});
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file,raw);
    fs.utimesSync(file,past,past);
    const decline=vi.fn(async()=>false);
    await expect(updateRunningBridge(ws,key,{},undefined,decline)).rejects.toMatchObject({code:'OPERATION_IN_PROGRESS'});
    expect(decline).toHaveBeenCalledWith(pid,past.toISOString());
    expect(fs.readFileSync(file,'utf8')).toBe(raw);
    const replacement = JSON.stringify({pid:process.pid,started:new Date().toISOString()});
    const stopped = new Error('stop after retry');
    await expect(updateRunningBridge(ws,key,{},()=>{throw stopped;},async()=>{
      fs.writeFileSync(file,replacement);
      return true;
    })).rejects.toBe(stopped);
    expect(fs.readFileSync(file,'utf8')).toBe(replacement);
    fs.writeFileSync(file,raw);
    fs.utimesSync(file,past,past);
    expect((await updateRunningBridge(ws,key,{},undefined,async()=>true)).diskDeployed).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('verifies a signed same-version handover and retains the lock through the new timer beat', async () => {
    const ws = makeTempWorkspace();
    const key = crypto.generateKeyPairSync('rsa', {modulusLength:2048}).privateKey;
    const deployment = await updateRunningBridge(ws, key, {});
    const meta = path.dirname(deployment.targetBridgeDir);
    const xml = fs.readFileSync(path.join(deployment.targetBridgeDir, 'reload-public.xml'));
    const identity = {instance:'a'.repeat(32),key:crypto.createHash('sha256').update(xml).digest('hex')};
    const base = writeHeartbeat(ws, {agentVersion:deployment.deployedVersion,
      bridgeReload:{...identity,phase:'idle'}, dialogSession:null,
      capabilities:['sync_v1','write_guard','device_scan_v3','communication_info_v1',
        'device_editor_v1','device_status_v1','bridge_reload_v1']});
    const lock = path.join(meta,'operation.lock');
    let owner = '';
    let checked = false;
    const timer = setInterval(() => {
      if (!fs.existsSync(lock)) return;
      owner = JSON.parse(fs.readFileSync(lock,'utf8')).owner;
      const file = path.join(meta,'transport','bridge-reload-'+owner+'.json');
      if (!fs.existsSync(file)) {
        writeHeartbeat(ws,{...base,bridgeReload:{...identity,owner,phase:'ready'}});
      } else {
        const {body, signature} = JSON.parse(fs.readFileSync(file,'utf8'));
        const plan = JSON.parse(body);
        checked = crypto.verify('sha256',Buffer.from(body),crypto.createPublicKey(key),Buffer.from(signature,'base64')) &&
          plan.owner === owner && plan.instance === identity.instance &&
          plan.files['reload-public.xml'] === identity.key &&
          plan.files['codesys_anywhere_bridge/daemon_runner.py'] === crypto.createHash('sha256')
            .update(fs.readFileSync(path.join(deployment.targetBridgeDir,'codesys_anywhere_bridge','daemon_runner.py'))).digest('hex');
        writeHeartbeat(ws,{...base,bridgeReload:{...identity,owner,instance:'b'.repeat(32),phase:'active'}});
      }
    },25);
    try {
      const result=await updateRunningBridge(ws,key,{});
      expect(result).toMatchObject({runningUpdated:true,reloadRequired:false,launchRequired:false});
      expect(checked).toBe(true);
      expect(fs.existsSync(lock)).toBe(false);
      expect(fs.readdirSync(path.join(meta,'transport'))).toEqual(['agent-heartbeat.json']);
      expect(fs.existsSync(result.backupPath!)).toBe(true);
    } finally {clearInterval(timer);}
    const transport = new FileQueueTransport(ws);
    for (const patch of [{pid:base.pid+1},{openProjectPath:'other'},{plcOnline:true},
        {bridgeReload:{...identity,owner,phase:'active' as const}}]) {
      writeHeartbeat(ws,{...base,bridgeReload:{...identity,owner,instance:'b'.repeat(32),phase:'active'},...patch});
      expect(await transport.waitForReload(base,owner,'active',1)).toBeNull();
    }
  });

  it('requires one manual reload for legacy clients, blocks a busy Bridge and restores a rejected bundle', async () => {
    const ws=makeTempWorkspace();
    const key=crypto.generateKeyPairSync('rsa',{modulusLength:2048}).privateKey;
    const legacy=upgradeCodesysBridge(ws);
    writeHeartbeat(ws,{agentVersion:legacy.deployedVersion});
    const manual=await updateRunningBridge(ws,key,{});
    expect(manual).toMatchObject({runningUpdated:false,reloadRequired:true});
    const root=manual.targetBridgeDir;
    const keep=path.join(root,'old-build');
    fs.writeFileSync(keep,'previous');
    const identity={instance:'a'.repeat(32),key:crypto.createHash('sha256')
      .update(fs.readFileSync(path.join(root,'reload-public.xml'))).digest('hex')};
    for (const guard of [{plcOnline:true},{plcOnline:null},{projectDirty:true},{watchSession:'active'}]) {
      writeHeartbeat(ws,guard);
      await expect(updateRunningBridge(ws,key,{})).rejects.toMatchObject({code:'OPERATION_IN_PROGRESS'});
      expect(fs.readFileSync(keep,'utf8')).toBe('previous');
    }
    const base=writeHeartbeat(ws,{capabilities:['sync_v1','write_guard','bridge_reload_v1'],
      bridgeReload:{...identity,phase:'idle'}});
    const lock=path.join(path.dirname(root),'operation.lock');
    const timer=setInterval(()=>{
      if (!fs.existsSync(lock)) return;
      const owner=JSON.parse(fs.readFileSync(lock,'utf8')).owner;
      writeHeartbeat(ws,{...base,bridgeReload:{...identity,owner,phase:fs.existsSync(keep)?'ready':'failed'}});
    },25);
    try {
      await expect(updateRunningBridge(ws,key,{})).rejects.toMatchObject({restored:true});
      expect(fs.readFileSync(keep,'utf8')).toBe('previous');
      expect(fs.existsSync(lock)).toBe(false);
    } finally {clearInterval(timer);}
  });

  it('accepts the read-only session declaration only with both online capabilities and protocol v1', () => {
    const hb=writeHeartbeat(makeTempWorkspace(), {safetyFirewall:'approved_online_read_only',
      capabilities:['sync_v1','write_guard','online_session_v1','online_watch_v1'],plcOnline:true});
    expect(evaluateHeartbeatProtocol(hb).protocolCompatible).toBe(true);
    for (const patch of [{capabilities:hb.capabilities!.slice(0,-1)}, {protocolVersion:undefined},
      {safetyFirewall:'unknown' as AgentHeartbeat['safetyFirewall']}]) {
      expect(evaluateHeartbeatProtocol({...hb,...patch}).protocolCompatible).toBe(false);
    }
  });

  it('distinguishes missing preview files and a stale in-memory Bridge even at the same version', () => {
    const ws = makeTempWorkspace();
    const installed = upgradeCodesysBridge(ws);
    const legacy = writeHeartbeat(ws, {agentVersion: installed.deployedVersion,
      capabilities: ['sync_v1', 'write_guard', 'simulation_session_v1']});
    fs.unlinkSync(path.join(path.dirname(installed.daemonScriptPath),'codesys_anywhere_bridge','online_access.py'));
    expect(inspectBridgeStatus(ws).deployedComplete).toBe(false);
    expect(upgradeCodesysBridge(ws, {heartbeat:legacy}).reloadRequired).toBe(true);
    expect(inspectBridgeStatus(ws).state).toBe('restart_required');
    expect(inspectBridgeStatus(ws, {heartbeat:{...legacy, onlineAccess:null}}).state).toBe('restart_required');
    const preview={...legacy,onlineAccess:null,capabilities:[...legacy.capabilities!,'communication_info_v1']};
    expect(inspectBridgeStatus(ws, {heartbeat:preview}).state).toBe('restart_required');
    const current={...preview,capabilities:[...preview.capabilities,'device_editor_v1','device_status_v1']};
    expect(inspectBridgeStatus(ws, {heartbeat:current}).state).toBe('restart_required');
    const running = {...current,dialogSession:null};
    const metadata = path.join(path.dirname(installed.daemonScriptPath),'codesys_anywhere_bridge','__init__.py');
    fs.writeFileSync(metadata,fs.readFileSync(metadata,'utf8').replace('device_scan_v3','device_scan_v2'));
    expect(inspectBridgeStatus(ws,{heartbeat:running}).state).toBe('update_available');
    expect(upgradeCodesysBridge(ws,{heartbeat:running}).reloadRequired).toBe(true);
    expect(inspectBridgeStatus(ws,{heartbeat:running}).state).toBe('restart_required');
    const updated = {...running, capabilities:[...running.capabilities,'device_scan_v3']};
    expect(inspectBridgeStatus(ws,{heartbeat:updated}).state).toBe('up_to_date');
    fs.unlinkSync(path.join(path.dirname(installed.daemonScriptPath),'codesys_anywhere_bridge','dialogMonitor.ps1'));
    expect(inspectBridgeStatus(ws).deployedComplete).toBe(false);
  });

  it('first-time Bridge deployment transitions from not_deployed -> deployed_offline and verifies files', () => {
    const ws = makeTempWorkspace();
    const before = inspectBridgeStatus(ws, { clientVersion: '0.8.0' });
    expect(before.state).toBe('not_deployed');
    expect(before.deployedComplete).toBe(false);
    expect(before.runningOnline).toBe(false);

    const res = upgradeCodesysBridge(ws, { clientVersion: '0.8.0' });
    expect(res.ok).toBe(true);
    expect(res.diskDeployed).toBe(true);
    expect(res.launchRequired).toBe(true);
    expect(res.reloadRequired).toBe(false);
    expect(res.runningUpdated).toBe(false);
    expect(res.backupPath).toBeUndefined();
    expect(fs.existsSync(res.daemonScriptPath)).toBe(true);
    expect(fs.existsSync(res.windowsLauncherPath)).toBe(true);

    const after = inspectBridgeStatus(ws, { clientVersion: '0.8.0' });
    expect(after.state).toBe('deployed_offline');
    expect(after.deployedComplete).toBe(true);
    expect(after.deployedVersion).toBe(res.deployedVersion);
    expect(after.launchRequired).toBe(true);
  });

  it('distinguishes compatible older Bridge, incompatible Bridge, restart_required, and bridge_newer without auto-downgrade', async () => {
    const ws = makeTempWorkspace();
    deployCodesysBridgeToWorkspace(ws);
    saveWorkspaceConfig(
      ws,
      createDefaultWorkspaceConfig(ws, {
        projectFile: 'project/Demo.project',
        windowsWorkspacePath: 'Z:\\projects\\Demo',
      })
    );

    // 1. Compatible older Bridge (e.g. 0.6.0, protocol v1 implicit with writeCompatible: true)
    setDeployedBridgeVersion(ws, '0.6.0');
    const oldCompatHb = writeHeartbeat(ws, {
      agentVersion: '0.6.0',
      protocolVersion: undefined,
      capabilities: undefined,
      writeCompatible: true,
      plcOnline: false,
    });
    const compatStatus = inspectBridgeStatus(ws, { clientVersion: '0.8.0', heartbeat: oldCompatHb });
    expect(compatStatus.state).toBe('update_available');
    expect(compatStatus.protocolCompatible).toBe(true);
    expect(compatStatus.writeAllowed).toBe(true);
    expect(compatStatus.upgradeAvailable).toBe(true);

    // 2. Incompatible Bridge: missing writeCompatible guard -> writes strictly blocked
    const noGuardHb = writeHeartbeat(ws, {
      agentVersion: '0.3.0',
      protocolVersion: undefined,
      capabilities: undefined,
      writeCompatible: undefined,
    });
    const noGuardStatus = inspectBridgeStatus(ws, { clientVersion: '0.8.0', heartbeat: noGuardHb });
    expect(noGuardStatus.state).toBe('incompatible');
    expect(noGuardStatus.protocolCompatible).toBe(false);
    expect(noGuardStatus.writeAllowed).toBe(false);

    // 3. Incompatible Bridge: unsupported future protocolVersion 2 -> writes strictly blocked in Transport & Engine
    const futureProtoHb = writeHeartbeat(ws, {
      agentVersion: '2.0.0',
      protocolVersion: 2,
      writeCompatible: true,
      plcOnline: false,
    });
    const futureProtoStatus = inspectBridgeStatus(ws, { clientVersion: '0.8.0', heartbeat: futureProtoHb });
    expect(futureProtoStatus.state).toBe('incompatible');
    expect(futureProtoStatus.protocolCompatible).toBe(false);
    expect(futureProtoStatus.writeAllowed).toBe(false);
    expect(futureProtoStatus.bridgeNewer).toBe(true);

    const transport = new FileQueueTransport(ws);
    await expect(transport.sendRequest('apply_changes', {})).rejects.toThrow(/Read-only/);
    const engine = new ThreeWaySyncEngine(ws, { transport });
    expect(engine.capabilities({ clientVersion: '0.8.0' }).stWriteEligible).toBe(false);
    await expect(engine.sync()).rejects.toThrow(/Read-only/);

    // 4. Bridge updated on disk while old compatible process still runs in CODESYS memory -> restart_required
    const runningOldHb = writeHeartbeat(ws, {
      agentVersion: '0.6.0',
      protocolVersion: undefined,
      capabilities: undefined,
      writeCompatible: true,
      plcOnline: false,
    });
    const upgradeRes = upgradeCodesysBridge(ws, { clientVersion: '0.8.0', heartbeat: runningOldHb });
    expect(upgradeRes.diskDeployed).toBe(true);
    expect(upgradeRes.runningUpdated).toBe(false);
    expect(upgradeRes.reloadRequired).toBe(true);
    expect(upgradeRes.runningVersionAfter).toBe('0.6.0');
    expect(upgradeRes.windowsDaemonScriptPath).toBe('Z:\\projects\\Demo\\.codesys-anywhere\\bridge\\codesys_anywhere_daemon.py');
    expect(upgradeRes.backupPath).toBeTruthy();
    expect(upgradeRes.statusAfter.state).toBe('restart_required');

    // Once CODESYS reloads and reports the matching version -> up_to_date
    const reloadedHb = writeHeartbeat(ws, {
      agentVersion: upgradeRes.deployedVersion,dialogSession:null,
      capabilities:['sync_v1','write_guard','communication_info_v1','device_editor_v1','device_status_v1','device_scan_v3'],
      protocolVersion: 1,
      writeCompatible: true,
      plcOnline: false,
    });
    const upToDate = inspectBridgeStatus(ws, { clientVersion: '0.8.0', heartbeat: reloadedHb });
    expect(upToDate.state).toBe('up_to_date');
    expect(upToDate.reloadRequired).toBe(false);
    expect(upToDate.writeAllowed).toBe(true);

    // 5. Bridge newer than plugin (e.g. 9.0.0) with compatible protocol v1 -> bridge_newer, refuses auto-downgrade
    setDeployedBridgeVersion(ws, '9.0.0', 1);
    const newerHb = writeHeartbeat(ws, {
      agentVersion: '9.0.0',
      protocolVersion: 1,
      writeCompatible: true,
      plcOnline: false,
    });
    const newerStatus = inspectBridgeStatus(ws, { clientVersion: '0.8.0', heartbeat: newerHb });
    expect(newerStatus.state).toBe('bridge_newer');
    expect(newerStatus.protocolCompatible).toBe(true);
    expect(newerStatus.bridgeNewer).toBe(true);
    expect(newerStatus.canAutoDowngrade).toBe(false);
    expect(() => upgradeCodesysBridge(ws, { clientVersion: '0.8.0', heartbeat: newerHb })).toThrow(
      BridgeUpgradeError
    );
    try {
      upgradeCodesysBridge(ws, { clientVersion: '0.8.0', heartbeat: newerHb });
    } catch (err) {
      expect((err as BridgeUpgradeError).code).toBe('BRIDGE_NEWER_THAN_BUNDLED');
    }
    // Verify 9.0.0 remained untouched on disk
    expect(inspectBridgeStatus(ws, { clientVersion: '0.8.0', heartbeat: newerHb }).deployedVersion).toBe('9.0.0');
  });

  it('rolls back and restores previous Bridge cleanly if deployment fails mid-swap or verification fails', () => {
    const ws = makeTempWorkspace();
    deployCodesysBridgeToWorkspace(ws);
    setDeployedBridgeVersion(ws, '0.5.5');
    const sentinelPath = path.join(ws, '.codesys-anywhere', 'bridge', 'legacy-marker.txt');
    fs.writeFileSync(sentinelPath, 'keep-on-rollback', 'utf8');

    // Case A: failure after backup, before swap
    let caughtA: unknown;
    try {
      upgradeCodesysBridge(ws, {
        _testHooks: {
          afterBackupBeforeCommit: () => {
            throw new Error('simulated disk IO error during swap');
          },
        },
      });
    } catch (err) {
      caughtA = err;
    }
    expect(caughtA).toBeInstanceOf(BridgeUpgradeError);
    expect((caughtA as BridgeUpgradeError).code).toBe('UPGRADE_FAILED_RESTORED');
    expect((caughtA as BridgeUpgradeError).restored).toBe(true);
    expect(fs.readFileSync(sentinelPath, 'utf8')).toBe('keep-on-rollback');
    expect(inspectBridgeStatus(ws).deployedVersion).toBe('0.5.5');

    // Case B: corruption detected during post-swap verification
    let caughtB: unknown;
    try {
      upgradeCodesysBridge(ws, {
        _testHooks: {
          afterCommitBeforeVerify: ({ targetDir }) => {
            fs.writeFileSync(path.join(targetDir, 'codesys_anywhere_daemon.py'), 'corrupted', 'utf8');
          },
        },
      });
    } catch (err) {
      caughtB = err;
    }
    expect(caughtB).toBeInstanceOf(BridgeUpgradeError);
    expect((caughtB as BridgeUpgradeError).code).toBe('UPGRADE_FAILED_RESTORED');
    expect((caughtB as BridgeUpgradeError).restored).toBe(true);
    expect(fs.readFileSync(sentinelPath, 'utf8')).toBe('keep-on-rollback');
    expect(inspectBridgeStatus(ws).deployedVersion).toBe('0.5.5');

    // Zero leaked staging dirs
    const leftover = fs
      .readdirSync(path.join(ws, '.codesys-anywhere'))
      .filter((name) => name.startsWith('.bridge-staging-') || name.startsWith('.bridge-backup-'));
    expect(leftover).toEqual([]);
  });

  it('refuses cleanly when shared directory is read-only without corrupting existing Bridge', () => {
    const ws = makeTempWorkspace();
    deployCodesysBridgeToWorkspace(ws);
    setDeployedBridgeVersion(ws, '0.6.0');
    const metaDir = path.join(ws, '.codesys-anywhere');
    fs.chmodSync(metaDir, 0o555);

    let caught: unknown;
    try {
      upgradeCodesysBridge(ws);
    } catch (err) {
      caught = err;
    } finally {
      fs.chmodSync(metaDir, 0o755);
    }

    expect(caught).toBeInstanceOf(BridgeUpgradeError);
    expect((caught as BridgeUpgradeError).code).toBe('PERMISSION_DENIED');
    expect(inspectBridgeStatus(ws).deployedVersion).toBe('0.6.0');
  });

  it('handles Chinese characters and spaces in workspace and Windows shared paths', () => {
    const parent = makeTempWorkspace('cds-i18n-');
    const ws = path.join(parent, '测试 工程 路径', 'PLC 工作区 01');
    fs.mkdirSync(ws, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: ws });
    saveWorkspaceConfig(
      ws,
      createDefaultWorkspaceConfig(ws, {
        projectFile: 'project/控制器 测试.project',
        macWorkspacePath: ws,
        windowsWorkspacePath: 'Z:\\测试 工程 路径\\PLC 工作区 01',
      })
    );

    const git = checkGitEnvironment({ workspaceRoot: ws });
    expect(git.available).toBe(true);

    const res = upgradeCodesysBridge(ws, { clientVersion: '0.8.0' });
    expect(res.ok).toBe(true);
    expect(res.windowsDaemonScriptPath).toBe(
      'Z:\\测试 工程 路径\\PLC 工作区 01\\.codesys-anywhere\\bridge\\codesys_anywhere_daemon.py'
    );
    expect(res.windowsLauncherDisplayPath).toBe(
      'Z:\\测试 工程 路径\\PLC 工作区 01\\.codesys-anywhere\\bridge\\start_codesys_daemon.bat'
    );
    expect(fs.existsSync(res.daemonScriptPath)).toBe(true);
  });

  it('preserves complete legacy workspace data, Git HEAD/branch/index, baseline, history, unsynced edits, conflicts, and config during upgrade (P0-4)', async () => {
    const ws = makeTempWorkspace('cds-legacy-');
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.invalid', '-c', 'commit.gpgsign=false', ...args],
        { cwd: ws, encoding: 'utf8' }
      ).trim();

    git('init', '-q');
    git('checkout', '-q', '-b', 'feature/drive-ctrl');

    // Seed legacy project, original backup, source files, custom config, object-map, conflicts, transport queue
    fs.mkdirSync(path.join(ws, 'project'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'src', 'App'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.codesys-anywhere', 'original'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.codesys-anywhere', 'conflicts', 'c1'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.codesys-anywhere', 'transport', 'requests'), { recursive: true });

    const projectBytes = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02]);
    fs.writeFileSync(path.join(ws, 'project', 'Legacy.project'), projectBytes);
    fs.writeFileSync(path.join(ws, '.codesys-anywhere', 'original', 'Legacy.project'), projectBytes);
    fs.writeFileSync(path.join(ws, '.gitignore'), '/.codesys-anywhere/\n/project/\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'src', 'App', 'Main.st'), 'PROGRAM Main\nVAR\n  X : INT := 1;\nEND_VAR\n// --- implementation ---\nX := 1;\n', 'utf8');
    git('add', '.gitignore', 'src/App/Main.st');
    git('commit', '-qm', 'initial legacy commit');

    // Stage an uncommitted user change in Git index + leave an unsynced ST edit on disk
    fs.writeFileSync(path.join(ws, 'notes.txt'), 'staged note\n', 'utf8');
    git('add', 'notes.txt');
    const unsyncedContent = 'PROGRAM Main\nVAR\n  X : INT := 2;\nEND_VAR\n// --- implementation ---\nX := 2;\n';
    fs.writeFileSync(path.join(ws, 'src', 'App', 'Main.st'), unsyncedContent, 'utf8');

    // Build 2-commit private baseline history in refs/codesys-anywhere/base
    const baseline = new GitBaselineStore(ws);
    baseline.writeFullBaseline(new Map([['src/App/Main.st', 'PROGRAM Main\nVAR\n  X : INT := 0;\nEND_VAR\n// --- implementation ---\nX := 0;\n']]), {
      timestamp: '2026-12-01T00:00:00Z',
      projectFile: 'project/Legacy.project',
      note: 'Initial export',
    });
    const baseSha = baseline.updatePartialBaseline(
      new Map([['src/App/Main.st', 'PROGRAM Main\nVAR\n  X : INT := 1;\nEND_VAR\n// --- implementation ---\nX := 1;\n']]),
      {
        timestamp: '2026-12-02T00:00:00Z',
        projectFile: 'project/Legacy.project',
        note: 'VS Code -> CODESYS',
      }
    );

    const customConfig = createDefaultWorkspaceConfig(ws, {
      projectFile: 'project/Legacy.project',
      sourceDir: 'src',
      windowsWorkspacePath: 'Z:\\legacy\\ws',
      autoSaveProject: true,
      debounceMs: 650,
    });
    saveWorkspaceConfig(ws, customConfig);
    saveObjectMap(ws, {
      version: 1,
      projectFile: 'project/Legacy.project',
      objectsByGuid: {
        '11111111-1111-1111-1111-111111111111': {
          guid: '11111111-1111-1111-1111-111111111111',
          parentGuid: '00000000-0000-0000-0000-000000000000',
          typeGuid: '6f9dac99-8de1-4efc-8465-68ac443b7d08',
          name: 'Main',
          kind: 'PROGRAM',
          relPath: 'App/Main.st',
          hasDeclaration: true,
          hasImplementation: true,
          format: 'sp15_lines',
        },
      },
    });
    const conflictDraft = path.join(ws, '.codesys-anywhere', 'conflicts', 'c1', 'result.st');
    fs.writeFileSync(conflictDraft, 'PROGRAM Main // draft\n', 'utf8');
    saveRuntimeState(ws, {
      ...createInitialRuntimeState(),
      syncState: 'conflict',
      activeProjectPath: 'project/Legacy.project',
      baseCommitSha: baseSha,
      queuedRelPaths: ['App/Main.st'],
      conflicts: {
        'App/Main.st': {
          guid: '11111111-1111-1111-1111-111111111111',
          relPath: 'App/Main.st',
          name: 'Main',
          kind: 'PROGRAM',
          reason: 'content_overlap',
          baseContent: 'X := 1;',
          localContent: 'X := 2;',
          remoteContent: 'X := 3;',
          detectedAt: '2026-12-03T00:00:00Z',
        },
      },
    });
    const queuedTransportFile = path.join(ws, '.codesys-anywhere', 'transport', 'requests', 'keep.json');
    fs.writeFileSync(queuedTransportFile, '{"keep":true}\n', 'utf8');

    // Deploy legacy 0.6.0 Bridge
    deployCodesysBridgeToWorkspace(ws);
    setDeployedBridgeVersion(ws, '0.6.0');

    const headBefore = git('rev-parse', 'HEAD');
    const branchBefore = git('rev-parse', '--abbrev-ref', 'HEAD');
    const indexBefore = git('ls-files', '-s');
    const historyCountBefore = git('rev-list', '--count', 'refs/codesys-anywhere/base');

    // Upgrade Bridge using v0.8.0 logic and attach engine + scheduler
    const upgraded = upgradeCodesysBridge(ws, { clientVersion: '0.8.0' });
    expect(upgraded.ok).toBe(true);
    expect(upgraded.previousDeployedVersion).toBe('0.6.0');

    const engine = new ThreeWaySyncEngine(ws);
    const scheduler = new AutoSyncScheduler(engine);
    await scheduler.poll();
    scheduler.dispose();

    // Verify EVERY legacy artifact & Git invariant survived intact!
    expect(git('rev-parse', 'HEAD')).toBe(headBefore);
    expect(git('rev-parse', '--abbrev-ref', 'HEAD')).toBe(branchBefore);
    expect(git('ls-files', '-s')).toBe(indexBefore);
    expect(baseline.getBaselineCommitSha()).toBe(baseSha);
    expect(git('rev-list', '--count', 'refs/codesys-anywhere/base')).toBe(historyCountBefore);
    expect(fs.readFileSync(path.join(ws, 'src', 'App', 'Main.st'), 'utf8')).toBe(unsyncedContent);
    expect(fs.readFileSync(path.join(ws, 'project', 'Legacy.project'))).toEqual(projectBytes);
    expect(fs.readFileSync(path.join(ws, '.codesys-anywhere', 'original', 'Legacy.project'))).toEqual(projectBytes);
    expect(fs.readFileSync(conflictDraft, 'utf8')).toBe('PROGRAM Main // draft\n');
    expect(fs.readFileSync(queuedTransportFile, 'utf8')).toBe('{"keep":true}\n');
    expect(engine.getConfig()).toMatchObject({
      projectFile: 'project/Legacy.project',
      windowsWorkspacePath: 'Z:\\legacy\\ws',
      autoSaveProject: true,
      debounceMs: 650,
    });
    expect(Object.keys(engine.getState().conflicts)).toEqual(['App/Main.st']);
    expect(engine.getState().queuedRelPaths).toContain('App/Main.st');
    expect(Object.keys(engine.getObjectMap().objectsByGuid)).toEqual(['11111111-1111-1111-1111-111111111111']);
  });

  it('blocks dangerous operations during Git conflicts, operation.lock, and PLC online/unknown states', async () => {
    const ws = makeTempWorkspace('cds-guards-');
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.invalid', '-c', 'commit.gpgsign=false', ...args],
        { cwd: ws, encoding: 'utf8' }
      ).trim();

    git('init', '-q');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src', 'Main.st'), 'PROGRAM Main\n// base\n', 'utf8');
    git('add', 'src/Main.st');
    git('commit', '-qm', 'base');
    git('checkout', '-q', '-b', 'side');
    fs.writeFileSync(path.join(ws, 'src', 'Main.st'), 'PROGRAM Main\n// side\n', 'utf8');
    git('commit', '-qam', 'side');
    git('checkout', '-q', '-');
    fs.writeFileSync(path.join(ws, 'src', 'Main.st'), 'PROGRAM Main\n// main\n', 'utf8');
    git('commit', '-qam', 'main');

    // Trigger a genuine Git merge conflict
    let mergeFailed = false;
    try {
      git('merge', 'side');
    } catch {
      mergeFailed = true;
    }
    expect(mergeFailed).toBe(true);

    // Bridge upgrade is refused during Git conflict
    try {
      upgradeCodesysBridge(ws);
      expect.unreachable('expected BridgeUpgradeError');
    } catch (err) {
      expect(err).toBeInstanceOf(BridgeUpgradeError);
      expect((err as BridgeUpgradeError).code).toBe('GIT_PAUSED');
    }

    // Sync engine stays paused on conflict
    const engine = new ThreeWaySyncEngine(ws);
    await expect(engine.sync()).rejects.toThrow(GitPaused);

    // Abort merge cleanly
    git('merge', '--abort');

    // operation.lock blocks Bridge upgrade
    const lockPath = path.join(ws, '.codesys-anywhere', 'operation.lock');
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, '{"pid":99999}\n', 'utf8');
    try {
      upgradeCodesysBridge(ws);
      expect.unreachable('expected OPERATION_IN_PROGRESS');
    } catch (err) {
      expect(err).toBeInstanceOf(BridgeUpgradeError);
      expect((err as BridgeUpgradeError).code).toBe('OPERATION_IN_PROGRESS');
    } finally {
      fs.unlinkSync(lockPath);
    }

    // PLC online blocks Bridge upgrade AND write eligibility
    saveWorkspaceConfig(ws, createDefaultWorkspaceConfig(ws, { projectFile: 'project/Demo.project' }));
    const plcOnlineHb = writeHeartbeat(ws, { plcOnline: true, writeCompatible: true });
    try {
      upgradeCodesysBridge(ws, { heartbeat: plcOnlineHb });
      expect.unreachable('expected PLC_ONLINE');
    } catch (err) {
      expect(err).toBeInstanceOf(BridgeUpgradeError);
      expect((err as BridgeUpgradeError).code).toBe('PLC_ONLINE');
    }
    expect(engine.capabilities({ heartbeat: plcOnlineHb }).stWriteEligible).toBe(false);
    expect(inspectBridgeStatus(ws, { heartbeat: plcOnlineHb }).writeAllowed).toBe(false);

    // PLC status unknown (null) keeps write protection intact
    const plcUnknownHb = writeHeartbeat(ws, { plcOnline: null, writeCompatible: true });
    expect(engine.capabilities({ heartbeat: plcUnknownHb }).stWriteEligible).toBe(false);
    expect(inspectBridgeStatus(ws, { heartbeat: plcUnknownHb }).writeAllowed).toBe(false);
  });

  it('enforces atomic cross-process operation.lock mutex for concurrent upgrades and sync without deleting foreign locks (P0-1)', async () => {
    const ws = makeTempWorkspace('cds-mutex-');
    deployCodesysBridgeToWorkspace(ws);
    setDeployedBridgeVersion(ws, '0.6.0');
    const lockPath = path.join(ws, '.codesys-anywhere', 'operation.lock');

    // Concurrent second upgrade during first upgrade must fail with OPERATION_IN_PROGRESS and keep first owner's lock intact
    let innerError: unknown;
    let lockSurvivedSecondAttempt = false;
    const res = upgradeCodesysBridge(ws, {
      _testHooks: {
        afterLockAcquired: ({ lockOwner }) => {
          try {
            upgradeCodesysBridge(ws);
          } catch (err) {
            innerError = err;
          }
          if (fs.existsSync(lockPath)) {
            const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { owner?: string };
            lockSurvivedSecondAttempt = parsed.owner === lockOwner;
          }
        },
      },
    });
    expect(res.ok).toBe(true);
    expect(innerError).toBeInstanceOf(BridgeUpgradeError);
    expect((innerError as BridgeUpgradeError).code).toBe('OPERATION_IN_PROGRESS');
    expect(lockSurvivedSecondAttempt).toBe(true);
    // Own lock must be cleaned up after completion
    expect(fs.existsSync(lockPath)).toBe(false);

    // Foreign lock owned by another process must NOT be deleted when upgrade fails
    const foreignLock = JSON.stringify({ pid: 999999, owner: 'foreign-sync-client', started: new Date().toISOString() });
    fs.writeFileSync(lockPath, foreignLock, 'utf8');
    try {
      expect(() => upgradeCodesysBridge(ws)).toThrow(BridgeUpgradeError);
      expect(fs.readFileSync(lockPath, 'utf8')).toBe(foreignLock);
    } finally {
      fs.unlinkSync(lockPath);
    }

    // Real ThreeWaySyncEngine.sync() holding operation.lock must block concurrent upgradeCodesysBridge()
    // and retain its lock intact until sync() finishes
    execFileSync('git', ['init', '-q'], { cwd: ws });
    saveWorkspaceConfig(
      ws,
      createDefaultWorkspaceConfig(ws, {
        projectFile: 'project/Demo.project',
      })
    );
    const liveHb = writeHeartbeat(ws, {
      agentVersion: '0.8.0',
      protocolVersion: 1,
      writeCompatible: true,
      plcOnline: false,
    });
    let upgradeErrorDuringSync: unknown;
    let lockPresentAfterRejectedUpgrade = false;
    const syncTransport = {
      transportRoot: path.join(ws, '.codesys-anywhere', 'transport'),
      getHeartbeat: () => liveHb,
      isAgentOnline: () => true,
      sendRequest: async <TData = unknown>(action: string) => {
        if (action === 'read_objects') {
          try {
            upgradeCodesysBridge(ws, { heartbeat: liveHb });
          } catch (err) {
            upgradeErrorDuringSync = err;
          }
          lockPresentAfterRejectedUpgrade = fs.existsSync(lockPath);
          return {
            id: 'req-1',
            ok: true,
            data: {
              projectOpen: true,
              openProjectPath: liveHb.openProjectPath,
              projectKind: 'project',
              projectDirty: false,
              plcOnline: false,
              xmlFormat: 'sp15_lines',
              objects: [],
            } as unknown as TData,
          };
        }
        return { id: 'req-other', ok: true, data: {} as TData };
      },
    };
    const engine = new ThreeWaySyncEngine(ws, { transport: syncTransport });
    await engine.sync();
    expect(upgradeErrorDuringSync).toBeInstanceOf(BridgeUpgradeError);
    expect((upgradeErrorDuringSync as BridgeUpgradeError).code).toBe('OPERATION_IN_PROGRESS');
    expect(lockPresentAfterRejectedUpgrade).toBe(true);
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('accepts legacy scripts but refuses incompatible protocol on launch and replacement', () => {
    const ws = makeTempWorkspace();
    const first = upgradeCodesysBridge(ws);
    setDeployedBridgeVersion(ws, '0.7.1');
    expect(resolveLauncherForOfflineStart(ws)).toBe(first.windowsLauncherPath);
    setDeployedBridgeVersion(ws, '0.7.1', 2);
    expect(() => resolveLauncherForOfflineStart(ws)).toThrow(/Unsupported workspace Bridge protocol/);
    expect(() => upgradeCodesysBridge(ws)).toThrow(/Unsupported workspace Bridge protocol/);
    expect(inspectBridgeStatus(ws).deployedVersion).toBe('0.7.1');
  });

  it('never replaces unreadable or unversioned Bridge metadata and releases the lock', () => {
    const ws = makeTempWorkspace();
    const { targetBridgeDir } = upgradeCodesysBridge(ws);
    const init = path.join(targetBridgeDir, 'codesys_anywhere_bridge', '__init__.py');
    setDeployedBridgeVersion(ws, '9.1.0', 1);
    const read = fs.readFileSync;
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((file: string, ...args: any[]) => {
      if (file === init) throw Object.assign(new Error('EIO on share'), { code: 'EIO' });
      return Reflect.apply(read, fs, [file, ...args]);
    }) as typeof fs.readFileSync);
    try {
      expect(() => upgradeCodesysBridge(ws)).toThrow(/EIO on share/);
    } finally {
      spy.mockRestore();
    }
    expect(inspectBridgeStatus(ws).deployedVersion).toBe('9.1.0');
    expect(() => upgradeCodesysBridge(ws)).toThrow(/newer than bundled/);
    fs.writeFileSync(init, '# invalid');
    expect(() => upgradeCodesysBridge(ws)).toThrow(/Cannot verify/);
    expect(fs.readFileSync(init, 'utf8')).toBe('# invalid');
    fs.unlinkSync(init);
    expect(() => upgradeCodesysBridge(ws)).toThrow(/Cannot verify/);
    expect(fs.existsSync(init)).toBe(false);
  });

  it('backs up a complete 0.8.0 workspace once, then reuses the signed build without touching the project',()=>{
    const ws=makeTempWorkspace();
    const first=upgradeCodesysBridge(ws);
    setDeployedBridgeVersion(ws,'0.8.0',1);
    const project=path.join(ws,'Untouched.project');
    fs.writeFileSync(project,'saved bytes');
    const deployed=vi.fn();
    const signingKey=crypto.generateKeyPairSync('rsa',{modulusLength:2048}).privateKey;
    const options={signingKey,onDeployed:deployed};
    expect(resolveLauncherForOfflineStart(ws,options)).toBe(first.windowsLauncherPath);
    expect(deployed).toHaveBeenCalledTimes(1);
    const [version,backup]=deployed.mock.calls[0];
    expect(version).toBe(first.deployedVersion);
    expect(fs.readFileSync(path.join(backup,'codesys_anywhere_bridge','__init__.py'),'utf8')).toContain('0.8.0');
    expect(fs.readFileSync(path.join(first.targetBridgeDir,'reload-public.xml'),'utf8')).toContain('<Modulus>');
    resolveLauncherForOfflineStart(ws,options);
    expect(deployed).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(project,'utf8')).toBe('saved bytes');
  });

  it('orders unnumbered previews, numeric dev/rc builds and final release and refuses downgrades',()=>{
    const ws=makeTempWorkspace(), bundle=makeTempWorkspace();
    const installed=upgradeCodesysBridge(ws);
    const folder='codesys_anywhere_bridge';
    fs.cpSync(path.join(installed.targetBridgeDir,folder),path.join(bundle,folder),{recursive:true});
    fs.mkdirSync(path.join(bundle,'scripts'));
    for(const file of fs.readdirSync(installed.targetBridgeDir)){
      if(file!==folder)fs.copyFileSync(path.join(installed.targetBridgeDir,file),path.join(bundle,'scripts',file));
    }
    const init=path.join(bundle,folder,'__init__.py');
    const source=fs.readFileSync(init,'utf8');
    const options={explicitBridgeSourceDir:bundle};
    for(const version of ['0.9.0-dev.9','0.9.0-dev.15','0.9.0-rc.1','0.9.0']){
      fs.writeFileSync(init,source.replace('__build__ = None','__build__ = "'+version+'"'));
      expect(inspectBridgeStatus(ws,options).upgradeAvailable).toBe(true);
      resolveLauncherForOfflineStart(ws,options);
      expect(inspectBridgeStatus(ws,options)).toMatchObject({deployedVersion:version,upgradeAvailable:false});
    }
    fs.writeFileSync(init,source.replace('__build__ = None','__build__ = "0.9.0-dev.16"'));
    expect(inspectBridgeStatus(ws,options).bridgeNewer).toBe(true);
    resolveLauncherForOfflineStart(ws,options);
    expect(inspectBridgeStatus(ws,options).deployedVersion).toBe('0.9.0');
    expect(()=>upgradeCodesysBridge(ws,options)).toThrow(/newer/);
  });

  it('does not deploy over a running legacy IDE or a heartbeat that stopped during login',async()=>{
    const ws=makeTempWorkspace();
    upgradeCodesysBridge(ws);
    setDeployedBridgeVersion(ws,'0.8.0',1);
    const onDeployed=vi.fn();
    writeHeartbeat(ws,{pid:process.pid,agentVersion:'0.8.0'});
    expect(await launchWindowsCodesysDaemon(ws,{onDeployed})).toMatchObject({alreadyRunning:true,launched:false});
    expect(()=>resolveLauncherForOfflineStart(ws,{onDeployed})).toThrow(/closed/);
    writeHeartbeat(ws,{pid:process.pid,agentVersion:'0.8.0',plcOnline:true,timestamp:Date.now()/1000-300});
    expect(()=>resolveLauncherForOfflineStart(ws,{onDeployed})).toThrow(/closed/);
    expect(inspectBridgeStatus(ws).deployedVersion).toBe('0.8.0');
    expect(onDeployed).not.toHaveBeenCalled();
  });

  it('routes offline launcher resolution through safe checks: reuses complete Bridge, deploys fresh, rejects damaged/newer/symlinked Bridge (P0-2)', () => {
    // 1. Fresh workspace -> deploys via unified atomic pipeline
    const freshWs = makeTempWorkspace('cds-offline-fresh-');
    const freshLauncher = resolveLauncherForOfflineStart(freshWs);
    expect(fs.existsSync(freshLauncher)).toBe(true);
    expect(inspectBridgeStatus(freshWs).deployedComplete).toBe(true);

    // 2. Complete newer Bridge -> reused untouched without downgrading
    setDeployedBridgeVersion(freshWs, '9.1.0', 1);
    const reusedLauncher = resolveLauncherForOfflineStart(freshWs);
    expect(reusedLauncher).toBe(freshLauncher);
    expect(inspectBridgeStatus(freshWs).deployedVersion).toBe('9.1.0');

    // 3. Damaged/incomplete newer Bridge -> refuses downgrade
    fs.unlinkSync(path.join(freshWs, '.codesys-anywhere', 'bridge', 'codesys_anywhere_bridge', 'bridge_core.py'));
    try {
      resolveLauncherForOfflineStart(freshWs);
      expect.unreachable('expected BRIDGE_NEWER_THAN_BUNDLED');
    } catch (err) {
      expect(err).toBeInstanceOf(BridgeUpgradeError);
      expect((err as BridgeUpgradeError).code).toBe('BRIDGE_NEWER_THAN_BUNDLED');
    }

    // 4. Damaged/incomplete older Bridge -> returns explicit repair error instead of silent overwrite
    setDeployedBridgeVersion(freshWs, '0.6.0');
    try {
      resolveLauncherForOfflineStart(freshWs);
      expect.unreachable('expected INCOMPLETE_BRIDGE');
    } catch (err) {
      expect(err).toBeInstanceOf(BridgeUpgradeError);
      expect((err as BridgeUpgradeError).code).toBe('INCOMPLETE_BRIDGE');
      expect((err as BridgeUpgradeError).message).toContain('bridge_core.py');
    }

    // 5. Symlinked bridge directory -> rejected with UNSAFE_PATH
    const symlinkWs = makeTempWorkspace('cds-offline-sym-');
    const externalDir = makeTempWorkspace('cds-external-');
    fs.mkdirSync(path.join(symlinkWs, '.codesys-anywhere'), { recursive: true });
    fs.symlinkSync(externalDir, path.join(symlinkWs, '.codesys-anywhere', 'bridge'));
    try {
      resolveLauncherForOfflineStart(symlinkWs);
      expect.unreachable('expected UNSAFE_PATH');
    } catch (err) {
      expect(err).toBeInstanceOf(BridgeUpgradeError);
      expect((err as BridgeUpgradeError).code).toBe('UNSAFE_PATH');
    }
  });

  it('verifies rollback SHA-256 integrity, refuses restored=true on rollback corruption, and protects symlinked backup paths (P1-3)', () => {
    const ws = makeTempWorkspace('cds-rollback-verify-');
    deployCodesysBridgeToWorkspace(ws);
    setDeployedBridgeVersion(ws, '0.5.5');
    const marker = path.join(ws, '.codesys-anywhere', 'bridge', 'keep-me.txt');
    fs.writeFileSync(marker, 'original-v055', 'utf8');

    // Case A: corrupted rollback -> must NOT report restored=true and must preserve intact backupPath!
    let caughtCorruptRollback: unknown;
    try {
      upgradeCodesysBridge(ws, {
        _testHooks: {
          afterBackupBeforeCommit: () => {
            throw new Error('forced swap failure');
          },
          afterRollbackBeforeVerify: ({ targetDir }) => {
            fs.writeFileSync(path.join(targetDir, 'keep-me.txt'), 'corrupted-during-restore', 'utf8');
          },
        },
      });
    } catch (err) {
      caughtCorruptRollback = err;
    }
    expect(caughtCorruptRollback).toBeInstanceOf(BridgeUpgradeError);
    const rbErr = caughtCorruptRollback as BridgeUpgradeError;
    expect(rbErr.code).toBe('UPGRADE_FAILED');
    expect(rbErr.restored).toBe(false);
    expect(rbErr.backupPath).toBeTruthy();
    expect(fs.readFileSync(path.join(rbErr.backupPath!, 'keep-me.txt'), 'utf8')).toBe('original-v055');

    // Restore marker cleanly and place a symlink at .codesys-anywhere/bridge-backup/previous pointing outside
    fs.writeFileSync(marker, 'original-v055', 'utf8');
    const outsideDir = makeTempWorkspace('cds-outside-');
    const outsideSentinel = path.join(outsideDir, 'precious.txt');
    fs.writeFileSync(outsideSentinel, 'do-not-delete', 'utf8');
    const backupContainer = path.join(ws, '.codesys-anywhere', 'bridge-backup');
    fs.rmSync(backupContainer, { recursive: true, force: true });
    fs.mkdirSync(backupContainer, { recursive: true });
    fs.symlinkSync(outsideDir, path.join(backupContainer, 'previous'));

    const res = upgradeCodesysBridge(ws);
    expect(res.ok).toBe(true);
    // Symlink target outside .codesys-anywhere must NEVER be deleted!
    expect(fs.readFileSync(outsideSentinel, 'utf8')).toBe('do-not-delete');
    expect(res.backupPath).toBeTruthy();
    expect(fs.existsSync(path.join(res.backupPath!, 'keep-me.txt'))).toBe(true);
  });

  it('rejects explicit protocolVersion heartbeats missing/malformed capabilities and blocks standalone build on incompatible Bridge (P1-5)', async () => {
    const ws = makeTempWorkspace('cds-proto-cap-');
    deployCodesysBridgeToWorkspace(ws);
    saveWorkspaceConfig(ws, createDefaultWorkspaceConfig(ws, { projectFile: 'project/Demo.project' }));

    // True legacy heartbeat (no protocolVersion) remains compatible
    const legacyHb = writeHeartbeat(ws, {
      agentVersion: '0.6.0',
      protocolVersion: undefined,
      capabilities: undefined,
      writeCompatible: true,
    });
    expect(evaluateHeartbeatProtocol(legacyHb).protocolCompatible).toBe(true);

    // Explicit protocolVersion=1 WITHOUT capabilities list -> incompatible!
    const missingCapsHb = writeHeartbeat(ws, {
      agentVersion: '0.8.0',
      protocolVersion: 1,
      capabilities: undefined,
      writeCompatible: true,
    });
    expect(evaluateHeartbeatProtocol(missingCapsHb).protocolCompatible).toBe(false);
    expect(inspectBridgeStatus(ws, { heartbeat: missingCapsHb }).state).toBe('incompatible');

    // Explicit protocolVersion=1 with missing required capability -> incompatible!
    const partialCapsHb = writeHeartbeat(ws, {
      agentVersion: '0.8.0',
      protocolVersion: 1,
      capabilities: ['sync_v1'],
      writeCompatible: true,
    });
    expect(evaluateHeartbeatProtocol(partialCapsHb).protocolCompatible).toBe(false);

    // Malformed non-array capabilities -> incompatible!
    const malformedCapsHb = writeHeartbeat(ws, {
      agentVersion: '0.8.0',
      protocolVersion: 1,
      capabilities: 'sync_v1,write_guard' as unknown as string[],
      writeCompatible: true,
    });
    expect(evaluateHeartbeatProtocol(malformedCapsHb).protocolCompatible).toBe(false);

    // Standalone build request through Transport AND Engine must be blocked when protocol is incompatible!
    const transport = new FileQueueTransport(ws);
    await expect(transport.sendRequest('build', { expectedProjectPath: 'project/Demo.project' })).rejects.toThrow(
      /Read-only/
    );
    const engine = new ThreeWaySyncEngine(ws, { transport });
    await expect(engine.build()).rejects.toThrow(/Read-only/);
  });
});
