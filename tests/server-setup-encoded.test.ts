import { describe, expect, it } from "bun:test";
import { brotliCompressSync, deflateSync, gzipSync, zstdCompressSync } from "node:zlib";

import type { CaptureData } from "@contextio/core";

import type { SetupFixture, StartOptions } from "./server-setup-fixture";
import {
  CHAT_URL,
  createHookInput,
  EXPECTED_TARGET_URL,
  parseIngestPayload,
  startSetup,
  successResponse,
  waitFor,
} from "./server-setup-fixture";

const SESSION_ID = "ses_encoded";
const SETTLE_MS = 20;
const OPENCODE_GO_URL = "https://opencode.ai/zen/go/v1/chat/completions";
const OPENCODE_GO_PROVIDER_ID = "opencode-go";
const OPENCODE_GO_MODEL = { id: "deepseek-v4.1-flash", providerID: OPENCODE_GO_PROVIDER_ID };
const OPENCODE_GO_PROVIDERS = [{ id: OPENCODE_GO_PROVIDER_ID, package: "openai", canonical: "openai" }];
const OPENCODE_GO_MODELS = [
  { id: OPENCODE_GO_MODEL.id, providerID: OPENCODE_GO_PROVIDER_ID, package: "openai" },
];
const BASH_TOOL_PARAMETERS = {
  type: "object",
  properties: { command: { type: "string" } },
  required: ["command"],
};
const CHAT_REQUEST_BODY = {
  model: OPENCODE_GO_MODEL.id,
  messages: [
    { role: "system", content: "You are opencode, a coding agent." },
    { role: "user", content: "Summarize the capture pipeline." },
  ],
  tools: [
    {
      type: "function",
      function: { name: "bash", description: "Run a shell command", parameters: BASH_TOOL_PARAMETERS },
    },
  ],
  stream: true,
  temperature: 0.1,
};
const STREAM_CHUNK = '{"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":"hello"}}]}';
const SSE_TEXT = `data: ${STREAM_CHUNK}\n\ndata: [DONE]\n`;
const COMPAT_URL = "https://llm.gateway.example.test/api/inference";
const COMPAT_MODEL = { id: "gpt-4o-mini", providerID: "openai-compatible" };
const COMPAT_PROVIDERS = [{ id: "openai-compatible", package: "openai", canonical: "openai" }];
const COMPAT_MODELS = [{ id: COMPAT_MODEL.id, providerID: COMPAT_MODEL.providerID, package: "openai" }];
const RESPONSES_REQUEST_BODY = { model: COMPAT_MODEL.id, instructions: "Answer briefly.", input: "Say hi" };
const PLAIN_REQUEST_TEXT = JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] });
const PLAIN_RESPONSE_TEXT = '{"id":"resp_1"}';

type BodyEncoding = "gzip" | "zstd" | "deflate" | "br";

const COMPRESSORS: Record<BodyEncoding, (text: string) => Uint8Array> = {
  gzip: (text) => gzipSync(text),
  zstd: (text) => zstdCompressSync(text),
  deflate: (text) => deflateSync(text),
  br: (text) => brotliCompressSync(text),
};

interface CaptureAttempt {
  setup?: StartOptions;
  model?: { id: string; providerID: string };
  request: Request;
  response: Response;
}

interface CaptureResult {
  fixture: SetupFixture;
  payload: CaptureData;
}

interface EncodedPairCapture extends CaptureResult {
  requestBytes: Uint8Array;
  responseBytes: Uint8Array;
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

function settle(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, SETTLE_MS);
  });
}

function createEncodedRequest(
  url: string,
  encoding: BodyEncoding,
  body: string,
): { request: Request; bytes: Uint8Array } {
  const bytes = COMPRESSORS[encoding](body);
  const request = new Request(url, {
    method: "POST",
    body: bytes,
    headers: { "content-type": "application/json", "content-encoding": encoding },
  });
  return { request, bytes };
}

function createEncodedSseResponse(
  encoding: BodyEncoding,
  text: string,
): {
  response: Response;
  bytes: Uint8Array;
} {
  const bytes = COMPRESSORS[encoding](text);
  const response = new Response(bytes, {
    status: 200,
    headers: { "content-type": "text/event-stream", "content-encoding": encoding },
  });
  return { response, bytes };
}

async function runSingleCapture(attempt: CaptureAttempt): Promise<CaptureResult> {
  const fixture = await startSetup(attempt.setup ?? {});
  fixture.hooks.invokeRequest(
    createHookInput(SESSION_ID, "primary", attempt.request, undefined, attempt.model),
  );
  fixture.hooks.invokeResponse(
    createHookInput(SESSION_ID, "primary", attempt.request, attempt.response, attempt.model),
  );
  await waitFor(() => fixture.fetch.ingestCalls().length === 1);
  const payload = parseIngestPayload(fixture.fetch.ingestCalls()[0]?.body ?? null);
  return { fixture, payload };
}

async function runOpencodeGoPair(encoding: BodyEncoding): Promise<EncodedPairCapture> {
  const { request, bytes: requestBytes } = createEncodedRequest(
    OPENCODE_GO_URL,
    encoding,
    JSON.stringify(CHAT_REQUEST_BODY),
  );
  const { response, bytes: responseBytes } = createEncodedSseResponse(encoding, SSE_TEXT);
  const { fixture, payload } = await runSingleCapture({
    setup: { providers: OPENCODE_GO_PROVIDERS, models: OPENCODE_GO_MODELS },
    model: OPENCODE_GO_MODEL,
    request,
    response,
  });
  return { fixture, payload, requestBytes, responseBytes };
}

describe("setup with encoded bodies", () => {
  it("posts a gzip opencode-go capture with the decoded body and streaming response", async () => {
    const { fixture, payload, requestBytes, responseBytes } = await runOpencodeGoPair("gzip");
    expect(payload.requestBody).toEqual(CHAT_REQUEST_BODY);
    expect(payload.requestBody).toMatchObject({ model: OPENCODE_GO_MODEL.id });
    expect(payload.provider).toBe("openai");
    expect(payload.apiFormat).toBe("chat-completions");
    expect(payload.requestBytes).toBe(requestBytes.byteLength);
    expect(payload.responseBody).toBe(SSE_TEXT);
    expect(payload.responseIsStreaming).toBe(true);
    expect(payload.responseBytes).toBe(responseBytes.byteLength);
    expect(fixture.rpc.emissions).toHaveLength(0);
  });

  it("infers the responses format from a decoded body without a strong path marker", async () => {
    const { request, bytes: requestBytes } = createEncodedRequest(
      COMPAT_URL,
      "gzip",
      JSON.stringify(RESPONSES_REQUEST_BODY),
    );
    const { fixture, payload } = await runSingleCapture({
      setup: { providers: COMPAT_PROVIDERS, models: COMPAT_MODELS },
      model: COMPAT_MODEL,
      request,
      response: successResponse(),
    });
    expect(payload.requestBody).toEqual(RESPONSES_REQUEST_BODY);
    expect(payload.requestBody).toMatchObject({ model: COMPAT_MODEL.id });
    expect(payload.provider).toBe("openai");
    expect(payload.apiFormat).toBe("responses");
    expect(payload.requestBytes).toBe(requestBytes.byteLength);
    expect(fixture.rpc.emissions).toHaveLength(0);
  });

  it("decodes a zstd request and a zstd SSE response", async () => {
    const { fixture, payload, requestBytes, responseBytes } = await runOpencodeGoPair("zstd");
    expect(payload.requestBody).toEqual(CHAT_REQUEST_BODY);
    expect(payload.requestBody).toMatchObject({ model: OPENCODE_GO_MODEL.id });
    expect(payload.provider).toBe("openai");
    expect(payload.apiFormat).toBe("chat-completions");
    expect(payload.requestBytes).toBe(requestBytes.byteLength);
    expect(payload.responseBody).toBe(SSE_TEXT);
    expect(payload.responseIsStreaming).toBe(true);
    expect(payload.responseBytes).toBe(responseBytes.byteLength);
    expect(fixture.rpc.emissions).toHaveLength(0);
  });

  it("decodes deflate and br request/response pairs the same way", async () => {
    const encodings = ["deflate", "br"] as const;
    const captures = await Promise.all(encodings.map((encoding) => runOpencodeGoPair(encoding)));
    for (const { fixture, payload, requestBytes, responseBytes } of captures) {
      expect(payload.requestBody).toEqual(CHAT_REQUEST_BODY);
      expect(payload.requestBody).toMatchObject({ model: OPENCODE_GO_MODEL.id });
      expect(payload.provider).toBe("openai");
      expect(payload.apiFormat).toBe("chat-completions");
      expect(payload.requestBytes).toBe(requestBytes.byteLength);
      expect(payload.responseBody).toBe(SSE_TEXT);
      expect(payload.responseIsStreaming).toBe(true);
      expect(payload.responseBytes).toBe(responseBytes.byteLength);
      expect(fixture.rpc.emissions).toHaveLength(0);
    }
  });

  it("posts the same payload as before for an unencoded request and response", async () => {
    const request = new Request(CHAT_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: PLAIN_REQUEST_TEXT,
    });
    const response = new Response(PLAIN_RESPONSE_TEXT, { status: 200 });
    const { payload } = await runSingleCapture({ request, response });
    expect(payload).toEqual({
      timestamp: payload.timestamp,
      sessionId: SESSION_ID,
      method: "POST",
      path: "/v1/chat/completions",
      source: "opencode",
      provider: "openai",
      apiFormat: "chat-completions",
      targetUrl: EXPECTED_TARGET_URL,
      requestHeaders: { "content-type": "application/json" },
      requestBody: { model: "gpt-4o", messages: [{ role: "user", content: "hi" }] },
      requestBytes: utf8Length(PLAIN_REQUEST_TEXT),
      responseStatus: 200,
      responseHeaders: {},
      responseBody: PLAIN_RESPONSE_TEXT,
      responseIsStreaming: false,
      responseBytes: utf8Length(PLAIN_RESPONSE_TEXT),
      timings: payload.timings,
    });
  });

  it("stores an already-decoded SSE response unchanged and emits no warning", async () => {
    const { request, bytes: requestBytes } = createEncodedRequest(
      OPENCODE_GO_URL,
      "gzip",
      JSON.stringify(CHAT_REQUEST_BODY),
    );
    const response = new Response(SSE_TEXT, {
      status: 200,
      headers: { "content-type": "text/event-stream", "content-encoding": "gzip" },
    });
    const { fixture, payload } = await runSingleCapture({
      setup: { providers: OPENCODE_GO_PROVIDERS, models: OPENCODE_GO_MODELS },
      model: OPENCODE_GO_MODEL,
      request,
      response,
    });
    expect(payload.requestBody).toEqual(CHAT_REQUEST_BODY);
    expect(payload.requestBody).toMatchObject({ model: OPENCODE_GO_MODEL.id });
    expect(payload.provider).toBe("openai");
    expect(payload.apiFormat).toBe("chat-completions");
    expect(payload.requestBytes).toBe(requestBytes.byteLength);
    expect(payload.responseBody).toBe(SSE_TEXT);
    expect(payload.responseIsStreaming).toBe(true);
    expect(payload.responseBytes).toBe(utf8Length(SSE_TEXT));
    expect(fixture.rpc.emissions).toHaveLength(0);
  });

  it("ignores an encoded title request before body work or ingest", async () => {
    const fixture = await startSetup();
    const { request } = createEncodedRequest(OPENCODE_GO_URL, "gzip", JSON.stringify(CHAT_REQUEST_BODY));
    const { response } = createEncodedSseResponse("gzip", SSE_TEXT);
    fixture.hooks.invokeRequest(createHookInput(SESSION_ID, "title", request));
    fixture.hooks.invokeResponse(createHookInput(SESSION_ID, "title", request, response));
    await settle();
    expect(fixture.fetch.ingestCalls()).toHaveLength(0);
    expect(fixture.rpc.emissions).toHaveLength(0);
  });
});
