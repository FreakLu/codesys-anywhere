import { analyze, analysisTools } from './analysis';
import { BridgeUpgradeError, GitPaused, StObjectKind } from '@codesys-anywhere/core';
import { CodesysAgentToolService, operationFailed } from './toolService';
import { CodesysMcpServer } from './mcpServer';

interface ParsedCliArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgv(argv: string[]): ParsedCliArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  let i = 0;
  while (i < argv.length) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
        i += 1;
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 2;
        } else {
          flags[key] = true;
          i += 1;
        }
      }
    } else {
      positionals.push(token);
      i += 1;
    }
  }

  const command = positionals.shift() || 'help';
  return { command, positionals, flags };
}

function flagString(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === 'string' ? val : undefined;
}

export async function runCli(
  argv: string[],
  io: { stdout: (line: string) => void; stderr: (line: string) => void } = {
    stdout: (s) => process.stdout.write(`${s}\n`),
    stderr: (s) => process.stderr.write(`${s}\n`),
  }
): Promise<number> {
  const { command, positionals, flags } = parseArgv(argv);
  const asJson = Boolean(flags.json);
  const workspaceArg = flagString(flags, 'workspace');
  // An empty shell variable must not turn an explicit target into the current directory.
  if (flags.workspace !== undefined && !workspaceArg?.trim()) {
    const error = 'Expected a non-empty directory after --workspace.';
    if (asJson && command !== 'mcp') io.stdout(JSON.stringify({ok:false,error}));
    else io.stderr(error);
    return 1;
  }
  const workspace = workspaceArg ?? process.cwd();

  if (command === 'mcp') {
    const server = new CodesysMcpServer(workspace);
    server.attachStreams(process.stdin, process.stdout);
    return 0;
  }

  if (command === 'version' || flags.version || argv.includes('-v')) {
    const service = new CodesysAgentToolService(workspace);
    const info = service.getVersionInfo(workspace);
    if (asJson) {
      io.stdout(JSON.stringify({ ok: true, data: info }, null, 2));
    } else {
      io.stdout(`codesys-anywhere ${info.clientVersion} (bundled Bridge ${info.bundledBridgeVersion || 'unknown'}, protocol v${info.supportedProtocolRange[0]}..${info.supportedProtocolRange[1]})`);
    }
    return 0;
  }

  if (command === 'help' || flags.help) {
    io.stdout(
      [
        'codesys-anywhere — Cross-platform CODESYS V3.5 CLI & AI Agent MCP Server',
        '',
        'Usage:',
        ...analysisTools.map(t=>'  codesys-anywhere '+t.command+' '+Object.keys(t.inputSchema.properties)
          .map(k=>t.inputSchema.required.includes(k)?'--'+k+' <value>':'[--'+k+' <value>]').join(' ')+' [--json]'),
        '  codesys-anywhere version [--json]',
        '  codesys-anywhere mcp [--workspace <dir>]',
        '  codesys-anywhere init [--workspace <dir>] [--mac-path <p>] [--win-path <p>] [--source-dir <d>] [--project <f>] [--json]',
        '  codesys-anywhere bridge-status [--workspace <dir>] [--json]',
        '  codesys-anywhere upgrade-bridge [--workspace <dir>] [--json]',
        '  codesys-anywhere check-git [--workspace <dir>] [--json]',
        '  codesys-anywhere messages [--code C0046] [--offset 0] [--workspace <dir>] [--json]',
        '  codesys-anywhere diagnose | inspect [section] | capabilities | integrity [--workspace <dir>] [--json]',
        '  codesys-anywhere status [--workspace <dir>] [--json]',
        '  codesys-anywhere open <projectPath> [--workspace <dir>] [--json]',
        '  codesys-anywhere list [--kind <KIND>] [--query <q>] [--workspace <dir>] [--json]',
        '  codesys-anywhere read <relPath|name|guid> [--workspace <dir>] [--json]',
        '  codesys-anywhere sync [--save] [--build] [--review-token <approved-token>] [--workspace <dir>] [--json]',
        '  codesys-anywhere create --name <Name> --kind <KIND> [--container <dir>] [--parent <POU>] [--return-type <T>] [--json]',
        '  codesys-anywhere delete <relPath|guid> [--workspace <dir>] [--json]',
        '  codesys-anywhere build [--workspace <dir>] [--json]',
        '  codesys-anywhere resolve <relPath|guid> --strategy <accept-local|accept-remote> [--json]',
        '  codesys-anywhere save [--workspace <dir>] [--json]',
        '  codesys-anywhere launch-daemon [--headless] [--wait-ms <ms>] [--workspace <dir>] [--json]',
      ].join('\n')
    );
    return 0;
  }

  const service = new CodesysAgentToolService(workspace);

  try {
    let payload: unknown;

    switch (command) {
      case 'init':
        payload = await service.initWorkspace({
          workspace,
          sourceDir: flagString(flags, 'source-dir'),
          projectFile: flagString(flags, 'project'),
          macWorkspacePath: flagString(flags, 'mac-path'),
          windowsWorkspacePath: flagString(flags, 'win-path'),
        });
        break;
      case 'bridge-status':
        payload = service.getBridgeStatus({ workspace });
        break;
      case 'upgrade-bridge':
        payload = service.upgradeBridge({ workspace });
        break;
      case 'check-git':
        payload = service.checkGit({ workspace });
        break;
      case 'messages': payload = await service.messages(workspace,flagString(flags,'code'),Number(flagString(flags,'offset') || 0)); break;
      case 'diagnose': payload = await service.diagnose(workspace); break;
      case 'inspect': payload = await service.inspect(workspace, positionals[0],{
        query:flagString(flags,'query'),related:flags.related===true,
        offset:flags.offset===undefined?undefined:Number(flagString(flags,'offset')),
        limit:flags.limit===undefined?undefined:Number(flagString(flags,'limit'))
      }); break;
      case 'capabilities': payload = service.capabilities(workspace); break;
      case 'integrity': payload = await service.integrity(workspace); break;
      case 'status':
        payload = await service.getStatus({ workspace });
        break;
      case 'open': {
        const projectPath = positionals[0] || flagString(flags, 'project');
        if (!projectPath) {
          throw new Error('Missing <projectPath>. Usage: codesys-anywhere open <path/to/file.project>');
        }
        payload = await service.openProject({ workspace, projectPath });
        break;
      }
      case 'list':
        payload = await service.listObjects({
          workspace,
          kind: flagString(flags, 'kind') as StObjectKind | undefined,
          query: flagString(flags, 'query'),
        });
        break;
      case 'read': {
        const target = positionals[0] || flagString(flags, 'target');
        if (!target) {
          throw new Error('Missing <target>. Usage: codesys-anywhere read <relPath|name|guid>');
        }
        payload = await service.readObject({ workspace, target });
        break;
      }
      case 'sync':
        if (flags['review-token']!==undefined && !/^[a-f0-9]{64}$/.test(flagString(flags,'review-token')||''))
          throw Error('Expected the approved token from gitPause.review.token.');
        payload = await service.sync({
          reviewToken:flagString(flags,'review-token'),
          workspace,
          saveProject: flags.save === true ? true : undefined,
          buildAfterSync: flags.build === true ? true : undefined,
        });
        break;
      case 'create': {
        const name = flagString(flags, 'name') || positionals[0];
        const kind = (flagString(flags, 'kind') || 'PROGRAM').toUpperCase() as StObjectKind;
        if (!name) {
          throw new Error('Missing --name <Name> for create command');
        }
        payload = await service.createObject({
          workspace,
          name,
          kind,
          containerPath: flagString(flags, 'container'),
          parentName: flagString(flags, 'parent'),
          returnType: flagString(flags, 'return-type'),
        });
        break;
      }
      case 'delete': {
        const target = positionals[0] || flagString(flags, 'target');
        if (!target) {
          throw new Error('Missing <target> for delete command');
        }
        payload = await service.deleteObject({ workspace, target });
        break;
      }
      case 'build':
        payload = await service.build({ workspace });
        break;
      case 'resolve': {
        const target = positionals[0] || flagString(flags, 'target');
        const strategy = flagString(flags, 'strategy');
        if (strategy !== 'accept-local' && strategy !== 'accept-remote') {
          throw new Error('Choose --strategy accept-local or --strategy accept-remote explicitly.');
        }
        if (!target) {
          throw new Error('Missing <target> for resolve command');
        }
        payload = await service.resolveConflict({ workspace, target, strategy });
        break;
      }
      case 'save':
        payload = await service.saveProject({ workspace });
        break;
      case 'launch-daemon': {
        const waitStr = flagString(flags, 'wait-ms');
        payload = await service.launchDaemon({
          workspace,
          headless: Boolean(flags.headless),
          waitOnlineMs: waitStr ? Number(waitStr) : 45000,
        });
        break;
      }
      default:
        if(analysisTools.some(t=>t.command===command)){
          if(positionals.length) throw Error('Use named flags for analysis commands.');
          const args=Object.fromEntries(Object.entries(flags).filter(([k])=>k!=='json').map(([k,v])=>
            [k,['depth','offset','limit','start','gap-ms','wait-ms','seconds','from-ms','to-ms'].includes(k)&&typeof v==='string'?Number(v):v]));
          payload=await analyze(command,workspace,args);
          break;
        }
        throw new Error(`Unknown command "${command}". Run "codesys-anywhere help" for usage.`);
    }

    const ok = !operationFailed(payload);
    if (asJson) {
      io.stdout(JSON.stringify({ ok, data: payload }, null, 2));
    } else {
      io.stdout(JSON.stringify(payload, null, 2));
    }
    return ok ? 0 : 2;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof GitPaused) {
      const gitPause={reason:err.reason,review:err.review};
      if (asJson) io.stdout(JSON.stringify({ok:false,error:message,gitPause}));
      else io.stderr(message+(err.review?'\n'+JSON.stringify(err.review,null,2):''));
      return 2;
    }
    if (err instanceof BridgeUpgradeError) {
      if (asJson) {
        io.stdout(JSON.stringify({
          ok: false,
          code: err.code,
          restored: err.restored,
          backupPath: err.backupPath,
          error: message,
        }, null, 2));
      } else {
        io.stderr(`ERROR [${err.code}]: ${message}`);
      }
      return 1;
    }
    if (asJson) {
      io.stdout(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      io.stderr(`ERROR: ${message}`);
    }
    return 1;
  }
}
