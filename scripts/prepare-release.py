"""Package and smoke-test a freshly built VSIX and standalone tools. No publishing."""
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED
import hashlib
import json
import re
import shutil
import subprocess

root = Path(__file__).resolve().parents[1]
version = json.loads((root / 'package.json').read_text())['version']
out = root / 'dist' / 'release'
out.mkdir(parents=True, exist_ok=True)
vsix = root / ('codesys-anywhere-' + version + '.vsix')
cli = 'codesys-anywhere.cjs'
tools = out / ('codesys-anywhere-tools-' + version + '.zip')


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def check_private_paths(archive):
    for name in archive.namelist():
        path = '/' + name.replace('\\', '/').lower()
        check(not any(part in path for part in ('/docs/internal/', '/.git/', '/.codesys-anywhere/'))
              and not path.endswith(('/agents.md', '.capture.json')), 'private files in package: ' + name)


def smoke(folder):
    ws = folder / 'Test workspace'
    args = ['node', str(folder / cli)]
    target = ['--workspace', str(ws)]
    for command in ('init', 'mcp'):
        missing = subprocess.run(args + [command, '--workspace', '--json'], cwd=folder,
            input=b'', capture_output=True, timeout=10)
        check(missing.returncode == 1 and b'--workspace' in missing.stdout + missing.stderr, command)
        if command == 'mcp':
            check(not missing.stdout, 'MCP must reserve stdout for protocol messages')
    check(not (folder / '.git').exists() and not (folder / '.codesys-anywhere').exists(), 'unexpected initialization')
    check(b'Usage:' in subprocess.check_output(args + ['help'], cwd=folder, timeout=10), 'CLI help')
    ver = json.loads(subprocess.check_output(args + ['version', '--json'], cwd=folder, timeout=10))
    check(ver['ok'] and ver['data']['clientVersion'] == version and ver['data']['bundledBridgeVersion'] == version, 'CLI version')
    pre_bridge = json.loads(subprocess.check_output(args + ['bridge-status', '--json'] + target, cwd=folder, timeout=10))
    check(pre_bridge['ok'] and pre_bridge['data']['bridge']['state'] == 'not_deployed', 'pre-init bridge-status')
    check(not (ws / '.codesys-anywhere').exists() and not (ws / '.git').exists(), 'bridge-status must be read-only')
    result = subprocess.check_output(args + ['init', '--win-path', 'Z:/Test workspace',
        '--project', 'project/Example.project', '--json'] + target, cwd=folder, timeout=30)
    check(json.loads(result)['ok'], 'init failed')
    for name in ('start_codesys_daemon.bat', 'codesys_anywhere_daemon.py', 'codesys_anywhere_bridge/bridge_core.py'):
        check((ws / '.codesys-anywhere/bridge' / name).is_file(), name)
    post_bridge = json.loads(subprocess.check_output(args + ['bridge-status', '--json'] + target, cwd=folder, timeout=10))
    check(post_bridge['ok'] and post_bridge['data']['bridge']['state'] == 'deployed_offline', 'post-init bridge-status')
    check(post_bridge['data']['bridge']['deployedVersion'] == version, 'deployed Bridge version')
    status = subprocess.check_output(args + ['status', '--json'] + target, cwd=folder, timeout=15)
    check(json.loads(status)['data']['bridgeOnline'] is False, 'unexpected live Bridge')
    source = ws / 'src'
    source.mkdir(exist_ok=True)
    (source / 'Sample.st').write_text('PROGRAM Sample\nVAR\nFlag, InputBit: BOOL;\nEND_VAR\nFlag:=InputBit;', encoding='utf8')
    changes = subprocess.check_output(['git', 'status', '--porcelain', '-uall'], cwd=ws, timeout=10)
    check(b'.codesys-anywhere/' not in changes and b'Sample.st' in changes, 'Git runtime exclusion')
    trace = subprocess.check_output(args + ['trace','--variable','Flag','--json'] + target, cwd=folder, timeout=10)
    check(json.loads(trace)['data']['items'][0]['inputs']==['InputBit'], 'offline CLI trace')
    requests = [('initialize', {'protocolVersion':'2024-11-05','capabilities':{},
        'clientInfo':{'name':'release-check','version':'1'}}), ('notifications/initialized', {}),
        ('tools/list', {}), ('tools/call', {'name':'codesys_status', 'arguments':{}})]
    requests.append(('tools/call', {'name':'codesys_trace_signal', 'arguments':{'variable':'Flag'}}))
    stream = ''.join(json.dumps(dict(jsonrpc='2.0',method=m,params=p,
        **({} if m.startswith('notifications/') else {'id':i})))+'\n' for i,(m,p) in enumerate(requests))
    response = subprocess.check_output(args + ['mcp'] + target, input=stream.encode(), cwd=folder, timeout=20)
    replies = {r['id']:r['result'] for r in map(json.loads,response.splitlines())}
    check(replies[0]['serverInfo']['version'] == version, 'MCP version')
    names = {tool['name'] for tool in replies[2]['tools']}
    check({'codesys_status','codesys_inspect_project','codesys_bridge_status','codesys_upgrade_bridge'} <= names, 'MCP discovery')
    required = {'codesys_online_' + op for op in ('status', 'request', 'login', 'logout', 'revoke')}
    required.add('codesys_communication_info')
    required.update('codesys_watch_' + op for op in
                    ('signals', 'snapshot', 'sample', 'progress', 'result', 'cancel', 'history', 'diagnose'))
    check(required <= names, 'missing online tools: ' + str(sorted(required - names)))
    check(json.loads(replies[3]['content'][0]['text'])['bridgeOnline'] is False, 'MCP status')
    check({'codesys_get_library_parameters','codesys_trace_signal','codesys_get_parameter_declarations'} <= names, 'analysis discovery')
    check(json.loads(replies[4]['content'][0]['text'])['items'][0]['inputs']==['InputBit'], 'offline MCP trace')
    print('Offline CLI, Bridge deployment and MCP passed:', len(names), 'tools')


with TemporaryDirectory() as tmp:
    work = Path(tmp)
    with ZipFile(vsix) as archive, ZipFile(work / tools.name, 'w', ZIP_DEFLATED) as package:
        check(json.loads(archive.read('extension/package.json'))['version']==version, 'version mismatch')
        check(archive.testzip() is None, 'VSIX integrity')
        check_private_paths(archive)
        for guide in ('extension/readme.md','extension/README.zh-CN.md'):
            links = re.findall(r'\]\(([^)]+)\)',archive.read(guide).decode('utf-8'))
            for link in links:
                if not link.startswith(('https://','#')):
                    check('extension/' + link.split('#')[0] in archive.namelist(), 'Missing VSIX link: '+link)
        home_user = Path.home().name
        allowed_sample_users = {'you', 'dev', 'user', 'example', 'runner', 'placeholder', 'username'}
        user_path_re = re.compile(r'(?:/Users/|C:\\{1,2}Users\\{1,2})([A-Za-z0-9._-]+)')
        for name in archive.namelist():
            check(not name.lower().endswith(('.project','.library','.pyc','.map','.env','.log','.pem','.key','.sqlite')),name)
            check('/users/' not in name.lower(), 'private path in archive: ' + name)
            if name.endswith(('.js', '.cjs', '.py', '.json', '.bat')):
                body = archive.read(name).decode('utf-8', errors='ignore')
                if home_user and home_user.lower() not in allowed_sample_users:
                    check(f'/Users/{home_user}' not in body and f'C:\\Users\\{home_user}' not in body, 'personal path leak in ' + name)
                for match in user_path_re.finditer(body):
                    check(match.group(1).lower() in allowed_sample_users, f'personal path leak ({match.group(0)}) in {name}')
            if name.startswith('extension/dist/bridge-bundle/') or name=='extension/dist/'+cli:
                rel = name[len('extension/dist/'):]
                check(archive.read(name)==(root/'packages/agent-tools/dist'/rel).read_bytes(), rel)
                package.writestr(rel,archive.read(name))
        for rel in ['README.md','README.zh-CN.md','LICENSE','THIRD_PARTY_NOTICES.md',
                    'assets/brand/app-icon-256.png','skills/codesys-anywhere/SKILL.md',
                    'docs/media/sync-workbench.png','docs/media/dual-rail-history.png','docs/media/project-checks.png','docs/media/variable-trace.png','docs/media/library-parameters.png','docs/media/sync-and-review.gif']:
            package.write(root/rel,rel)
    unpacked=work/'standalone'
    with ZipFile(work / tools.name) as package:
        check_private_paths(package)
        package.extractall(unpacked)
    smoke(unpacked)
    shutil.copyfile(work / tools.name, tools)
    shutil.copyfile(vsix, out / vsix.name)
for asset in (out / vsix.name,tools):
    digest=hashlib.sha256(asset.read_bytes()).hexdigest()
    (out / (asset.name+'.sha256')).write_text(digest+'  '+asset.name+'\n')
    print(digest,asset.name)
