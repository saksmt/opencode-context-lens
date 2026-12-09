import { classifyRequest } from "@contextio/core";

import type { ClassifierInput, SessionClassifier, SessionFormat } from "@/classify/interface";

export class ContextLensClassifier implements SessionClassifier {
  private readonly fallback: SessionClassifier;

  constructor(fallback: SessionClassifier) {
    this.fallback = fallback;
  }

  classify(session: ClassifierInput): SessionFormat | null {
    let pathname: string;
    try {
      ({ pathname } = new URL(session.url));
    } catch {
      pathname = "";
    }
    const headers = Object.fromEntries(
      Object.entries(session.headers).map(([key, value]): [string, string] => [key.toLowerCase(), value]),
    );
    const detected = classifyRequest(pathname, headers);
    if (detected.provider !== "chatgpt") {
      return detected;
    }
    if (pathname.startsWith("/backend-api/") || pathname.includes("/codex/")) {
      return detected;
    }
    return this.fallback.classify(session) ?? detected;
  }
}
