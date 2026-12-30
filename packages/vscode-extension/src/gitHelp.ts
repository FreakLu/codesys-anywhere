import {
  classifyGitError,
  extractSafeDirectoryCommand,
  GitEnvironmentReport,
  GitEnvironmentStatus,
} from '@codesys-anywhere/core';

export interface GitHelpResult {
  status: GitEnvironmentStatus;
  message: string;
  download?: boolean;
  command?: string;
  detectedPath?: string;
  recheck: boolean;
  report?: GitEnvironmentReport;
}

// Only offer a command for a single concrete path. Never run it or trust an entire share.
export function gitHelp(error: unknown, windows: boolean): GitHelpResult | undefined {
  const message = String(error);
  const platform: NodeJS.Platform = windows ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';

  if (/detected dubious ownership/i.test(message)) {
    const extracted = extractSafeDirectoryCommand(message, windows);
    return {
      status: 'dubious_ownership',
      message: 'Git blocked this folder. Run git status and verify ownership before trusting this repository.',
      command: extracted.command,
      recheck: true,
    };
  }

  const classified = classifyGitError(error, { platform });
  if (!classified) {
    return undefined;
  }

  if (classified.status === 'not_installed') {
    return {
      status: 'not_installed',
      message: 'Git was not found. Install Git and restart VS Code.',
      download: true,
      recheck: true,
      report: classified,
    };
  }

  if (classified.status === 'path_not_refreshed') {
    return {
      status: 'path_not_refreshed',
      message: classified.message,
      detectedPath: classified.detectedUnrefreshedPath,
      recheck: true,
      report: classified,
    };
  }

  if (classified.status === 'permission_error') {
    return {
      status: 'permission_error',
      message: classified.message,
      recheck: true,
      report: classified,
    };
  }

  return undefined;
}
