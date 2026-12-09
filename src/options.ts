export interface Settings {
  enabled: boolean;
  ingestUrl: string;
  healthUrl: string;
  privacy: "none" | "strip-auth";
  privacyFallback: boolean;
}

export type ParseResult =
  | { ok: true; settings: Settings }
  | { ok: false; option: string; expectation: string };

type PrivacyOption = "none" | "strip-auth" | "context-lens-redact";

const DEFAULT_INGEST_URL = "http://localhost:4041/api/ingest";
const DEFAULT_PRIVACY = "strip-auth";
const INGEST_PATH_SUFFIX = "/api/ingest";
const HEALTH_PATH = "/health";
const ENABLED_EXPECTATION = "a boolean";
const URL_EXPECTATION = "a non-empty absolute http(s) URL";
const PRIVACY_EXPECTATION = "one of none, strip-auth, or context-lens-redact";

function isAbsoluteHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isPrivacyOption(value: unknown): value is PrivacyOption {
  return value === "none" || value === "strip-auth" || value === "context-lens-redact";
}

function deriveHealthUrl(ingestUrl: string): string {
  const parsed = new URL(ingestUrl);
  const { pathname } = parsed;
  let basePath = "";
  if (pathname.endsWith(INGEST_PATH_SUFFIX)) {
    basePath = pathname.slice(0, -INGEST_PATH_SUFFIX.length);
  }
  parsed.pathname = `${basePath}${HEALTH_PATH}`;
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

export function parseOptions(options: Readonly<Record<string, unknown>>): ParseResult {
  const enabledValue = options.enabled;
  let enabled = false;
  if (enabledValue !== undefined) {
    if (typeof enabledValue !== "boolean") {
      return { ok: false, option: "enabled", expectation: ENABLED_EXPECTATION };
    }
    enabled = enabledValue;
  }

  const urlValue = options.url;
  let ingestUrl = DEFAULT_INGEST_URL;
  if (urlValue !== undefined) {
    if (!isAbsoluteHttpUrl(urlValue)) {
      return { ok: false, option: "url", expectation: URL_EXPECTATION };
    }
    ingestUrl = urlValue;
  }

  const healthUrlValue = options.healthUrl;
  let healthUrl: string;
  if (healthUrlValue === undefined) {
    healthUrl = deriveHealthUrl(ingestUrl);
  } else if (isAbsoluteHttpUrl(healthUrlValue)) {
    healthUrl = healthUrlValue;
  } else {
    return { ok: false, option: "healthUrl", expectation: URL_EXPECTATION };
  }

  const privacyValue = options.privacy;
  let privacy: PrivacyOption = DEFAULT_PRIVACY;
  if (privacyValue !== undefined) {
    if (!isPrivacyOption(privacyValue)) {
      return { ok: false, option: "privacy", expectation: PRIVACY_EXPECTATION };
    }
    privacy = privacyValue;
  }

  let privacyFallback = false;
  let effectivePrivacy: "none" | "strip-auth";
  if (privacy === "context-lens-redact") {
    privacyFallback = true;
    effectivePrivacy = "strip-auth";
  } else {
    effectivePrivacy = privacy;
  }

  return {
    ok: true,
    settings: { enabled, ingestUrl, healthUrl, privacy: effectivePrivacy, privacyFallback },
  };
}
