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

// 4. Mirror LICENSE, THIRD_PARTY_NOTICES.md, and README.md for VSIX compliance
for (const fileName of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', 'README.zh-CN.md']) {
  const dest = path.join(__dirname, fileName);
  if (fileName.startsWith('README')) {
    const markdown = fs.readFileSync(path.join(repoRoot, fileName), 'utf8');
    fs.writeFileSync(dest, markdown.replaceAll('assets/brand/app-icon-256.png', 'resources/icons/extension-icon.png'));
  } else {
    fs.copyFileSync(path.join(repoRoot, fileName), dest);
  }
}
fs.cpSync(path.join(repoRoot, 'docs/media'), path.join(__dirname, 'docs/media'), {recursive:true});
