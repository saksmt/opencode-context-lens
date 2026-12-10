import { describe, expect, it } from "bun:test";

import type { CaptureData } from "@contextio/core";

import type { AssembleOptions } from "../src/capture";
import { CaptureAssembler } from "../src/capture";
import type { ClassifierInput, SessionClassifier, SessionFormat } from "../src/classify";
import type { CompletedObservation } from "../src/pairing";
import { PrivacyMode } from "../src/privacy";

const REQUEST_URL = "http://user:pass@provider.local/v1/messages?api_key=secret&verbose=1";
const EXPECTED_TARGET_URL = "http://provider.local/v1/messages?verbose=1";
const REQUEST_STARTED_AT = "2026-06-01T12:00:00.000Z";
const REQUEST_STARTED_MONOTONIC_MS = 1000;
const RESPONSE_HEADER_MONOTONIC_MS = 1120;
const RESPONSE_COMPLETED_MONOTONIC_MS = 1300;
const REQUEST_BODY_TEXT = '{"model":"claude-sonnet-4-5","stream":true}';
const REQUEST_BODY_JSON = { model: "claude-sonnet-4-5", stream: true };
const REQUEST_BODY_BYTES = 96;
const RESPONSE_BODY_TEXT = '{"id":"msg_1","content":[]}';
const RESPONSE_BODY_BYTES = 64;
const TIMING_KEYS = {
  send: "send_ms",
  wait: "wait_ms",
  receive: "receive_ms",
  total: "total_ms",
} as const;

function createObservation(): CompletedObservation {
  return {
    request: {
      url: REQUEST_URL,
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer request-secret",
      },
      bodyText: REQUEST_BODY_TEXT,
      bodyBytes: REQUEST_BODY_BYTES,
      startedAt: REQUEST_STARTED_AT,
      startedMonotonicMs: REQUEST_STARTED_MONOTONIC_MS,
    },
    response: {
      status: 201,
      headers: {
        "content-type": "application/json",
        "set-cookie": "session=response-secret",
      },
      bodyText: RESPONSE_BODY_TEXT,
      bodyBytes: RESPONSE_BODY_BYTES,
      headerMonotonicMs: RESPONSE_HEADER_MONOTONIC_MS,
      completedMonotonicMs: RESPONSE_COMPLETED_MONOTONIC_MS,
    },
    metadata: {
      sessionID: "ses_capture",
      kind: "compaction",
      model: { id: "claude-sonnet-4-5", providerID: "anthropic" },
    },
  };
}

function createTimings(
  sendMilliseconds: number,
  waitMilliseconds: number,
  receiveMilliseconds: number,
  totalMilliseconds: number,
): CaptureData["timings"] {
  return {
    [TIMING_KEYS.send]: sendMilliseconds,
    [TIMING_KEYS.wait]: waitMilliseconds,
    [TIMING_KEYS.receive]: receiveMilliseconds,
    [TIMING_KEYS.total]: totalMilliseconds,
  };
}

function createTaggingPrivacy(): PrivacyMode {
  return {
    sanitizeHeaders: (headers) =>
      Object.fromEntries(
        Object.entries(headers).map(([name, value]): [string, string] => [name, `tagged:${value}`]),
      ),
    sanitizeUrl: (url) => `tagged:${url}`,
    displayUrl: (url) => `tagged:${url}`,
  };
}

function createRecordingClassifier(result: SessionFormat | null): {
  classifier: SessionClassifier;
  inputs: ClassifierInput[];
} {
  const inputs: ClassifierInput[] = [];
  return {
    inputs,
    classifier: {
      classify(input: ClassifierInput): SessionFormat | null {
        inputs.push(input);
        return result;
      },
    },
  };
}

function createOptions(overrides: Partial<AssembleOptions> = {}): AssembleOptions {
  return {
    privacy: PrivacyMode.create("strip-auth"),
    classifier: { classify: () => null },
    ...overrides,
  };
}

function unwrapInput(inputs: ClassifierInput[]): ClassifierInput {
  const [input] = inputs;
  if (input === undefined || inputs.length !== 1) {
    throw new Error(`expected exactly one classifier input, got ${inputs.length}`);
  }
  return input;
}

describe("CaptureAssembler", () => {
  it("fills every payload field from a completed observation", () => {
    const observation = createObservation();
    const payload = CaptureAssembler.create().assemble(
      observation,
      createOptions({
        classifier: { classify: () => ({ provider: "anthropic", apiFormat: "anthropic-messages" }) },
      }),
    );

    expect(payload).toEqual({
      timestamp: REQUEST_STARTED_AT,
      sessionId: "ses_capture:compaction",
      method: "POST",
      path: "/v1/messages",
      source: "opencode",
      provider: "anthropic",
      apiFormat: "anthropic-messages",
      targetUrl: EXPECTED_TARGET_URL,
      requestHeaders: { "content-type": "application/json" },
      requestBody: REQUEST_BODY_JSON,
      requestBytes: REQUEST_BODY_BYTES,
      responseStatus: 201,
      responseHeaders: { "content-type": "application/json" },
      responseBody: RESPONSE_BODY_TEXT,
      responseIsStreaming: false,
      responseBytes: RESPONSE_BODY_BYTES,
      timings: createTimings(0, 120, 180, 300),
    });
    expect(new Date(payload.timestamp).toISOString()).toBe(payload.timestamp);
    expect(payload.path).not.toContain("?");
  });

  it("maps the session id by request kind", () => {
    const assembler = CaptureAssembler.create();
    const primary = createObservation();
    primary.metadata.kind = "primary";
    const generate = createObservation();
    generate.metadata.kind = "generate";

    expect(assembler.assemble(primary, createOptions()).sessionId).toBe("ses_capture");
    expect(assembler.assemble(generate, createOptions()).sessionId).toBe("ses_capture:generate");
  });

  it("clamps inverted monotonic timings to zero", () => {
    const observation = createObservation();
    observation.response.headerMonotonicMs = 900;
    observation.response.completedMonotonicMs = 800;

    const payload = CaptureAssembler.create().assemble(observation, createOptions());

    expect(payload.timings).toEqual(createTimings(0, 0, 0, 0));
  });

  it("rounds fractional monotonic durations to integers", () => {
    const observation = createObservation();
    observation.response.headerMonotonicMs = 1010.6;
    observation.response.completedMonotonicMs = 1011.4;

    const payload = CaptureAssembler.create().assemble(observation, createOptions());

    expect(payload.timings).toEqual(createTimings(0, 11, 1, 11));
  });

  it("applies the injected privacy mode without changing bodies", () => {
    const observation = createObservation();
    const payload = CaptureAssembler.create().assemble(
      observation,
      createOptions({ privacy: createTaggingPrivacy() }),
    );

    expect(payload.targetUrl).toBe(`tagged:${REQUEST_URL}`);
    expect(payload.requestHeaders).toEqual({
      "content-type": "tagged:application/json",
      authorization: "tagged:Bearer request-secret",
    });
    expect(payload.responseHeaders).toEqual({
      "content-type": "tagged:application/json",
      "set-cookie": "tagged:session=response-secret",
    });
    expect(payload.requestBody).toEqual(REQUEST_BODY_JSON);
    expect(payload.responseBody).toBe(RESPONSE_BODY_TEXT);
  });

  it("leaves the observation and its snapshots unmodified", () => {
    const observation = createObservation();
    const expected = structuredClone(observation);
    const assembler = CaptureAssembler.create();

    assembler.assemble(observation, createOptions());
    assembler.assemble(observation, createOptions({ privacy: createTaggingPrivacy() }));

    expect(observation).toEqual(expected);
    expect(observation.request.headers.authorization).toBe("Bearer request-secret");
  });

  it("nulls array, primitive, and malformed request bodies", () => {
    const assembler = CaptureAssembler.create();
    for (const bodyText of ["[1,2,3]", "null", '"just a string"', "42", "definitely not json", ""]) {
      const observation = createObservation();
      observation.request.bodyText = bodyText;

      expect(assembler.assemble(observation, createOptions()).requestBody).toBeNull();
    }
  });

  it("reads byte counts from the snapshots instead of the body strings", () => {
    const observation = createObservation();
    observation.request.bodyText = "short";
    observation.response.bodyText = "short response";

    const payload = CaptureAssembler.create().assemble(observation, createOptions());

    expect(payload.requestBytes).toBe(REQUEST_BODY_BYTES);
    expect(payload.responseBytes).toBe(RESPONSE_BODY_BYTES);
    expect(payload.requestBytes).not.toBe(observation.request.bodyText.length);
    expect(payload.responseBytes).not.toBe(observation.response.bodyText.length);
  });

  it("flags streaming for an SSE content type regardless of body text", () => {
    const observation = createObservation();
    observation.response.headers = { "Content-Type": "Text/Event-Stream; charset=utf-8" };
    observation.response.bodyText = "{}";

    const payload = CaptureAssembler.create().assemble(observation, createOptions());

    expect(payload.responseIsStreaming).toBe(true);
  });

  it("flags streaming when the body begins with an SSE line", () => {
    const assembler = CaptureAssembler.create();
    const dataEvent = createObservation();
    dataEvent.response.bodyText = 'data: {"type":"message_start"}\n\n';
    const namedEvent = createObservation();
    namedEvent.response.bodyText = "event: message\ndata: {}\n\n";

    expect(assembler.assemble(dataEvent, createOptions()).responseIsStreaming).toBe(true);
    expect(assembler.assemble(namedEvent, createOptions()).responseIsStreaming).toBe(true);
  });

  it("does not flag an ordinary JSON response as streaming", () => {
    const payload = CaptureAssembler.create().assemble(createObservation(), createOptions());

    expect(payload.responseIsStreaming).toBe(false);
  });

  it("passes package metadata and raw request data to the injected classifier", () => {
    const observation = createObservation();
    const recorder = createRecordingClassifier({ provider: "openai", apiFormat: "responses" });
    const payload = CaptureAssembler.create().assemble(
      observation,
      createOptions({
        classifier: recorder.classifier,
        providerPackage: "@opencode/ai/providers/openai",
        modelPackage: "openai",
        canonical: "openai",
      }),
    );

    const input = unwrapInput(recorder.inputs);
    expect(input.url).toBe(REQUEST_URL);
    expect(input.headers).toEqual(observation.request.headers);
    expect(input.headers.authorization).toBe("Bearer request-secret");
    expect(input.providerID).toBe("anthropic");
    expect(input.modelID).toBe("claude-sonnet-4-5");
    expect(input.requestBody).toEqual(REQUEST_BODY_JSON);
    expect(input.providerPackage).toBe("@opencode/ai/providers/openai");
    expect(input.modelPackage).toBe("openai");
    expect(input.canonical).toBe("openai");
    expect(payload.provider).toBe("openai");
    expect(payload.apiFormat).toBe("responses");
    expect(payload.requestHeaders.authorization).toBeUndefined();
  });

  it("falls back to unknown when the classifier declines", () => {
    const payload = CaptureAssembler.create().assemble(
      createObservation(),
      createOptions({ classifier: { classify: () => null } }),
    );

    expect(payload.provider).toBe("unknown");
    expect(payload.apiFormat).toBe("unknown");
  });
});
