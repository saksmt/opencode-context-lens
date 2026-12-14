import type { CaptureData } from "@contextio/core";

import type { Plugin } from "@opencode/plugin";
import type { Registration } from "@opencode/plugin/promise/registration";
import type { RpcDomain } from "@opencode/plugin/promise/rpc";
import type { SessionHttpRequest } from "@opencode/plugin/promise/session";

import type { Logger } from "../src/logger";
import type { WarningPayload } from "../src/rpc/contract";
import { setup } from "../src/server/setup";

export const HEALTH_URL = "http://localhost:4041/health";
export const CHAT_URL = "https://api.openai.com/v1/chat/completions?keep=yes&api_key=secret";
export const EXPECTED_TARGET_URL = "https://api.openai.com/v1/chat/completions?keep=yes";
export const MODEL_REFERENCE = { id: "gpt-4o", providerID: "openai" };
const noop = (): void => undefined;
const SILENT_LOGGER: Logger = { debug: noop, info: noop, warn: noop, error: noop };
export const successResponse = (): Response => new Response("{}", { status: 200 });

export interface HookInput {
  sessionID: string;
  agent: string;
  model: { id: string; providerID: string };
  kind: SessionHttpRequest["kind"];
  request: Request;
  response?: Response;
}
export interface RecordedCall {
  url: string;
  body: string | null;
}
type HookCallback = (input: HookInput) => void | Promise<void>;
export interface StartOptions {
  pluginOptions?: Record<string, unknown>;
  providers?: readonly unknown[];
  models?: readonly unknown[];
  healthStatus?: number;
  ingestResponder?: (call: RecordedCall) => Response | Promise<Response>;
  failingDisposals?: readonly string[];
}
export interface SetupFixture {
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

export async function startSetup(options: StartOptions = {}): Promise<SetupFixture> {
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

export function createHookInput(
  sessionID: string,
  kind: SessionHttpRequest["kind"],
  request: Request,
  response?: Response,
  model: { id: string; providerID: string } = MODEL_REFERENCE,
): HookInput {
  return { sessionID, agent: "build", model, kind, request, response };
}

export async function waitFor(condition: () => boolean, deadline = Date.now() + 2000): Promise<void> {
  if (condition()) {
    return;
  }
  if (Date.now() >= deadline) {
    throw new Error("timed out waiting for the expected condition");
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 1));
  await waitFor(condition, deadline);
}

export function parseIngestPayload(body: string | null): CaptureData {
  if (body === null) {
    throw new Error("expected an ingest call with a JSON body");
  }
  return JSON.parse(body) as CaptureData;
}
