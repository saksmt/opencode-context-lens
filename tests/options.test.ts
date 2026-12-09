import { describe, expect, it } from "bun:test";

import type { ParseResult, Settings } from "../src/options";
import { parseOptions } from "../src/options";

const DEFAULT_INGEST_URL = "http://localhost:4041/api/ingest";
const DEFAULT_HEALTH_URL = "http://localhost:4041/health";

function unwrapSettings(result: ParseResult): Settings {
  if (!result.ok) {
    throw new Error(`expected success, got ${result.option}: ${result.expectation}`);
  }
  return result.settings;
}

function unwrapFailure(result: ParseResult): { option: string; expectation: string } {
  if (result.ok) {
    throw new Error("expected a validation failure");
  }
  return { option: result.option, expectation: result.expectation };
}

describe("parseOptions", () => {
  it("applies defaults for an empty record", () => {
    expect(unwrapSettings(parseOptions({}))).toEqual({
      enabled: false,
      ingestUrl: DEFAULT_INGEST_URL,
      healthUrl: DEFAULT_HEALTH_URL,
      privacy: "strip-auth",
      privacyFallback: false,
    });
  });

  it("keeps supplied values and ignores unknown keys", () => {
    const result = parseOptions({
      enabled: true,
      url: "http://example.com:9000/ingest",
      healthUrl: "http://example.com:9000/ready",
      privacy: "none",
      unknownKey: "ignored",
      anotherUnknown: 42,
    });
    expect(unwrapSettings(result)).toEqual({
      enabled: true,
      ingestUrl: "http://example.com:9000/ingest",
      healthUrl: "http://example.com:9000/ready",
      privacy: "none",
      privacyFallback: false,
    });
  });

  it("rejects a non-boolean enabled without echoing the value", () => {
    const failure = unwrapFailure(parseOptions({ enabled: "yes" }));
    expect(failure).toEqual({ option: "enabled", expectation: "a boolean" });
    expect(JSON.stringify(failure)).not.toContain("yes");
  });

  it("rejects a malformed, relative, or non-http url", () => {
    expect(unwrapFailure(parseOptions({ url: "" }))).toEqual({
      option: "url",
      expectation: "a non-empty absolute http(s) URL",
    });
    for (const url of ["not-a-url", "relative/path", "ftp://example.com/x", 42]) {
      const failure = unwrapFailure(parseOptions({ url }));
      expect(failure).toEqual({
        option: "url",
        expectation: "a non-empty absolute http(s) URL",
      });
      expect(JSON.stringify(failure)).not.toContain(String(url));
    }
  });

  it("rejects a malformed health url", () => {
    expect(unwrapFailure(parseOptions({ healthUrl: "nope" }))).toEqual({
      option: "healthUrl",
      expectation: "a non-empty absolute http(s) URL",
    });
  });

  it("rejects an unknown privacy mode", () => {
    expect(unwrapFailure(parseOptions({ privacy: "redact" }))).toEqual({
      option: "privacy",
      expectation: "one of none, strip-auth, or context-lens-redact",
    });
  });

  it("falls back for the reserved privacy mode", () => {
    expect(unwrapSettings(parseOptions({ privacy: "context-lens-redact" }))).toEqual({
      enabled: false,
      ingestUrl: DEFAULT_INGEST_URL,
      healthUrl: DEFAULT_HEALTH_URL,
      privacy: "strip-auth",
      privacyFallback: true,
    });
  });

  it("reports the first failing option", () => {
    expect(unwrapFailure(parseOptions({ url: "bad", enabled: "yes", privacy: "bad" }))).toEqual({
      option: "enabled",
      expectation: "a boolean",
    });
    expect(unwrapFailure(parseOptions({ healthUrl: "bad", privacy: "bad" }))).toEqual({
      option: "healthUrl",
      expectation: "a non-empty absolute http(s) URL",
    });
  });
});

describe("health URL derivation", () => {
  it("replaces a trailing /api/ingest suffix", () => {
    const settings = unwrapSettings(parseOptions({ url: "http://example.com:9000/api/ingest" }));
    expect(settings.healthUrl).toBe("http://example.com:9000/health");
  });

  it("replaces a nested /api/ingest suffix", () => {
    const settings = unwrapSettings(parseOptions({ url: "http://example.com/base/api/ingest" }));
    expect(settings.healthUrl).toBe("http://example.com/base/health");
  });

  it("uses the origin when the path does not end in /api/ingest", () => {
    const settings = unwrapSettings(parseOptions({ url: "http://example.com/custom/ingest" }));
    expect(settings.healthUrl).toBe("http://example.com/health");
  });

  it("drops query and fragment from the derived url", () => {
    const settings = unwrapSettings(parseOptions({ url: "http://example.com/api/ingest?token=abc#section" }));
    expect(settings.healthUrl).toBe("http://example.com/health");
  });

  it("uses an explicit health url as given", () => {
    const settings = unwrapSettings(
      parseOptions({
        url: "http://example.com/api/ingest?ignored=1",
        healthUrl: "http://ops.example.com:9090/ready?deep=1#top",
      }),
    );
    expect(settings.healthUrl).toBe("http://ops.example.com:9090/ready?deep=1#top");
  });
});
