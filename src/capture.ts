import type { CaptureData, JsonObject, JsonValue } from "@contextio/core";

import type { SessionClassifier } from "@/classify";
import type { CompletedObservation, RequestSnapshot, ResponseSnapshot } from "@/pairing";
import type { PrivacyMode } from "@/privacy";
import { mapSessionId } from "@/session";

const CAPTURE_SOURCE = "opencode";
const TIMING_KEYS = {
  send: "send_ms",
  wait: "wait_ms",
  receive: "receive_ms",
  total: "total_ms",
} as const;

export interface AssembleOptions {
  privacy: PrivacyMode;
  classifier: SessionClassifier;
  providerPackage?: string;
  modelPackage?: string;
  canonical?: string;
}

export interface CaptureAssembler {
  assemble: (observation: CompletedObservation, options: AssembleOptions) => CaptureData;
}

export const CaptureAssembler = {
  create(): CaptureAssembler {
    return new DefaultCaptureAssembler();
  },
};

class DefaultCaptureAssembler implements CaptureAssembler {
  assemble(observation: CompletedObservation, options: AssembleOptions): CaptureData {
    const { request, response, metadata } = observation;
    const requestBody = parseRequestBody(request.bodyText);
    const format = options.classifier.classify({
      url: request.url,
      headers: request.headers,
      providerID: metadata.model.providerID,
      modelID: metadata.model.id,
      requestBody,
      providerPackage: options.providerPackage,
      modelPackage: options.modelPackage,
      canonical: options.canonical,
    });
    return {
      timestamp: request.startedAt,
      sessionId: mapSessionId(metadata.sessionID, metadata.kind),
      method: request.method,
      path: resolvePathname(request.url),
      source: CAPTURE_SOURCE,
      provider: format?.provider ?? "unknown",
      apiFormat: format?.apiFormat ?? "unknown",
      targetUrl: options.privacy.sanitizeUrl(request.url),
      requestHeaders: options.privacy.sanitizeHeaders(request.headers),
      requestBody,
      requestBytes: request.bodyBytes,
      responseStatus: response.status,
      responseHeaders: options.privacy.sanitizeHeaders(response.headers),
      responseBody: response.bodyText,
      responseIsStreaming: isStreamingResponse(response.headers, response.bodyText),
      responseBytes: response.bodyBytes,
      timings: computeTimings(request, response),
    };
  }
}

function parseRequestBody(bodyText: string): JsonValue | null {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (!isJsonObject(parsed)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolvePathname(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

function isStreamingResponse(headers: Readonly<Record<string, string>>, bodyText: string): boolean {
  const contentType = findHeader(headers, "content-type") ?? "";
  if (contentType.toLowerCase().includes("text/event-stream")) {
    return true;
  }
  return bodyText.startsWith("event:") || bodyText.startsWith("data:");
}

function findHeader(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [headerName, value] of Object.entries(headers)) {
    if (headerName.toLowerCase() === target) {
      return value;
    }
  }
  return undefined;
}

function computeTimings(request: RequestSnapshot, response: ResponseSnapshot): CaptureData["timings"] {
  return {
    [TIMING_KEYS.send]: 0,
    [TIMING_KEYS.wait]: elapsedMilliseconds(request.startedMonotonicMs, response.headerMonotonicMs),
    [TIMING_KEYS.receive]: elapsedMilliseconds(response.headerMonotonicMs, response.completedMonotonicMs),
    [TIMING_KEYS.total]: elapsedMilliseconds(request.startedMonotonicMs, response.completedMonotonicMs),
  };
}

function elapsedMilliseconds(fromMs: number, toMs: number): number {
  return Math.max(0, Math.round(toMs - fromMs));
}
