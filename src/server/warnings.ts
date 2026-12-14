import type { RpcDomain, RpcRegistration } from "@opencode/plugin/promise/rpc";

import type { BodySide } from "@/body-decoding";
import type { Logger } from "@/logger";
import { PrivacyMode } from "@/privacy";
import type { WarningPayload } from "@/rpc/contract";
import { ContextLensRpc } from "@/rpc/contract";

export interface ServerWarningReporter {
  invalidOptions: (option: string, expectation: string) => void;
  privacyFallback: () => void;
  loadTimeHealthFailure: (url: string, reason: string) => void;
  ingestFailure: (sessionID: string, url: string, reason: string) => void;
  decodeFailure: (sessionID: string, encoding: string, side: BodySide, host: string) => void;
  dispose: () => Promise<void> | void;
}

type WarningId = string;

const WarningId = (() => {
  let counter = 0;
  return {
    next(): WarningId {
      counter += 1;
      return `warning-${counter}`;
    },
  };
})();

const PRIVACY_FALLBACK_MESSAGE =
  'context-lens privacy "context-lens-redact" is not implemented; using "strip-auth".';

class DefaultServerWarningReporter implements ServerWarningReporter {
  private readonly registration: RpcRegistration<typeof ContextLensRpc>;
  private readonly log: Logger;
  private readonly startupWarnings: WarningPayload[];
  private readonly displayPrivacy: PrivacyMode;
  private readonly startupWarningLimit: number;

  constructor(
    registration: RpcRegistration<typeof ContextLensRpc>,
    log: Logger,
    startupWarnings: WarningPayload[],
    displayPrivacy: PrivacyMode = PrivacyMode.create("strip-auth"),
    startupWarningLimit = 100,
  ) {
    this.registration = registration;
    this.log = log;
    this.startupWarnings = startupWarnings;
    this.displayPrivacy = displayPrivacy;
    this.startupWarningLimit = startupWarningLimit;
  }

  invalidOptions(option: string, expectation: string): void {
    const payload: WarningPayload = {
      id: WarningId.next(),
      message: this.formatInvalidOptions(option, expectation),
      variant: "error",
    };
    this.retainStartupWarning(payload);
    this.deliverWarning(payload);
  }

  privacyFallback(): void {
    const payload: WarningPayload = {
      id: WarningId.next(),
      message: PRIVACY_FALLBACK_MESSAGE,
      variant: "warning",
    };
    this.retainStartupWarning(payload);
    this.deliverWarning(payload);
  }

  loadTimeHealthFailure(url: string, reason: string): void {
    const payload: WarningPayload = {
      id: WarningId.next(),
      message: this.formatLoadTimeHealthFailure(url, reason),
      variant: "error",
    };
    this.retainStartupWarning(payload);
    this.deliverWarning(payload);
  }

  ingestFailure(sessionID: string, url: string, reason: string): void {
    const payload: WarningPayload = {
      id: WarningId.next(),
      message: this.formatIngestFailure(sessionID, url, reason),
      variant: "error",
      sessionID,
    };
    this.deliverWarning(payload);
  }

  decodeFailure(sessionID: string, encoding: string, side: BodySide, host: string): void {
    const payload: WarningPayload = {
      id: WarningId.next(),
      message: this.formatDecodeFailure(sessionID, encoding, side, host),
      variant: "warning",
      sessionID,
    };
    this.deliverWarning(payload);
  }

  dispose(): Promise<void> {
    return this.registration.dispose();
  }

  private formatInvalidOptions(option: string, expectation: string): string {
    return `context-lens capture disabled: option "${option}" must be ${expectation}.`;
  }

  private formatLoadTimeHealthFailure(url: string, reason: string): string {
    const target = this.displayPrivacy.displayUrl(url);
    const detail = `health check at ${target} failed (${reason}).`;
    return `context-lens capture disabled until reload: ${detail}`;
  }

  private formatIngestFailure(sessionID: string, url: string, reason: string): string {
    const target = this.displayPrivacy.displayUrl(url);
    const detail = `ingest to ${target} failed (${reason}).`;
    return `context-lens capture disabled for session ${sessionID}: ${detail}`;
  }

  private formatDecodeFailure(sessionID: string, encoding: string, side: BodySide, host: string): string {
    const detail = `could not decode a ${encoding} ${side} body for ${host}.`;
    return `context-lens capture disabled for session ${sessionID}: ${detail}`;
  }

  private retainStartupWarning(payload: WarningPayload): void {
    this.startupWarnings.push(payload);
    if (this.startupWarnings.length > this.startupWarningLimit) {
      this.startupWarnings.shift();
    }
  }

  private deliverWarning(payload: WarningPayload): void {
    this.writeLogLine(payload);
    this.emitWarning(payload);
  }

  private writeLogLine(payload: WarningPayload): void {
    if (payload.variant === "error") {
      this.log.error(payload.message);
      return;
    }
    this.log.warn(payload.message);
  }

  private emitWarning(payload: WarningPayload): void {
    try {
      // The payload is spread because the warning interface has no index signature.
      this.registration.events.emit("warning", { ...payload }).catch(() => {
        // Best-effort delivery: the log line already recorded the warning.
      });
    } catch {
      // Best-effort delivery: a synchronous failure must not escape the reporter.
    }
  }
}

export const ServerWarningReporter = {
  async create(rpc: RpcDomain, log: Logger): Promise<ServerWarningReporter> {
    const startupWarnings: WarningPayload[] = [];
    const registration = await rpc.register(ContextLensRpc, {
      getStartupWarnings: async () => ({ warnings: [...startupWarnings] }),
    });
    return new DefaultServerWarningReporter(registration, log, startupWarnings);
  },
};
