export type SessionKind = "primary" | "compaction" | "generate";

export function isSessionKind(value: string): value is SessionKind {
  return value === "primary" || value === "compaction" || value === "generate";
}

export function mapSessionId(sessionID: string, kind: SessionKind): string {
  if (kind === "primary") {
    return sessionID;
  }
  return `${sessionID}:${kind}`;
}
