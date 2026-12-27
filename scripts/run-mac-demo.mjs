#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const demoWs = process.argv[2]
  ? path.resolve(process.argv[2])
  : '/Users/luyantong/projects/codesys-anywhere-demo';

const cliBundle = path.join(repoRoot, 'packages', 'agent-tools', 'dist', 'codesys-anywhere.cjs');

fs.mkdirSync(demoWs, { recursive: true });

// 1. Initialize workspace & deploy agent scripts if not yet present
if (!fs.existsSync(path.join(demoWs, '.codesys-anywhere', 'config.json'))) {
  console.log(`[Demo] Initializing workspace at ${demoWs} ...`);
  execFileSync(
    process.execPath,
    [cliBundle, 'init', '--workspace', demoWs, '--source-dir', 'src', '--project', 'project/DemoChassis.project'],
    { stdio: 'inherit' }
  );
}

const agentDir = path.join(demoWs, '.codesys-anywhere', 'agent');
const demoProject = path.join(demoWs, 'project', 'DemoChassis.project');
const demoLibrary = path.join(demoWs, 'project', 'MotionMath.library');

// 2. Seed rich clean-room synthetic .project and .library if not yet created
if (!fs.existsSync(demoProject)) {
  console.log('[Demo] Seeding synthetic CODESYS SP15 .project & .library ...');
  const seedPy = [
    'import sys',
    `sys.path.insert(0, ${JSON.stringify(agentDir)})`,
    'from codesys_anywhere_agent.mock_runtime import MockCodesysRuntime',
    'rt = MockCodesysRuntime(xml_format="sp15_lines")',
    `rt.seed_project_file(${JSON.stringify(demoProject)}, [`,
    '  {"kind": "PROGRAM", "name": "PRG_Supervisor", "declaration": "PROGRAM PRG_Supervisor\\nVAR\\n    CycleTick : DINT := 0;\\n    SystemArmed : BOOL := FALSE;\\nEND_VAR", "implementation": "CycleTick := CycleTick + 1;\\nACT_SafetyMonitor();"},',
    '  {"kind": "ACTION", "name": "ACT_SafetyMonitor", "parent_name": "PRG_Supervisor", "implementation": "IF CycleTick > 50000 THEN\\n    CycleTick := 0;\\nEND_IF"},',
    '  {"kind": "FUNCTION_BLOCK", "container": "Motion", "name": "FB_WheelDrive", "declaration": "FUNCTION_BLOCK FB_WheelDrive\\nVAR_INPUT\\n    TargetRpm : REAL;\\nEND_VAR\\nVAR_OUTPUT\\n    ActualRpm : REAL;\\nEND_VAR\\nVAR\\n    RampRate : REAL := 25.0;\\nEND_VAR", "implementation": "ActualRpm := FC_ClampRpm(Val := TargetRpm, MaxLimit := 1500.0);"},',
    '  {"kind": "FUNCTION", "container": "Motion", "name": "FC_ClampRpm", "return_type": "REAL", "declaration": "FUNCTION FC_ClampRpm : REAL\\nVAR_INPUT\\n    Val : REAL;\\n    MaxLimit : REAL;\\nEND_VAR", "implementation": "IF Val > MaxLimit THEN\\n    FC_ClampRpm := MaxLimit;\\nELSIF Val < -MaxLimit THEN\\n    FC_ClampRpm := -MaxLimit;\\nELSE\\n    FC_ClampRpm := Val;\\nEND_IF"},',
    '  {"kind": "DUT", "container": "Types", "name": "DUT_AxisTelemetry", "declaration": "TYPE DUT_AxisTelemetry :\\nSTRUCT\\n    Online : BOOL;\\n    VelocityRpm : REAL;\\n    BusVoltageV : REAL;\\nEND_STRUCT\\nEND_TYPE"},',
    '  {"kind": "GVL", "container": "Config", "name": "GVL_SystemParams", "declaration": "{attribute \'qualified_only\'}\\nVAR_GLOBAL\\n    MaxBusRpm : REAL := 1500.0;\\n    EnableDiagnostics : BOOL := TRUE;\\nEND_VAR"}',
    '])',
    `rt.seed_project_file(${JSON.stringify(demoLibrary)}, [`,
    '  {"kind": "FUNCTION", "name": "FC_DegToRad", "return_type": "REAL", "declaration": "FUNCTION FC_DegToRad : REAL\\nVAR_INPUT\\n    Deg : REAL;\\nEND_VAR", "implementation": "FC_DegToRad := Deg * 0.0174532925;"}',
    '])',
  ].join('\n');
  execFileSync('python3', ['-c', seedPy], { stdio: 'inherit' });
}

// 3. Guard against duplicate split-brain daemons on the same workspace
const hbFile = path.join(demoWs, '.codesys-anywhere', 'transport', 'agent-heartbeat.json');
if (fs.existsSync(hbFile)) {
  try {
    const hb = JSON.parse(fs.readFileSync(hbFile, 'utf8'));
    const ageSec = Date.now() / 1000 - Number(hb.timestamp || 0);
    if (hb.pid && ageSec < 5) {
      process.kill(Number(hb.pid), 0);
      console.log(`\n[Demo] Simulated CODESYS daemon is ALREADY running on ${demoWs} (PID ${hb.pid}).`);
      console.log('[Demo] Keep that terminal open, or stop it first before launching a new daemon.\n');
      process.exit(0);
    }
  } catch {
    // Stale heartbeat or dead PID — safe to start a fresh daemon
  }
}

// 4. Start simulated CODESYS background daemon and bootstrap initial ST files if src/ is empty
console.log('[Demo] Starting simulated CODESYS V3.5 SP15 Daemon ...');
const daemon = spawn(
  'python3',
  [
    '-m',
    'codesys_anywhere_agent.daemon_runner',
    '--workspace',
    demoWs,
    '--project',
    demoProject,
    '--poll-ms',
    '60',
  ],
  {
    cwd: agentDir,
    stdio: 'inherit',
  }
);

setTimeout(() => {
  if (!fs.existsSync(path.join(demoWs, '.codesys-anywhere', 'object-map.json'))) {
    try {
      execFileSync(
        process.execPath,
        [cliBundle, 'open', 'project/DemoChassis.project', '--workspace', demoWs],
        { stdio: 'pipe' }
      );
      console.log('[Demo] Exported initial ST topology & initialized Git 3-way baseline.');
    } catch (err) {
      console.error('[Demo] Initial open error:', err);
    }
  }
  console.log('\n================================================================');
  console.log(' CODESYS Anywhere — Mac Mock Daemon ACTIVE');
  console.log(` Demo Workspace : ${demoWs}`);
  console.log(' Open Target    : DemoChassis.project (SP15 simulation)');
  console.log(' Try in Editor  :');
  console.log('   1. Edit & Cmd+S any .st file in src/ -> instant 3-way sync');
  console.log('   2. Add @ERROR_C0046(UnknownVar); and click BUILD -> see Problems red squiggle');
  console.log('   3. Press Ctrl+C here to test Offline Queueing & Reconnect');
  console.log('================================================================\n');
}, 450);

process.on('SIGINT', () => {
  daemon.kill('SIGTERM');
  process.exit(0);
});
process.on('SIGTERM', () => {
  daemon.kill('SIGTERM');
  process.exit(0);
});
