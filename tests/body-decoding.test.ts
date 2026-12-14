import { describe, expect, it } from "bun:test";

import { brotliCompressSync, deflateSync, gzipSync, zstdCompressSync } from "node:zlib";

import type { BodySide } from "../src/body-decoding";
import { BodyDecoder } from "../src/body-decoding";

const encoder = new TextEncoder();
const JSON_TEXT = '{"model":"claude","max_tokens":128}';
const PLAIN_TEXT = "just plain provider text";
const SSE_TEXT = 'event: message\ndata: {"ok":true}\n\n';
const IDENTITY_HEADERS: Readonly<Record<string, string>> = {
  "content-encoding": "identity",
};
const STALE_GZIP_HEADERS: Readonly<Record<string, string>> = {
  "content-encoding": "gzip",
};
const UNSUPPORTED_HEADERS: Readonly<Record<string, string>> = {
  "content-encoding": "snappy",
};

function encodeText(text: string): Uint8Array {
  return encoder.encode(text);
}

function lossyText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

interface PlainBodyCase {
  name: string;
  side: BodySide;
  text: string;
  headers: Readonly<Record<string, string>>;
}

const PLAIN_BODY_CASES: readonly PlainBodyCase[] = [
  { name: "JSON request without a header", side: "request", text: JSON_TEXT, headers: {} },
  { name: "JSON request with identity", side: "request", text: JSON_TEXT, headers: IDENTITY_HEADERS },
  {
    name: "JSON request with a stale gzip header",
    side: "request",
    text: JSON_TEXT,
    headers: STALE_GZIP_HEADERS,
  },
  {
    name: "JSON request with an unsupported header",
    side: "request",
    text: JSON_TEXT,
    headers: UNSUPPORTED_HEADERS,
  },
  { name: "non-JSON request without a header", side: "request", text: PLAIN_TEXT, headers: {} },
  { name: "non-JSON request with identity", side: "request", text: PLAIN_TEXT, headers: IDENTITY_HEADERS },
  {
    name: "non-JSON request with a stale gzip header",
    side: "request",
    text: PLAIN_TEXT,
    headers: STALE_GZIP_HEADERS,
  },
  {
    name: "non-JSON request with an unsupported header",
    side: "request",
    text: PLAIN_TEXT,
    headers: UNSUPPORTED_HEADERS,
  },
  {
    name: "request with a DEL byte and a stale gzip header",
    side: "request",
    text: "bell\u007Fbell",
    headers: STALE_GZIP_HEADERS,
  },
  {
    name: "request with a C1 character and a stale gzip header",
    side: "request",
    text: "next\u0085line",
    headers: STALE_GZIP_HEADERS,
  },
  {
    name: "plain response with a stale gzip header",
    side: "response",
    text: PLAIN_TEXT,
    headers: STALE_GZIP_HEADERS,
  },
  {
    name: "SSE response with a stale gzip header",
    side: "response",
    text: SSE_TEXT,
    headers: STALE_GZIP_HEADERS,
  },
];

interface RoundTripCase {
  encoding: string;
  compress: (data: string) => Uint8Array;
}

const ROUND_TRIP_CASES: readonly RoundTripCase[] = [
  { encoding: "gzip", compress: gzipSync },
  { encoding: "deflate", compress: deflateSync },
  { encoding: "br", compress: brotliCompressSync },
  { encoding: "zstd", compress: zstdCompressSync },
];

describe("plain bodies", () => {
  for (const testCase of PLAIN_BODY_CASES) {
    it(`returns ${testCase.name} unchanged`, async () => {
      const result = await BodyDecoder.create().decode({
        side: testCase.side,
        bytes: encodeText(testCase.text),
        headers: testCase.headers,
      });
      expect(result.failure).toBeUndefined();
      expect(result.text).toBe(testCase.text);
    });
  }

  it("returns empty text for an empty body", async () => {
    const result = await BodyDecoder.create().decode({
      side: "request",
      bytes: new Uint8Array(0),
      headers: STALE_GZIP_HEADERS,
    });
    expect(result.failure).toBeUndefined();
    expect(result.text).toBe("");
  });

  it("follows the decode-failure path for a C0 control with a stale header", async () => {
    const result = await BodyDecoder.create().decode({
      side: "request",
      bytes: encodeText("bell\u0007bell"),
      headers: STALE_GZIP_HEADERS,
    });
    expect(result.failure).toEqual({ encoding: "gzip", side: "request" });
    expect(result.text).toBe("");
  });

  it("returns lossy text for a binary body without a header", async () => {
    const bytes = Uint8Array.from([0x00, 0xff, 0xfe, 0x80, 0x7f]);
    const result = await BodyDecoder.create().decode({
      side: "response",
      bytes,
      headers: {},
    });
    expect(result.failure).toBeUndefined();
    expect(result.text).toBe(lossyText(bytes));
  });
});

describe("encoded bodies", () => {
  for (const testCase of ROUND_TRIP_CASES) {
    it(`round-trips ${testCase.encoding} bodies`, async () => {
      const text = `payload encoded with ${testCase.encoding}`;
      const result = await BodyDecoder.create().decode({
        side: "request",
        bytes: testCase.compress(text),
        headers: { "Content-Encoding": ` ${testCase.encoding.toUpperCase()} ` },
      });
      expect(result.failure).toBeUndefined();
      expect(result.text).toBe(text);
    });
  }

  it("decodes a multi-valued header in reverse order, dropping empty tokens and identity", async () => {
    const text = '{"chained":true}';
    const result = await BodyDecoder.create().decode({
      side: "request",
      bytes: deflateSync(gzipSync(text)),
      headers: { " Content-Encoding ": " gzip ,, identity, DEFLATE " },
    });
    expect(result.failure).toBeUndefined();
    expect(result.text).toBe(text);
  });

  it("walks tokens from last to first", async () => {
    const executionOrder: string[] = [];
    const decoder = BodyDecoder.create({
      first: () => {
        executionOrder.push("first");
        return Promise.resolve(encodeText("first output"));
      },
      second: () => {
        executionOrder.push("second");
        return Promise.resolve(encodeText("second output"));
      },
    });
    const result = await decoder.decode({
      side: "request",
      bytes: Uint8Array.from([0x00]),
      headers: { "content-encoding": "first, second" },
    });
    expect(executionOrder).toEqual(["second", "first"]);
    expect(result.failure).toBeUndefined();
    expect(result.text).toBe("first output");
  });
});

describe("decode failures", () => {
  it("reports an unsupported encoding", async () => {
    const result = await BodyDecoder.create().decode({
      side: "request",
      bytes: Uint8Array.from([0x00, 0xff, 0xfe]),
      headers: { "content-encoding": "snappy" },
    });
    expect(result.failure).toEqual({ encoding: "snappy", side: "request" });
    expect(result.text).toBe("");
  });

  for (const token of ["constructor", "toString", "hasOwnProperty"]) {
    it(`reports the ${token} encoding as unsupported`, async () => {
      const result = await BodyDecoder.create().decode({
        side: "request",
        bytes: encodeText("hi\u0007"),
        headers: { "content-encoding": token },
      });
      expect(result.failure).toEqual({
        encoding: token.toLowerCase(),
        side: "request",
      });
      expect(result.text).toBe("");
    });
  }

  it("reports a decoder missing from an injected table", async () => {
    const decoder = BodyDecoder.create({
      deflate: () => Promise.resolve(Uint8Array.from([0x00])),
    });
    const result = await decoder.decode({
      side: "request",
      bytes: Uint8Array.from([0x00, 0xff]),
      headers: { "content-encoding": "gzip" },
    });
    expect(result.failure).toEqual({ encoding: "gzip", side: "request" });
    expect(result.text).toBe("");
  });

  it("reports a corrupt stream with the original response bytes", async () => {
    const bytes = Uint8Array.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff, 0xff]);
    const result = await BodyDecoder.create().decode({
      side: "response",
      bytes,
      headers: { "content-encoding": "gzip" },
    });
    expect(result.failure).toEqual({ encoding: "gzip", side: "response" });
    expect(result.text).toBe(lossyText(bytes));
  });

  it("reports a truncated stream", async () => {
    const compressed = gzipSync("truncated payload");
    const bytes = compressed.subarray(0, compressed.byteLength - 4);
    const result = await BodyDecoder.create().decode({
      side: "request",
      bytes,
      headers: { "content-encoding": "gzip" },
    });
    expect(result.failure).toEqual({ encoding: "gzip", side: "request" });
    expect(result.text).toBe("");
  });

  it("reports decoder output that is not UTF-8", async () => {
    const decoder = BodyDecoder.create({
      gzip: () => Promise.resolve(Uint8Array.from([0xc3, 0x28])),
    });
    const result = await decoder.decode({
      side: "request",
      bytes: Uint8Array.from([0x00]),
      headers: { "content-encoding": "gzip" },
    });
    expect(result.failure).toEqual({ encoding: "gzip", side: "request" });
    expect(result.text).toBe("");
  });

  it("reports expansion past the output limit", async () => {
    const bytes = Uint8Array.from([0x00]);
    const decoder = BodyDecoder.create({
      gzip: () => Promise.resolve(new Uint8Array(2 * 1024 * 1024)),
    });
    const result = await decoder.decode({
      side: "response",
      bytes,
      headers: { "content-encoding": "gzip" },
    });
    expect(result.failure).toEqual({ encoding: "gzip", side: "response" });
    expect(result.text).toBe(lossyText(bytes));
  });

  it("reports the failing stage instead of a partially decoded body", async () => {
    const decoder = BodyDecoder.create({
      alpha: () => Promise.resolve(encodeText("intermediate stage")),
      beta: () => Promise.reject(new Error("stage failed")),
    });
    const bytes = Uint8Array.from([0x00, 0x01]);
    const result = await decoder.decode({
      side: "response",
      bytes,
      headers: { "content-encoding": "beta, alpha" },
    });
    expect(result.failure).toEqual({ encoding: "beta", side: "response" });
    expect(result.text).toBe(lossyText(bytes));
  });
});

describe("expansion guard", () => {
  it("derives each stage limit from the intermediate output", async () => {
    const stages: Array<{ inputBytes: number; maxOutputLength: number }> = [];
    const firstStageOutput = new Uint8Array(1024 * 1024).fill(0x61);
    const secondStageOutput = new Uint8Array(1.5 * 1024 * 1024).fill(0x61);
    const decoder = BodyDecoder.create({
      alpha: (bytes, options) => {
        stages.push({ inputBytes: bytes.byteLength, maxOutputLength: options.maxOutputLength });
        return Promise.resolve(firstStageOutput);
      },
      beta: (bytes, options) => {
        stages.push({ inputBytes: bytes.byteLength, maxOutputLength: options.maxOutputLength });
        return Promise.resolve(secondStageOutput);
      },
    });
    const wireBytes = Uint8Array.from([0x00, 0xff]);
    const result = await decoder.decode({
      side: "response",
      bytes: wireBytes,
      headers: { "content-encoding": "beta, alpha" },
    });
    expect(result.failure).toBeUndefined();
    expect(result.text.length).toBe(secondStageOutput.byteLength);
    expect(stages).toEqual([
      { inputBytes: wireBytes.byteLength, maxOutputLength: 1024 * 1024 },
      { inputBytes: firstStageOutput.byteLength, maxOutputLength: 64 * 1024 * 1024 },
    ]);
  });
});
