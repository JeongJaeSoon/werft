// Opens the ingest listener on its own port inside the api process. Every
// piece below the Bun.serve call is injected, so a separate process can build
// the same thing from the same ports.

import { TRACE_INGEST_REQUEST_BYTES_MAX } from "@werft-ai/contracts";
import type { TracingSettings } from "@werft-ai/observability";
import type { AmbiguousPathGuard } from "../api/ambiguous-path.ts";
import { ForwardQueue } from "./forward-queue.ts";
import { createIngestHandler, type IngestDeps } from "./listener.ts";
import type { SpanSink } from "./ports.ts";

// Requests read or checked at once. Each holds at most one request body, so
// this bounds the listener's memory at maxConcurrent times the request size
// the settings take.
const MAX_CONCURRENT = 8;
const QUEUE_CLOSE_MS = 3_000;

export interface IngestListener {
  readonly port: number;
  stop(closeActiveConnections?: boolean): Promise<void>;
  readonly pendingRequests: number;
  /** Stops the listener, then gives queued spans a bounded time to leave. */
  close(): Promise<void>;
}

export interface StartIngestDeps
  extends Omit<IngestDeps, "queue" | "limits" | "clock"> {
  readonly settings: Pick<TracingSettings, "ingest">;
  readonly sink: SpanSink;
  /** 0 asks the OS for a free port. */
  readonly port?: number;
  readonly guard: AmbiguousPathGuard;
}

export function startIngestListener(options: StartIngestDeps): IngestListener {
  const { settings, sink, port, guard, ...deps } = options;
  const { ingest } = settings;
  const queue = new ForwardQueue(sink, deps.drops);
  const handler = createIngestHandler({
    ...deps,
    queue,
    limits: {
      fencedGraceSec: ingest.fencedGraceSec,
      maxConcurrent: MAX_CONCURRENT,
    },
  });
  const server = Bun.serve({
    port: port ?? ingest.port,
    // Bun cuts a body past the most any setting takes before the handler
    // runs; the handler holds each request to the setting as it stands.
    maxRequestBodySize: TRACE_INGEST_REQUEST_BYTES_MAX,
    fetch: guard.front("telemetry-ingest", handler),
  });
  return {
    get port() {
      return server.port ?? 0;
    },
    stop: (closeActiveConnections) => server.stop(closeActiveConnections),
    get pendingRequests() {
      return server.pendingRequests;
    },
    async close() {
      await server.stop();
      await queue.close(QUEUE_CLOSE_MS);
    },
  };
}
