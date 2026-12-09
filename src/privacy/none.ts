import { BasePrivacy } from "./base";
import type { PrivacyMode } from "./interface";

export class NoPrivacy extends BasePrivacy implements PrivacyMode {
  sanitizeHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
    return { ...headers };
  }

  sanitizeUrl(url: string): string {
    return url;
  }
}
