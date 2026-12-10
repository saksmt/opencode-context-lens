import type { RpcClient } from "@opencode/client";
import type { Plugin } from "@opencode/plugin/tui";
import type { WarningPayload } from "@/rpc/contract";
import { ContextLensRpc } from "@/rpc/contract";

interface SeenWarnings {
  seen: string[];
}

type MutateSeenWarnings = (mutation: (draft: SeenWarnings) => void) => void;

export interface TuiWarningPresenter {
  start: () => Promise<Plugin.Cleanup>;
}

export const TuiWarningPresenter = {
  create(context: Plugin.Context): TuiWarningPresenter {
    return new DefaultTuiWarningPresenter(context);
  },
};

class DefaultTuiWarningPresenter implements TuiWarningPresenter {
  private static readonly SEEN_WARNING_STORAGE_KEY = "seen-warning-ids";
  private readonly context: Plugin.Context;
  private readonly client: RpcClient<typeof ContextLensRpc>;
  private readonly seen: SeenWarnings;
  private readonly mutate: MutateSeenWarnings;
  private readonly toastTitle: string;
  private readonly seenWarningLimit: number;

  constructor(context: Plugin.Context, toastTitle: string = "context-lens", seenWarningLimit: number = 100) {
    this.context = context;
    this.client = context.client.rpc(ContextLensRpc);
    const [seen, mutate] = context.storage.memory<SeenWarnings>(
      DefaultTuiWarningPresenter.SEEN_WARNING_STORAGE_KEY,
      { initial: { seen: [] } },
    );
    this.seen = seen;
    this.mutate = mutate;
    this.toastTitle = toastTitle;
    this.seenWarningLimit = seenWarningLimit;
  }

  async start(): Promise<Plugin.Cleanup> {
    const unsubscribe = this.client.events.on("warning", (event) => {
      this.presentWarning(event.data);
    });
    const startupWarnings = await this.client.getStartupWarnings({}).catch(() => undefined);
    this.presentWarnings(startupWarnings);
    return unsubscribe;
  }

  private presentWarnings(value: unknown): void {
    if (typeof value !== "object" || value === null) {
      return;
    }
    const { warnings } = value as Record<string, unknown>;
    if (!Array.isArray(warnings)) {
      return;
    }
    for (const warning of warnings) {
      this.presentWarning(warning);
    }
  }

  private presentWarning(value: unknown): void {
    const warning = toWarningPayload(value);
    if (warning === undefined || this.seen.seen.includes(warning.id)) {
      return;
    }
    this.mutate((draft) => {
      draft.seen.push(warning.id);
      if (draft.seen.length > this.seenWarningLimit) {
        draft.seen.splice(0, draft.seen.length - this.seenWarningLimit);
      }
    });
    const toast = {
      title: this.toastTitle,
      message: warning.message,
      variant: warning.variant,
    };
    if (warning.sessionID === undefined) {
      this.context.ui.toast.show(toast);
      return;
    }
    this.context.ui.toast.show({ ...toast, sessionID: warning.sessionID });
  }
}

function toWarningPayload(value: unknown): WarningPayload | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { id, message, variant, sessionID } = value as Record<string, unknown>;
  if (typeof id !== "string" || typeof message !== "string") {
    return undefined;
  }
  if (variant !== "warning" && variant !== "error") {
    return undefined;
  }
  if (sessionID !== undefined && typeof sessionID !== "string") {
    return undefined;
  }
  if (sessionID === undefined) {
    return { id, message, variant };
  }
  return { id, message, variant, sessionID };
}

export async function setup(context: Plugin.Context): Promise<Plugin.Cleanup> {
  try {
    return await TuiWarningPresenter.create(context).start();
  } catch {
    return () => undefined;
  }
}
