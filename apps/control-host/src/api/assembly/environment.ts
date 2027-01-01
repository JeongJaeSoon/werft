import { createLogger, parseTracingSettings } from "@werft-ai/observability";
import { isObjectStoreUnreachable } from "@werft-ai/storage";
import { requiredDatabaseUrl } from "../../database-url.ts";
import { apiInstallationProfile } from "../../installation-profile.ts";
import { startMonitoring } from "../../wiring/monitoring.ts";
import { wireOutbound } from "../../wiring/outbound.ts";
import { loadSecretKey } from "../../wiring/secret-box.ts";
import { ambiguousPathGuard } from "../ambiguous-path.ts";
import { ApiSettingsError, apiSettingsFromEnv } from "../api-settings.ts";
import {
  assertCheckpointBucketEncryption,
  assertCheckpointBucketProtection,
  checkpointGitMemoryBytesFromEnv,
  checkpointObjectStoreHost,
  checkpointStorageConfigFromEnv,
} from "../checkpoints.ts";
import { githubApiEnvWarnings } from "../github-api-config.ts";
import {
  noDiskQuotaFromEnv,
  noDiskQuotaWarning,
} from "../installation/index.ts";
import { internalRouteOriginFromEnv } from "../packages-config.ts";
import { createShutdown } from "../shutdown.ts";
import { slackEnvWarnings } from "../slack-config.ts";
import { createStartupWait } from "../startup-wait.ts";

export type Environment = Awaited<ReturnType<typeof readEnvironment>>;

/** What the process is started with, and the object store it needs before anything else. */
export async function readEnvironment() {
  // The sessions API is storage-backed, so a process without a database would
  // advertise routes it cannot serve; refuse to start instead.
  const databaseUrl = requiredDatabaseUrl(process.env);
  const logger = createLogger();
  // A bad OTEL_* value throws here and stops the process at startup.
  const tracingSettings = parseTracingSettings(process.env);
  const monitoringPipeline = startMonitoring(process.env, tracingSettings);
  const { tracer, telemetry } = monitoringPipeline;
  const outbound = wireOutbound(tracer, process.env);
  const settings = (() => {
    try {
      return apiSettingsFromEnv(process.env);
    } catch (error) {
      if (error instanceof ApiSettingsError) {
        logger.error("Refusing to start: API settings are invalid", {
          problems: error.problems,
        });
      }
      throw error;
    }
  })();
  const configuredKey = loadSecretKey(process.env);
  // Checked before the pool exists: a bucket that is missing is a startup
  // error, not a warning, unless the operator said there is none.
  const checkpointStorage = checkpointStorageConfigFromEnv(process.env);
  const checkpointGitMemoryBytes = checkpointGitMemoryBytesFromEnv(process.env);
  const internalRouteOrigin = internalRouteOriginFromEnv(process.env);
  const installationProfile = apiInstallationProfile(process.env);
  const noDiskQuota = noDiskQuotaFromEnv(process.env);
  for (const warning of slackEnvWarnings(process.env)) logger.warn(warning, {});
  for (const warning of githubApiEnvWarnings(process.env)) {
    logger.warn(warning, {});
  }
  const startupWait = createStartupWait({ logger });
  if (internalRouteOrigin === null) {
    logger.warn(
      "EXECUTION_EGRESS_PROXY_URL is not set for the API; a push is refused for adding any packages route path, on whatever host",
      {},
    );
  }
  if (noDiskQuota) {
    logger.warn(noDiskQuotaWarning(installationProfile), {
      profile: installationProfile,
    });
  }
  if (checkpointStorage === "disabled") {
    logger.warn(
      "Checkpoint object store is disabled; every checkpoint will be refused and no session can be restored",
      {},
    );
  } else if (checkpointStorage.protection === "unversioned") {
    logger.warn(
      "Checkpoint objects are not pinned by version or held; an object deleted or overwritten after its checkpoint committed is found at restore, not prevented",
      { bucket: checkpointStorage.bucket },
    );
  } else {
    await startupWait(
      "object store",
      () => assertCheckpointBucketProtection(checkpointStorage),
      isObjectStoreUnreachable,
    );
  }
  if (checkpointStorage !== "disabled") {
    await startupWait(
      "object store",
      () =>
        assertCheckpointBucketEncryption(checkpointStorage, {
          warn: (message, fields) => logger.warn(message, fields),
        }),
      isObjectStoreUnreachable,
    );
  }
  // Where the object store route sends, which no allowed address may name.
  const objectStoreUrl =
    checkpointStorage === "disabled"
      ? null
      : (checkpointStorage.endpoint ??
        `https://${checkpointObjectStoreHost(checkpointStorage)}`);
  const { consoleOrigin } = outbound;
  const shutdown = createShutdown({ logger });
  // Shared by every listener below, so the count is the process's.
  const ambiguousPaths = ambiguousPathGuard(logger);
  return {
    databaseUrl,
    logger,
    tracingSettings,
    monitoringPipeline,
    tracer,
    telemetry,
    outbound,
    settings,
    configuredKey,
    checkpointStorage,
    checkpointGitMemoryBytes,
    internalRouteOrigin,
    installationProfile,
    noDiskQuota,
    startupWait,
    objectStoreUrl,
    consoleOrigin,
    shutdown,
    ambiguousPaths,
  };
}
