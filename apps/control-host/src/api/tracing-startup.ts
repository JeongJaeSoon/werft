import {
  createPostgresConversationRuntimeTokenStore,
  createPostgresConversationTurnTelemetryStore,
  createPostgresTelemetryIngestStore,
  type Database,
} from "@werft-ai/db";
import type {
  ContentSettings,
  IngestSizes,
  StructuredLogger,
  TracingSettings,
} from "@werft-ai/observability";
import type { ConversationRuntimeEnrollmentService } from "@werft-ai/platform";
import {
  LoggedDropCounter,
  postgresAttemptAuthenticator,
  postgresTurnTraceDirectory,
  valueMasker,
} from "../ingest/adapters.ts";
import { withCallNumbers } from "../ingest/call-numbers.ts";
import { type IngestListener, startIngestListener } from "../ingest/start.ts";
import type { AmbiguousPathGuard } from "./ambiguous-path.ts";
import { conversationRuntimeTokenOf } from "./conversation-runtime.ts";

/**
 * Opens the telemetry ingest listener and the collector sink behind it, and
 * says so; off with tracing (`settings` undefined), so a default installation
 * opens no extra port. The SDK adapter is loaded here so an installation with
 * tracing off never imports it. With the conversation runtime on, its bearer
 * opens the listener's conversation lane.
 */
export async function startTelemetryIngest(
  settings: TracingSettings | undefined,
  installation: {
    ingestSizes: () => Promise<IngestSizes>;
    traceContent: () => Promise<ContentSettings>;
  },
  deps: {
    readonly db: Database;
    readonly logger: Pick<StructuredLogger, "info" | "warn" | "withContext">;
    readonly guard: AmbiguousPathGuard;
    /** Whether the conversation runtime is on. */
    readonly conversationRuntime: boolean;
    /** Tells a runtime token's own process from another using it. */
    readonly runtimeEnrollment?: {
      doors: {
        service: Pick<ConversationRuntimeEnrollmentService, "usedByOwn">;
      };
    };
    /** 0 asks the OS for a free port; the settings' port otherwise. */
    readonly port?: number;
  },
): Promise<IngestListener | undefined> {
  if (settings === undefined) return undefined;
  const { db, logger, conversationRuntime } = deps;
  const { createOtelSpanSink } = await import("@werft-ai/observability/otel");
  const sink = createOtelSpanSink(settings);
  const store = createPostgresTelemetryIngestStore(db);
  const listener = startIngestListener({
    settings,
    sizes: installation.ingestSizes,
    content: installation.traceContent,
    authenticator: postgresAttemptAuthenticator(store),
    turns: postgresTurnTraceDirectory(store),
    sink: withCallNumbers(sink, store),
    masker: valueMasker,
    drops: new LoggedDropCounter(logger),
    guard: deps.guard,
    logger,
    ...(deps.port === undefined ? {} : { port: deps.port }),
    ...(conversationRuntime
      ? {
          conversationRuntime: {
            runtimeTokenOf: conversationRuntimeTokenOf(
              createPostgresConversationRuntimeTokenStore(db),
            ),
            turns: createPostgresConversationTurnTelemetryStore(db),
            ...(deps.runtimeEnrollment === undefined
              ? {}
              : { usedByOwn: deps.runtimeEnrollment.doors.service.usedByOwn }),
          },
        }
      : {}),
  });
  logger.info("Telemetry ingest listening", { port: listener.port });
  return {
    get port() {
      return listener.port;
    },
    stop: (closeActiveConnections) => listener.stop(closeActiveConnections),
    get pendingRequests() {
      return listener.pendingRequests;
    },
    async close() {
      await listener.close();
      await sink.shutdown();
    },
  };
}
