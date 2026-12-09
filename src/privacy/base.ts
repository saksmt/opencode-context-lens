import type { PrivacyMode } from "./interface";

export abstract class BasePrivacy implements PrivacyMode {
  abstract sanitizeHeaders(headers: Readonly<Record<string, string>>): Record<string, string>;
  abstract sanitizeUrl(url: string): string;

  displayUrl(url: string): string {
    try {
      const parsed = new URL(url);
      parsed.username = "";
      parsed.password = "";
      parsed.search = "";
      parsed.hash = "";
      return parsed.toString();
    } catch {
      return "";
    }
  }
}
