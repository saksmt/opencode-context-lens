import { describe, expect, it } from "bun:test";

import type { CompletedObservation, ObservationMetadata } from "../src/pairing";
import { RequestObserver } from "../src/pairing";
import type { SessionKind } from "../src/session";

const SETTLE_MS = 50;
const REQUEST_URL = "http://provider.local/v1/messages";
const CHUNK_SIZE = 1024;

interface Recorder {
  observations: CompletedObservation[];
  onComplete: (observation: CompletedObservation) => void;
}

function createRecorder(): Recorder {
  const observations: CompletedObservation[] = [];
  return {
    observations,
    onComplete: (observation) => {
      observations.push(observation);
    },
  };
}

function createMetadata(sessionID: string, kind: SessionKind = "primary"): ObservationMetadata {
  return {
    sessionID,
    kind,
    model: { id: "claude-sonnet-4-5", providerID: "anthropic" },
  };
}

function createRequest(body: string, url: string = REQUEST_URL): Request {
  return new Request(url, {
    method: "POST",
    body,
    headers: { "content-type": "application/json" },
  });
}

function createChunks(count: number): string[] {
  const chunks: string[] = [];
  for (let index = 0; index < count; index += 1) {
    chunks.push(`chunk-${index}-${"x".repeat(CHUNK_SIZE)}`);
  }
  return chunks;
}

function createStreamingResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index];
      if (chunk === undefined) {
        controller.close();
        return;
      }
      index += 1;
      controller.enqueue(encoder.encode(chunk));
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function createAbortedResponse(): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode("partial"));
      controller.error(new Error("response stream aborted"));
    },
  });
  return new Response(stream);
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

function unwrapSingle(observations: CompletedObservation[]): CompletedObservation {
  const [first] = observations;
  if (first === undefined || observations.length !== 1) {
    throw new Error(`expected exactly one observation, got ${observations.length}`);
  }
  return first;
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, SETTLE_MS);
  });
}

async function readOriginalChunks(response: Response): Promise<string[]> {
  const { body } = response;
  if (body === null) {
    throw new Error("expected a streaming response body");
  }
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  for await (const chunk of body) {
    chunks.push(decoder.decode(chunk));
  }
  return chunks;
}

describe("RequestObserver", () => {
  it("leaves the original request and streaming response readable", async () => {
    const requestBody = JSON.stringify({ prompt: "hello" });
    const chunks = createChunks(8);
    const request = createRequest(requestBody);
    const response = createStreamingResponse(chunks);
    const observer = RequestObserver.create();
    expect(observer.observe(request, createMetadata("ses_readable"))).toBe(true);

    const recorder = createRecorder();
    observer.complete(request, response, recorder.onComplete);
    await settle();

    expect(await request.text()).toBe(requestBody);
    expect(await readOriginalChunks(response)).toEqual(chunks);
    expect(unwrapSingle(recorder.observations).response.bodyText).toBe(chunks.join(""));
  });

  it("completes both branches of a large streaming response in original order", async () => {
    const chunks = createChunks(128);
    const expected = chunks.join("");
    const request = createRequest('{"stream":true}');
    const response = createStreamingResponse(chunks);
    const observer = RequestObserver.create();
    observer.observe(request, createMetadata("ses_stream"));
    const recorder = createRecorder();
    observer.complete(request, response, recorder.onComplete);

    const originalChunks = await readOriginalChunks(response);
    await settle();

    expect(originalChunks).toHaveLength(chunks.length);
    expect(originalChunks.join("")).toBe(expected);
    expect(unwrapSingle(recorder.observations).response.bodyText).toBe(expected);
    expect(unwrapSingle(recorder.observations).response.bodyBytes).toBe(utf8Bytes(expected));
  });

  it("captures body text, byte counts, and metadata in both snapshots", async () => {
    const requestBody = '{"prompt":"héllo wörld"}';
    const responseBody = "réponse ✓";
    const request = new Request("http://provider.local/v1/messages?index=1", {
      method: "PUT",
      body: requestBody,
      headers: { "x-request-id": "req-42" },
    });
    const response = new Response(responseBody, {
      status: 201,
      headers: { "x-ratelimit-remaining": "9" },
    });
    const metadata = createMetadata("ses_capture", "compaction");
    const observer = RequestObserver.create();
    observer.observe(request, metadata);
    const recorder = createRecorder();
    observer.complete(request, response, recorder.onComplete);
    await settle();
    const observation = unwrapSingle(recorder.observations);

    expect(observation.request.url).toBe("http://provider.local/v1/messages?index=1");
    expect(observation.request.method).toBe("PUT");
    expect(observation.request.headers["x-request-id"]).toBe("req-42");
    expect(observation.request.bodyText).toBe(requestBody);
    expect(observation.request.bodyBytes).toBe(utf8Bytes(requestBody));
    expect(Number.isNaN(Date.parse(observation.request.startedAt))).toBe(false);
    expect(observation.response.status).toBe(201);
    expect(observation.response.headers["x-ratelimit-remaining"]).toBe("9");
    expect(observation.response.bodyText).toBe(responseBody);
    expect(observation.response.bodyBytes).toBe(utf8Bytes(responseBody));
    expect(observation.response.headerMonotonicMs).toBeGreaterThanOrEqual(
      observation.request.startedMonotonicMs,
    );
    expect(observation.response.completedMonotonicMs).toBeGreaterThanOrEqual(
      observation.response.headerMonotonicMs,
    );
    expect(observation.metadata).toEqual(metadata);
  });

  it("invokes no callback for a request whose response never arrives", async () => {
    const observer = RequestObserver.create();
    const unanswered = createRequest('{"prompt":"pending"}', "http://provider.local/v1/pending");
    const answered = createRequest('{"prompt":"done"}', "http://provider.local/v1/done");
    expect(observer.observe(unanswered, createMetadata("ses_pending"))).toBe(true);
    expect(observer.observe(answered, createMetadata("ses_done"))).toBe(true);

    const recorder = createRecorder();
    observer.complete(answered, new Response("done-response"), recorder.onComplete);
    await settle();

    expect(recorder.observations).toHaveLength(1);
    expect(unwrapSingle(recorder.observations).metadata.sessionID).toBe("ses_done");
  });

  it("invokes no callback when the response cannot be cloned", async () => {
    const observer = RequestObserver.create();
    const request = createRequest("{}");
    observer.observe(request, createMetadata("ses_clone"));
    const response = new Response("already consumed");
    await response.text();

    const recorder = createRecorder();
    observer.complete(request, response, recorder.onComplete);
    await settle();

    expect(recorder.observations).toHaveLength(0);
  });

  it("invokes no callback when the response stream aborts", async () => {
    const observer = RequestObserver.create();
    const request = createRequest("{}");
    observer.observe(request, createMetadata("ses_abort"));

    const recorder = createRecorder();
    observer.complete(request, createAbortedResponse(), recorder.onComplete);
    await settle();

    expect(recorder.observations).toHaveLength(0);
  });
});

describe("RequestObserver pairing and bounds", () => {
  it("keeps concurrent observations for different sessions apart", async () => {
    const observer = RequestObserver.create();
    const alphaRequest = createRequest('{"who":"alpha"}', "http://alpha.local/chat");
    const betaRequest = createRequest('{"who":"beta"}', "http://beta.local/chat");
    const alphaMetadata = createMetadata("ses_alpha", "compaction");
    const betaMetadata = createMetadata("ses_beta", "generate");
    observer.observe(alphaRequest, alphaMetadata);
    observer.observe(betaRequest, betaMetadata);

    const alphaRecorder = createRecorder();
    const betaRecorder = createRecorder();
    observer.complete(betaRequest, new Response("beta body"), betaRecorder.onComplete);
    observer.complete(alphaRequest, new Response("alpha body"), alphaRecorder.onComplete);
    await settle();

    const alpha = unwrapSingle(alphaRecorder.observations);
    const beta = unwrapSingle(betaRecorder.observations);
    expect(alpha.metadata).toEqual(alphaMetadata);
    expect(alpha.request.url).toBe("http://alpha.local/chat");
    expect(alpha.response.bodyText).toBe("alpha body");
    expect(beta.metadata).toEqual(betaMetadata);
    expect(beta.request.url).toBe("http://beta.local/chat");
    expect(beta.response.bodyText).toBe("beta body");
  });

  it("ignores a duplicate response for an already completed request", async () => {
    const observer = RequestObserver.create();
    const request = createRequest("{}");
    observer.observe(request, createMetadata("ses_duplicate"));
    const recorder = createRecorder();
    observer.complete(request, new Response("first"), recorder.onComplete);
    observer.complete(request, new Response("second"), recorder.onComplete);
    await settle();

    expect(recorder.observations).toHaveLength(1);
    expect(unwrapSingle(recorder.observations).response.bodyText).toBe("first");
  });

  it("drops pending observations older than the age bound", async () => {
    let nowMs = 0;
    const observer = RequestObserver.create({ now: () => nowMs, maxAgeMs: 1000 });
    const staleRequest = createRequest('{"prompt":"stale"}', "http://stale.local/chat");
    const freshRequest = createRequest('{"prompt":"fresh"}', "http://fresh.local/chat");
    const staleRecorder = createRecorder();
    const freshRecorder = createRecorder();
    expect(observer.observe(staleRequest, createMetadata("ses_stale"))).toBe(true);
    nowMs = 1001;
    expect(observer.observe(freshRequest, createMetadata("ses_fresh"))).toBe(true);

    observer.complete(staleRequest, new Response("stale"), staleRecorder.onComplete);
    observer.complete(freshRequest, new Response("fresh"), freshRecorder.onComplete);
    await settle();

    expect(staleRecorder.observations).toHaveLength(0);
    expect(unwrapSingle(freshRecorder.observations).metadata.sessionID).toBe("ses_fresh");
  });

  it("drops the oldest pending observation at the count bound", async () => {
    const observer = RequestObserver.create({ maxPending: 2 });
    const firstRequest = createRequest('{"n":1}', "http://first.local/chat");
    const secondRequest = createRequest('{"n":2}', "http://second.local/chat");
    const thirdRequest = createRequest('{"n":3}', "http://third.local/chat");
    const firstRecorder = createRecorder();
    const secondRecorder = createRecorder();
    const thirdRecorder = createRecorder();
    expect(observer.observe(firstRequest, createMetadata("ses_first"))).toBe(true);
    expect(observer.observe(secondRequest, createMetadata("ses_second"))).toBe(true);
    expect(observer.observe(thirdRequest, createMetadata("ses_third"))).toBe(true);

    observer.complete(firstRequest, new Response("first"), firstRecorder.onComplete);
    observer.complete(secondRequest, new Response("second"), secondRecorder.onComplete);
    observer.complete(thirdRequest, new Response("third"), thirdRecorder.onComplete);
    await settle();

    expect(firstRecorder.observations).toHaveLength(0);
    expect(unwrapSingle(secondRecorder.observations).metadata.sessionID).toBe("ses_second");
    expect(unwrapSingle(thirdRecorder.observations).metadata.sessionID).toBe("ses_third");
  });

  it("returns false when the request body cannot be cloned", async () => {
    const observer = RequestObserver.create();
    const request = createRequest("{}");
    await request.text();

    expect(observer.observe(request, createMetadata("ses_unduplicable"))).toBe(false);
  });

  it("contains a rejecting completion callback", async () => {
    const observer = RequestObserver.create();
    const request = createRequest("{}");
    observer.observe(request, createMetadata("ses_rejecting"));
    let invoked = false;
    observer.complete(request, new Response("body"), () => {
      invoked = true;
      return Promise.reject(new Error("capture failed"));
    });
    await settle();

    expect(invoked).toBe(true);
  });
});
