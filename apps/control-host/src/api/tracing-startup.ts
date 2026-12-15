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
import { type IngestListener, startIngestListener } from "../ingest/start.ts";
import type { AmbiguousPathGuard } from "./ambiguous-path.ts";
import {
  type ConversationRuntimeConfig,
  conversationRuntimeTokenOf,
} from "./conversation-runtime.ts";
import {
  WORKER_EGRESS_LISTS as EGRESS_LISTS,
  normalizeEgressHost,
  parseEgressAllowlist,
} from "./egress/egress-allowlist.ts";

/**
 * Logs one warning when the collector's host is on a worker egress allowlist.
 * Workers reach the collector through the ingest listener, never directly, so
 * a collector on the list gives a compromised worker a route to it.
 * Returns whether it warned. Only the host and the list names are logged:
 * the endpoint may carry credentials in its path or query.
 */
export function warnCollectorOnEgressAllowlist(
  settings: TracingSettings | undefined,
  env: Readonly<Record<string, string | undefined>>,
  logger: Pick<StructuredLogger, "warn">,
): boolean {
  if (settings === undefined) return false;
  const host = normalizeEgressHost(new URL(settings.endpoint).hostname);
  // By host only: the collector on any port of a listed host is reachable.
  const lists = EGRESS_LISTS.filter((name) =>
    parseEgressAllowlist(env[name]).some((entry) => entry.host === host),
  );
  if (lists.length === 0) return false;
  logger.warn(
    "The OTLP collector host is on a worker egress allowlist; remove it, workers send spans through the ingest listener",
    {
      event: "tracing.collector_on_egress_allowlist",
      collector_host: new URL(settings.endpoint).hostname,
      allowlists: lists,
    },
  );
  return true;
}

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
    readonly conversationRuntime: ConversationRuntimeConfig | null;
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
    sink,
    masker: valueMasker,
    drops: new LoggedDropCounter(logger),
    guard: deps.guard,
    logger,
    ...(deps.port === undefined ? {} : { port: deps.port }),
    ...(conversationRuntime === null
      ? {}
      : {
          conversationRuntime: {
            runtimeTokenOf: conversationRuntimeTokenOf(
              createPostgresConversationRuntimeTokenStore(db),
            ),
            turns: createPostgresConversationTurnTelemetryStore(db),
            ...(deps.runtimeEnrollment === undefined
              ? {}
              : { usedByOwn: deps.runtimeEnrollment.doors.service.usedByOwn }),
          },
        }),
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
