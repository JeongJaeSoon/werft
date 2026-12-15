// Opens the ingest listener on its own port inside the api process. Every
// piece below the Bun.serve call is injected, so a separate process can build
// the same thing from the same ports.

import { TRACE_INGEST_REQUEST_BYTES_MAX } from "@werft-ai/contracts";
import type {
  ContentSettings,
  IngestSizes,
  TracingSettings,
} from "@werft-ai/observability";
import type { AmbiguousPathGuard } from "../api/ambiguous-path.ts";
import type { ListenerLogger } from "../api/listener-problem.ts";
import { ForwardQueue } from "./forward-queue.ts";
import { createIngestHandler } from "./listener.ts";
import type {
  AttemptAuthenticator,
  ConversationRuntimeLane,
  DropCounter,
  SpanSink,
  TurnTraceDirectory,
  ValueMasker,
} from "./ports.ts";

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

export interface StartIngestDeps {
  readonly settings: Pick<TracingSettings, "ingest">;
  /** The installation settings, read at each request. */
  readonly sizes: () => Promise<IngestSizes>;
  readonly content: () => Promise<ContentSettings>;
  readonly authenticator: AttemptAuthenticator;
  readonly turns: TurnTraceDirectory;
  readonly sink: SpanSink;
  readonly masker: ValueMasker;
  readonly drops: DropCounter;
  /** 0 asks the OS for a free port. */
  readonly port?: number;
  readonly guard: AmbiguousPathGuard;
  readonly logger: ListenerLogger;
  /** Absent while the conversation runtime is off. */
  readonly conversationRuntime?: ConversationRuntimeLane;
}

export function startIngestListener(deps: StartIngestDeps): IngestListener {
  const { ingest } = deps.settings;
  const queue = new ForwardQueue(deps.sink, deps.drops);
  const handler = createIngestHandler({
    authenticator: deps.authenticator,
    turns: deps.turns,
    queue,
    masker: deps.masker,
    drops: deps.drops,
    sizes: deps.sizes,
    contentMode: () => deps.content().then(({ mode }) => mode),
    logger: deps.logger,
    ...(deps.conversationRuntime === undefined
      ? {}
      : { conversationRuntime: deps.conversationRuntime }),
    limits: {
      fencedGraceSec: ingest.fencedGraceSec,
      maxConcurrent: MAX_CONCURRENT,
    },
  });
  const server = Bun.serve({
    port: deps.port ?? ingest.port,
    // Bun cuts a body past the most any setting takes before the handler
    // runs; the handler holds each request to the setting as it stands.
    maxRequestBodySize: TRACE_INGEST_REQUEST_BYTES_MAX,
    fetch: deps.guard.front("telemetry-ingest", handler),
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
