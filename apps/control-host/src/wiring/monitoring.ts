// Where the server's logs, metrics and traces leave from: the pipeline the
// api's logger and tracer are built on, and the console's connection behind
// it.
import { randomUUID } from "node:crypto";
import type {
  ClaimEngineTelemetry,
  MonitoringSource,
} from "@werft-ai/contracts";
import {
  createPostgresMonitoringStore,
  type Database,
  type MonitoringStore,
  wordsOpenIn,
} from "@werft-ai/db";
import { createEnforcedPool, JOB_POOL_TIMEOUTS } from "@werft-ai/db/pool";
import * as schema from "@werft-ai/db/schema";
import {
  consoleLogSink,
  createLogger,
  createTelemetryPolicy,
  imageVersion,
  processResource,
  type StructuredLogger,
  setProcessLogSink,
  type TracingSettings,
} from "@werft-ai/observability";
import { createOtelTracer } from "@werft-ai/observability/otel";
import {
  type AuthorizationPolicy,
  SECRET_STORE_OFF,
  type SecretBox,
} from "@werft-ai/platform";
import { installedDescriptors } from "@werft-ai/runtime-codecs";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  createEgressLogHandler,
  routeEgressLogs,
} from "../api/egress/egress-logs.ts";
import type { ProxyToken } from "../api/egress/proxy-bearer.ts";
import { sayingHeld } from "../api/installation/connection-network.ts";
import { freshLookup } from "../api/installation/installation-hosts.ts";
import { createProviderRequest } from "../api/oidc/provider-http.ts";
import { linesTo } from "../api/tracing-startup.ts";
import type { Family } from "../metrics/families.ts";
import { readPlatformFamilies } from "../metrics/platform-families.ts";
import {
  createDeliver,
  type EndpointNetworkCheck,
} from "../monitoring/delivery.ts";
import {
  carryOverEnvironmentCollector,
  environmentCollector,
} from "../monitoring/environment.ts";
import {
  createMonitoringPipeline,
  type MonitoringPipeline,
} from "../monitoring/pipeline.ts";
import { createMonitoringService } from "../monitoring/service.ts";
import type { installationConfigOf } from "./installation-config.ts";

type Environment = Readonly<Record<string, string | undefined>>;

function enginePipeline(
  local: StructuredLogger,
  source: MonitoringSource,
  engine: { service: string; version: string },
) {
  const resource = processResource(engine);
  return createMonitoringPipeline({
    local,
    source,
    resource,
    sharedResource: resource,
  });
}

/** What a worker is told an engine is to send, as the console has it now. */
export const engineTelemetryClaim =
  (
    engine:
      | { kind: string; pipeline: Pick<MonitoringPipeline, "sends"> }
      | undefined,
    ingestUrl: string | undefined,
  ) =>
  (kind = engine?.kind): ClaimEngineTelemetry | undefined => {
    const sends = kind === engine?.kind ? engine?.pipeline.sends() : null;
    if (!sends || ingestUrl === undefined) return undefined;
    return {
      ingest_url: ingestUrl,
      signals: [...sends.signals],
      include_content: sends.includeContent,
      metrics: sends.metrics,
    };
  };

/**
 * Has this process's loggers and tracer hand what they write to the pipeline
 * from here on; what comes before `connectMonitoring` is held. A bad
 * OTEL_EXPORTER_* value throws, so the process stops at its start as it did.
 */
export function startMonitoring(
  env: Environment,
  tracing: Pick<TracingSettings, "ingest" | "sampler" | "serviceName">,
) {
  const service = tracing.serviceName;
  const version = imageVersion(env as NodeJS.ProcessEnv);
  const instanceId = randomUUID();
  /** Writes to stdout alone. */
  const local = createLogger({ sinks: [consoleLogSink()] });
  const environment = environmentCollector(env);
  const pipeline = createMonitoringPipeline({
    local,
    resource: processResource({ service, version, instanceId }),
    sharedResource: processResource({ service: "werft", version }),
  });
  const descriptor = installedDescriptors.find(({ telemetry }) => telemetry);
  const engine = descriptor?.telemetry && {
    kind: descriptor.kind,
    telemetry: descriptor.telemetry,
    pipeline: enginePipeline(local, descriptor.kind, {
      service: descriptor.telemetry.serviceName,
      version: descriptor.engineVersion,
    }),
  };
  setProcessLogSink(pipeline.logSink);
  const tracer = createOtelTracer({
    serviceName: service,
    sampler: tracing.sampler,
    exporter: pipeline.spanExporter,
    exportOnEnd: true,
    wanted: () => pipeline.wants("traces"),
    resourceAttributes: { "service.instance.id": instanceId },
  });
  /** What each claim tells its worker to send. */
  const telemetry = {
    ...createTelemetryPolicy(tracing, pipeline.wants),
    engine: engineTelemetryClaim(engine, tracing.ingest.url),
  };
  return { pipeline, engine, local, environment, tracer, telemetry };
}

/**
 * The connection the console makes, read by the pipeline and changed by its
 * service. The api starts without waiting for that read: until it is done,
 * the pipeline holds what it is handed.
 */
export function connectMonitoring(deps: {
  db: Database;
  databaseUrl: string;
  monitoring: ReturnType<typeof startMonitoring>;
  secretKey: SecretBox | null;
  authorization: AuthorizationPolicy;
  installationConfig: ReturnType<typeof installationConfigOf>;
  network: EndpointNetworkCheck;
  own: () => Promise<ReadonlySet<string> | null>;
  ownFamilies: () => Family[];
}) {
  const { db, secretKey } = deps;
  const { pipeline, engine, local, environment, tracer } = deps.monitoring;
  // Said on stdout alone: this is asked of each address that is sent to.
  const network = sayingHeld(deps.network, local);
  const storeOf = (source: MonitoringSource): MonitoringStore =>
    createPostgresMonitoringStore(
      db,
      () => {
        if (secretKey === null) throw SECRET_STORE_OFF();
        return secretKey;
      },
      source,
    );
  const store = storeOf("werft");
  // Apart from the api's own pool: reading every figure takes a moment, and
  // no request waits for it.
  const figuresPool = createEnforcedPool(
    deps.databaseUrl,
    local,
    "api-monitoring",
    JOB_POOL_TIMEOUTS,
    { readOnly: true, max: 1 },
  );
  const figures = drizzle(figuresPool, { schema });
  const sending = {
    request: createProviderRequest({ lookup: freshLookup }),
    network,
    own: deps.own,
  };
  void pipeline.start({
    store,
    deliver: createDeliver({ ...sending, environment }),
    environment,
    sharedFamilies: () =>
      readPlatformFamilies(figures, deps.installationConfig),
    ownFamilies: deps.ownFamilies,
    // The server's own data holds no words.
    wordsOpenIn: async () => new Set(),
  });
  // The environment's collector is the server's alone.
  const engines = engine
    ? [{ ...engine, engine: engine.kind, store: storeOf(engine.kind) }]
    : [];
  for (const line of engines)
    void line.pipeline.start({
      store: line.store,
      deliver: createDeliver({ ...sending, environment: null }),
      environment: null,
      // An engine hands its figures in.
      sharedFamilies: async () => [],
      ownFamilies: () => [],
      wordsOpenIn: (places) => wordsOpenIn(db, places),
    });
  void carryOverEnvironmentCollector({
    environment,
    store,
    canStoreSecrets: secretKey !== null,
    carried: pipeline.refresh,
    logger: local,
  });
  return {
    service: createMonitoringService({
      authorization: deps.authorization,
      server: { store, pipeline },
      engines,
      secretStoreOn: secretKey !== null,
      network,
    }),
    /** `rest`, with the log lines of whoever bears `token` taken off the front. */
    withEgressLogs: <Listener extends unknown[]>(
      { token }: { token: ProxyToken },
      rest: (request: Request, ...listener: Listener) => Promise<Response>,
    ) =>
      routeEgressLogs(
        createEgressLogHandler({
          lines: linesTo(pipeline),
          logger: local,
          token,
        }),
        rest,
      ),
    async close() {
      await tracer.shutdown();
      await Promise.all([pipeline.close(), engine?.pipeline.close()]);
      setProcessLogSink(undefined);
      await figuresPool.end();
    },
  };
}
