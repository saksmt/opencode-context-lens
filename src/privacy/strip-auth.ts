import { BasePrivacy } from "./base";
import type { PrivacyMode } from "./interface";

export class StripAuthPrivacy extends BasePrivacy implements PrivacyMode {
  private readonly sensitiveHeaderNames: readonly RegExp[];
  private readonly sensitiveQueryParameterNames: readonly RegExp[];

  constructor(sensitiveHeaderNames: readonly RegExp[], sensitiveQueryParameterNames: readonly RegExp[]) {
    super();
    this.sensitiveHeaderNames = sensitiveHeaderNames;
    this.sensitiveQueryParameterNames = sensitiveQueryParameterNames;
  }

  sanitizeHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
    const sanitized: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) {
      if (!this.sensitiveHeaderNames.some((pattern) => pattern.test(name))) {
        sanitized[name] = value;
      }
    }
    return sanitized;
  }

  sanitizeUrl(url: string): string {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return "";
    }
    for (const name of Array.from(parsed.searchParams.keys())) {
      if (this.sensitiveQueryParameterNames.some((pattern) => pattern.test(name))) {
        parsed.searchParams.delete(name);
      }
    }
    parsed.username = "";
    parsed.password = "";
    parsed.hash = "";
    return parsed.toString();
  }
}
