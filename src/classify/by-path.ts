import type { ClassifierInput, SessionClassifier, SessionFormat } from "@/classify/interface";

export class PathClassifier implements SessionClassifier {
  private static readonly VERTEX_MODEL_PATH =
    /\/projects\/[^/]+\/locations\/[^/]+\/publishers\/google\/models\//u;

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
    return PathClassifier.resolvePathMarker(pathname, headers);
  }

  private static resolvePathMarker(
    pathname: string,
    headers: Readonly<Record<string, string>>,
  ): SessionFormat | null {
    if (pathname.startsWith("/backend-api/") || pathname.includes("/codex/")) {
      return { provider: "chatgpt", apiFormat: "chatgpt-backend" };
    }
    if (pathname.includes("/v1/messages") || "anthropic-version" in headers) {
      return { provider: "anthropic", apiFormat: "anthropic-messages" };
    }
    if (PathClassifier.VERTEX_MODEL_PATH.test(pathname)) {
      return { provider: "vertex", apiFormat: "gemini" };
    }
    if (
      pathname.includes(":generateContent") ||
      pathname.includes(":streamGenerateContent") ||
      pathname.includes("/v1internal:")
    ) {
      return { provider: "gemini", apiFormat: "gemini" };
    }
    if (pathname.includes("/responses")) {
      return { provider: "openai", apiFormat: "responses" };
    }
    if (pathname.includes("/chat/completions")) {
      return { provider: "openai", apiFormat: "chat-completions" };
    }
    return null;
  }
}
