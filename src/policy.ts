import { isSessionKind } from "@/session";

const DEFAULT_MAX_DISABLED_SESSIONS = 1024;

export interface CapturePolicyOptions {
  maxDisabledSessions?: number;
}

export interface CapturePolicy {
  canCapture: (sessionID: string, kind: string) => boolean;
  canSend: (sessionID: string) => boolean;
  markIngestFailed: (sessionID: string) => boolean;
  markDecodeFailed: (sessionID: string) => boolean;
}

export const CapturePolicy = {
  create(options?: CapturePolicyOptions): CapturePolicy {
    return new DefaultCapturePolicy(options);
  },
};

class DefaultCapturePolicy implements CapturePolicy {
  private readonly disabledSessions = new Set<string>();
  private readonly maxDisabledSessions: number;

  constructor(options?: CapturePolicyOptions) {
    this.maxDisabledSessions = options?.maxDisabledSessions ?? DEFAULT_MAX_DISABLED_SESSIONS;
  }

  canCapture(sessionID: string, kind: string): boolean {
    if (!isSessionKind(kind)) {
      return false;
    }
    return !this.disabledSessions.has(sessionID);
  }

  canSend(sessionID: string): boolean {
    return !this.disabledSessions.has(sessionID);
  }

  markIngestFailed(sessionID: string): boolean {
    return this.disable(sessionID);
  }

  markDecodeFailed(sessionID: string): boolean {
    return this.disable(sessionID);
  }

  private disable(sessionID: string): boolean {
    if (this.disabledSessions.has(sessionID)) {
      return false;
    }
    this.evictOldestWhileFull();
    this.disabledSessions.add(sessionID);
    return true;
  }

  private evictOldestWhileFull(): void {
    while (this.disabledSessions.size >= this.maxDisabledSessions) {
      const oldestSessionID = this.disabledSessions.values().next();
      if (oldestSessionID.done) {
        return;
      }
      this.disabledSessions.delete(oldestSessionID.value);
    }
  }
}
