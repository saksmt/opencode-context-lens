import type { Logger } from "@/logger";
import type { ServerWarningReporter } from "@/server/warnings";

const DROPPED_OBSERVATION_MESSAGE =
  "context-lens capture dropped one observation after an unexpected failure.";

export class CaptureFailureReporter {
  private readonly warnings: ServerWarningReporter;
  private readonly ingestUrl: string;
  private readonly logger: Logger;

  constructor(warnings: ServerWarningReporter, ingestUrl: string, logger: Logger) {
    this.warnings = warnings;
    this.ingestUrl = ingestUrl;
    this.logger = logger;
  }

  ingestFailed(sessionID: string, reason: string): void {
    this.warnings.ingestFailure(sessionID, this.ingestUrl, reason);
  }

  observationDropped(): void {
    this.logger.error(DROPPED_OBSERVATION_MESSAGE);
  }
}
