import { describe, expect, it } from "bun:test";

import { isSessionKind, mapSessionId } from "../src/session";

describe("isSessionKind", () => {
  it("accepts the three captured kinds", () => {
    expect(isSessionKind("primary")).toBe(true);
    expect(isSessionKind("compaction")).toBe(true);
    expect(isSessionKind("generate")).toBe(true);
  });

  it("rejects title and every other string", () => {
    expect(isSessionKind("title")).toBe(false);
    expect(isSessionKind("")).toBe(false);
    expect(isSessionKind("PRIMARY")).toBe(false);
    expect(isSessionKind("compaction ")).toBe(false);
  });
});

describe("mapSessionId", () => {
  it("keeps the base id unchanged for primary", () => {
    expect(mapSessionId("ses_123", "primary")).toBe("ses_123");
    expect(mapSessionId("  Mixed-Case_ID  ", "primary")).toBe("  Mixed-Case_ID  ");
  });

  it("appends the exact suffix for compaction and generate", () => {
    expect(mapSessionId("ses_123", "compaction")).toBe("ses_123:compaction");
    expect(mapSessionId("ses_123", "generate")).toBe("ses_123:generate");
  });

  it("produces the same mapped id for the same base id and kind", () => {
    expect(mapSessionId("ses_123", "primary")).toBe(mapSessionId("ses_123", "primary"));
    expect(mapSessionId("ses_123", "compaction")).toBe(mapSessionId("ses_123", "compaction"));
    expect(mapSessionId("ses_123", "generate")).toBe(mapSessionId("ses_123", "generate"));
  });
});
