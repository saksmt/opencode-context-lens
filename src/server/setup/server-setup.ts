import type { Plugin } from "@opencode/plugin";

import { SessionClassifier } from "@/classify";
import { Logger } from "@/logger";
import type { Settings } from "@/options";
import { parseOptions } from "@/options";
import { CapturePolicy } from "@/policy";
import { PrivacyMode } from "@/privacy";
import { ServerWarningReporter } from "@/server/warnings";
import { ContextLensClient } from "@/transport";

import type { Disposal } from "./disposal";
import { sequenceDisposals } from "./disposal";
import { CaptureFailureReporter } from "./failures";
import { HttpCaptureHooks } from "./hooks";
import { CaptureIngest } from "./ingest";
import { MetadataSnapshot } from "./metadata";
import { CapturePayloadBuilder } from "./payload";

const SETUP_FAILURE_MESSAGE = "context-lens setup failed; capture stays disabled until reload.";

export interface ServerSetupDependencies {
  fetchImpl?: typeof fetch;
  logger?: Logger;
}

export function setup(
  context: Plugin.Context,
  dependencies: ServerSetupDependencies = {},
): Promise<Plugin.Cleanup> {
  const logger = dependencies.logger ?? Logger.create();
  return new ServerSetup(context, dependencies.fetchImpl, logger).run();
}

class ServerSetup {
  private readonly context: Plugin.Context;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly logger: Logger;
  private warnings: ServerWarningReporter | undefined;
  private hooks: HttpCaptureHooks | undefined;

  constructor(context: Plugin.Context, fetchImpl: typeof fetch | undefined, logger: Logger) {
    this.context = context;
    this.fetchImpl = fetchImpl;
    this.logger = logger;
  }

  async run(): Promise<Plugin.Cleanup> {
    try {
      const warnings = await ServerWarningReporter.create(this.context.rpc, this.logger);
      this.warnings = warnings;
      await this.enableCapture(warnings);
    } catch {
      this.logger.error(SETUP_FAILURE_MESSAGE);
    }
    return this.createCleanup();
  }

  private async enableCapture(warnings: ServerWarningReporter): Promise<void> {
    const parsed = parseOptions(this.context.options);
    if (!parsed.ok) {
      warnings.invalidOptions(parsed.option, parsed.expectation);
      return;
    }
    const { settings } = parsed;
    if (settings.privacyFallback) {
      warnings.privacyFallback();
    }
    if (!settings.enabled) {
      return;
    }
    const client = ContextLensClient.create({
      ingestUrl: settings.ingestUrl,
      healthUrl: settings.healthUrl,
      fetchImpl: this.fetchImpl,
    });
    const health = await client.checkHealth();
    if (!health.ok) {
      warnings.loadTimeHealthFailure(settings.healthUrl, health.reason);
      return;
    }
    await this.registerCapture(settings, client, warnings);
  }

  private async registerCapture(
    settings: Settings,
    client: ContextLensClient,
    warnings: ServerWarningReporter,
  ): Promise<void> {
    const policy = CapturePolicy.create();
    const builder = new CapturePayloadBuilder(
      PrivacyMode.create(settings.privacy),
      SessionClassifier.createDefault(),
      await MetadataSnapshot.create(this.context),
    );
    const failures = new CaptureFailureReporter(warnings, settings.ingestUrl, this.logger);
    const ingest = new CaptureIngest(policy, builder, client, failures);
    const hooks = new HttpCaptureHooks(policy, ingest);
    this.hooks = hooks;
    await hooks.register(this.context);
  }

  private createCleanup(): Plugin.Cleanup {
    const disposals: Disposal[] = [];
    const { hooks } = this;
    if (hooks !== undefined) {
      disposals.push(() => hooks.dispose());
    }
    const { warnings } = this;
    if (warnings !== undefined) {
      disposals.push(() => warnings.dispose());
    }
    return () => sequenceDisposals(disposals);
  }
}
