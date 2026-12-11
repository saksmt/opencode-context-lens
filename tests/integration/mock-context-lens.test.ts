import { describe, expect, it } from "bun:test";

import type { CaptureData } from "@contextio/core";

import { MockContextLens } from "./mock-context-lens";

const TIMING_KEYS = ["send_ms", "wait_ms", "receive_ms", "total_ms"] as const;

function createCapture(sessionId: string): CaptureData {
  return {
    timestamp: "2026-12-09T00:00:00.000Z",
    sessionId,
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

async function postCapture(url: string, body: string): Promise<number> {
  const response = await fetch(`${url}/api/ingest`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
  return response.status;
}

describe("MockContextLens", () => {
  it("serves health and records ingest payloads in insertion order", async () => {
    const mock = MockContextLens.start();
    try {
      const health = await fetch(`${mock.url}/health`);
      expect(health.status).toBe(200);

      const malformedStatus = await postCapture(mock.url, "{not json");
      expect(malformedStatus).toBe(400);

      const first = createCapture("session-1");
      const firstStatus = await postCapture(mock.url, JSON.stringify(first));
      expect(firstStatus).toBe(200);

      const second = createCapture("session-2");
      const secondStatus = await postCapture(mock.url, JSON.stringify(second));
      expect(secondStatus).toBe(200);

      expect(mock.captures).toEqual([first, second]);
    } finally {
      await mock.stop();
    }
  });
});
