import {
  createPostgresConversationRuntimeTokenStore,
  createPostgresConversationTurnTelemetryStore,
  createPostgresTelemetryIngestStore,
  type Database,
  registeredModels,
  telemetrySenderOf,
} from "@werft-ai/db";
import {
  type IngestSizes,
  otlpLogOf,
  type StructuredLogger,
  type TracingSettings,
} from "@werft-ai/observability";
import { readableSpanOf } from "@werft-ai/observability/otel";
import type { ConversationRuntimeEnrollmentService } from "@werft-ai/platform";
import {
  LoggedDropCounter,
  postgresAttemptAuthenticator,
  postgresTurnTraceDirectory,
} from "../ingest/adapters.ts";
import { withCallNumbers } from "../ingest/call-numbers.ts";
import type { EngineSink, LineSink } from "../ingest/ports.ts";
import {
  type IngestListener,
  type StartIngestDeps,
  startIngestListener,
} from "../ingest/start.ts";
import type { MonitoringPipeline } from "../monitoring/pipeline.ts";
import type { AmbiguousPathGuard } from "./ambiguous-path.ts";
import { conversationRuntimeTokenOf } from "./conversation-runtime.ts";

/** Where the lines other processes hand in go. */
export const linesTo = (
  pipeline: Pick<MonitoringPipeline, "log" | "wants">,
): LineSink => ({
  wanted: () => pipeline.wants("logs"),
  write: (record, resource) => pipeline.log(otlpLogOf(record, resource)),
});

/** Where what an engine writes about itself goes. */
export const engineTo = ({
  pipeline,
  telemetry,
  models,
}: {
  pipeline: Pick<
    MonitoringPipeline,
    "resource" | "wants" | "span" | "log" | "metric"
  >;
  telemetry: EngineSink["known"];
  models: EngineSink["models"];
}): EngineSink => ({
  resource: pipeline.resource,
  known: telemetry,
  models,
  wanted: pipeline.wants,
  spans: (spans) => {
    for (const { place, bare, worded } of spans)
      pipeline.span({
        place,
        bare: readableSpanOf(bare),
        worded: () => readableSpanOf(worded()),
      });
  },
  log: pipeline.log,
  metric: pipeline.metric,
});

/**
 * Opens the telemetry ingest listener in front of the pipeline, and says so.
 * It is open whether or not anything is connected: a connection made in the
 * console holds at once. With the conversation runtime on, its bearer opens
 * the listener's conversation lane.
 */
export function startTelemetryIngest(
  settings: Pick<TracingSettings, "ingest">,
  installation: { ingestSizes: () => Promise<IngestSizes> },
  deps: {
    readonly db: Database;
    readonly pipeline: Pick<
      MonitoringPipeline,
      "log" | "spanExporter" | "wants"
    >;
    readonly engine?:
      | Omit<Parameters<typeof engineTo>[0], "models">
      | undefined;
    /** Writes to stdout alone, so nothing said of a request here is sent on. */
    readonly logger: Pick<StructuredLogger, "info" | "warn" | "withContext">;
    readonly guard: AmbiguousPathGuard;
    readonly companyRules: NonNullable<StartIngestDeps["companyRules"]>;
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
): IngestListener {
  const { db, logger, conversationRuntime, pipeline } = deps;
  const store = createPostgresTelemetryIngestStore(db);
  const listener = startIngestListener({
    settings,
    sizes: installation.ingestSizes,
    authenticator: postgresAttemptAuthenticator(store),
    turns: postgresTurnTraceDirectory(store),
    ownProcesses: { serviceOf: (token) => telemetrySenderOf(db, token) },
    sink: withCallNumbers(
      {
        async send(spans) {
          pipeline.spanExporter.export(spans.map(readableSpanOf), () => {});
        },
      },
      store,
    ),
    lines: linesTo(pipeline),
    spansWanted: () => pipeline.wants("traces"),
    engine:
      deps.engine &&
      engineTo({ ...deps.engine, models: () => registeredModels(db) }),
    companyRules: deps.companyRules,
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
  return listener;
}
