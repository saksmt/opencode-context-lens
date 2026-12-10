import type { CompletedObservation } from "@/pairing";
import type { CapturePolicy } from "@/policy";
import type { ContextLensClient } from "@/transport";

import type { CaptureFailureReporter } from "./failures";
import type { CapturePayloadBuilder } from "./payload";

export class CaptureIngest {
  private readonly policy: CapturePolicy;
  private readonly builder: CapturePayloadBuilder;
  private readonly client: ContextLensClient;
  private readonly failures: CaptureFailureReporter;

  constructor(
    policy: CapturePolicy,
    builder: CapturePayloadBuilder,
    client: ContextLensClient,
    failures: CaptureFailureReporter,
  ) {
    this.policy = policy;
    this.builder = builder;
    this.client = client;
    this.failures = failures;
  }

  async handle(observation: CompletedObservation): Promise<void> {
    const { sessionID } = observation.metadata;
    if (!this.policy.canSend(sessionID)) {
      return;
    }
    try {
      const payload = this.builder.build(observation);
      const result = await this.client.send(payload);
      if (result.ok || !this.policy.markIngestFailed(sessionID)) {
        return;
      }
      this.failures.ingestFailed(sessionID, result.reason);
    } catch {
      this.failures.observationDropped();
    }
  }
}
