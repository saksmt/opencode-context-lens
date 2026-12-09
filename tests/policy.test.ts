import { describe, expect, it } from "bun:test";

import { CapturePolicy } from "../src/policy";

describe("CapturePolicy.canCapture", () => {
  it("accepts every captured kind for a healthy session", () => {
    const policy = CapturePolicy.create();
    expect(policy.canCapture("ses_healthy", "primary")).toBe(true);
    expect(policy.canCapture("ses_healthy", "compaction")).toBe(true);
    expect(policy.canCapture("ses_healthy", "generate")).toBe(true);
  });

  it("refuses kinds outside the captured set", () => {
    const policy = CapturePolicy.create();
    expect(policy.canCapture("ses_healthy", "title")).toBe(false);
    expect(policy.canCapture("ses_healthy", "")).toBe(false);
    expect(policy.canCapture("ses_healthy", "PRIMARY")).toBe(false);
    expect(policy.canCapture("ses_healthy", "compaction ")).toBe(false);
  });

  it("refuses every kind of a disabled session", () => {
    const policy = CapturePolicy.create();
    policy.markIngestFailed("ses_disabled");
    expect(policy.canCapture("ses_disabled", "primary")).toBe(false);
    expect(policy.canCapture("ses_disabled", "compaction")).toBe(false);
    expect(policy.canCapture("ses_disabled", "generate")).toBe(false);
    expect(policy.canCapture("ses_disabled", "title")).toBe(false);
  });
});

describe("CapturePolicy.markIngestFailed", () => {
  it("reports only the first failure for a session", () => {
    const policy = CapturePolicy.create();
    expect(policy.markIngestFailed("ses_once")).toBe(true);
    expect(policy.markIngestFailed("ses_once")).toBe(false);
    expect(policy.markIngestFailed("ses_once")).toBe(false);
  });

  it("keeps sessions independent of each other", () => {
    const policy = CapturePolicy.create();
    expect(policy.markIngestFailed("ses_first")).toBe(true);
    expect(policy.markIngestFailed("ses_second")).toBe(true);
    expect(policy.markIngestFailed("ses_first")).toBe(false);
    expect(policy.canCapture("ses_second", "primary")).toBe(false);
  });
});

describe("CapturePolicy.canSend", () => {
  it("drops an in-flight capture from a disabled session but not from others", () => {
    const policy = CapturePolicy.create();
    expect(policy.canSend("ses_inflight")).toBe(true);
    policy.markIngestFailed("ses_inflight");
    expect(policy.canSend("ses_inflight")).toBe(false);
    expect(policy.canSend("ses_onlooker")).toBe(true);
    expect(policy.canCapture("ses_onlooker", "primary")).toBe(true);
  });
});

describe("CapturePolicy disabled set bound", () => {
  it("evicts the insertion-oldest session once the bound is reached", () => {
    const policy = CapturePolicy.create({ maxDisabledSessions: 3 });
    expect(policy.markIngestFailed("ses_oldest")).toBe(true);
    policy.markIngestFailed("ses_middle");
    policy.markIngestFailed("ses_newest");
    expect(policy.markIngestFailed("ses_overflow")).toBe(true);

    expect(policy.canCapture("ses_oldest", "primary")).toBe(true);
    expect(policy.canCapture("ses_middle", "primary")).toBe(false);
    expect(policy.canCapture("ses_newest", "primary")).toBe(false);
    expect(policy.canCapture("ses_overflow", "primary")).toBe(false);
    expect(policy.markIngestFailed("ses_oldest")).toBe(true);
  });

  it("does not refresh insertion order on reads", () => {
    const policy = CapturePolicy.create({ maxDisabledSessions: 2 });
    policy.markIngestFailed("ses_reads_first");
    policy.markIngestFailed("ses_reads_second");
    policy.canCapture("ses_reads_first", "primary");
    policy.canSend("ses_reads_first");
    policy.markIngestFailed("ses_reads_third");

    expect(policy.canCapture("ses_reads_first", "primary")).toBe(true);
    expect(policy.canCapture("ses_reads_second", "primary")).toBe(false);
    expect(policy.canCapture("ses_reads_third", "primary")).toBe(false);
  });

  it("moves a re-added session to the newest position", () => {
    const policy = CapturePolicy.create({ maxDisabledSessions: 2 });
    policy.markIngestFailed("ses_readded");
    policy.markIngestFailed("ses_victim");
    policy.markIngestFailed("ses_overflow");
    expect(policy.canCapture("ses_readded", "primary")).toBe(true);

    policy.markIngestFailed("ses_readded");
    expect(policy.markIngestFailed("ses_after")).toBe(true);
    expect(policy.canCapture("ses_readded", "primary")).toBe(false);
    expect(policy.canCapture("ses_after", "primary")).toBe(false);
    expect(policy.canCapture("ses_overflow", "primary")).toBe(true);
    expect(policy.canCapture("ses_victim", "primary")).toBe(true);
  });

  it("defaults to a bound of 1024 sessions", () => {
    const policy = CapturePolicy.create();
    for (let index = 0; index < 1024; index += 1) {
      policy.markIngestFailed(`ses_${index}`);
    }
    expect(policy.markIngestFailed("ses_overflow")).toBe(true);
    expect(policy.canCapture("ses_0", "primary")).toBe(true);
    expect(policy.canCapture("ses_1", "primary")).toBe(false);
    expect(policy.canCapture("ses_overflow", "primary")).toBe(false);
  });
});
