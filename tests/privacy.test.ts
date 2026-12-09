import { describe, expect, it } from "bun:test";

import { NoPrivacy, PrivacyMode, StripAuthPrivacy } from "../src/privacy";

const CUSTOM_HEADER_PATTERN = /^x-custom$/iu;
const CUSTOM_QUERY_PATTERN = /^token$/iu;

function headerRecord(entries: [string, string][]): Record<string, string> {
  return Object.fromEntries(entries);
}

describe("PrivacyMode.create", () => {
  it("returns the matching implementation", () => {
    expect(PrivacyMode.create("none")).toBeInstanceOf(NoPrivacy);
    expect(PrivacyMode.create("strip-auth")).toBeInstanceOf(StripAuthPrivacy);
  });
});

describe("NoPrivacy", () => {
  const mode = PrivacyMode.create("none");

  it("returns a shallow copy of headers", () => {
    const headers = headerRecord([
      ["Authorization", "Bearer secret"],
      ["Content-Type", "application/json"],
    ]);
    const sanitized = mode.sanitizeHeaders(headers);
    expect(sanitized).toEqual(headers);
    expect(sanitized).not.toBe(headers);
  });

  it("keeps urls untouched", () => {
    const url = "http://user:pass@example.com/path?api_key=secret#frag";
    expect(mode.sanitizeUrl(url)).toBe(url);
    expect(mode.sanitizeUrl("not a url")).toBe("not a url");
  });

  it("removes userinfo, query, and fragment from display urls", () => {
    const url = "https://user:pass@example.com:8443/path?token=abc#section";
    expect(mode.displayUrl(url)).toBe("https://example.com:8443/path");
    expect(mode.displayUrl("not a url")).toBe("");
  });
});

describe("StripAuthPrivacy", () => {
  const mode = PrivacyMode.create("strip-auth");

  it("removes the default sensitive headers case-insensitively", () => {
    const sanitized = mode.sanitizeHeaders(
      headerRecord([
        ["Authorization", "Bearer secret"],
        ["proxy-authorization", "Basic secret"],
        ["x-api-key", "secret"],
        ["API-KEY", "secret"],
        ["x-goog-api-key", "secret"],
        ["Cookie", "session=secret"],
        ["SET-COOKIE", "session=secret"],
        ["Content-Type", "application/json"],
        ["X-Request-Id", "abc"],
        ["X-Api-Key-Metadata", "keep"],
        ["Key", "keep"],
      ]),
    );
    expect(sanitized).toEqual(
      headerRecord([
        ["Content-Type", "application/json"],
        ["X-Request-Id", "abc"],
        ["X-Api-Key-Metadata", "keep"],
        ["Key", "keep"],
      ]),
    );
  });

  it("removes sensitive query parameters, userinfo, and fragment", () => {
    const sanitized = mode.sanitizeUrl(
      "http://user:pass@example.com:8443/path?API_KEY=secret&foo=bar&access_token=t&keep=1#frag",
    );
    expect(sanitized).toBe("http://example.com:8443/path?foo=bar&keep=1");
  });

  it("matches query parameter names case-insensitively", () => {
    const sanitized = mode.sanitizeUrl("http://example.com/path?Key=secret&keep=1");
    expect(sanitized).toBe("http://example.com/path?keep=1");
  });

  it("drops the query entirely when every parameter is sensitive", () => {
    const sanitized = mode.sanitizeUrl("http://example.com/path?apikey=secret");
    expect(sanitized).toBe("http://example.com/path");
  });

  it("fails closed on an unparseable url", () => {
    expect(mode.sanitizeUrl("not a url")).toBe("");
  });

  it("honors constructor-supplied header and query patterns", () => {
    const custom = new StripAuthPrivacy([CUSTOM_HEADER_PATTERN], [CUSTOM_QUERY_PATTERN]);
    const sanitizedHeaders = custom.sanitizeHeaders(
      headerRecord([
        ["Authorization", "keep"],
        ["X-Custom", "drop"],
      ]),
    );
    expect(sanitizedHeaders).toEqual(headerRecord([["Authorization", "keep"]]));
    const sanitizedUrl = custom.sanitizeUrl("http://example.com/path?token=drop&api_key=keep&x-custom=1");
    expect(sanitizedUrl).toBe("http://example.com/path?api_key=keep&x-custom=1");
  });
});

describe("displayUrl", () => {
  const url = "https://user:pass@example.com:8443/path?token=abc#section";
  const expected = "https://example.com:8443/path";

  it("strips userinfo, query, and fragment in none mode", () => {
    expect(PrivacyMode.create("none").displayUrl(url)).toBe(expected);
  });

  it("strips userinfo, query, and fragment in strip-auth mode", () => {
    expect(PrivacyMode.create("strip-auth").displayUrl(url)).toBe(expected);
  });

  it("fails closed on an unparseable url in both modes", () => {
    expect(PrivacyMode.create("none").displayUrl("not a url")).toBe("");
    expect(PrivacyMode.create("strip-auth").displayUrl("not a url")).toBe("");
  });
});
