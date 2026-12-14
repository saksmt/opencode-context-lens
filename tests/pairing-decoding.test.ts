import { describe, expect, it } from "bun:test";

import { brotliCompressSync, deflateSync, gzipSync, zstdCompressSync } from "node:zlib";

import type { BodyDecoder, BodySide } from "../src/body-decoding";
import type { CompletedObservation, ObservationMetadata } from "../src/pairing";
import { RequestObserver } from "../src/pairing";

const SETTLE_MS = 50;
const REQUEST_URL = "http://provider.local/v1/messages";
const JSON_TEXT = '{"prompt":"hello","max_tokens":128}';
const PLAIN_TEXT = "plain provider text";
const SSE_TEXT = 'event: message\ndata: {"ok":true}\n\n';
const CHUNK_SIZE = 1024;
const CHUNK_COUNT = 128;
const GZIP_ENCODING = "gzip";
const JSON_HEADERS: Record<string, string> = { "content-type": "application/json" };
const STALE_GZIP_HEADERS: Record<string, string> = {
  "content-type": "application/json",
  "content-encoding": GZIP_ENCODING,
};
const CORRUPT_GZIP_BYTES = Uint8Array.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff, 0xff]);

interface CompressionScheme {
  name: string;
  compress: (text: string) => Uint8Array;
}

const COMPRESSION_SCHEMES: readonly CompressionScheme[] = [
  { name: "gzip", compress: gzipSync },
  { name: "deflate", compress: deflateSync },
  { name: "br", compress: brotliCompressSync },
  { name: "zstd", compress: zstdCompressSync },
];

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

function createMetadata(sessionID: string): ObservationMetadata {
  return {
    sessionID,
    kind: "primary",
    model: { id: "claude-sonnet-4-5", providerID: "anthropic" },
  };
}

function createEncodedRequest(bytes: Uint8Array, encoding: string): Request {
  return new Request(REQUEST_URL, {
    method: "POST",
    body: bytes,
    headers: { ...JSON_HEADERS, "content-encoding": encoding },
  });
}

function createEncodedResponse(bytes: Uint8Array, encoding: string): Response {
  return new Response(bytes, {
    status: 200,
    headers: { ...JSON_HEADERS, "content-encoding": encoding },
  });
}

function createPlainRequest(text: string, headers: Record<string, string> = JSON_HEADERS): Request {
  return new Request(REQUEST_URL, { method: "POST", body: text, headers });
}

function createPlainResponse(text: string, headers: Record<string, string> = {}): Response {
  return new Response(text, { status: 200, headers });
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

async function observeAndComplete(
  observer: RequestObserver,
  request: Request,
  response: Response,
): Promise<CompletedObservation> {
  observer.observe(request, createMetadata("ses_decoding"));
  const recorder = createRecorder();
  observer.complete(request, response, recorder.onComplete);
  await settle();
  return unwrapSingle(recorder.observations);
}

describe("RequestObserver body decoding", () => {
  for (const scheme of COMPRESSION_SCHEMES) {
    it(`stores a ${scheme.name} request body as decoded JSON text`, async () => {
      const compressed = scheme.compress(JSON_TEXT);
      const observation = await observeAndComplete(
        RequestObserver.create(),
        createEncodedRequest(compressed, scheme.name),
        createPlainResponse(PLAIN_TEXT),
      );
      expect(observation.request.bodyText).toBe(JSON_TEXT);
      expect(observation.request.bodyBytes).toBe(compressed.byteLength);
      expect(observation.request.decodeFailure).toBeUndefined();
    });

    it(`stores a ${scheme.name} response body as decoded text`, async () => {
      const compressed = scheme.compress(JSON_TEXT);
      const observation = await observeAndComplete(
        RequestObserver.create(),
        createPlainRequest(JSON_TEXT),
        createEncodedResponse(compressed, scheme.name),
      );
      expect(observation.response.bodyText).toBe(JSON_TEXT);
      expect(observation.response.bodyBytes).toBe(compressed.byteLength);
      expect(observation.response.decodeFailure).toBeUndefined();
    });
  }

  it("stores a plain JSON request with a stale gzip header unchanged", async () => {
    const observation = await observeAndComplete(
      RequestObserver.create(),
      createPlainRequest(JSON_TEXT, STALE_GZIP_HEADERS),
      createPlainResponse(PLAIN_TEXT),
    );
    expect(observation.request.bodyText).toBe(JSON_TEXT);
    expect(observation.request.bodyBytes).toBe(utf8Bytes(JSON_TEXT));
    expect(observation.request.decodeFailure).toBeUndefined();
  });

  it("stores a plain non-JSON request with a stale gzip header unchanged", async () => {
    const observation = await observeAndComplete(
      RequestObserver.create(),
      createPlainRequest(PLAIN_TEXT, STALE_GZIP_HEADERS),
      createPlainResponse(PLAIN_TEXT),
    );
    expect(observation.request.bodyText).toBe(PLAIN_TEXT);
    expect(observation.request.bodyBytes).toBe(utf8Bytes(PLAIN_TEXT));
    expect(observation.request.decodeFailure).toBeUndefined();
  });

  it("stores a plain response with a stale gzip header unchanged", async () => {
    const observation = await observeAndComplete(
      RequestObserver.create(),
      createPlainRequest(JSON_TEXT),
      createPlainResponse(PLAIN_TEXT, { "content-encoding": GZIP_ENCODING }),
    );
    expect(observation.response.bodyText).toBe(PLAIN_TEXT);
    expect(observation.response.bodyBytes).toBe(utf8Bytes(PLAIN_TEXT));
    expect(observation.response.decodeFailure).toBeUndefined();
  });

  it("stores an SSE response with a stale gzip header unchanged", async () => {
    const observation = await observeAndComplete(
      RequestObserver.create(),
      createPlainRequest(JSON_TEXT),
      createPlainResponse(SSE_TEXT, {
        "content-type": "text/event-stream",
        "content-encoding": GZIP_ENCODING,
      }),
    );
    expect(observation.response.bodyText).toBe(SSE_TEXT);
    expect(observation.response.bodyBytes).toBe(utf8Bytes(SSE_TEXT));
    expect(observation.response.decodeFailure).toBeUndefined();
  });

  it("stores empty text with a decode failure for a corrupt request body", async () => {
    const observation = await observeAndComplete(
      RequestObserver.create(),
      createEncodedRequest(CORRUPT_GZIP_BYTES, GZIP_ENCODING),
      createPlainResponse(PLAIN_TEXT),
    );
    expect(observation.request.bodyText).toBe("");
    expect(observation.request.bodyBytes).toBe(CORRUPT_GZIP_BYTES.byteLength);
    expect(observation.request.decodeFailure).toEqual({ encoding: "gzip", side: "request" });
  });

  it("stores lossy text with a decode failure for a corrupt response body", async () => {
    const observation = await observeAndComplete(
      RequestObserver.create(),
      createPlainRequest(JSON_TEXT),
      createEncodedResponse(CORRUPT_GZIP_BYTES, GZIP_ENCODING),
    );
    expect(observation.response.bodyText).toBe(new TextDecoder().decode(CORRUPT_GZIP_BYTES));
    expect(observation.response.bodyBytes).toBe(CORRUPT_GZIP_BYTES.byteLength);
    expect(observation.response.decodeFailure).toEqual({ encoding: "gzip", side: "response" });
  });

  it("keeps both sides' decode failures on their own snapshots", async () => {
    const observation = await observeAndComplete(
      RequestObserver.create(),
      createEncodedRequest(CORRUPT_GZIP_BYTES, GZIP_ENCODING),
      createEncodedResponse(CORRUPT_GZIP_BYTES, GZIP_ENCODING),
    );
    expect(observation.request.decodeFailure).toEqual({ encoding: "gzip", side: "request" });
    expect(observation.response.decodeFailure).toEqual({ encoding: "gzip", side: "response" });
  });

  it("leaves an encoded request and a large streaming response readable", async () => {
    const compressed = gzipSync(JSON_TEXT);
    const chunks = createChunks(CHUNK_COUNT);
    const request = createEncodedRequest(compressed, GZIP_ENCODING);
    const response = createStreamingResponse(chunks);
    const observer = RequestObserver.create();
    observer.observe(request, createMetadata("ses_readable"));
    const recorder = createRecorder();
    observer.complete(request, response, recorder.onComplete);
    await settle();

    const originalRequestBytes = new Uint8Array(await request.arrayBuffer());
    const originalChunks = await readOriginalChunks(response);
    expect(originalRequestBytes).toEqual(new Uint8Array(compressed));
    expect(originalChunks).toEqual(chunks);
    const observation = unwrapSingle(recorder.observations);
    expect(observation.request.bodyText).toBe(JSON_TEXT);
    expect(observation.request.bodyBytes).toBe(compressed.byteLength);
    expect(observation.response.bodyText).toBe(chunks.join(""));
    expect(observation.response.bodyBytes).toBe(utf8Bytes(chunks.join("")));
  });

  it("uses an injected decoder for both body sides", async () => {
    const decodedSides: BodySide[] = [];
    const decoder: BodyDecoder = {
      decode: (input) => {
        decodedSides.push(input.side);
        return Promise.resolve({ text: `decoded-${input.side}` });
      },
    };
    const observation = await observeAndComplete(
      RequestObserver.create({ decoder }),
      createPlainRequest(JSON_TEXT),
      createPlainResponse(PLAIN_TEXT),
    );
    expect(decodedSides).toEqual(["request", "response"]);
    expect(observation.request.bodyText).toBe("decoded-request");
    expect(observation.request.bodyBytes).toBe(utf8Bytes(JSON_TEXT));
    expect(observation.response.bodyText).toBe("decoded-response");
    expect(observation.response.bodyBytes).toBe(utf8Bytes(PLAIN_TEXT));
  });
});
