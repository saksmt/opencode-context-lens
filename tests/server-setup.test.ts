import { describe, expect, it } from "bun:test";

import type { CaptureData } from "@contextio/core";

import type { Plugin } from "@opencode/plugin";
import type { Registration } from "@opencode/plugin/promise/registration";
import type { RpcDomain } from "@opencode/plugin/promise/rpc";
import type { SessionHttpRequest } from "@opencode/plugin/promise/session";

import type { Logger } from "../src/logger";
import type { WarningPayload } from "../src/rpc/contract";
import { ContextLensRpc } from "../src/rpc/contract";
import { setup } from "../src/server/setup";

const HEALTH_URL = "http://localhost:4041/health";
const CHAT_URL = "https://api.openai.com/v1/chat/completions?keep=yes&api_key=secret";
const EXPECTED_TARGET_URL = "https://api.openai.com/v1/chat/completions?keep=yes";
const PROXY_URL = "https://proxy.example.test/api/v1/completions";
const MODEL_REFERENCE = { id: "gpt-4o", providerID: "openai" };
const METADATA_MODEL = { id: "mystery-large", providerID: "mystery" };
const noop = (): void => undefined;
const SILENT_LOGGER: Logger = { debug: noop, info: noop, warn: noop, error: noop };
const successResponse = (): Response => new Response("{}", { status: 200 });
interface HookInput {
  sessionID: string;
  agent: string;
  model: { id: string; providerID: string };
  kind: SessionHttpRequest["kind"];
  request: Request;
  response?: Response;
}
interface RecordedCall {
  url: string;
  body: string | null;
}
type HookCallback = (input: HookInput) => void | Promise<void>;
interface StartOptions {
  pluginOptions?: Record<string, unknown>;
  providers?: readonly unknown[];
  models?: readonly unknown[];
  healthStatus?: number;
  ingestResponder?: (call: RecordedCall) => Response | Promise<Response>;
  failingDisposals?: readonly string[];
}
interface SetupFixture {
  cleanup: Plugin.Cleanup;
  hooks: ReturnType<typeof createFakeSession>;
  rpc: ReturnType<typeof createFakeRpc>;
  fetch: ReturnType<typeof createFakeFetch>;
  disposalOrder: string[];
}

function createFakeRpc(disposalOrder: string[]) {
  const emissions: { name: string; payload: WarningPayload }[] = [];
  let registeredDefinition: unknown;
  const registration = {
    events: {
      emit: (name: string, payload: WarningPayload): Promise<void> => {
        emissions.push({ name, payload });
        return Promise.resolve();
      },
    },
    dispose: (): Promise<void> => {
      disposalOrder.push("rpc");
      return Promise.resolve();
    },
  };
  const rpc = {
    register: (definition: unknown): Promise<typeof registration> => {
      registeredDefinition = definition;
      return Promise.resolve(registration);
    },
  } as unknown as RpcDomain;
  return { domain: rpc, registeredDefinition: () => registeredDefinition, emissions };
}

function requireCallback(callback: HookCallback | undefined, name: string): HookCallback {
  if (callback === undefined) {
    throw new Error(`no ${name} hook was registered`);
  }
  return callback;
}

function createFakeSession(disposalOrder: string[], failingDisposals: readonly string[]) {
  const registeredNames: string[] = [];
  let requestCallback: HookCallback | undefined;
  let responseCallback: HookCallback | undefined;
  return {
    hook: (name: string, callback: HookCallback) => {
      registeredNames.push(name);
      if (name === "http.request") {
        requestCallback = callback;
      } else {
        responseCallback = callback;
      }
      return Promise.resolve<Registration>({
        dispose: (): Promise<void> => {
          disposalOrder.push(name);
          if (failingDisposals.includes(name)) {
            return Promise.reject(new Error(`${name} disposal failed`));
          }
          return Promise.resolve();
        },
      });
    },
    registeredNames: () => registeredNames,
    invokeRequest: (input: HookInput) => requireCallback(requestCallback, "http.request")(input),
    invokeResponse: (input: HookInput) => requireCallback(responseCallback, "http.response")(input),
  };
}

function createFakeFetch(options: StartOptions) {
  const calls: RecordedCall[] = [];
  const healthStatus = options.healthStatus ?? 200;
  const ingestResponder = options.ingestResponder ?? (() => new Response(null, { status: 200 }));
  const fetchImpl: typeof fetch = async (input, init) => {
    let url: string;
    if (input instanceof Request) {
      ({ url } = input);
    } else {
      url = input.toString();
    }
    const rawBody = init?.body;
    let body: string | null = null;
    if (typeof rawBody === "string") {
      body = rawBody;
    }
    const call: RecordedCall = { url, body };
    calls.push(call);
    if (url.includes("/health")) {
      return new Response(null, { status: healthStatus });
    }
    const response = await ingestResponder(call);
    return response;
  };
  return { fetchImpl, calls, ingestCalls: () => calls.filter((call) => call.url.includes("/api/ingest")) };
}

async function startSetup(options: StartOptions = {}): Promise<SetupFixture> {
  const disposalOrder: string[] = [];
  const rpc = createFakeRpc(disposalOrder);
  const hooks = createFakeSession(disposalOrder, options.failingDisposals ?? []);
  const fetchStub = createFakeFetch(options);
  const context = {
    options: options.pluginOptions ?? { enabled: true },
    rpc: rpc.domain,
    provider: { list: async () => ({ data: options.providers ?? [] }) },
    model: { list: async () => ({ data: options.models ?? [] }) },
    session: { hook: hooks.hook },
  } as unknown as Plugin.Context;
  const cleanup = await setup(context, { fetchImpl: fetchStub.fetchImpl, logger: SILENT_LOGGER });
  return { cleanup, hooks, rpc, fetch: fetchStub, disposalOrder };
}

function createHookInput(
  sessionID: string,
  kind: SessionHttpRequest["kind"],
  request: Request,
  response?: Response,
  model: { id: string; providerID: string } = MODEL_REFERENCE,
): HookInput {
  return { sessionID, agent: "build", model, kind, request, response };
}

async function waitFor(condition: () => boolean, deadline = Date.now() + 2000): Promise<void> {
  if (condition()) {
    return;
  }
  if (Date.now() >= deadline) {
    throw new Error("timed out waiting for the expected condition");
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 1));
  await waitFor(condition, deadline);
}

function parseIngestPayload(body: string | null): CaptureData {
  if (body === null) {
    throw new Error("expected an ingest call with a JSON body");
  }
  return JSON.parse(body) as CaptureData;
}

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
