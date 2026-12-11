import type { CaptureData } from "@contextio/core";
import type { Server } from "bun";
import { serve } from "bun";

const MOCK_HOST = "127.0.0.1";
const HEALTH_PATH = "/health";
const INGEST_PATH = "/api/ingest";

async function handleRequest(request: Request, captures: CaptureData[]): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (request.method === "GET" && pathname === HEALTH_PATH) {
    return new Response("ok", { status: 200 });
  }
  if (request.method === "POST" && pathname === INGEST_PATH) {
    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return new Response("malformed ingest body", { status: 400 });
    }
    captures.push(payload as CaptureData);
    return new Response(null, { status: 200 });
  }
  return new Response("not found", { status: 404 });
}

export class MockContextLens {
  private readonly activeServer: Server<undefined>;
  private readonly recordedCaptures: CaptureData[];

  private constructor(activeServer: Server<undefined>, recordedCaptures: CaptureData[]) {
    this.activeServer = activeServer;
    this.recordedCaptures = recordedCaptures;
  }

  static start(): MockContextLens {
    const recordedCaptures: CaptureData[] = [];
    const activeServer = serve({
      hostname: MOCK_HOST,
      port: 0,
      fetch: (request: Request): Promise<Response> => handleRequest(request, recordedCaptures),
    });
    return new MockContextLens(activeServer, recordedCaptures);
  }

  get url(): string {
    const { port } = this.activeServer;
    if (port === undefined) {
      throw new Error("mock context-lens server has no bound port");
    }
    return `http://${MOCK_HOST}:${port}`;
  }

  get captures(): readonly CaptureData[] {
    return this.recordedCaptures;
  }

  stop(): Promise<void> {
    return this.activeServer.stop(true);
  }
}
