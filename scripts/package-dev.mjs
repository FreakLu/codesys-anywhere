import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {root,base} from './build-version.mjs';

const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
const ledger = path.join(root,'docs/internal/BUILDS.md');
git('check-ignore','docs/internal/BUILDS.md');
fs.mkdirSync(path.dirname(ledger),{recursive:true});
const lock = ledger+'.lock';
const fd = fs.openSync(lock,'wx');
try {
  const history = fs.existsSync(ledger) ? fs.readFileSync(ledger,'utf8') : '';
  const rows = [...history.matchAll(/^## (\d+\.\d+\.\d+)-dev\.(\d+) ([0-9a-f]{40})$/gm)];
  const first = base==='0.9.0' ? 15 : 1;
  const next = Math.max(first,...rows.filter(m=>m[1]===base).map(m=>Number(m[2])+1));
  const build = base+'-dev.'+next;
  const commit = git('rev-parse','HEAD');
  const last = rows.at(-1)?.[3];
  const changes = git('log','--format=- %h %s',...(last ? [last+'..HEAD'] : ['-1']));
  const out = path.join(os.tmpdir(),'codesys-anywhere-'+build+'-'+commit.slice(0,7)+'.vsix');
  if (fs.existsSync(out)) throw new Error('Output already exists: '+out);
  const dirty = git('status','--short','--','packages','scripts','package.json');
  const env = {...process.env,CA_PACKAGE_BUILD:build};
  execFileSync(process.execPath,[process.env.npm_execpath,'run','build'],{cwd:root,stdio:'inherit',env});
  execFileSync(process.execPath,[path.join(root,'node_modules/@vscode/vsce/vsce'),'package',
    '--no-dependencies','--allow-missing-repository','-o',out],
    {cwd:path.join(root,'packages/vscode-extension'),stdio:'inherit',env});
  const sha = createHash('sha256').update(fs.readFileSync(out)).digest('hex');
  const record = ['## '+build+' '+commit,new Date().toISOString(),path.basename(out),
    'SHA-256 '+sha,changes || '- 与上次构建使用相同提交',dirty && '未提交改动\n'+dirty].filter(Boolean).join('\n');
  fs.appendFileSync(ledger,(history ? '\n' : '# 内部测试构建记录\n\n')+record+'\n',{mode:0o600});
  console.log(out,sha);
} finally {
  fs.closeSync(fd);
  fs.unlinkSync(lock);
}
