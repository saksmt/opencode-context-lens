import { describe, expect, it } from "bun:test";

import type { CaptureData } from "@contextio/core";

import type { ContextLensClientOptions } from "../src/transport";
import { ContextLensClient, ContextLensFailureReason } from "../src/transport";

const INGEST_URL = "http://lens.local:3000/api/ingest";
const HEALTH_URL = "http://lens.local:3000/health";
const INJECTED_TIMEOUT_MS = 25;
const TIMEOUT_SLACK_MS = 2000;
const TIMING_KEYS = ["send_ms", "wait_ms", "receive_ms", "total_ms"] as const;

interface RecordedCall {
  url: string;
  init: RequestInit;
}

function createFetch(handler: (callIndex: number) => Promise<Response>): {
  fetchImpl: typeof fetch;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const fetchImpl: typeof fetch = (input, init) => {
    const callIndex = calls.length;
    calls.push({ url: String(input), init: init ?? {} });
    return handler(callIndex);
  };
  return { fetchImpl, calls };
}

function expectCall(calls: RecordedCall[], callIndex: number): RecordedCall {
  const call = calls[callIndex];
  if (call === undefined) {
    throw new Error(`missing fetch call at index ${callIndex}`);
  }
  return call;
}

function createClient(
  fetchImpl: typeof fetch,
  overrides: Partial<ContextLensClientOptions> = {},
): ContextLensClient {
  return ContextLensClient.create({
    ingestUrl: INGEST_URL,
    healthUrl: HEALTH_URL,
    fetchImpl,
    ingestTimeoutMs: INJECTED_TIMEOUT_MS,
    healthTimeoutMs: INJECTED_TIMEOUT_MS,
    ...overrides,
  });
}

function responseWithStatus(status: number): Response {
  return new Response(null, { status });
}

function hangingFetch(): Promise<Response> {
  return new Promise<Response>(() => undefined);
}

function createPayload(): CaptureData {
  return {
    timestamp: "2026-12-09T00:00:00.000Z",
    sessionId: "session-1",
    method: "POST",
    path: "/v1/messages",
    source: "opencode",
    provider: "anthropic",
    apiFormat: "anthropic-messages",
    targetUrl: "https://api.anthropic.com/v1/messages",
    requestHeaders: { "content-type": "application/json" },
    requestBody: { model: "claude", messages: [] },
    requestBytes: 42,
    responseStatus: 200,
    responseHeaders: { "content-type": "application/json" },
    responseBody: "{}",
    responseIsStreaming: false,
    responseBytes: 2,
    timings: Object.fromEntries(TIMING_KEYS.map((key) => [key, 1] as const)),
  };
}

describe("ContextLensFailureReason", () => {
  it("carries the public failure reason vocabulary", () => {
    expect(ContextLensFailureReason.timeout).toBe("timeout");
    expect(ContextLensFailureReason.networkError).toBe("network error");
    expect(ContextLensFailureReason.payloadSerializationFailed).toBe("payload serialization failed");
    expect(ContextLensFailureReason.httpStatus).toBe("HTTP");
  });
});

describe("ContextLensClient", () => {
  describe("send", () => {
    it("treats a 2xx ingest response as success", async () => {
      const { fetchImpl, calls } = createFetch(() => Promise.resolve(responseWithStatus(204)));
      const result = await createClient(fetchImpl).send(createPayload());
      expect(result).toEqual({ ok: true });
      expect(calls).toHaveLength(1);
    });

    it("posts the serialized payload with manual redirect", async () => {
      const payload = createPayload();
      const { fetchImpl, calls } = createFetch(() => Promise.resolve(responseWithStatus(200)));
      await createClient(fetchImpl).send(payload);
      const call = expectCall(calls, 0);
      expect(call.url).toBe(INGEST_URL);
      expect(call.init.method).toBe("POST");
      expect(call.init.redirect).toBe("manual");
      expect(new Headers(call.init.headers).get("content-type")).toBe("application/json");
      expect(call.init.body).toBe(JSON.stringify(payload));
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
    });

    it("cancels the ingest response body without reading it", async () => {
      let cancelled = false;
      let pulled = false;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("response body"));
        },
        pull() {
          pulled = true;
        },
        cancel() {
          cancelled = true;
        },
      });
      const response = new Response(stream);
      const { fetchImpl } = createFetch(() => Promise.resolve(response));
      await createClient(fetchImpl).send(createPayload());
      expect(cancelled).toBe(true);
      expect(pulled).toBe(false);
    });

    it("reports payload serialization failures without a request", async () => {
      const { fetchImpl, calls } = createFetch(() => Promise.resolve(responseWithStatus(200)));
      const payload = createPayload() as CaptureData & { self: CaptureData };
      payload.self = payload;
      const result = await createClient(fetchImpl).send(payload);
      expect(result).toEqual({ ok: false, reason: "payload serialization failed" });
      expect(calls).toHaveLength(0);
    });

    it("retries a transport error once for ingest", async () => {
      const { fetchImpl, calls } = createFetch((callIndex) => {
        if (callIndex === 0) {
          return Promise.reject(new Error("connection refused"));
        }
        return Promise.resolve(responseWithStatus(200));
      });
      const result = await createClient(fetchImpl).send(createPayload());
      expect(result).toEqual({ ok: true });
      expect(calls).toHaveLength(2);
    });

    it("stops after one retry when the transport error repeats", async () => {
      const { fetchImpl, calls } = createFetch(() => Promise.reject(new Error("connection refused")));
      const result = await createClient(fetchImpl).send(createPayload());
      expect(result).toEqual({ ok: false, reason: "network error" });
      expect(calls).toHaveLength(2);
    });

    it("retries a timeout once for ingest", async () => {
      const { fetchImpl, calls } = createFetch(() => hangingFetch());
      const startedAt = Date.now();
      const result = await createClient(fetchImpl).send(createPayload());
      const elapsed = Date.now() - startedAt;
      expect(result).toEqual({ ok: false, reason: "timeout" });
      expect(calls).toHaveLength(2);
      expect(elapsed).toBeLessThan(TIMEOUT_SLACK_MS);
    });

    for (const status of [301, 302, 400, 403, 404]) {
      it(`treats HTTP ${status} as a terminal ingest failure`, async () => {
        const { fetchImpl, calls } = createFetch(() => Promise.resolve(responseWithStatus(status)));
        const result = await createClient(fetchImpl).send(createPayload());
        expect(result).toEqual({ ok: false, reason: `HTTP ${status}` });
        expect(calls).toHaveLength(1);
      });
    }

    for (const status of [429, 500, 502, 503]) {
      it(`retries HTTP ${status} once and succeeds on the second attempt`, async () => {
        const { fetchImpl, calls } = createFetch((callIndex) => {
          if (callIndex === 0) {
            return Promise.resolve(responseWithStatus(status));
          }
          return Promise.resolve(responseWithStatus(200));
        });
        const result = await createClient(fetchImpl).send(createPayload());
        expect(result).toEqual({ ok: true });
        expect(calls).toHaveLength(2);
      });

      it(`gives up after one retry when HTTP ${status} repeats`, async () => {
        const { fetchImpl, calls } = createFetch(() => Promise.resolve(responseWithStatus(status)));
        const result = await createClient(fetchImpl).send(createPayload());
        expect(result).toEqual({ ok: false, reason: `HTTP ${status}` });
        expect(calls).toHaveLength(2);
      });
    }
  });

  describe("checkHealth", () => {
    it("treats a 2xx health response as success", async () => {
      const { fetchImpl, calls } = createFetch(() => Promise.resolve(responseWithStatus(200)));
      const result = await createClient(fetchImpl).checkHealth();
      expect(result).toEqual({ ok: true });
      const call = expectCall(calls, 0);
      expect(call.url).toBe(HEALTH_URL);
      expect(call.init.method).toBe("GET");
      expect(call.init.redirect).toBe("manual");
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
    });

    for (const status of [302, 404, 429, 500]) {
      it(`does not retry HTTP ${status} for health`, async () => {
        const { fetchImpl, calls } = createFetch(() => Promise.resolve(responseWithStatus(status)));
        const result = await createClient(fetchImpl).checkHealth();
        expect(result).toEqual({ ok: false, reason: `HTTP ${status}` });
        expect(calls).toHaveLength(1);
      });
    }

    it("does not retry a transport error for health", async () => {
      const { fetchImpl, calls } = createFetch(() => Promise.reject(new Error("connection refused")));
      const result = await createClient(fetchImpl).checkHealth();
      expect(result).toEqual({ ok: false, reason: "network error" });
      expect(calls).toHaveLength(1);
    });

    it("does not retry a timeout for health", async () => {
      const { fetchImpl, calls } = createFetch(() => hangingFetch());
      const startedAt = Date.now();
      const result = await createClient(fetchImpl).checkHealth();
      const elapsed = Date.now() - startedAt;
      expect(result).toEqual({ ok: false, reason: "timeout" });
      expect(calls).toHaveLength(1);
      expect(elapsed).toBeLessThan(TIMEOUT_SLACK_MS);
    });
  });
});
