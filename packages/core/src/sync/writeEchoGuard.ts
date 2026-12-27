import crypto from 'node:crypto';

interface SuppressedEntry {
  sha256: string;
  expiresAt: number;
}

export class WriteEchoGuard {
  private readonly suppressed = new Map<string, SuppressedEntry>();

  constructor(private readonly defaultTtlMs = 3000) {}

  public static sha256(content: string): string {
    return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
  }

  public recordDiskWrite(relPath: string, content: string, ttlMs?: number): void {
    const key = relPath.replace(/\\/g, '/');
    this.suppressed.set(key, {
      sha256: WriteEchoGuard.sha256(content),
      expiresAt: Date.now() + (ttlMs ?? this.defaultTtlMs),
    });
  }

  public shouldIgnoreDiskEvent(relPath: string, currentContent?: string): boolean {
    const key = relPath.replace(/\\/g, '/');
    const entry = this.suppressed.get(key);
    if (!entry) {
      return false;
    }
    if (Date.now() > entry.expiresAt) {
      this.suppressed.delete(key);
      return false;
    }
    if (currentContent === undefined) {
      return true;
    }
    const matches = WriteEchoGuard.sha256(currentContent) === entry.sha256;
    if (matches) {
      return true;
    }
    // User already made a brand-new edit on top of our write! Do NOT suppress!
    this.suppressed.delete(key);
    return false;
  }

  public clear(): void {
    this.suppressed.clear();
  }
}
