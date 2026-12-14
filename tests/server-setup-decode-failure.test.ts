import { describe, expect, it } from "bun:test";
import { gzipSync } from "node:zlib";

import type { BodySide } from "../src/body-decoding";
import type { WarningPayload } from "../src/rpc/contract";
import type { SetupFixture } from "./server-setup-fixture";
import {
  CHAT_URL,
  createHookInput,
  parseIngestPayload,
  startSetup,
  successResponse,
  waitFor,
} from "./server-setup-fixture";

const SESSION_ID = "ses_decode";
const OTHER_SESSION_ID = "ses_other";
const REQUEST_HOST = "api.openai.com";
const JSON_BODY = JSON.stringify({
  model: "gpt-4o",
  messages: [{ role: "user", content: "marker-body hi" }],
});
const AUTHORIZATION = "Bearer sk-secret-abc";
const COOKIE = "session=cook1e-value";
const LEAK_TOKENS = ["marker-body", "sk-secret", "cook1e", "api_key", "Bearer"];
const OVERSIZED_CHARACTERS = 4 * 1024 * 1024;

function createCorruptGzip(text: string): Uint8Array {
  const compressed = gzipSync(text);
  return compressed.subarray(0, Math.floor(compressed.byteLength / 2));
}

function createEncodedRequest(bytes: Uint8Array): Request {
  return new Request(CHAT_URL, {
    method: "POST",
    body: bytes,
    headers: {
      "content-type": "application/json",
      "content-encoding": "gzip",
      authorization: AUTHORIZATION,
      cookie: COOKIE,
    },
  });
}

function createPlainRequest(body: string): Request {
  return new Request(CHAT_URL, {
    method: "POST",
    body,
    headers: { "content-type": "application/json", authorization: AUTHORIZATION, cookie: COOKIE },
  });
}

function createEncodedResponse(bytes: Uint8Array): Response {
  return new Response(bytes, {
    status: 200,
    headers: { "content-type": "application/json", "content-encoding": "gzip" },
  });
}

function decodeMessage(sessionID: string, side: BodySide): string {
  const detail = `could not decode a gzip ${side} body for ${REQUEST_HOST}.`;
  return `context-lens capture disabled for session ${sessionID}: ${detail}`;
}

function emittedMessages(fixture: SetupFixture): string[] {
  return fixture.rpc.emissions.map((emission) => emission.payload.message);
}

function unwrapSingleEmission(fixture: SetupFixture): WarningPayload {
  const [first, ...rest] = fixture.rpc.emissions;
  if (first === undefined || rest.length > 0) {
    throw new Error(`expected exactly one emission, got ${fixture.rpc.emissions.length}`);
  }
  return first.payload;
}

function leakedTokens(messages: readonly string[]): string[] {
  const leaked: string[] = [];
  for (const message of messages) {
    for (const token of LEAK_TOKENS) {
      if (message.includes(token)) {
        leaked.push(token);
      }
    }
  }
  return leaked;
}

function settle(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 20);
  });
}

function capturePlain(fixture: SetupFixture, sessionID: string): void {
  const request = createPlainRequest(JSON_BODY);
  fixture.hooks.invokeRequest(createHookInput(sessionID, "primary", request));
  fixture.hooks.invokeResponse(createHookInput(sessionID, "primary", request, successResponse()));
}

describe("setup with decode failures", () => {
  it("posts a corrupt request with a null body and warns only after ingest settles", async () => {
    let releaseIngest: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseIngest = () => resolve();
    });
    const fixture = await startSetup({
      ingestResponder: async () => {
        await gate;
        return successResponse();
      },
    });
    const request = createEncodedRequest(createCorruptGzip(JSON_BODY));
    fixture.hooks.invokeRequest(createHookInput(SESSION_ID, "primary", request));
    fixture.hooks.invokeResponse(createHookInput(SESSION_ID, "primary", request, successResponse()));
    await waitFor(() => fixture.fetch.ingestCalls().length === 1);

    expect(fixture.rpc.emissions).toHaveLength(0);
    expect(parseIngestPayload(fixture.fetch.ingestCalls()[0]?.body ?? null).requestBody).toBeNull();
    releaseIngest();

    await waitFor(() => fixture.rpc.emissions.length === 1);
    const payload = unwrapSingleEmission(fixture);
    expect(payload.variant).toBe("warning");
    expect(payload.sessionID).toBe(SESSION_ID);
    expect(payload.message).toBe(decodeMessage(SESSION_ID, "request"));

    capturePlain(fixture, SESSION_ID);
    await settle();
    expect(fixture.fetch.ingestCalls()).toHaveLength(1);
    expect(fixture.rpc.emissions).toHaveLength(1);
    expect(leakedTokens(emittedMessages(fixture))).toEqual([]);
  });

  it("waits for a rejecting ingest call to settle before the warning arrives", async () => {
    let releaseIngest: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseIngest = () => resolve();
    });
    const fixture = await startSetup({
      ingestResponder: async () => {
        await gate;
        throw new Error("connection refused");
      },
    });
    const request = createEncodedRequest(createCorruptGzip(JSON_BODY));
    fixture.hooks.invokeRequest(createHookInput(SESSION_ID, "primary", request));
    fixture.hooks.invokeResponse(createHookInput(SESSION_ID, "primary", request, successResponse()));
    await waitFor(() => fixture.fetch.ingestCalls().length === 1);

    expect(fixture.rpc.emissions).toHaveLength(0);
    expect(parseIngestPayload(fixture.fetch.ingestCalls()[0]?.body ?? null).requestBody).toBeNull();
    releaseIngest();

    await waitFor(() => fixture.rpc.emissions.length === 1);
    const payload = unwrapSingleEmission(fixture);
    expect(payload.variant).toBe("error");
    expect(payload.message).toContain("ingest to");
    expect(payload.message).not.toContain("could not decode");

    capturePlain(fixture, SESSION_ID);
    await settle();
    expect(fixture.fetch.ingestCalls()).toHaveLength(2);
    expect(fixture.rpc.emissions).toHaveLength(1);
    expect(leakedTokens(emittedMessages(fixture))).toEqual([]);
  });

  it("posts a corrupt response with lossy text and its byte count and disables only its session", async () => {
    const fixture = await startSetup();
    const corrupt = createCorruptGzip(JSON_BODY);
    const request = createPlainRequest(JSON_BODY);
    fixture.hooks.invokeRequest(createHookInput(SESSION_ID, "primary", request));
    fixture.hooks.invokeResponse(
      createHookInput(SESSION_ID, "primary", request, createEncodedResponse(corrupt)),
    );
    await waitFor(() => fixture.rpc.emissions.length === 1);
    await waitFor(() => fixture.fetch.ingestCalls().length === 1);

    const posted = parseIngestPayload(fixture.fetch.ingestCalls()[0]?.body ?? null);
    expect(posted.responseBody).toBe(new TextDecoder().decode(corrupt));
    expect(posted.responseBytes).toBe(corrupt.byteLength);
    const payload = unwrapSingleEmission(fixture);
    expect(payload.variant).toBe("warning");
    expect(payload.sessionID).toBe(SESSION_ID);
    expect(payload.message).toBe(decodeMessage(SESSION_ID, "response"));

    capturePlain(fixture, OTHER_SESSION_ID);
    await waitFor(() => fixture.fetch.ingestCalls().length === 2);
    expect(fixture.rpc.emissions).toHaveLength(1);

    capturePlain(fixture, SESSION_ID);
    await settle();
    expect(fixture.fetch.ingestCalls()).toHaveLength(2);
    expect(fixture.rpc.emissions).toHaveLength(1);
    expect(leakedTokens(emittedMessages(fixture))).toEqual([]);
  });

  it("emits one warning naming the request side when both bodies fail to decode", async () => {
    const fixture = await startSetup();
    const request = createEncodedRequest(createCorruptGzip(JSON_BODY));
    const response = createEncodedResponse(createCorruptGzip("{}"));
    fixture.hooks.invokeRequest(createHookInput(SESSION_ID, "primary", request));
    fixture.hooks.invokeResponse(createHookInput(SESSION_ID, "primary", request, response));
    await waitFor(() => fixture.rpc.emissions.length === 1);
    await settle();

    const payload = unwrapSingleEmission(fixture);
    expect(payload.variant).toBe("warning");
    expect(payload.sessionID).toBe(SESSION_ID);
    expect(payload.message).toBe(decodeMessage(SESSION_ID, "request"));
    expect(leakedTokens(emittedMessages(fixture))).toEqual([]);
  });

  it("reports only the ingest failure when the same capture also fails delivery", async () => {
    const fixture = await startSetup({ ingestResponder: () => new Response("busy", { status: 503 }) });
    const request = createEncodedRequest(createCorruptGzip(JSON_BODY));
    fixture.hooks.invokeRequest(createHookInput(SESSION_ID, "primary", request));
    fixture.hooks.invokeResponse(createHookInput(SESSION_ID, "primary", request, successResponse()));
    await waitFor(() => fixture.rpc.emissions.length === 1);
    await settle();

    const payload = unwrapSingleEmission(fixture);
    expect(payload.variant).toBe("error");
    expect(payload.sessionID).toBe(SESSION_ID);
    expect(payload.message).toContain("ingest to");
    expect(payload.message).not.toContain("could not decode");
    const attempts = fixture.fetch.ingestCalls().length;
    expect(attempts).toBeGreaterThanOrEqual(2);

    capturePlain(fixture, SESSION_ID);
    await settle();
    expect(fixture.fetch.ingestCalls()).toHaveLength(attempts);
    expect(fixture.rpc.emissions).toHaveLength(1);
  });

  it("posts a degraded body and stores no oversized output when decoding exceeds the limit", async () => {
    const fixture = await startSetup();
    const oversized = gzipSync(JSON.stringify({ data: "x".repeat(OVERSIZED_CHARACTERS) }));
    const request = createEncodedRequest(oversized);
    fixture.hooks.invokeRequest(createHookInput(SESSION_ID, "primary", request));
    fixture.hooks.invokeResponse(createHookInput(SESSION_ID, "primary", request, successResponse()));
    await waitFor(() => fixture.rpc.emissions.length === 1);
    await waitFor(() => fixture.fetch.ingestCalls().length === 1);

    const posted = parseIngestPayload(fixture.fetch.ingestCalls()[0]?.body ?? null);
    expect(posted.requestBody).toBeNull();
    expect(posted.requestBytes).toBe(oversized.byteLength);
    expect(JSON.stringify(posted).length).toBeLessThan(100_000);
    const payload = unwrapSingleEmission(fixture);
    expect(payload.variant).toBe("warning");
    expect(payload.message).toBe(decodeMessage(SESSION_ID, "request"));
    expect(leakedTokens(emittedMessages(fixture))).toEqual([]);

    capturePlain(fixture, SESSION_ID);
    await settle();
    expect(fixture.fetch.ingestCalls()).toHaveLength(1);
    expect(fixture.rpc.emissions).toHaveLength(1);
  });

  it("posts concurrent captures but warns and disables the session once", async () => {
    let arrivals = 0;
    let releaseBarrier: () => void = () => undefined;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = () => resolve();
    });
    const fixture = await startSetup({
      ingestResponder: async () => {
        arrivals += 1;
        if (arrivals >= 2) {
          releaseBarrier();
        }
        await barrier;
        return successResponse();
      },
    });
    const first = createEncodedRequest(createCorruptGzip(JSON_BODY));
    fixture.hooks.invokeRequest(createHookInput(SESSION_ID, "primary", first));
    fixture.hooks.invokeResponse(createHookInput(SESSION_ID, "primary", first, successResponse()));
    const second = createEncodedRequest(createCorruptGzip(JSON_BODY));
    fixture.hooks.invokeRequest(createHookInput(SESSION_ID, "primary", second));
    fixture.hooks.invokeResponse(createHookInput(SESSION_ID, "primary", second, successResponse()));

    await waitFor(() => fixture.fetch.ingestCalls().length === 2);
    await waitFor(() => fixture.rpc.emissions.length === 1);
    await settle();

    expect(fixture.fetch.ingestCalls()).toHaveLength(2);
    const payload = unwrapSingleEmission(fixture);
    expect(payload.variant).toBe("warning");
    expect(payload.message).toBe(decodeMessage(SESSION_ID, "request"));

    const later = createEncodedRequest(createCorruptGzip(JSON_BODY));
    fixture.hooks.invokeRequest(createHookInput(SESSION_ID, "primary", later));
    fixture.hooks.invokeResponse(createHookInput(SESSION_ID, "primary", later, successResponse()));
    await settle();
    expect(fixture.fetch.ingestCalls()).toHaveLength(2);
    expect(fixture.rpc.emissions).toHaveLength(1);
    expect(leakedTokens(emittedMessages(fixture))).toEqual([]);
  });
});
