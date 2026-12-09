import type { ApiFormat, Provider } from "@contextio/core";

import type { ClassifierInput, SessionClassifier, SessionFormat } from "@/classify/interface";

interface PackageFamily {
  provider: Provider;
  format: ApiFormat | null;
}

export class ProviderClassifier implements SessionClassifier {
  private static readonly DEFAULT_FORMATS: Record<Provider, ApiFormat> = {
    anthropic: "anthropic-messages",
    openai: "chat-completions",
    chatgpt: "chatgpt-backend",
    gemini: "gemini",
    vertex: "gemini",
    unknown: "unknown",
  };

  private static readonly PROTOCOL_SUBPATH_FORMATS: Record<string, ApiFormat> = {
    messages: "anthropic-messages",
    chat: "chat-completions",
    responses: "responses",
    gemini: "gemini",
  };

  private static readonly OPENAI_PACKAGE_NAMES = new Set(
    `openai azure openrouter vercel-ai-gateway cloudflare opencode xai groq mistral deepseek
    cerebras alibaba minimax moonshot zai deepinfra digitalocean fireworks baseten togetherai
    venice meta cohere byteplus volcengine typesafe vllm lmstudio ollama github gitlab`.split(/\s+/u),
  );

  private static readonly OPENAI_IDENTITY_KEYS = new Set(
    "openai azure openrouter mistral gitlab githubcopilot opencode xai groq deepseek cerebras".split(" "),
  );

  private static readonly TRAILING_VERSION_PATTERN = /@[^/@]+$/u;

  private static readonly OPENCODE_AI_ALIAS_PATTERN = /^@opencode-ai\/ai\//u;

  classify(session: ClassifierInput): SessionFormat | null {
    const modelFormat = ProviderClassifier.resolvePackageFormat(session.modelPackage, session);
    if (modelFormat !== null) {
      return modelFormat;
    }
    const providerFormat = ProviderClassifier.resolvePackageFormat(session.providerPackage, session);
    if (providerFormat !== null) {
      return providerFormat;
    }
    return ProviderClassifier.resolveIdentityFormat(session);
  }

  private static resolvePackageFormat(
    candidate: string | undefined,
    session: ClassifierInput,
  ): SessionFormat | null {
    const packageName = ProviderClassifier.normalizePackage(candidate);
    if (packageName === "") {
      return null;
    }
    const family = ProviderClassifier.resolvePackageFamily(packageName, session);
    if (family === null) {
      return null;
    }
    const subpathFormat = ProviderClassifier.resolveProtocolSubpath(packageName);
    if (subpathFormat !== null) {
      return { provider: family.provider, apiFormat: subpathFormat };
    }
    if (family.format !== null) {
      return { provider: family.provider, apiFormat: family.format };
    }
    if (family.provider === "openai") {
      return { provider: "openai", apiFormat: ProviderClassifier.resolveBodyFormat(session.requestBody) };
    }
    return { provider: family.provider, apiFormat: ProviderClassifier.DEFAULT_FORMATS[family.provider] };
  }

  private static normalizePackage(candidate: string | undefined): string {
    if (candidate === undefined) {
      return "";
    }
    const lowered = candidate.trim().toLowerCase().replace(ProviderClassifier.TRAILING_VERSION_PATTERN, "");
    let packageName = lowered;
    if (lowered.startsWith("aisdk:")) {
      packageName = lowered.slice("aisdk:".length);
    }
    return packageName.replace(ProviderClassifier.OPENCODE_AI_ALIAS_PATTERN, "@opencode/ai/");
  }

  private static resolvePackageFamily(packageName: string, session: ClassifierInput): PackageFamily | null {
    if (packageName.includes("anthropic")) {
      return { provider: "anthropic", format: null };
    }
    const vertexFamily = ProviderClassifier.resolveVertexPackageFamily(packageName, session);
    if (vertexFamily !== null) {
      return vertexFamily;
    }
    if (packageName.includes("amazon-bedrock/mantle")) {
      return { provider: "openai", format: null };
    }
    if (packageName.includes("google") || packageName.includes("gemini")) {
      return { provider: "gemini", format: null };
    }
    if (packageName.includes("openai-compatible-responses") || packageName.endsWith("/responses")) {
      return { provider: "openai", format: "responses" };
    }
    const packageSegments = packageName.split("/");
    if (packageSegments.some((segment) => ProviderClassifier.OPENAI_PACKAGE_NAMES.has(segment))) {
      return { provider: "openai", format: null };
    }
    if (packageSegments.includes("chatgpt")) {
      return { provider: "chatgpt", format: null };
    }
    if (packageName.includes("amazon-bedrock")) {
      const isAnthropic =
        session.modelID.toLowerCase().includes("anthropic") ||
        ProviderClassifier.hasAnthropicVersion(session.requestBody);
      if (isAnthropic) {
        return { provider: "anthropic", format: null };
      }
      return { provider: "unknown", format: null };
    }
    return null;
  }

  private static resolveVertexPackageFamily(
    packageName: string,
    session: ClassifierInput,
  ): PackageFamily | null {
    if (packageName.includes("google-vertex/messages")) {
      return { provider: "anthropic", format: null };
    }
    if (packageName.includes("google-vertex/chat") || packageName.includes("google-vertex/responses")) {
      return { provider: "openai", format: null };
    }
    if (packageName.includes("google-vertex/mistral") || packageName.includes("google-vertex/interactions")) {
      return { provider: "unknown", format: null };
    }
    if (!packageName.includes("google-vertex")) {
      return null;
    }
    if (
      session.modelID.toLowerCase().includes("claude") ||
      ProviderClassifier.hasAnthropicVersion(session.requestBody)
    ) {
      return { provider: "anthropic", format: null };
    }
    if (session.modelID.toLowerCase().includes("mistral")) {
      return { provider: "unknown", format: null };
    }
    return { provider: "vertex", format: null };
  }

  private static resolveProtocolSubpath(packageName: string): ApiFormat | null {
    const lastSegment = packageName.split("/").at(-1);
    if (lastSegment === undefined) {
      return null;
    }
    return ProviderClassifier.PROTOCOL_SUBPATH_FORMATS[lastSegment] ?? null;
  }

  private static resolveBodyFormat(requestBody: unknown): ApiFormat {
    if (
      ProviderClassifier.isRecord(requestBody) &&
      ("input" in requestBody || "instructions" in requestBody)
    ) {
      return "responses";
    }
    return "chat-completions";
  }

  private static resolveIdentityFormat(session: ClassifierInput): SessionFormat | null {
    const canonicalFormat = ProviderClassifier.resolveIdentityCandidate(session.canonical, session);
    if (canonicalFormat !== null) {
      return canonicalFormat;
    }
    return ProviderClassifier.resolveIdentityCandidate(session.providerID, session);
  }

  private static resolveIdentityCandidate(
    candidate: string | undefined,
    session: ClassifierInput,
  ): SessionFormat | null {
    if (!candidate) {
      return null;
    }
    return ProviderClassifier.mapIdentityKey(ProviderClassifier.normalizeIdentity(candidate), session);
  }

  private static mapIdentityKey(key: string, session: ClassifierInput): SessionFormat | null {
    if (key === "anthropic" || key === "claudeagent") {
      return { provider: "anthropic", apiFormat: "anthropic-messages" };
    }
    if (key === "google") {
      return { provider: "gemini", apiFormat: "gemini" };
    }
    if (key === "googlevertex") {
      return { provider: "vertex", apiFormat: "gemini" };
    }
    if (key === "amazonbedrock") {
      const isAnthropic =
        session.modelID.toLowerCase().includes("anthropic") ||
        ProviderClassifier.hasAnthropicVersion(session.requestBody);
      if (isAnthropic) {
        return { provider: "anthropic", apiFormat: "anthropic-messages" };
      }
      return { provider: "unknown", apiFormat: "unknown" };
    }
    if (ProviderClassifier.OPENAI_IDENTITY_KEYS.has(key)) {
      return { provider: "openai", apiFormat: ProviderClassifier.resolveBodyFormat(session.requestBody) };
    }
    return null;
  }

  private static normalizeIdentity(value: string): string {
    return value.toLowerCase().replace(/[-_]/gu, "");
  }

  private static hasAnthropicVersion(requestBody: unknown): boolean {
    return ProviderClassifier.isRecord(requestBody) && typeof requestBody.anthropic_version === "string";
  }

  private static isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
}
