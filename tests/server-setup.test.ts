import { describe, expect, it } from "bun:test";

import type { CaptureData } from "@contextio/core";

import { ContextLensRpc } from "../src/rpc/contract";
import {
  CHAT_URL,
  createHookInput,
  EXPECTED_TARGET_URL,
  HEALTH_URL,
  parseIngestPayload,
  startSetup,
  successResponse,
  waitFor,
} from "./server-setup-fixture";

const PROXY_URL = "https://proxy.example.test/api/v1/completions";
const METADATA_MODEL = { id: "mystery-large", providerID: "mystery" };

async function captureWithMetadata(
  providers: readonly unknown[],
  models: readonly unknown[],
): Promise<CaptureData> {
  const fixture = await startSetup({ providers, models });
  const request = new Request(PROXY_URL, { method: "POST", body: JSON.stringify({ prompt: "hello" }) });
  fixture.hooks.invokeRequest(createHookInput("ses_meta", "primary", request, undefined, METADATA_MODEL));
  fixture.hooks.invokeResponse(
    createHookInput("ses_meta", "primary", request, successResponse(), METADATA_MODEL),
  );
  await waitFor(() => fixture.fetch.ingestCalls().length > 0);
  return parseIngestPayload(fixture.fetch.ingestCalls()[0]?.body ?? null);
}

describe("setup", () => {
  it("warns once and registers no capture hooks when capture cannot start", async () => {
    const invalid = await startSetup({ pluginOptions: { enabled: "yes" } });
    expect(invalid.hooks.registeredNames()).toEqual([]);
    expect(invalid.fetch.calls).toEqual([]);
    expect(invalid.rpc.emissions.map((emission) => emission.payload.message)).toEqual([
      'context-lens capture disabled: option "enabled" must be a boolean.',
    ]);

    const disabled = await startSetup({ pluginOptions: {} });
    expect(disabled.hooks.registeredNames()).toEqual([]);
    expect(disabled.fetch.calls).toEqual([]);
    expect(disabled.rpc.emissions).toEqual([]);

    const unhealthy = await startSetup({ healthStatus: 500 });
    expect(unhealthy.hooks.registeredNames()).toEqual([]);
    expect(unhealthy.fetch.calls.map((call) => call.url)).toEqual([HEALTH_URL]);
    expect(unhealthy.rpc.emissions.map((emission) => emission.payload.message)).toEqual([
      `context-lens capture disabled until reload: health check at ${HEALTH_URL} failed (HTTP 500).`,
    ]);
  });

  it("warns about the reserved privacy fallback and still starts capture", async () => {
    const fixture = await startSetup({ pluginOptions: { enabled: true, privacy: "context-lens-redact" } });
    expect(fixture.rpc.emissions.map((emission) => emission.payload.variant)).toEqual(["warning"]);
    expect(fixture.hooks.registeredNames()).toEqual(["http.request", "http.response"]);
  });

  it("registers the rpc contract and both hooks and posts a sanitized primary capture", async () => {
    const fixture = await startSetup({
      providers: [{ id: "openai", package: "openai", canonical: "openai" }],
      models: [{ id: "gpt-4o", providerID: "openai", package: "openai" }],
    });
    expect(fixture.rpc.registeredDefinition()).toBe(ContextLensRpc);
    expect(fixture.hooks.registeredNames()).toEqual(["http.request", "http.response"]);

    const request = new Request(CHAT_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer sk-secret", "x-keep": "kept" },
      body: JSON.stringify({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] }),
    });
    const response = new Response('{"id":"resp_1"}', { status: 200 });
    fixture.hooks.invokeRequest(createHookInput("ses_primary", "primary", request));
    fixture.hooks.invokeResponse(createHookInput("ses_primary", "primary", request, response));
    await waitFor(() => fixture.fetch.ingestCalls().length === 1);

    const payload = parseIngestPayload(fixture.fetch.ingestCalls()[0]?.body ?? null);
    expect(payload.sessionId).toBe("ses_primary");
    expect(payload.provider).toBe("openai");
    expect(payload.apiFormat).toBe("chat-completions");
    expect(payload.targetUrl).toBe(EXPECTED_TARGET_URL);
    expect(payload.requestHeaders.authorization).toBeUndefined();
    expect(payload.requestHeaders["x-keep"]).toBe("kept");
    expect(payload.requestBody).toEqual({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] });
    expect(payload.responseStatus).toBe(200);
    expect(payload.responseBody).toBe('{"id":"resp_1"}');

    const titleRequest = new Request(CHAT_URL, { method: "POST", body: "{}" });
    fixture.hooks.invokeRequest(createHookInput("ses_primary", "title", titleRequest));
    fixture.hooks.invokeResponse(createHookInput("ses_primary", "title", titleRequest, successResponse()));
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(fixture.fetch.ingestCalls()).toHaveLength(1);
  });

  it("classifies from the model package, then the provider package, then the canonical id", async () => {
    const fromModelPackage = await captureWithMetadata(
      [{ id: "mystery", package: "anthropic", canonical: "anthropic" }],
      [{ id: "mystery-large", providerID: "mystery", package: "openai" }],
    );
    expect(fromModelPackage.provider).toBe("openai");
    expect(fromModelPackage.apiFormat).toBe("chat-completions");

    const fromProviderPackage = await captureWithMetadata(
      [{ id: "mystery", package: "anthropic" }],
      [{ id: "mystery-large", providerID: "mystery" }],
    );
    expect(fromProviderPackage.provider).toBe("anthropic");
    expect(fromProviderPackage.apiFormat).toBe("anthropic-messages");

    const fromCanonicalId = await captureWithMetadata(
      [{ id: "mystery", package: "mystery-sdk", canonical: "anthropic" }],
      [{ id: "mystery-large", providerID: "mystery" }],
    );
    expect(fromCanonicalId.provider).toBe("anthropic");
    expect(fromCanonicalId.apiFormat).toBe("anthropic-messages");
  });

  it("disables only the failing session, warns once, and keeps other sessions capturing", async () => {
    const fixture = await startSetup({
      ingestResponder: (call) => {
        if (parseIngestPayload(call.body).sessionId === "ses_bad") {
          return new Response("busy", { status: 503 });
        }
        return new Response(null, { status: 200 });
      },
    });
    const firstBad = new Request(CHAT_URL, { method: "POST", body: "{}" });
    fixture.hooks.invokeRequest(createHookInput("ses_bad", "primary", firstBad));
    fixture.hooks.invokeResponse(createHookInput("ses_bad", "primary", firstBad, successResponse()));
    await waitFor(() => fixture.rpc.emissions.length === 1);
    expect(fixture.fetch.ingestCalls()).toHaveLength(2);
    expect(fixture.rpc.emissions[0]?.payload.sessionID).toBe("ses_bad");
    expect(fixture.rpc.emissions[0]?.payload.message).toContain("disabled for session ses_bad");
    const secondBad = new Request(CHAT_URL, { method: "POST", body: "{}" });
    fixture.hooks.invokeRequest(createHookInput("ses_bad", "primary", secondBad));
    fixture.hooks.invokeResponse(createHookInput("ses_bad", "primary", secondBad, successResponse()));
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(fixture.fetch.ingestCalls()).toHaveLength(2);
    expect(fixture.rpc.emissions).toHaveLength(1);
    const good = new Request(CHAT_URL, { method: "POST", body: "{}" });
    fixture.hooks.invokeRequest(createHookInput("ses_good", "primary", good));
    fixture.hooks.invokeResponse(createHookInput("ses_good", "primary", good, successResponse()));
    await waitFor(() => fixture.fetch.ingestCalls().length === 3);
    expect(parseIngestPayload(fixture.fetch.ingestCalls()[2]?.body ?? null).sessionId).toBe("ses_good");
    expect(fixture.rpc.emissions).toHaveLength(1);
  });

  it("returns from the response hook before a slow ingest settles", async () => {
    let releaseIngest: () => void = () => undefined;
    let ingestStarted = false;
    let ingestFinished = false;
    const fixture = await startSetup({
      ingestResponder: () => {
        ingestStarted = true;
        return new Promise<Response>((resolve) => {
          releaseIngest = () => {
            ingestFinished = true;
            resolve(new Response(null, { status: 200 }));
          };
        });
      },
    });
    const request = new Request(CHAT_URL, { method: "POST", body: "{}" });
    fixture.hooks.invokeRequest(createHookInput("ses_slow", "primary", request));
    const hookReturn = Promise.resolve(
      fixture.hooks.invokeResponse(createHookInput("ses_slow", "primary", request, successResponse())),
    ).then(() => "returned" as const);
    const outcome = await Promise.race([
      hookReturn,
      new Promise<"slow">((resolve) => setTimeout(() => resolve("slow"), 250)),
    ]);
    expect(outcome).toBe("returned");
    await waitFor(() => ingestStarted);
    expect(ingestFinished).toBe(false);
    releaseIngest();
    await waitFor(() => ingestFinished);
  });

  it("cleanup disposes both hooks and then the rpc registration, swallowing failures", async () => {
    const fixture = await startSetup({ failingDisposals: ["http.request"] });
    await fixture.cleanup();
    expect(fixture.disposalOrder).toEqual(["http.request", "http.response", "rpc"]);
  });
});
