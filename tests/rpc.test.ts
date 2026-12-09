import { describe, expect, it } from "bun:test";

import * as rpcEntry from "../src/plugin/rpc";
import type { WarningPayload } from "../src/rpc/contract";

const warningSchema = rpcEntry.ContextLensRpc.events.warning.schema;
const startupWarningsMethod = rpcEntry.ContextLensRpc.methods.getStartupWarnings;

describe("warning rpc contract", () => {
  it("carries the contract identity, the startup-warning method, and the warning event", () => {
    expect(rpcEntry.ContextLensRpc.id).toBe("opencode-context-lens");
    expect(Object.keys(rpcEntry.ContextLensRpc.methods)).toEqual(["getStartupWarnings"]);
    expect(Object.keys(rpcEntry.ContextLensRpc.events)).toEqual(["warning"]);
  });

  it("declares an empty input and a warnings-only output", () => {
    expect(startupWarningsMethod.input).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
    expect(startupWarningsMethod.output).toEqual({
      type: "object",
      properties: {
        warnings: { type: "array", items: warningSchema },
      },
      required: ["warnings"],
      additionalProperties: false,
    });
  });

  it("requires id, message, and variant, allows sessionID, and rejects extra properties", () => {
    expect(warningSchema).toEqual({
      type: "object",
      properties: {
        id: { type: "string" },
        message: { type: "string" },
        variant: { type: "string", enum: ["warning", "error"] },
        sessionID: { type: "string" },
      },
      required: ["id", "message", "variant"],
      additionalProperties: false,
    });
  });

  it("re-exports the definition and payload type with no default export", () => {
    expect(rpcEntry.ContextLensRpc).toBeDefined();
    expect(Object.keys(rpcEntry)).toContain("ContextLensRpc");
    expect(Object.keys(rpcEntry)).not.toContain("default");
  });

  it("describes startup and runtime warning payloads", () => {
    const startup: WarningPayload = {
      id: "startup-health",
      message: "context-lens is unreachable",
      variant: "error",
    };
    const runtime: WarningPayload = {
      ...startup,
      id: "runtime-ingest",
      variant: "warning",
      sessionID: "ses_123",
    };
    expect(runtime.sessionID).toBe("ses_123");
    expect(startup.sessionID).toBeUndefined();
  });
});
