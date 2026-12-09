import { describe, expect, it } from "bun:test";
import type { ClassifierInput } from "../src/classify";
import { SessionClassifier } from "../src/classify";

function buildInput(overrides: Partial<ClassifierInput>): ClassifierInput {
  return {
    url: "https://api.example.com/v1",
    headers: {},
    providerID: "mystery-provider",
    modelID: "mystery-model",
    requestBody: {},
    ...overrides,
  };
}

describe("SessionClassifier.chain", () => {
  it("returns the first non-null format and null when every classifier declines", () => {
    const declining: SessionClassifier = { classify: () => null };
    const first: SessionClassifier = { classify: () => ({ provider: "openai", apiFormat: "responses" }) };
    const second: SessionClassifier = { classify: () => ({ provider: "gemini", apiFormat: "gemini" }) };
    const input = buildInput({});

    expect(SessionClassifier.chain(first, second).classify(input)).toEqual({
      provider: "openai",
      apiFormat: "responses",
    });
    expect(SessionClassifier.chain(declining, second).classify(input)).toEqual({
      provider: "gemini",
      apiFormat: "gemini",
    });
    expect(SessionClassifier.chain(declining, declining).classify(input)).toBeNull();
  });
});

describe("SessionClassifier.createDefault", () => {
  it("runs the path classifier before the provider classifier", () => {
    const input = buildInput({
      url: "https://api.openai.com/v1/messages",
      providerPackage: "@opencode/ai/providers/openai",
    });

    expect(SessionClassifier.byProvider().classify(input)).toEqual({
      provider: "openai",
      apiFormat: "chat-completions",
    });
    expect(SessionClassifier.createDefault().classify(input)).toEqual({
      provider: "anthropic",
      apiFormat: "anthropic-messages",
    });
  });

  it("runs the provider classifier before the context-lens fallback", () => {
    const input = buildInput({
      url: "https://gateway.example.com/api/things",
      providerPackage: "@opencode/ai/providers/anthropic",
    });

    expect(SessionClassifier.byPath().classify(input)).toBeNull();
    expect(SessionClassifier.viaContextLens().classify(input)).toEqual({
      provider: "chatgpt",
      apiFormat: "chatgpt-backend",
    });
    expect(SessionClassifier.createDefault().classify(input)).toEqual({
      provider: "anthropic",
      apiFormat: "anthropic-messages",
    });
  });

  it("falls through to the context-lens fallback when nothing else matches", () => {
    const input = buildInput({ url: "https://api.example.com/v1/models/gpt-5" });

    expect(SessionClassifier.byPath().classify(input)).toBeNull();
    expect(SessionClassifier.byProvider().classify(input)).toBeNull();
    expect(SessionClassifier.createDefault().classify(input)).toEqual({
      provider: "openai",
      apiFormat: "unknown",
    });
  });
});

describe("metadata precedence", () => {
  it("prefers the model package over the provider package", () => {
    const input = buildInput({
      modelPackage: "@opencode/ai/providers/anthropic",
      providerPackage: "@opencode/ai/providers/openai",
    });

    expect(SessionClassifier.byProvider().classify(input)).toEqual({
      provider: "anthropic",
      apiFormat: "anthropic-messages",
    });
  });

  it("prefers the provider package over the provider id", () => {
    const input = buildInput({
      providerPackage: "@opencode/ai/providers/anthropic",
      providerID: "openai",
    });

    expect(SessionClassifier.byProvider().classify(input)).toEqual({
      provider: "anthropic",
      apiFormat: "anthropic-messages",
    });
  });

  it("prefers the canonical id over the provider id when no package matches", () => {
    const input = buildInput({ canonical: "googleVertex", providerID: "openai" });

    expect(SessionClassifier.byProvider().classify(input)).toEqual({
      provider: "vertex",
      apiFormat: "gemini",
    });
  });

  it("falls back to the provider id when no package matches", () => {
    const input = buildInput({ providerID: "anthropic" });

    expect(SessionClassifier.byProvider().classify(input)).toEqual({
      provider: "anthropic",
      apiFormat: "anthropic-messages",
    });
  });
});

describe("protocol subpaths and path markers", () => {
  it("maps the vertex Claude package to anthropic messages", () => {
    const input = buildInput({
      url: "https://vertex.example.com/projects/p/locations/us/publishers/anthropic/models/claude-sonnet-4",
      providerPackage: "@opencode/ai/providers/google-vertex/messages",
      modelID: "claude-sonnet-4",
    });

    expect(SessionClassifier.createDefault().classify(input)).toEqual({
      provider: "anthropic",
      apiFormat: "anthropic-messages",
    });
  });

  it("maps a vertex package with a Claude model to anthropic messages", () => {
    const input = buildInput({
      url: "https://vertex.example.com/projects/p/locations/us/publishers/anthropic/models/claude-sonnet-4",
      providerPackage: "@opencode/ai/providers/google-vertex",
      modelID: "claude-sonnet-4",
    });

    expect(SessionClassifier.createDefault().classify(input)).toEqual({
      provider: "anthropic",
      apiFormat: "anthropic-messages",
    });
  });

  it("maps an explicit protocol subpath", () => {
    const classify = (input: ClassifierInput) => SessionClassifier.byProvider().classify(input);
    const chat = buildInput({ providerPackage: "@opencode/ai/providers/openai/chat" });
    const responses = buildInput({ providerPackage: "@opencode/ai/providers/openai/responses" });
    const vertexResponses = buildInput({ providerPackage: "@opencode/ai/providers/google-vertex/responses" });

    expect(classify(chat)).toEqual({ provider: "openai", apiFormat: "chat-completions" });
    expect(classify(responses)).toEqual({ provider: "openai", apiFormat: "responses" });
    expect(classify(vertexResponses)).toEqual({ provider: "openai", apiFormat: "responses" });
  });

  it("maps strong path markers without package metadata", () => {
    expect(
      SessionClassifier.byPath().classify(buildInput({ url: "https://api.anthropic.com/v1/messages" })),
    ).toEqual({ provider: "anthropic", apiFormat: "anthropic-messages" });
    expect(
      SessionClassifier.byPath().classify(
        buildInput({
          url: "https://vertex.example.com/projects/p/locations/us/publishers/google/models/gemini",
        }),
      ),
    ).toEqual({ provider: "vertex", apiFormat: "gemini" });
    expect(
      SessionClassifier.byPath().classify(
        buildInput({
          url: "https://generativelanguage.example.com/v1beta/models/gemini:streamGenerateContent",
        }),
      ),
    ).toEqual({ provider: "gemini", apiFormat: "gemini" });
    expect(
      SessionClassifier.byPath().classify(
        buildInput({ url: "https://chatgpt.example.com/backend-api/conversation" }),
      ),
    ).toEqual({ provider: "chatgpt", apiFormat: "chatgpt-backend" });
    expect(
      SessionClassifier.byPath().classify(buildInput({ url: "https://pi.example.com/codex/responses" })),
    ).toEqual({
      provider: "chatgpt",
      apiFormat: "chatgpt-backend",
    });
  });

  it("maps an anthropic-version header to anthropic messages", () => {
    const input = buildInput({ headers: { "anthropic-version": "2023-06-01" } });

    expect(SessionClassifier.byPath().classify(input)).toEqual({
      provider: "anthropic",
      apiFormat: "anthropic-messages",
    });
  });

  it("normalizes aisdk prefixes, opencode-ai aliases, and versions", () => {
    const thirdParty = buildInput({ modelPackage: "aisdk:@ai-sdk/openai@1.0.0" });
    const aliased = buildInput({ providerPackage: "@opencode-ai/ai/providers/anthropic@2.0.0" });

    expect(SessionClassifier.byProvider().classify(thirdParty)).toEqual({
      provider: "openai",
      apiFormat: "chat-completions",
    });
    expect(SessionClassifier.byProvider().classify(aliased)).toEqual({
      provider: "anthropic",
      apiFormat: "anthropic-messages",
    });
  });

  it("classifies bedrock packages by their model id", () => {
    const claude = buildInput({
      providerPackage: "@opencode/ai/providers/amazon-bedrock",
      modelID: "anthropic.claude-sonnet-4",
    });
    const llama = buildInput({
      providerPackage: "@opencode/ai/providers/amazon-bedrock",
      modelID: "meta.llama3-70b",
    });

    expect(SessionClassifier.byProvider().classify(claude)).toEqual({
      provider: "anthropic",
      apiFormat: "anthropic-messages",
    });
    expect(SessionClassifier.byProvider().classify(llama)).toEqual({
      provider: "unknown",
      apiFormat: "unknown",
    });
  });
});

describe("OpenAI family body inference", () => {
  it("selects responses when the body carries input", () => {
    const input = buildInput({
      providerPackage: "@opencode/ai/providers/openai",
      requestBody: { input: "hello" },
    });

    expect(SessionClassifier.createDefault().classify(input)).toEqual({
      provider: "openai",
      apiFormat: "responses",
    });
  });

  it("selects responses when the body carries instructions", () => {
    const input = buildInput({
      providerPackage: "@opencode/ai/providers/openai",
      requestBody: { instructions: "be brief" },
    });

    expect(SessionClassifier.createDefault().classify(input)).toEqual({
      provider: "openai",
      apiFormat: "responses",
    });
  });

  it("selects chat-completions when the body carries messages", () => {
    const input = buildInput({
      providerPackage: "@opencode/ai/providers/openai",
      requestBody: { messages: [{ role: "user", content: "hello" }] },
    });

    expect(SessionClassifier.createDefault().classify(input)).toEqual({
      provider: "openai",
      apiFormat: "chat-completions",
    });
  });

  it("defaults to chat-completions when the body carries no known shape", () => {
    const input = buildInput({ providerPackage: "@opencode/ai/providers/openai" });

    expect(SessionClassifier.createDefault().classify(input)).toEqual({
      provider: "openai",
      apiFormat: "chat-completions",
    });
  });
});

describe("context-lens fallback correction", () => {
  it("corrects the /api/ chatgpt false positive for chat completions", () => {
    const input = buildInput({ url: "https://openrouter.ai/api/v1/chat/completions" });

    expect(SessionClassifier.viaContextLens().classify(input)).toEqual({
      provider: "openai",
      apiFormat: "chat-completions",
    });
    expect(SessionClassifier.createDefault().classify(input)).toEqual({
      provider: "openai",
      apiFormat: "chat-completions",
    });
  });

  it("corrects the /api/ chatgpt false positive for responses", () => {
    const input = buildInput({ url: "https://openrouter.ai/api/v1/responses" });

    expect(SessionClassifier.viaContextLens().classify(input)).toEqual({
      provider: "openai",
      apiFormat: "responses",
    });
  });
});

describe("unrecognized requests", () => {
  it("returns unknown for unrecognized packages and paths", () => {
    const input = buildInput({
      url: "https://example.com/totally/unrecognized",
      canonical: "mystery-canonical",
      providerID: "mystery-provider",
    });

    expect(SessionClassifier.createDefault().classify(input)).toEqual({
      provider: "unknown",
      apiFormat: "unknown",
    });
  });

  it("does not throw on a malformed url", () => {
    const input = buildInput({ url: "::::not a url::::" });

    expect(() => SessionClassifier.createDefault().classify(input)).not.toThrow();
    expect(SessionClassifier.createDefault().classify(input)).toEqual({
      provider: "unknown",
      apiFormat: "unknown",
    });
  });

  it("does not throw on a malformed body", () => {
    const input = buildInput({
      providerPackage: "@opencode/ai/providers/openai",
      requestBody: "not-an-object",
    });

    expect(SessionClassifier.createDefault().classify(input)).toEqual({
      provider: "openai",
      apiFormat: "chat-completions",
    });
  });
});
