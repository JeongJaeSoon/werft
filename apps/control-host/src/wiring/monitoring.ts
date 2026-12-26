// Where the server's logs, metrics and traces leave from: the pipeline the
// api's logger and tracer are built on, and the console's connection behind
// it.
import { randomUUID } from "node:crypto";
import * as schema from "@werft-ai/db";
import {
  createPostgresMonitoringStore,
  type Database,
  type MonitoringStore,
} from "@werft-ai/db";
import { createEnforcedPool, JOB_POOL_TIMEOUTS } from "@werft-ai/db/pool";
import {
  consoleLogSink,
  createLogger,
  imageVersion,
  processResource,
  setProcessLogSink,
} from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  SECRET_STORE_OFF,
  type SecretKey,
} from "@werft-ai/platform";
import { drizzle } from "drizzle-orm/node-postgres";
import { freshLookup } from "../api/installation/installation-hosts.ts";
import { createProviderRequest } from "../api/oidc/provider-http.ts";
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
import { createMonitoringPipeline } from "../monitoring/pipeline.ts";
import { createMonitoringService } from "../monitoring/service.ts";
import type { installationConfigOf } from "./installation-config.ts";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Has this process's loggers and tracer hand what they write to the pipeline
 * from here on; what comes before `connect` is held. A bad OTEL_EXPORTER_*
 * value throws, so the process stops at its start as it did.
 */
export function startMonitoringPipeline(env: Environment, service: string) {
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
  setProcessLogSink(pipeline.logSink);
  return { pipeline, local, environment, instanceId };
}

/** The connection the console makes, read by the pipeline and changed by its service. */
export async function connectMonitoring(deps: {
  db: Database;
  databaseUrl: string;
  monitoring: ReturnType<typeof startMonitoringPipeline>;
  secretKey: SecretKey | null;
  authorization: AuthorizationPolicy;
  installationConfig: ReturnType<typeof installationConfigOf>;
  network: EndpointNetworkCheck;
  own: () => Promise<ReadonlySet<string> | null>;
  ownFamilies: () => Family[];
}) {
  const { db, secretKey } = deps;
  const { pipeline, local, environment } = deps.monitoring;
  const store: MonitoringStore = createPostgresMonitoringStore(db, () => {
    if (secretKey === null) throw SECRET_STORE_OFF();
    return secretKey;
  });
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
  await pipeline.start({
    store,
    deliver: createDeliver({
      request: createProviderRequest({ lookup: freshLookup }),
      network: deps.network,
      own: deps.own,
      environment,
    }),
    environment,
    sharedFamilies: () =>
      readPlatformFamilies(figures, deps.installationConfig),
    ownFamilies: deps.ownFamilies,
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
      store,
      secretStoreOn: secretKey !== null,
      pipeline,
      network: deps.network,
    }),
    async close() {
      await pipeline.close();
      setProcessLogSink(undefined);
      await figuresPool.end();
    },
  };
}
