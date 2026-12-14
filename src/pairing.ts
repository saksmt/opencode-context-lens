import type { BodyDecodeFailure, BodySide } from "@/body-decoding";
import { BodyDecoder } from "@/body-decoding";
import type { SessionKind } from "@/session";

const DEFAULT_MAX_AGE_MS = 600_000;
const DEFAULT_MAX_PENDING = 256;

export interface ModelReference {
  id: string;
  providerID: string;
}

export interface ObservationMetadata {
  sessionID: string;
  kind: SessionKind;
  model: ModelReference;
}

export interface RequestSnapshot {
  url: string;
  method: string;
  headers: Record<string, string>;
  bodyText: string;
  bodyBytes: number;
  decodeFailure?: BodyDecodeFailure;
  startedAt: string;
  startedMonotonicMs: number;
}

export interface ResponseSnapshot {
  status: number;
  headers: Record<string, string>;
  bodyText: string;
  bodyBytes: number;
  decodeFailure?: BodyDecodeFailure;
  headerMonotonicMs: number;
  completedMonotonicMs: number;
}

export interface CompletedObservation {
  request: RequestSnapshot;
  response: ResponseSnapshot;
  metadata: ObservationMetadata;
}

export interface ObserverOptions {
  now?: () => number;
  maxAgeMs?: number;
  maxPending?: number;
  decoder?: BodyDecoder;
}

export interface RequestObserver {
  observe: (request: Request, metadata: ObservationMetadata) => boolean;
  complete: (
    request: Request,
    response: Response,
    onComplete: (observation: CompletedObservation) => void,
  ) => void;
}

export const RequestObserver = {
  create(options: ObserverOptions = {}): RequestObserver {
    return new DefaultRequestObserver(options);
  },
};

interface BodyCapture {
  text: string;
  bytes: number;
  failure?: BodyDecodeFailure;
}

type RequestHead = Omit<RequestSnapshot, "bodyText" | "bodyBytes" | "decodeFailure">;

// clone() is typed by the fetch spec, which omits the Bun headers override.
type ClonedMessage = ReturnType<Request["clone"]> | ReturnType<Response["clone"]>;

interface PendingObservation {
  metadata: ObservationMetadata;
  requestHead: RequestHead;
  bodyRead: Promise<BodyCapture | null>;
}

const EMPTY_BODY: BodyCapture = { text: "", bytes: 0 };

class DefaultRequestObserver implements RequestObserver {
  private readonly pendingObservations = new Map<Request, PendingObservation>();
  private readonly now: () => number;
  private readonly maxAgeMs: number;
  private readonly maxPending: number;
  private readonly decoder: BodyDecoder;

  constructor(options: ObserverOptions) {
    this.now = options.now ?? Date.now;
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    this.maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
    this.decoder = options.decoder ?? BodyDecoder.create();
  }

  observe(request: Request, metadata: ObservationMetadata): boolean {
    this.dropExpired();
    this.dropOldestAtCapacity();
    const headers = snapshotHeaders(request.headers);
    let bodyRead: Promise<BodyCapture | null>;
    try {
      bodyRead = this.readBody(request.clone(), headers, "request");
    } catch {
      return false;
    }
    const startedMonotonicMs = this.now();
    const requestHead: RequestHead = {
      url: request.url,
      method: request.method,
      headers,
      startedAt: new Date(startedMonotonicMs).toISOString(),
      startedMonotonicMs,
    };
    this.pendingObservations.set(request, { metadata, requestHead, bodyRead });
    return true;
  }

  complete(
    request: Request,
    response: Response,
    onComplete: (observation: CompletedObservation) => void,
  ): void {
    const pending = this.pendingObservations.get(request);
    if (pending === undefined) {
      return;
    }
    this.pendingObservations.delete(request);
    const headerMonotonicMs = this.now();
    const responseHeaders = snapshotHeaders(response.headers);
    let responseBodyRead: Promise<BodyCapture | null>;
    try {
      responseBodyRead = this.readBody(response.clone(), responseHeaders, "response");
    } catch {
      return;
    }
    Promise.all([pending.bodyRead, responseBodyRead])
      .then(([requestBody, responseBody]) => {
        if (responseBody === null) {
          return;
        }
        const requestCapture = requestBody ?? EMPTY_BODY;
        const observation: CompletedObservation = {
          request: {
            ...pending.requestHead,
            bodyText: requestCapture.text,
            bodyBytes: requestCapture.bytes,
            decodeFailure: requestCapture.failure,
          },
          response: {
            status: response.status,
            headers: responseHeaders,
            bodyText: responseBody.text,
            bodyBytes: responseBody.bytes,
            decodeFailure: responseBody.failure,
            headerMonotonicMs,
            completedMonotonicMs: this.now(),
          },
          metadata: pending.metadata,
        };
        return onComplete(observation);
      })
      .catch(() => undefined);
  }

  private dropExpired(): void {
    const oldestAllowed = this.now() - this.maxAgeMs;
    for (const [request, pending] of this.pendingObservations) {
      if (pending.requestHead.startedMonotonicMs <= oldestAllowed) {
        this.pendingObservations.delete(request);
      }
    }
  }

  private dropOldestAtCapacity(): void {
    while (this.pendingObservations.size >= this.maxPending) {
      const oldest = this.pendingObservations.keys().next();
      if (oldest.done) {
        return;
      }
      this.pendingObservations.delete(oldest.value);
    }
  }

  private async readBody(
    source: ClonedMessage,
    headers: Readonly<Record<string, string>>,
    side: BodySide,
  ): Promise<BodyCapture | null> {
    try {
      const buffer = await source.arrayBuffer();
      const decoded = await this.decoder.decode({
        side,
        bytes: new Uint8Array(buffer),
        headers,
      });
      return {
        text: decoded.text,
        bytes: buffer.byteLength,
        failure: decoded.failure,
      };
    } catch {
      return null;
    }
  }
}

function snapshotHeaders(headers: Headers): Record<string, string> {
  const snapshot: Record<string, string> = {};
  for (const [name, value] of headers) {
    snapshot[name] = value;
  }
  return snapshot;
}
