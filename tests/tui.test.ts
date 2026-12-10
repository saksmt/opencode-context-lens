import { describe, expect, it } from "bun:test";
import type { Plugin } from "@opencode/plugin/tui";

import * as tuiEntry from "../src/plugin/tui";
import { setup } from "../src/tui/setup";

interface RecordedToast {
  readonly title: string;
  readonly message: string;
  readonly variant: string;
  readonly sessionID?: string;
}

interface WarningEvent {
  readonly data: unknown;
}

type WarningHandler = (event: WarningEvent) => void;

interface TuiHarness {
  readonly context: Plugin.Context;
  readonly toasts: RecordedToast[];
  readonly emitWarning: (value: unknown) => void;
  readonly storedSeenIds: () => readonly string[];
  readonly unsubscribeCount: () => number;
}

function createHarness(startupWarnings: () => Promise<unknown>): TuiHarness {
  const toasts: RecordedToast[] = [];
  const warningHandlers: WarningHandler[] = [];
  const seenStore = { seen: [] as string[] };
  let unsubscribeCount = 0;

  const context = {
    client: {
      rpc: () => ({
        getStartupWarnings: () => startupWarnings(),
        events: {
          on: (_name: string, handler: WarningHandler) => {
            warningHandlers.push(handler);
            return () => {
              unsubscribeCount += 1;
            };
          },
        },
      }),
    },
    storage: {
      memory: () =>
        [seenStore, (mutation: (draft: { seen: string[] }) => void) => mutation(seenStore)] as const,
    },
    ui: {
      toast: {
        show: (options: RecordedToast) => {
          toasts.push(options);
        },
      },
    },
  } as unknown as Plugin.Context;

  return {
    context,
    toasts,
    emitWarning: (value: unknown) => {
      for (const handler of warningHandlers) {
        handler({ data: value });
      }
    },
    storedSeenIds: () => seenStore.seen,
    unsubscribeCount: () => unsubscribeCount,
  };
}

describe("tui warning presenter", () => {
  it("shows a startup toast with the title, variant, and session id", async () => {
    const harness = createHarness(() =>
      Promise.resolve({
        warnings: [
          { id: "startup-privacy", message: "reserved privacy mode", variant: "warning" },
          {
            id: "startup-health",
            message: "context-lens is unreachable",
            variant: "error",
            sessionID: "ses_1",
          },
        ],
      }),
    );
    await setup(harness.context);
    expect(harness.toasts).toEqual([
      { title: "context-lens", message: "reserved privacy mode", variant: "warning" },
      {
        title: "context-lens",
        message: "context-lens is unreachable",
        variant: "error",
        sessionID: "ses_1",
      },
    ]);
  });

  it("shows a toast for a live warning event", async () => {
    const harness = createHarness(() => Promise.resolve({ warnings: [] }));
    await setup(harness.context);
    harness.emitWarning({
      id: "runtime-ingest",
      message: "terminal ingest failure",
      variant: "error",
      sessionID: "ses_2",
    });
    expect(harness.toasts).toEqual([
      {
        title: "context-lens",
        message: "terminal ingest failure",
        variant: "error",
        sessionID: "ses_2",
      },
    ]);
  });

  it("shows one toast when a startup warning also arrives as a live event", async () => {
    const warning = { id: "shared-id", message: "shared warning", variant: "warning" };
    const harness = createHarness(() => Promise.resolve({ warnings: [warning] }));
    await setup(harness.context);
    harness.emitWarning(warning);
    harness.emitWarning(warning);
    expect(harness.toasts).toEqual([
      { title: "context-lens", message: "shared warning", variant: "warning" },
    ]);
    expect(harness.storedSeenIds()).toEqual(["shared-id"]);
  });

  it("keeps one toast when a live event lands before the startup query resolves", async () => {
    let finishStartup: ((value: unknown) => void) | undefined;
    const startupQuery = new Promise<unknown>((resolve) => {
      finishStartup = resolve;
    });
    const harness = createHarness(() => startupQuery);
    const setupPromise = setup(harness.context);
    harness.emitWarning({ id: "raced", message: "live first", variant: "error" });
    finishStartup?.({ warnings: [{ id: "raced", message: "startup replay", variant: "error" }] });
    await setupPromise;
    expect(harness.toasts).toEqual([{ title: "context-lens", message: "live first", variant: "error" }]);
  });

  it("ignores invalid live payloads", async () => {
    const harness = createHarness(() => Promise.resolve({ warnings: [] }));
    await setup(harness.context);
    harness.emitWarning(null);
    harness.emitWarning("not-a-warning");
    harness.emitWarning({});
    harness.emitWarning({ message: "missing id", variant: "warning" });
    harness.emitWarning({ id: "missing-message", variant: "warning" });
    harness.emitWarning({ id: "bad-id-type", message: 42, variant: "warning" });
    harness.emitWarning({ id: "bad-variant", message: "x", variant: "info" });
    harness.emitWarning({ id: "bad-session", message: "x", variant: "error", sessionID: 7 });
    expect(harness.toasts).toEqual([]);
  });

  it("ignores invalid startup warnings", async () => {
    const harness = createHarness(() =>
      Promise.resolve({
        warnings: [
          null,
          "oops",
          { message: "no id", variant: "warning" },
          { id: "s", message: "m", variant: "info" },
          { id: 7, message: "m", variant: "warning" },
          { id: "s", message: "m", variant: "warning", sessionID: false },
        ],
      }),
    );
    await setup(harness.context);
    expect(harness.toasts).toEqual([]);
  });

  it("ignores startup responses that are not warning lists", async () => {
    const missing = createHarness(() => Promise.resolve(undefined));
    await setup(missing.context);
    expect(missing.toasts).toEqual([]);
    const notAnObject = createHarness(() => Promise.resolve(42));
    await setup(notAnObject.context);
    expect(notAnObject.toasts).toEqual([]);
    const wrongShape = createHarness(() => Promise.resolve({ warnings: "nope" }));
    await setup(wrongShape.context);
    expect(wrongShape.toasts).toEqual([]);
  });

  it("swallows a rejected startup query", async () => {
    const harness = createHarness(() => Promise.reject(new Error("query unavailable")));
    const cleanup = await setup(harness.context);
    expect(typeof cleanup).toBe("function");
    expect(harness.toasts).toEqual([]);
  });

  it("toasts unique warnings while capping the seen list at 100 ids", async () => {
    const warnings = Array.from({ length: 150 }, (_unused, index) => ({
      id: `warning-${index}`,
      message: `message ${index}`,
      variant: "warning",
    }));
    const harness = createHarness(() => Promise.resolve({ warnings }));
    await setup(harness.context);
    expect(harness.toasts).toHaveLength(150);
    expect(harness.storedSeenIds()).toHaveLength(100);
    expect(harness.storedSeenIds()[0]).toBe("warning-50");
    expect(harness.storedSeenIds().at(-1)).toBe("warning-149");
  });

  it("returns a cleanup that unsubscribes exactly once", async () => {
    const harness = createHarness(() => Promise.resolve({ warnings: [] }));
    const cleanup = await setup(harness.context);
    cleanup();
    expect(harness.unsubscribeCount()).toBe(1);
  });
});

describe("tui entry", () => {
  it("default-exports only the registration entry", () => {
    expect(Object.keys(tuiEntry)).toEqual(["default"]);
  });

  it("declares the tui plugin id and reuses the shared setup", () => {
    expect(tuiEntry.default.id).toBe("opencode-context-lens.tui");
    expect(tuiEntry.default.setup).toBe(setup);
  });

  it("turns an unusable host context into an empty cleanup", async () => {
    const cleanup = await setup({} as Plugin.Context);
    expect(typeof cleanup).toBe("function");
    expect(cleanup()).toBeUndefined();
  });
});
