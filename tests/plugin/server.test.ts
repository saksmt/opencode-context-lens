import { describe, expect, it } from "bun:test";
import type { Plugin } from "@opencode/plugin";

import serverEntry from "../../src/plugin/server";
import { setup } from "../../src/server/setup";

describe("server entry", () => {
  it("default-exports a plugin definition carrying the plugin id", () => {
    expect(serverEntry.id).toBe("opencode-context-lens");
    expect(typeof serverEntry.setup).toBe("function");
    expect(serverEntry.setup).toBe(setup);
  });

  it("setup returns a cleanup", async () => {
    const context = {} as Plugin.Context;
    const cleanup = await serverEntry.setup(context);
    expect(typeof cleanup).toBe("function");
  });
});
