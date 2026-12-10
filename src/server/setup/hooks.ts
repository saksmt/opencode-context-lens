import type { Plugin } from "@opencode/plugin";

import { RequestObserver } from "@/pairing";
import type { CapturePolicy } from "@/policy";
import { isSessionKind } from "@/session";

import type { Disposal } from "./disposal";
import { sequenceDisposals } from "./disposal";
import type { CaptureIngest } from "./ingest";

export class HttpCaptureHooks {
  private readonly policy: CapturePolicy;
  private readonly ingest: CaptureIngest;
  private readonly observer: RequestObserver;
  private readonly disposals: Disposal[] = [];

  constructor(policy: CapturePolicy, ingest: CaptureIngest) {
    this.policy = policy;
    this.ingest = ingest;
    this.observer = RequestObserver.create();
  }

  async register(context: Plugin.Context): Promise<void> {
    const requestRegistration = await context.session.hook("http.request", (input) => {
      if (!isSessionKind(input.kind)) {
        return;
      }
      if (!this.policy.canCapture(input.sessionID, input.kind)) {
        return;
      }
      this.observer.observe(input.request, {
        sessionID: input.sessionID,
        kind: input.kind,
        model: { id: input.model.id, providerID: input.model.providerID },
      });
    });
    this.disposals.push(() => requestRegistration.dispose());

    const responseRegistration = await context.session.hook("http.response", (input) => {
      this.observer.complete(input.request, input.response, (observation) => {
        this.ingest.handle(observation);
      });
    });
    this.disposals.push(() => responseRegistration.dispose());
  }

  dispose(): Promise<void> {
    return sequenceDisposals(this.disposals);
  }
}
