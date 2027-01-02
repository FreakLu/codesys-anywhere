import {define,stampBridge} from '../../scripts/build-version.mjs';
import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outFile = path.join(__dirname, 'dist', 'codesys-anywhere.cjs');

await esbuild.build({
  define,
  entryPoints: [path.join(__dirname, 'src', 'bin.ts')],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: outFile,
  sourcemap: false,
});

fs.chmodSync(outFile, 0o755);

// Bundle Python codesys-bridge scripts beside dist/codesys-anywhere.cjs so standalone CLI/MCP needs zero repo assumptions
const bridgeSrc = path.resolve(__dirname, '../codesys-bridge');
const bridgeDst = path.join(__dirname, 'dist', 'bridge-bundle');

function copyRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc') || entry.name === 'tests' || entry.name === 'package.json') {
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
