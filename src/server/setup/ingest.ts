import type { CompletedObservation } from "@/pairing";
import type { CapturePolicy } from "@/policy";
import type { ContextLensClient, ContextLensResult } from "@/transport";

import type { CaptureFailureReporter } from "./failures";
import type { CapturePayloadBuilder } from "./payload";

const UNKNOWN_HOST = "unknown host";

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
    const result = await this.sendCapture(observation);
    if (result === undefined) {
      this.failures.observationDropped();
    } else if (!result.ok && this.policy.markIngestFailed(sessionID)) {
      this.failures.ingestFailed(sessionID, result.reason);
    }
    this.reportDecodeFailure(observation);
  }

  private async sendCapture(observation: CompletedObservation): Promise<ContextLensResult | undefined> {
    try {
      const payload = this.builder.build(observation);
      return await this.client.send(payload);
    } catch {
      return undefined;
    }
  }

  private reportDecodeFailure(observation: CompletedObservation): void {
    const failure = observation.request.decodeFailure ?? observation.response.decodeFailure;
    if (failure === undefined) {
      return;
    }
    const { sessionID } = observation.metadata;
    if (!this.policy.markDecodeFailed(sessionID)) {
      return;
    }
    this.failures.decodeFailed(
      sessionID,
      failure.encoding,
      failure.side,
      resolveRequestHost(observation.request.url),
    );
  }
}

function resolveRequestHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return UNKNOWN_HOST;
  }
}
