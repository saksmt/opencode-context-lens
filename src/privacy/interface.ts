import { NoPrivacy } from "./none";
import { StripAuthPrivacy } from "./strip-auth";

export interface PrivacyMode {
  sanitizeHeaders: (headers: Readonly<Record<string, string>>) => Record<string, string>;
  sanitizeUrl: (url: string) => string;
  displayUrl: (url: string) => string;
}

const DEFAULT_SENSITIVE_HEADERS: readonly RegExp[] = [
  /^authorization$/iu,
  /^proxy-authorization$/iu,
  /^x-api-key$/iu,
  /^api-key$/iu,
  /^x-goog-api-key$/iu,
  /^cookie$/iu,
  /^set-cookie$/iu,
];

const DEFAULT_SENSITIVE_QUERY_PARAMETERS: readonly RegExp[] = [
  /^key$/iu,
  /^api_key$/iu,
  /^api-key$/iu,
  /^apikey$/iu,
  /^access_token$/iu,
];

export const PrivacyMode = {
  create(mode: "none" | "strip-auth"): PrivacyMode {
    if (mode === "none") {
      return new NoPrivacy();
    }
    return new StripAuthPrivacy(DEFAULT_SENSITIVE_HEADERS, DEFAULT_SENSITIVE_QUERY_PARAMETERS);
  },
};
