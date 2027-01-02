import fs from 'node:fs';
import path from 'node:path';

export function resolveBundledBridgeSourceDir(explicitSourceDir?: string): string {
  const candidates = [
    explicitSourceDir,
    // Packaged inside VS Code extension dist/bridge-bundle or agent-tools dist/bridge-bundle
    path.resolve(__dirname, '../bridge-bundle'),
    path.resolve(__dirname, './bridge-bundle'),
    // Monorepo layout from packages/core/dist/config or packages/core/src/config
    path.resolve(__dirname, '../../../codesys-bridge'),
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    if (
      fs.existsSync(path.join(candidate, 'codesys_anywhere_bridge', 'bridge_core.py')) &&
      fs.existsSync(path.join(candidate, 'scripts', 'codesys_anywhere_daemon.py'))
    ) {
      return candidate;
    }
  }
  throw new Error(
    `Could not locate bundled codesys-bridge Python sources. Checked: ${candidates.join(', ')}`
  );
}
