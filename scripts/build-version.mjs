import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
const versionOf = dir => JSON.parse(fs.readFileSync(path.join(root,dir,'package.json'),'utf8')).version;
export const base = versionOf('packages/vscode-extension');
export const build = process.env.CA_PACKAGE_BUILD || base;
if (![versionOf('.'), versionOf('packages/agent-tools'), versionOf('packages/core')].every(v=>v===base) ||
    (build !== base && (!build.startsWith(base+'-') || !/^\d+\.\d+\.\d+-(dev|rc)\.[1-9]\d*$/.test(build)))) {
  throw new Error('Check package versions and CA_PACKAGE_BUILD before bundling.');
}

export const define = { __CA_PACKAGE_BUILD__:JSON.stringify(build) };

// Stamp the copied Python package only. The source tree and npm dependency
// versions stay unchanged across successive internal builds.
export function stampBridge(dest) {
  const init = path.join(dest,'codesys_anywhere_bridge','__init__.py');
  const source = fs.readFileSync(init,'utf8');
  if (!source.includes('__version__ = "'+base+'"') || !source.includes('__build__ = None'))
    throw new Error('Bridge and package versions disagree.');
  fs.writeFileSync(init,source.replace('__build__ = None','__build__ = "'+build+'"'));
}
