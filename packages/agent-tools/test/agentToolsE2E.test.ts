import { ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileQueueTransport } from '@codesys-anywhere/core';
import { CodesysMcpServer, CodesysAgentToolService, runCli } from '../src';

describe('AI Agent Toolchain (@codesys-anywhere/agent-tools): MCP Server + Structured JSON CLI', () => {
  const tempDirs: string[] = [];
  const daemons: ChildProcess[] = [];

  afterEach(async () => {
    for (const p of daemons.splice(0)) {
      if (!p.killed) p.kill('SIGTERM');
    }
    await new Promise((r) => setTimeout(r, 60));
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('drives complete autonomous PLC closed-loop over MCP JSON-RPC and JSON CLI against live Python daemon', async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-mcp-e2e-'));
    tempDirs.push(ws);

    // 1. CLI `init --json` initializes workspace and deploys Python bridge scripts
    const cliLogs: string[] = [];
    const initCode = await runCli(
      ['init', '--workspace', ws, '--source-dir', 'src', '--json'],
      {
        stdout: (s) => cliLogs.push(s),
        stderr: (s) => cliLogs.push(s),
      }
    );
    expect(initCode).toBe(0);
    const initOut = JSON.parse(cliLogs.join('\n'));
    expect(initOut.ok).toBe(true);
    expect(execFileSync('git',['status','--porcelain'],{cwd:ws,encoding:'utf8'})).toBe('');

    const bridgeDir = initOut.data.bridgeDeployment.targetBridgeDir as string;
    const projFile = path.join(ws, 'project', 'AutonomousVCU.project');

    // Seed clean-room synthetic .project
    const seedPy = [
      'import sys',
      `sys.path.insert(0, ${JSON.stringify(bridgeDir)})`,
      'from codesys_anywhere_bridge.mock_runtime import MockCodesysRuntime',
      'rt = MockCodesysRuntime(xml_format="sp15_lines")',
      `rt.seed_project_file(${JSON.stringify(projFile)}, [`,
      '  {"kind": "PROGRAM", "name": "PRG_Control", "declaration": "PROGRAM PRG_Control\\nVAR\\n    Tick : DINT := 0;\\nEND_VAR", "implementation": "Tick := Tick + 1;"}',
      '])',
    ].join('\n');
    execFileSync('python3', ['-c', seedPy]);

    // Launch live Python daemon with NO project open (empty window)
    const daemon = spawn(
      'python3',
      ['-m', 'codesys_anywhere_bridge.daemon_runner', '--workspace', ws, '--poll-ms', '25'],
      { cwd: bridgeDir, stdio: 'pipe' }
    );
    daemons.push(daemon);

    const transport = new FileQueueTransport(ws, { pollIntervalMs: 25 });
    const deadline = Date.now() + 6000;
    while (!transport.isAgentOnline() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 35));
    }
    expect(transport.isAgentOnline()).toBe(true);

    // 2. Test MCP Server protocol: initialize -> tools/list -> codesys_open_project -> codesys_create_object -> codesys_build -> codesys_save_project
    const mcp = new CodesysMcpServer(ws);

    const initRpc = await mcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    });
    expect((initRpc?.result as { serverInfo: { name: string } }).serverInfo.name).toBe(
      'codesys-anywhere'
    );

    const listRpc = await mcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const tools = (listRpc?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toContain('codesys_open_project');
    expect(tools.map((t) => t.name)).toContain('codesys_build');

    // Open project directly via MCP tool!
    const openRpc = await mcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'codesys_open_project',
        arguments: { projectPath: 'project/AutonomousVCU.project' },
      },
    });
    const openPayload = JSON.parse(
      (openRpc?.result as { content: Array<{ text: string }> }).content[0].text
    );
    expect(openPayload.openResult.projectOpen).toBe(true);
    expect(openPayload.openResult.objectCount).toBe(1);

    const lock=path.join(ws,'.git','index.lock');
    fs.writeFileSync(lock,'',{flag:'wx'});
    try {
      const paused=await mcp.handleJsonRpcMessage({jsonrpc:'2.0',id:33,method:'tools/call',
        params:{name:'codesys_sync',arguments:{}}});
      expect(paused?.result).toMatchObject({isError:true});
      expect(JSON.parse((paused?.result as {content:{text:string}[]}).content[0].text).gitPause.reason).toBe('busy');
      const lines:string[]=[];
      expect(await runCli(['sync','--workspace',ws,'--json'],{stdout:s=>lines.push(s),stderr:()=>{}})).toBe(2);
      expect(JSON.parse(lines[0]).gitPause.reason).toBe('busy');
      expect((await new CodesysAgentToolService(ws).getStatus()).syncState).toBe('git_paused');
    } finally {fs.unlinkSync(lock)}
    await new CodesysAgentToolService(ws).sync();

    for (const name of ['codesys_get_capabilities','codesys_inspect_project','codesys_check_integrity']) {
      expect(tools.map(t => t.name)).toContain(name);
      const reply = await mcp.handleJsonRpcMessage({ jsonrpc:'2.0', id:31, method:'tools/call', params:{name,arguments:{}} });
      expect(reply?.result).toBeDefined();
      expect((reply?.result as {isError:boolean}).isError).not.toBe(true);
    }

    const inspect = async (args:object) => (await mcp.handleJsonRpcMessage({
      jsonrpc:'2.0',id:32,method:'tools/call',params:{name:'codesys_inspect_project',arguments:args}
    }))?.result as {content:{text:string}[],isError?:boolean};
    const configPage=JSON.parse((await inspect({section:'project',query:'no_such_field',limit:1,related:true})).content[0].text);
    expect(configPage.page).toMatchObject({matched:0,available:1,nextOffset:null});
    expect(configPage.sections.project.status).not.toBe('empty');
    expect((await inspect({limit:1})).isError).toBe(true);
    expect((await inspect({section:'tasks',offset:-1})).isError).toBe(true);

    const configLines: string[] = [];
    expect(await runCli(['inspect','tasks','--workspace',ws,'--json'], {
      stdout: line => configLines.push(line), stderr: line => configLines.push(line),
    })).toBe(0);
    const sections = JSON.parse(configLines.join('')).data.sections;
    expect(Object.keys(sections)).toEqual(['tasks']);
    expect(sections.tasks.status).toBe('unavailable');

    // Create a new FUNCTION with an intentional compiler error via MCP tool!
    const createRpc = await mcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'codesys_create_object',
        arguments: {
          name: 'FC_ComputeTorque',
          kind: 'FUNCTION',
          returnType: 'REAL',
          containerPath: 'Application',
          declaration: 'FUNCTION FC_ComputeTorque : REAL\nVAR_INPUT\n    Gain : REAL;\nEND_VAR',
          implementation: 'FC_ComputeTorque := Gain * 2.0;\n@ERROR_C0046(TypoVar);',
        },
      },
    });
    const createPayload = JSON.parse(
      (createRpc?.result as { content: Array<{ text: string }> }).content[0].text
    );
    expect(createPayload.relPath).toBe('Application/FC_ComputeTorque.st');

    // Run real build via MCP tool -> AI agent receives exact .st file & line error!
    const build1Rpc = await mcp.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'codesys_build',
        arguments: {},
      },
    });
    const build1 = JSON.parse(
      (build1Rpc?.result as { content: Array<{ text: string }> }).content[0].text
    );
    expect(build1Rpc?.result).toMatchObject({ isError: true });
    expect(build1.errors).toBe(1);
    const failed: string[] = [];
    expect(await runCli(['build', '--workspace', ws, '--json'], {
      stdout: text => failed.push(text), stderr: text => failed.push(text),
    })).toBe(2);
    expect(JSON.parse(failed.join(''))).toMatchObject({ ok: false, data: { errors: 1 } });
    expect(build1.diagnostics[0].code).toBe('C0046');
    const msg = await mcp.handleJsonRpcMessage({jsonrpc:'2.0', id:50, method:'tools/call',
      params:{name:'codesys_read_messages',arguments:{code:'C0046'}}});
    const page = JSON.parse((msg?.result as {content:Array<{text:string}>}).content[0].text);
    expect(page.messages[0].code).toBe('C0046');
    expect(page.messages[0].relPath).toBe('src/Application/FC_ComputeTorque.st');
    expect(build1.diagnostics[0].relPath).toBe('src/Application/FC_ComputeTorque.st');

    // AI Agent edits the .st file to fix the error, then runs CLI `sync --build --save --json`!
    const fcAbsPath = build1.diagnostics[0].absPath as string;
    fs.writeFileSync(
      fcAbsPath,
      fs.readFileSync(fcAbsPath, 'utf8').replace('@ERROR_C0046(TypoVar);', ''),
      'utf8'
    );

    const syncLogs: string[] = [];
    const syncExit = await runCli(
      ['sync', '--workspace', ws, '--build', '--save', '--json'],
      {
        stdout: (s) => syncLogs.push(s),
        stderr: (s) => syncLogs.push(s),
      }
    );
    expect(syncExit).toBe(0);
    const syncOut = JSON.parse(syncLogs.join('\n'));
    expect(syncOut.ok).toBe(true);
    expect(syncOut.data.status).toBe('synced');
    expect(syncOut.data.buildResult.errors).toBe(0);
  });
});

it('rejects missing CLI targets and strategies before any workspace operation', async()=>{
  const init=vi.spyOn(CodesysAgentToolService.prototype,'initWorkspace').mockRejectedValue(new Error('unexpected init'));
  const resolve=vi.spyOn(CodesysAgentToolService.prototype,'resolveConflict').mockRejectedValue(new Error('unexpected resolution'));
  const io={stdout:vi.fn(),stderr:vi.fn()};
  try {
    for(const args of [['init','--workspace'],['init','--workspace='],['mcp','--workspace',' '],
      ['resolve','Main.st'],['resolve','Main.st','--strategy','typo']]) {
      expect(await runCli([...args,'--json'],io)).toBe(1);
    }
    expect(io.stderr).toHaveBeenCalledWith(expect.stringContaining('--workspace'));
    expect(init).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  } finally { init.mockRestore(); resolve.mockRestore(); }
});

it('rejects malformed MCP overrides instead of using the default project',async()=>{
  const server=new CodesysMcpServer();
  for(const [name,args] of [['codesys_status',{workspace:''}],['codesys_resolve_conflict',{target:'Main.st',strategy:'invalid'}]] as const){
    const reply=await server.handleJsonRpcMessage({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}});
    expect(reply?.result).toMatchObject({isError:true});
  }
});

it('keeps MCP/CLI backward compatibility, keeps status queries read-only, and supports explicit Bridge upgrade', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-standalone-upgrade-'));
  try {
    // 1. Read-only CLI version, check-git, bridge-status, status must NOT create .codesys-anywhere or .git
    const verOut: string[] = [];
    expect(await runCli(['version', '--json'], { stdout: (s) => verOut.push(s), stderr: () => {} })).toBe(0);
    expect(JSON.parse(verOut.join('\n')).data.supportedProtocolRange).toEqual([1, 1]);

    const statusOut: string[] = [];
    expect(
      await runCli(['bridge-status', '--workspace', ws, '--json'], {
        stdout: (s) => statusOut.push(s),
        stderr: () => {},
      })
    ).toBe(0);
    const bridgeStatus = JSON.parse(statusOut.join('\n'));
    expect(bridgeStatus.ok).toBe(true);
    expect(bridgeStatus.data.readOnly).toBe(true);
    expect(bridgeStatus.data.bridge.state).toBe('not_deployed');
    expect(fs.existsSync(path.join(ws, '.codesys-anywhere'))).toBe(false);
    expect(fs.existsSync(path.join(ws, '.git'))).toBe(false);

    const gitOut: string[] = [];
    expect(
      await runCli(['check-git', '--workspace', ws, '--json'], {
        stdout: (s) => gitOut.push(s),
        stderr: () => {},
      })
    ).toBe(0);
    expect(JSON.parse(gitOut.join('\n')).data.git.available).toBe(true);

    // 2. MCP tools/list preserves all existing core/analysis tool names and exposes read-only + explicit upgrade tools
    const server = new CodesysMcpServer(ws);
    const list = await server.handleJsonRpcMessage({ jsonrpc: '2.0', id: 10, method: 'tools/list' });
    const names = new Set((list?.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name));
    for (const legacy of [
      'codesys_status',
      'codesys_init_workspace',
      'codesys_open_project',
      'codesys_sync',
      'codesys_build',
      'codesys_save_project',
      'codesys_get_capabilities',
      'codesys_inspect_project',
      'codesys_diagnose_project',
      'codesys_trace_signal',
      'codesys_get_library_parameters',
      'codesys_bridge_status',
      'codesys_upgrade_bridge',
    ]) {
      expect(names.has(legacy)).toBe(true);
    }

    // Read-only MCP bridge_status must not modify workspace
    const mcpStatus = await server.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'codesys_bridge_status', arguments: {} },
    });
    expect((mcpStatus?.result as { isError?: boolean }).isError).toBe(false);
    expect(fs.existsSync(path.join(ws, '.codesys-anywhere'))).toBe(false);

    // 3. Explicit MCP upgrade deploys Bridge safely and confirms disk vs offline state
    const mcpUpgrade = await server.handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'codesys_upgrade_bridge', arguments: {} },
    });
    expect((mcpUpgrade?.result as { isError?: boolean }).isError).toBe(false);
    const upData = JSON.parse((mcpUpgrade?.result as { content: Array<{ text: string }> }).content[0].text);
    expect(upData.diskDeployed).toBe(true);
    expect(upData.launchRequired).toBe(true);
    expect(upData.runningUpdated).toBe(false);
    expect(fs.existsSync(path.join(ws, '.codesys-anywhere', 'bridge', 'codesys_anywhere_daemon.py'))).toBe(true);

    // 4. Simulate a newer Bridge on disk (9.9.0) -> CLI upgrade-bridge refuses auto-downgrade cleanly
    fs.writeFileSync(
      path.join(ws, '.codesys-anywhere', 'bridge', 'codesys_anywhere_bridge', '__init__.py'),
      '__version__ = "9.9.0"\n__protocol_version__ = 1\n',
      'utf8'
    );
    const downgradeOut: string[] = [];
    const downgradeCode = await runCli(['upgrade-bridge', '--workspace', ws, '--json'], {
      stdout: (s) => downgradeOut.push(s),
      stderr: () => {},
    });
    expect(downgradeCode).toBe(1);
    expect(JSON.parse(downgradeOut.join('\n')).code).toBe('BRIDGE_NEWER_THAN_BUNDLED');

    // 5. P1-4: Existing workspace config must remain UNCHANGED when CLI/MCP init fails or refuses downgrade
    const configPath = path.join(ws, '.codesys-anywhere', 'config.json');
    const originalConfig = JSON.stringify(
      {
        version: 1,
        sourceDir: 'src',
        projectFile: 'project/Original.project',
        macWorkspacePath: ws,
        windowsWorkspacePath: 'Z:\\Original',
        autoSyncOnSave: true,
        debounceMs: 777,
        autoSaveProject: true,
        autoBuildOnSync: false,
        xmlFormatPreference: 'sp15_lines',
      },
      null,
      2
    ) + '\n';
    fs.writeFileSync(configPath, originalConfig, 'utf8');
    const failedInitOut: string[] = [];
    const failedInitCode = await runCli(
      ['init', '--workspace', ws, '--project', 'project/Changed.project', '--win-path', 'Z:\\Changed', '--json'],
      { stdout: (s) => failedInitOut.push(s), stderr: () => {} }
    );
    expect(failedInitCode).toBe(1);
    expect(JSON.parse(failedInitOut.join('\n')).code).toBe('BRIDGE_NEWER_THAN_BUNDLED');
    expect(fs.readFileSync(configPath, 'utf8')).toBe(originalConfig);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
