import { describe, expect, it } from "bun:test";

import type { CaptureData } from "@contextio/core";

import type { BodyDecodeFailure, BodySide } from "../src/body-decoding";
import type { CompletedObservation } from "../src/pairing";
import type { CapturePolicy } from "../src/policy";
import type { CaptureFailureReporter } from "../src/server/setup/failures";
import { CaptureIngest } from "../src/server/setup/ingest";
import type { CapturePayloadBuilder } from "../src/server/setup/payload";
import type { ContextLensClient, ContextLensResult } from "../src/transport";

const SESSION_ID = "ses_unit";
const REQUEST_HOST = "api.openai.com";
const CREDENTIALLED_URL = `https://user:pass@${REQUEST_HOST}/v1/chat/completions?api_key=secret#frag`;
const UNPARSEABLE_URL = "not a parseable url";

interface FakePolicy {
  policy: CapturePolicy;
  disabledCount: () => number;
}

interface IngestHarness {
  ingest: CaptureIngest;
  calls: string[];
  disabledCount: () => number;
}

interface ObservationOptions {
  sessionID?: string;
  url?: string;
  requestFailure?: BodyDecodeFailure;
  responseFailure?: BodyDecodeFailure;
}

function createFakePolicy(calls: string[]): FakePolicy {
  const disabledSessions = new Set<string>();
  const disable = (sessionID: string): boolean => {
    if (disabledSessions.has(sessionID)) {
      return false;
    }
    disabledSessions.add(sessionID);
    return true;
  };
  const policy: CapturePolicy = {
    canCapture: (): boolean => true,
    canSend: (sessionID: string): boolean => {
      calls.push(`canSend:${sessionID}`);
      return !disabledSessions.has(sessionID);
    },
    markIngestFailed: (sessionID: string): boolean => {
      calls.push(`markIngestFailed:${sessionID}`);
      return disable(sessionID);
    },
    markDecodeFailed: (sessionID: string): boolean => {
      calls.push(`markDecodeFailed:${sessionID}`);
      return disable(sessionID);
    },
  };
  return { policy, disabledCount: () => disabledSessions.size };
}

function createFakeFailures(calls: string[]): CaptureFailureReporter {
  const reporter = {
    ingestFailed: (sessionID: string, reason: string): void => {
      calls.push(`ingestFailed:${sessionID}:${reason}`);
    },
    observationDropped: (): void => {
      calls.push("observationDropped");
    },
    decodeFailed: (sessionID: string, encoding: string, side: BodySide, host: string): void => {
      calls.push(`decodeFailed:${sessionID}:${encoding}:${side}:${host}`);
    },
  };
  return reporter as unknown as CaptureFailureReporter;
}

function createFakeBuilder(): CapturePayloadBuilder {
  const builder = {
    build: (): CaptureData => ({}) as CaptureData,
  };
  return builder as unknown as CapturePayloadBuilder;
}

function createFakeClient(send: () => Promise<ContextLensResult>): ContextLensClient {
  return {
    send,
    checkHealth: (): Promise<ContextLensResult> => Promise.resolve({ ok: true }),
  };
}

function createObservation(options: ObservationOptions = {}): CompletedObservation {
  const request: CompletedObservation["request"] = {
    url: options.url ?? CREDENTIALLED_URL,
    method: "POST",
    headers: {},
    bodyText: '{"model":"gpt-4o"}',
    bodyBytes: 18,
    decodeFailure: options.requestFailure,
    startedAt: "2026-01-01T00:00:00.000Z",
    startedMonotonicMs: 1,
  };
  const response: CompletedObservation["response"] = {
    status: 200,
    headers: {},
    bodyText: "{}",
    bodyBytes: 2,
    decodeFailure: options.responseFailure,
    headerMonotonicMs: 2,
    completedMonotonicMs: 3,
  };
  const metadata: CompletedObservation["metadata"] = {
    sessionID: options.sessionID ?? SESSION_ID,
    kind: "primary",
    model: { id: "gpt-4o", providerID: "openai" },
  };
  return { request, response, metadata };
}

function createHarness(send: () => Promise<ContextLensResult>): IngestHarness {
  const calls: string[] = [];
  const { policy, disabledCount } = createFakePolicy(calls);
  const ingest = new CaptureIngest(
    policy,
    createFakeBuilder(),
    createFakeClient(send),
    createFakeFailures(calls),
  );
  return { ingest, calls, disabledCount };
}

describe("CaptureIngest.handle", () => {
  it("reports a dropped observation when send throws and still runs decode bookkeeping", async () => {
    const harness = createHarness(() => Promise.reject(new Error("transport down")));

    await harness.ingest.handle(createObservation({ requestFailure: { encoding: "gzip", side: "request" } }));

    expect(harness.calls).toEqual([
      `canSend:${SESSION_ID}`,
      "observationDropped",
      `markDecodeFailed:${SESSION_ID}`,
      `decodeFailed:${SESSION_ID}:gzip:request:${REQUEST_HOST}`,
    ]);
    expect(harness.disabledCount()).toBe(1);
  });

  it("reports the ingest failure before the decode bookkeeping", async () => {
    const harness = createHarness(() => Promise.resolve({ ok: false, reason: "HTTP 503" }));

    await harness.ingest.handle(createObservation({ requestFailure: { encoding: "gzip", side: "request" } }));

    expect(harness.calls).toEqual([
      `canSend:${SESSION_ID}`,
      `markIngestFailed:${SESSION_ID}`,
      `ingestFailed:${SESSION_ID}:HTTP 503`,
      `markDecodeFailed:${SESSION_ID}`,
    ]);
    expect(harness.disabledCount()).toBe(1);
    expect(harness.calls.some((call) => call.startsWith("decodeFailed"))).toBe(false);
  });

  it("emits no second decode warning when a concurrent capture already disabled the session", async () => {
    const harness = createHarness(() => Promise.resolve({ ok: true }));

    await Promise.all([
      harness.ingest.handle(createObservation({ requestFailure: { encoding: "gzip", side: "request" } })),
      harness.ingest.handle(createObservation({ responseFailure: { encoding: "br", side: "response" } })),
    ]);

    expect(harness.calls.filter((call) => call === `canSend:${SESSION_ID}`)).toHaveLength(2);
    expect(harness.calls.filter((call) => call.startsWith("decodeFailed"))).toHaveLength(1);
    expect(harness.disabledCount()).toBe(1);
  });

  it("names an unknown host when the request url cannot be parsed", async () => {
    const harness = createHarness(() => Promise.resolve({ ok: true }));

    await harness.ingest.handle(
      createObservation({ url: UNPARSEABLE_URL, requestFailure: { encoding: "gzip", side: "request" } }),
    );

    expect(harness.calls).toContain(`decodeFailed:${SESSION_ID}:gzip:request:unknown host`);
    expect(harness.disabledCount()).toBe(1);
  });

  it("leaves the session untouched when the capture decodes cleanly", async () => {
    const harness = createHarness(() => Promise.resolve({ ok: true }));

    await harness.ingest.handle(createObservation());

    expect(harness.calls).toEqual([`canSend:${SESSION_ID}`]);
    expect(harness.disabledCount()).toBe(0);
  });
});
