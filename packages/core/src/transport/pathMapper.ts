import path from 'node:path';

export class PathMapper {
  private readonly macRootNorm: string;
  private readonly winRootNorm: string;
  private readonly winSeparator: '\\' | '/';

  constructor(macWorkspacePath: string, windowsWorkspacePath: string) {
    this.macRootNorm = macWorkspacePath.replace(/\\/g, '/').replace(/\/+$/, '');
    const looksLikeWindows =
      /^[A-Za-z]:/.test(windowsWorkspacePath) || windowsWorkspacePath.startsWith('\\\\');
    this.winSeparator = looksLikeWindows ? '\\' : '/';
    if (looksLikeWindows) {
      this.winRootNorm = windowsWorkspacePath.replace(/\//g, '\\').replace(/\\+$/, '');
    } else {
      this.winRootNorm = windowsWorkspacePath.replace(/\\/g, '/').replace(/\/+$/, '');
    }
  }

  public toWindowsPath(hostOrRelativePath: string): string {
    const posixInput = hostOrRelativePath.replace(/\\/g, '/');

    // Already a Windows drive or UNC path?
    if (/^[A-Za-z]:[\\/]/.test(hostOrRelativePath) || hostOrRelativePath.startsWith('\\\\')) {
      return this.winSeparator === '\\'
        ? hostOrRelativePath.replace(/\//g, '\\')
        : posixInput;
    }

    let relPosix: string;
    if (posixInput === this.macRootNorm) {
      relPosix = '';
    } else if (posixInput.startsWith(`${this.macRootNorm}/`)) {
      relPosix = posixInput.slice(this.macRootNorm.length + 1);
    } else if (!path.posix.isAbsolute(posixInput)) {
      relPosix = posixInput.replace(/^\.\//, '');
    } else {
      // Absolute host path outside macWorkspacePath; preserve as-is if mock/POSIX, otherwise error
      if (this.winSeparator === '/') {
        return posixInput;
      }
      throw new Error(
        `Host path "${hostOrRelativePath}" is outside configured macWorkspacePath "${this.macRootNorm}"`
      );
    }

    if (!relPosix) {
      return this.winRootNorm;
    }

    const joined =
      this.winSeparator === '\\'
        ? `${this.winRootNorm}\\${relPosix.split('/').join('\\')}`
        : `${this.winRootNorm}/${relPosix}`;
    return joined;
  }

  public toHostPath(windowsOrRelativePath: string): string {
    if (!windowsOrRelativePath) {
      return this.macRootNorm;
    }

    const winNormCandidate =
      this.winSeparator === '\\'
        ? windowsOrRelativePath.replace(/\//g, '\\')
        : windowsOrRelativePath.replace(/\\/g, '/');

    const lowerCandidate = winNormCandidate.toLowerCase();
    const lowerWinRoot = this.winRootNorm.toLowerCase();

    if (lowerCandidate === lowerWinRoot) {
      return this.macRootNorm;
    }

    const prefix = `${lowerWinRoot}${this.winSeparator}`;
    if (lowerCandidate.startsWith(prefix)) {
      const tail = winNormCandidate
        .slice(this.winRootNorm.length + 1)
        .replace(/\\/g, '/');
      return `${this.macRootNorm}/${tail}`;
    }

    const posixCandidate = windowsOrRelativePath.replace(/\\/g, '/');
    if (
      posixCandidate === this.macRootNorm ||
      posixCandidate.startsWith(`${this.macRootNorm}/`)
    ) {
      return posixCandidate;
    }

    // Handle Parallels Desktop / VMware shared-home aliases (\\Mac\Home\..., C:\Mac\Home\..., Z:\..., Y:\...)
    const macUsersMatch = this.macRootNorm.match(/^(\/Users\/[^/]+)(\/.*)?$/);
    if (macUsersMatch) {
      const macHome = macUsersMatch[1];
      const normSlash = posixCandidate.replace(/^\/\/+/i, '//');
      const sharePrefixes = ['//mac/home/', 'c:/mac/home/', 'z:/', 'y:/'];
      const lowerSlash = normSlash.toLowerCase();
      for (const sp of sharePrefixes) {
        if (lowerSlash === sp.slice(0, -1)) {
          return macHome;
        }
        if (lowerSlash.startsWith(sp)) {
          return `${macHome}/${normSlash.slice(sp.length)}`;
        }
      }
    }

    if (
      !/^[A-Za-z]:/.test(windowsOrRelativePath) &&
      !windowsOrRelativePath.startsWith('\\\\') &&
      !path.posix.isAbsolute(posixCandidate)
    ) {
      return `${this.macRootNorm}/${posixCandidate.replace(/^\.\//, '')}`;
    }

    return posixCandidate;
  }
}
