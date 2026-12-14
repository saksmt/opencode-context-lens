import { describe, expect, it, spyOn } from "bun:test";
import type { RpcDomain } from "@opencode/plugin/promise/rpc";

import { Logger } from "../src/logger";
import type { WarningPayload } from "../src/rpc/contract";
import { ContextLensRpc } from "../src/rpc/contract";
import { ServerWarningReporter } from "../src/server/warnings";

const WARNING_ID_PATTERN = /^warning-\d+$/u;
const DIRTY_HEALTH_URL = "http://user:pass@ex.test/health?token=abc#frag";
const DIRTY_INGEST_URL = "http://user:pass@ex.test/api/ingest?api_key=secret#frag";

interface RecordedLogLine {
  level: "debug" | "info" | "warn" | "error";
  message: string;
}

interface RecordedEmission {
  name: string;
  payload: WarningPayload;
}

type EmitBehavior = "resolve" | "sync-throw" | "reject";

interface FakeRpcOptions {
  emitBehavior?: EmitBehavior;
}

interface FakeRpc {
  rpc: RpcDomain;
  registeredDefinition: () => unknown;
  startupWarnings: () => Promise<{ warnings: WarningPayload[] }>;
  emissions: RecordedEmission[];
  disposeCount: () => number;
}

interface RecordingLogger {
  log: Logger;
  lines: RecordedLogLine[];
}

function createFakeRpc(options: FakeRpcOptions = {}): FakeRpc {
  const emitBehavior = options.emitBehavior ?? "resolve";
  const emissions: RecordedEmission[] = [];
  let disposeCalls = 0;
  let registeredDefinition: unknown;
  let startupWarningsHandler: (() => Promise<{ warnings: WarningPayload[] }>) | undefined;

  const registration = {
    events: {
      emit: (name: string, payload: WarningPayload): Promise<void> => {
        emissions.push({ name, payload });
        if (emitBehavior === "sync-throw") {
          throw new Error("synchronous emission failure");
        }
        if (emitBehavior === "reject") {
          return Promise.reject(new Error("asynchronous emission failure"));
        }
        return Promise.resolve();
      },
    },
    dispose: (): Promise<void> => {
      disposeCalls += 1;
      return Promise.resolve();
    },
  };

  const rpc = {
    register: (
      definition: unknown,
      handlers: { getStartupWarnings?: () => Promise<{ warnings: WarningPayload[] }> },
    ): Promise<typeof registration> => {
      registeredDefinition = definition;
      startupWarningsHandler = handlers.getStartupWarnings;
      return Promise.resolve(registration);
    },
  } as unknown as RpcDomain;

  return {
    rpc,
    registeredDefinition: () => registeredDefinition,
    startupWarnings: () => {
      const handler = startupWarningsHandler;
      if (handler === undefined) {
        throw new Error("the rpc contract was not registered");
      }
      return handler();
    },
    emissions,
    disposeCount: () => disposeCalls,
  };
}

function createRecordingLogger(): RecordingLogger {
  const lines: RecordedLogLine[] = [];
  const log: Logger = {
    debug: (message: string): void => {
      lines.push({ level: "debug", message });
    },
    info: (message: string): void => {
      lines.push({ level: "info", message });
    },
    warn: (message: string): void => {
      lines.push({ level: "warn", message });
    },
    error: (message: string): void => {
      lines.push({ level: "error", message });
    },
  };
  return { log, lines };
}

function unwrapEmission(emissions: RecordedEmission[]): RecordedEmission {
  const [emission] = emissions;
  if (emission === undefined) {
    throw new Error("expected an emission");
  }
  return emission;
}

async function createReporter(options: FakeRpcOptions = {}): Promise<{
  fake: FakeRpc;
  lines: RecordedLogLine[];
  reporter: ServerWarningReporter;
}> {
  const fake = createFakeRpc(options);
  const { log, lines } = createRecordingLogger();
  const reporter = await ServerWarningReporter.create(fake.rpc, log);
  return { fake, lines, reporter };
}

describe("ServerWarningReporter.create", () => {
  it("registers the contract and replays a copy of the retained startup warnings", async () => {
    const { fake, reporter } = await createReporter();

    reporter.invalidOptions("enabled", "a boolean");
    reporter.privacyFallback();

    expect(fake.registeredDefinition()).toBe(ContextLensRpc);
    const firstReplay = await fake.startupWarnings();
    expect(firstReplay.warnings).toHaveLength(2);
    expect(firstReplay.warnings[0]?.message).toBe(
      'context-lens capture disabled: option "enabled" must be a boolean.',
    );
    expect(firstReplay.warnings[1]?.message).toBe(
      'context-lens privacy "context-lens-redact" is not implemented; using "strip-auth".',
    );
    expect(firstReplay.warnings[0]?.id).not.toBe(firstReplay.warnings[1]?.id);

    firstReplay.warnings.push({ id: "injected", message: "injected", variant: "warning" });
    const secondReplay = await fake.startupWarnings();
    expect(secondReplay.warnings).not.toBe(firstReplay.warnings);
    expect(secondReplay.warnings).toHaveLength(2);
    expect(secondReplay.warnings.some((warning) => warning.id === "injected")).toBe(false);
  });

  it("retains the three startup warnings and drops the runtime warnings", async () => {
    const { fake, reporter } = await createReporter();

    reporter.invalidOptions("enabled", "a boolean");
    reporter.privacyFallback();
    reporter.loadTimeHealthFailure("http://ex.test/health", "timeout");
    reporter.ingestFailure("ses_runtime", "http://ex.test/api/ingest", "503");
    reporter.decodeFailure("ses_runtime", "gzip", "request", "api.openai.com");

    const { warnings } = await fake.startupWarnings();
    expect(warnings).toHaveLength(3);
    expect(warnings.map((warning) => warning.variant)).toEqual(["error", "warning", "error"]);
    expect(warnings.some((warning) => warning.sessionID !== undefined)).toBe(false);
    expect(warnings.some((warning) => warning.message.includes("ses_runtime"))).toBe(false);
  });

  it("bounds the retained startup list by evicting the oldest entries", async () => {
    const { fake, reporter } = await createReporter();

    for (let index = 0; index < 500; index += 1) {
      reporter.invalidOptions(`option-${index}`, "a boolean");
    }

    const { warnings } = await fake.startupWarnings();
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings.length).toBeLessThan(500);
    expect(warnings[0]?.message).not.toContain('"option-0"');
    expect(warnings.at(-1)?.message).toContain('"option-499"');
  });

  it("logs and emits exactly once for invalid options", async () => {
    const { fake, lines, reporter } = await createReporter();

    reporter.invalidOptions("healthUrl", "an absolute http(s) URL");

    const message = 'context-lens capture disabled: option "healthUrl" must be an absolute http(s) URL.';
    expect(lines).toEqual([{ level: "error", message }]);
    expect(fake.emissions).toHaveLength(1);
    const emission = unwrapEmission(fake.emissions);
    expect(emission.name).toBe("warning");
    expect(emission.payload.id).toMatch(WARNING_ID_PATTERN);
    expect(emission.payload.message).toBe(message);
    expect(emission.payload.variant).toBe("error");
    expect(emission.payload.sessionID).toBeUndefined();
  });

  it("logs and emits exactly once for the privacy fallback", async () => {
    const { fake, lines, reporter } = await createReporter();

    reporter.privacyFallback();

    const message = 'context-lens privacy "context-lens-redact" is not implemented; using "strip-auth".';
    expect(lines).toEqual([{ level: "warn", message }]);
    expect(fake.emissions).toHaveLength(1);
    const emission = unwrapEmission(fake.emissions);
    expect(emission.name).toBe("warning");
    expect(emission.payload.id).toMatch(WARNING_ID_PATTERN);
    expect(emission.payload.message).toBe(message);
    expect(emission.payload.variant).toBe("warning");
    expect(emission.payload.sessionID).toBeUndefined();
  });

  it("logs and emits exactly once for a load-time health failure with a display url", async () => {
    const target = "http://ex.test/health";
    const reason = "timeout";
    const { fake, lines, reporter } = await createReporter();

    reporter.loadTimeHealthFailure(DIRTY_HEALTH_URL, reason);

    const message = `context-lens capture disabled until reload: health check at ${target} failed (${reason}).`;
    expect(lines).toEqual([{ level: "error", message }]);
    expect(fake.emissions).toHaveLength(1);
    const emission = unwrapEmission(fake.emissions);
    expect(emission.name).toBe("warning");
    expect(emission.payload.id).toMatch(WARNING_ID_PATTERN);
    expect(emission.payload.message).toBe(message);
    expect(emission.payload.variant).toBe("error");
    expect(emission.payload.sessionID).toBeUndefined();
  });

  it("logs and emits exactly once for an ingest failure with the session id", async () => {
    const target = "http://ex.test/api/ingest";
    const reason = "503 Service Unavailable";
    const { fake, lines, reporter } = await createReporter();

    reporter.ingestFailure("ses_1", DIRTY_INGEST_URL, reason);

    const message = `context-lens capture disabled for session ses_1: ingest to ${target} failed (${reason}).`;
    expect(lines).toEqual([{ level: "error", message }]);
    expect(fake.emissions).toHaveLength(1);
    const emission = unwrapEmission(fake.emissions);
    expect(emission.name).toBe("warning");
    expect(emission.payload.id).toMatch(WARNING_ID_PATTERN);
    expect(emission.payload.message).toBe(message);
    expect(emission.payload.variant).toBe("error");
    expect(emission.payload.sessionID).toBe("ses_1");
  });

  it("logs and emits exactly once for a decode failure with the session id", async () => {
    const { fake, lines, reporter } = await createReporter();

    reporter.decodeFailure("ses_decode", "gzip", "request", "api.openai.com");

    const detail = "could not decode a gzip request body for api.openai.com.";
    const message = `context-lens capture disabled for session ses_decode: ${detail}`;
    expect(lines).toEqual([{ level: "warn", message }]);
    expect(fake.emissions).toHaveLength(1);
    const emission = unwrapEmission(fake.emissions);
    expect(emission.name).toBe("warning");
    expect(emission.payload.id).toMatch(WARNING_ID_PATTERN);
    expect(emission.payload.message).toBe(message);
    expect(emission.payload.variant).toBe("warning");
    expect(emission.payload.sessionID).toBe("ses_decode");
    const { warnings } = await fake.startupWarnings();
    expect(warnings.some((warning) => warning.sessionID === "ses_decode")).toBe(false);
  });

  it("swallows a synchronous emission failure without losing the log line", async () => {
    const { fake, lines, reporter } = await createReporter({ emitBehavior: "sync-throw" });

    expect(() => reporter.invalidOptions("enabled", "a boolean")).not.toThrow();
    expect(() => reporter.privacyFallback()).not.toThrow();
    expect(() => reporter.decodeFailure("ses_1", "gzip", "response", "api.openai.com")).not.toThrow();

    expect(lines).toHaveLength(3);
    expect(fake.emissions).toHaveLength(3);
  });

  it("swallows a rejected emission without losing the log line", async () => {
    const { fake, lines, reporter } = await createReporter({ emitBehavior: "reject" });

    expect(() => reporter.loadTimeHealthFailure("http://ex.test/health", "timeout")).not.toThrow();
    expect(() => reporter.ingestFailure("ses_1", DIRTY_INGEST_URL, "boom")).not.toThrow();
    expect(() => reporter.decodeFailure("ses_1", "gzip", "request", "api.openai.com")).not.toThrow();

    expect(lines).toHaveLength(3);
    expect(fake.emissions).toHaveLength(3);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });

  it("dispose disposes the registration", async () => {
    const { fake, reporter } = await createReporter();

    expect(fake.disposeCount()).toBe(0);
    await reporter.dispose();
    expect(fake.disposeCount()).toBe(1);
  });
});

describe("Logger.create", () => {
  it("routes each level through the matching console method", () => {
    const debugSpy = spyOn(console, "debug").mockImplementation(() => undefined);
    const infoSpy = spyOn(console, "info").mockImplementation(() => undefined);
    const warnSpy = spyOn(console, "warn").mockImplementation(() => undefined);
    const errorSpy = spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const logger = Logger.create();
      logger.debug("debug detail");
      logger.info("info detail");
      logger.warn("warn detail");
      logger.error("error detail");

      expect(debugSpy).toHaveBeenCalledWith("debug detail");
      expect(infoSpy).toHaveBeenCalledWith("info detail");
      expect(warnSpy).toHaveBeenCalledWith("warn detail");
      expect(errorSpy).toHaveBeenCalledWith("error detail");
    } finally {
      debugSpy.mockRestore();
      infoSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
