import {define,stampBridge} from '../../scripts/build-version.mjs';
import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const distDir = path.join(__dirname, 'dist');

fs.mkdirSync(distDir, { recursive: true });

// 1. Bundle VS Code extension host entry
await esbuild.build({
  define,
  entryPoints: [path.join(__dirname, 'src', 'extension.ts')],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  external: ['vscode'],
  outfile: path.join(distDir, 'extension.js'),
  sourcemap: true,
});

// 2. Bundle self-contained AI Agent MCP Server + CLI right inside the extension's dist/
const cliOut = path.join(distDir, 'codesys-anywhere.cjs');
await esbuild.build({
  define,
  absWorkingDir: path.resolve(__dirname, '../agent-tools'),
  entryPoints: [path.resolve(__dirname, '../agent-tools/src/bin.ts')],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: cliOut,
  sourcemap: false,
});
fs.chmodSync(cliOut, 0o755);

// 3. Copy Python codesys-bridge bundle into dist/bridge-bundle/
const bridgeSrc = path.resolve(__dirname, '../codesys-bridge');
const bridgeDst = path.join(distDir, 'bridge-bundle');

function copyRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (
      entry.name === '__pycache__' ||
      entry.name.endsWith('.pyc') ||
      entry.name === 'tests' ||
      entry.name === 'package.json'
    ) {
      continue;
    }
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyRecursive(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

copyRecursive(bridgeSrc, bridgeDst);
stampBridge(bridgeDst);

// 4. Mirror LICENSE, THIRD_PARTY_NOTICES.md, and README.md for VSIX compliance
for (const fileName of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', 'README.zh-CN.md']) {
  const source = path.join(repoRoot,fileName);
  const target = path.join(__dirname,fileName);
  if (fileName === 'README.zh-CN.md') {
    // vsce only rewrites the primary README and renames the packaged license.
    const text = fs.readFileSync(source,'utf8')
      .replaceAll('](LICENSE)', '](LICENSE.txt)')
      .replaceAll('](README.md)', '](readme.md)');
    fs.writeFileSync(target,text);
  } else fs.copyFileSync(source,target);
}
// Keep repository-relative paths intact so vsce resolves the same artwork on GitHub.
// Bundle only approved public assets, never an entire local media directory.
for (const asset of ['skills/codesys-anywhere/SKILL.md','assets/brand/app-icon-256.png','docs/media/sync-and-review.gif',
  'docs/media/sync-workbench.png','docs/media/dual-rail-history.png','docs/media/project-checks.png','docs/media/variable-trace.png','docs/media/library-parameters.png']) {
  const dest = path.join(__dirname,asset);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.copyFileSync(path.join(repoRoot,asset),dest);
}
