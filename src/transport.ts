import { setTimeout as delay } from "node:timers/promises";
import type { CaptureData } from "@contextio/core";

const DEFAULT_INGEST_TIMEOUT_MS = 5000;
const DEFAULT_HEALTH_TIMEOUT_MS = 2000;
const HTTP_STATUS_TOO_MANY_REQUESTS = 429;
const HTTP_STATUS_SERVER_ERROR_MINIMUM = 500;
const HTTP_STATUS_SERVER_ERROR_MAXIMUM = 599;
const TIMEOUT_MARKER = Symbol("request timeout");

export const ContextLensFailureReason = {
  timeout: "timeout",
  networkError: "network error",
  payloadSerializationFailed: "payload serialization failed",
  httpStatus: "HTTP",
} as const;

export type ContextLensFailureReason =
  (typeof ContextLensFailureReason)[keyof typeof ContextLensFailureReason];

export type ContextLensResult = { ok: true } | { ok: false; reason: string };

export interface ContextLensClientOptions {
  ingestUrl: string;
  healthUrl: string;
  fetchImpl?: typeof fetch;
  ingestTimeoutMs?: number;
  healthTimeoutMs?: number;
}

export interface ContextLensClient {
  send: (payload: CaptureData) => Promise<ContextLensResult>;
  checkHealth: () => Promise<ContextLensResult>;
}

export const ContextLensClient = {
  create(options: ContextLensClientOptions): ContextLensClient {
    return new HttpContextLensClient(options);
  },
};

type RequestFailure =
  | {
      ok: false;
      reason: typeof ContextLensFailureReason.timeout | typeof ContextLensFailureReason.networkError;
    }
  | { ok: false; reason: typeof ContextLensFailureReason.httpStatus; status: number };

type RequestOutcome = { ok: true } | RequestFailure;

class HttpContextLensClient implements ContextLensClient {
  private readonly ingestUrl: string;
  private readonly healthUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly ingestTimeoutMs: number;
  private readonly healthTimeoutMs: number;

  constructor(options: ContextLensClientOptions) {
    this.ingestUrl = options.ingestUrl;
    this.healthUrl = options.healthUrl;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.ingestTimeoutMs = options.ingestTimeoutMs ?? DEFAULT_INGEST_TIMEOUT_MS;
    this.healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  }

  async send(payload: CaptureData): Promise<ContextLensResult> {
    const body = serializePayload(payload);
    if (body === undefined) {
      return { ok: false, reason: ContextLensFailureReason.payloadSerializationFailed };
    }
    const init: RequestInit = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      redirect: "manual",
    };
    const firstAttempt = await this.request(this.ingestUrl, init, this.ingestTimeoutMs);
    if (firstAttempt.ok || !isRetryableFailure(firstAttempt)) {
      return toResult(firstAttempt);
    }
    const secondAttempt = await this.request(this.ingestUrl, init, this.ingestTimeoutMs);
    return toResult(secondAttempt);
  }

  async checkHealth(): Promise<ContextLensResult> {
    const init: RequestInit = { method: "GET", redirect: "manual" };
    const outcome = await this.request(this.healthUrl, init, this.healthTimeoutMs);
    return toResult(outcome);
  }

  private async request(url: string, init: RequestInit, timeoutMs: number): Promise<RequestOutcome> {
    const controller = new AbortController();
    try {
      const raced = await Promise.race([
        this.fetchImpl(url, { ...init, signal: controller.signal }),
        delay(timeoutMs, TIMEOUT_MARKER, { signal: controller.signal }),
      ]);
      // Only the timeout delay resolves with the marker, never the fetch.
      if (raced === TIMEOUT_MARKER) {
        return { ok: false, reason: ContextLensFailureReason.timeout };
      }
      await raced.body?.cancel().catch(() => undefined);
      if (raced.ok) {
        return { ok: true };
      }
      return { ok: false, reason: ContextLensFailureReason.httpStatus, status: raced.status };
    } catch {
      return { ok: false, reason: ContextLensFailureReason.networkError };
    } finally {
      controller.abort();
    }
  }
}

function serializePayload(payload: CaptureData): string | undefined {
  try {
    return JSON.stringify(payload);
  } catch {
    return undefined;
  }
}

function isRetryableFailure(failure: RequestFailure): boolean {
  if (failure.reason !== ContextLensFailureReason.httpStatus) {
    return true;
  }
  return (
    failure.status === HTTP_STATUS_TOO_MANY_REQUESTS ||
    (failure.status >= HTTP_STATUS_SERVER_ERROR_MINIMUM && failure.status <= HTTP_STATUS_SERVER_ERROR_MAXIMUM)
  );
}

function toResult(outcome: RequestOutcome): ContextLensResult {
  if (outcome.ok) {
    return outcome;
  }
  if (outcome.reason === ContextLensFailureReason.httpStatus) {
    return { ok: false, reason: `${ContextLensFailureReason.httpStatus} ${outcome.status}` };
  }
  return { ok: false, reason: outcome.reason };
}
