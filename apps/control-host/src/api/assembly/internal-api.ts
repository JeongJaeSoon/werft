import { serveApiMetrics } from "../api-metrics.ts";
import { createInternalApiApp, isStorageUnavailable } from "../app.ts";
import { egressTrustSource } from "../gateway-wiring.ts";
import { internalApiPortFromEnv, serveApiApp } from "../listeners.ts";
import { registerInternalApiRoutes } from "../routes/workers/internal.ts";
import { startTelemetryIngest } from "../tracing-startup.ts";
import type { Catalog } from "./catalog.ts";
import type { ConversationRuntimes } from "./conversation-runtime.ts";
import type { ConversationTurns } from "./conversation-turns.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { Judgments } from "./judgments.ts";
import type { WorkerGateway } from "./worker-gateway.ts";

export type InternalApi = Awaited<ReturnType<typeof serveInternalApi>>;

/** The listeners only this installation's own processes reach. */
export async function serveInternalApi(
  parts: Environment &
    Databases &
    Catalog &
    Judgments &
    ConversationTurns &
    WorkerGateway &
    ConversationRuntimes,
) {
  const {
    startupWait,
    runtimeEnrollment,
    conversationTurns,
    conversationReads,
    telemetry,
    listener,
    workers,
    environments,
    catalog,
    shutdown,
    ambiguousPaths,
    logger,
    counters,
    tracingSettings,
    db,
    monitoringPipeline,
    conversationRuntime,
    secretKey,
  } = parts;
  const runtimeRoutes = await startupWait(
    "database",
    () =>
      runtimeEnrollment.routes(conversationTurns, conversationReads, telemetry),
    isStorageUnavailable,
  );
  // /internal, which the public listener does not serve at all.
  const internalApp = createInternalApiApp({
    ...listener,
    registerInternalRoutes: (router) =>
      registerInternalApiRoutes(router, {
        workers,
        preparations: {
          runs: environments.runs,
          catalog,
          trusted: egressTrustSource(db, secretKey, logger).trusted,
        },
        ...listener,
        stop: shutdown.stopWaiting,
        ...runtimeRoutes,
      }),
  });
  const internalServer = serveApiApp(internalApp, {
    listener: "internal",
    port: internalApiPortFromEnv(process.env),
    guard: ambiguousPaths,
    shutdown,
  });
  logger.info("Internal API listening", { port: internalServer.port });
  // Off unless METRICS_PORT is set; never on the public or /internal port.
  const metricsServer = serveApiMetrics(process.env, counters, logger);
  // The other processes hand their logs and spans in here: this process alone
  // sends them to a monitoring tool.
  const ingestListener = startTelemetryIngest(tracingSettings, {
    db,
    pipeline: monitoringPipeline.pipeline,
    engine: monitoringPipeline.engine,
    logger: monitoringPipeline.local,
    guard: ambiguousPaths,
    conversationRuntime,
    runtimeEnrollment,
  });
  return { internalServer, metricsServer, ingestListener };
}
