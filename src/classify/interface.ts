import type { ApiFormat, Provider } from "@contextio/core";

import { PathClassifier } from "@/classify/by-path";
import { ProviderClassifier } from "@/classify/by-provider";
import { ContextLensClassifier } from "@/classify/via-context-lens";

export interface SessionFormat {
  provider: Provider;
  apiFormat: ApiFormat;
}

export interface ClassifierInput {
  url: string;
  headers: Readonly<Record<string, string>>;
  providerID: string;
  modelID: string;
  requestBody: unknown;
  providerPackage?: string;
  modelPackage?: string;
  canonical?: string;
}

export interface SessionClassifier {
  classify: (session: ClassifierInput) => SessionFormat | null;
}

export const SessionClassifier = {
  chain(...classifiers: readonly SessionClassifier[]): SessionClassifier {
    return {
      classify(session: ClassifierInput): SessionFormat | null {
        for (const classifier of classifiers) {
          const format = classifier.classify(session);
          if (format !== null) {
            return format;
          }
        }
        return null;
      },
    };
  },

  byProvider(): SessionClassifier {
    return new ProviderClassifier();
  },

  byPath(): SessionClassifier {
    return new PathClassifier();
  },

  viaContextLens(): SessionClassifier {
    return new ContextLensClassifier(SessionClassifier.byPath());
  },

  createDefault(): SessionClassifier {
    return SessionClassifier.chain(
      SessionClassifier.byPath(),
      SessionClassifier.byProvider(),
      SessionClassifier.viaContextLens(),
    );
  },
};
