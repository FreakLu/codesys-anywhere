import { indicators } from '../src/ui/statusFormatter';
import { describe, expect, it } from 'vitest';
import {
  AgentHeartbeat,
  EngineRuntimeState,
  ObjectMapManifest,
  createDefaultWorkspaceConfig,
  createInitialRuntimeState,
} from '@codesys-anywhere/core';
import { formatStatusBarPills } from '../src/ui/statusFormatter';
import { buildObjectTreeNodes } from '../src/ui/objectTreeModel';
import { renderTelemetryHtml } from '../src/ui/telemetryRenderer';

describe('VS Code Extension UI Models (Telemetry Webview, Abstract Object Tree, Status Bar)', () => {
  const sampleHeartbeat: AgentHeartbeat = {
    pid: 4242, writeCompatible: true,
    timestamp: Date.now() / 1000,
    isoTime: new Date().toISOString(),
    agentVersion: '0.1.0',
    codesysVersion: '3.5.15.40',
    xmlFormat: 'sp15_lines',
    projectOpen: true,
    openProjectPath: 'Z:\\projects\\Chassis\\ChassisCtrl.project',
    projectKind: 'project',
    projectDirty: false,
    plcOnline: false,
    safetyFirewall: 'offline_only_no_plc_execution',
  };

  it('keeps offline, pending, locks and build progress independent', () => {
    const state = createInitialRuntimeState();
    state.syncState = 'queued_plc_online';
    state.queuedRelPaths = ['Main.st'];
    expect(indicators(state,null).bridge.label).toBe('OFFLINE');
    expect(indicators(state,null).sync.tone).toBe('amber');
    expect(indicators(state,{...sampleHeartbeat,plcOnline:null}).sync.tone).toBe('orange');
    expect(indicators(state,sampleHeartbeat,true).build.tone).toBe('cyan');
    state.syncState = 'conflict';
    expect(indicators(state,null).sync.tone).toBe('rose');
  });

  it('formats geek Status Bar pills across uninitialized, synced, PLC-locked, queued, and conflict states', () => {
    const baseState = createInitialRuntimeState();
    expect(formatStatusBarPills(false, baseState, null).syncText).toContain('CDS · INIT');

    const syncedState: EngineRuntimeState = {
      ...baseState,
      syncState: 'synced', baseCommitSha: 'abc',
      buildState: 'passed',
      buildErrors: 0,
      buildWarnings: 2,
    };
    const syncedPills = formatStatusBarPills(true, syncedState, sampleHeartbeat);
    expect(syncedPills.syncText).toBe('$(pulse) CDS · SYNCED');
    expect(syncedPills.buildText).toBe('$(warning) 0E · 2W');

    const plcLockedPills = formatStatusBarPills(
      true,
      { ...syncedState, syncState: 'queued_plc_online', queuedRelPaths: ['Application/PRG_Main.st'] },
      { ...sampleHeartbeat, plcOnline: true }
    );
    expect(plcLockedPills.syncText).toBe('$(shield) CDS · PLC-LOCKED [1]');
    expect(plcLockedPills.syncSeverity).toBe('warning');
  });

  it('builds hierarchical folder -> POU -> child ACTION tree with abstract geometric icon keys and conflict badges', () => {
    const manifest: ObjectMapManifest = {
      version: 1,
      projectFile: 'ChassisCtrl.project',
      objectsByGuid: {
        g1: {
          guid: 'g1',
          parentGuid: '0',
          typeGuid: 't1',
          name: 'FB_Wheel',
          kind: 'FUNCTION_BLOCK',
          relPath: 'Application/Motion/FB_Wheel.st',
          hasDeclaration: true,
          hasImplementation: true,
          format: 'sp15_lines',
        },
        g2: {
          guid: 'g2',
          parentGuid: 'g1',
          typeGuid: 't2',
          name: 'ACT_Brake',
          kind: 'ACTION',
          parentName: 'FB_Wheel',
          relPath: 'Application/Motion/FB_Wheel.ACT_Brake.st',
          hasDeclaration: false,
          hasImplementation: true,
          format: 'sp15_lines',
        },
        g3: {
          guid: 'g3',
          parentGuid: 'g1',
          typeGuid: '5a3b8626-d3e9-4f37-98b5-66420063d91e',
          name: 'SpeedLimit',
          kind: 'PROPERTY',
          parentName: 'FB_Wheel',
          relPath: 'Application/Motion/FB_Wheel.SpeedLimit.st',
          hasDeclaration: true,
          hasImplementation: false,
          format: 'sp15_lines',
        },
        g4: {
          guid: 'g4',
          parentGuid: 'g3',
          typeGuid: '792f2eb6-721e-4e64-ba20-bc98351056db',
          name: 'Get',
          kind: 'PROPERTY',
          parentName: 'FB_Wheel.SpeedLimit',
          relPath: 'Application/Motion/FB_Wheel.SpeedLimit.Get.st',
          hasDeclaration: true,
          hasImplementation: true,
          format: 'sp15_lines',
        },
      },
    };

    const state: EngineRuntimeState = {
      ...createInitialRuntimeState(),
      syncState: 'conflict',
      conflicts: {
        'Application/Motion/FB_Wheel.st': {
          guid: 'g1',
          relPath: 'Application/Motion/FB_Wheel.st',
          name: 'FB_Wheel',
          kind: 'FUNCTION_BLOCK',
          reason: 'content_overlap',
          baseContent: '',
          localContent: 'A',
          remoteContent: 'B',
          detectedAt: '2026-12-27T00:00:00Z',
        },
      },
    };

    const roots = buildObjectTreeNodes(manifest, state);
    expect(roots).toHaveLength(1);
    expect(roots[0].label).toBe('Application');
    const motionFolder = roots[0].children[0];
    expect(motionFolder.label).toBe('Motion');
    const fbNode = motionFolder.children[0];
    expect(fbNode.label).toBe('FB_Wheel');
    expect(fbNode.iconKey).toBe('conflict');
    expect(fbNode.contextValue).toBe('stObjectConflict');
    expect(fbNode.description).toBe('FB · CONFLICT');
    expect(fbNode.children).toHaveLength(2);
    expect(fbNode.children[0].label).toBe('ACT_Brake');
    expect(fbNode.children[0].iconKey).toBe('action');
    expect(fbNode.children[1].label).toBe('SpeedLimit');
    expect(fbNode.children[1].children).toHaveLength(1);
    expect(fbNode.children[1].children[0].label).toBe('Get');
  });

  it('renders strict-CSP minimalist geek Telemetry HTML with conflict resolution controls and firewall indicator', () => {
    const html = renderTelemetryHtml({
      nonce: 'testnonce123',
      isConfigured: true,
      config: createDefaultWorkspaceConfig('/Users/dev/Chassis'),
      state: {
        ...createInitialRuntimeState(),
        syncState: 'conflict',
        baseCommitSha: 'abcdef1234567890',
        buildState: 'failed',
        buildErrors: 3,
        buildWarnings: 1,
        conflicts: {
          'Application/PRG_Main.st': {
            guid: 'g1',
            relPath: 'Application/PRG_Main.st',
            name: 'PRG_Main',
            kind: 'PROGRAM',
            reason: 'content_overlap',
            baseContent: '',
            localContent: 'L',
            remoteContent: 'R',
            detectedAt: '2026-12-27T00:00:00Z',
          },
        },
      },
      heartbeat: sampleHeartbeat,
      objectCount: 12,
    });

    expect(html).toContain("script-src 'nonce-testnonce123'");
    expect(html).toContain('ChassisCtrl.project');
    expect(html).toContain('base@abcdef1');
    expect(html).toContain('3E · 1W');
    expect(html).toContain('CONFLICT ISOLATION [1]');
    expect(html).toContain('FIREWALL: OFFLINE-ONLY');
  });
});
