import {
  createLogger,
  printError,
  reportFailure,
  type StructuredLogger,
  startProcess,
} from "@werft-ai/observability";
import {
  InstallationConfigUnavailableError,
  UsageError,
} from "@werft-ai/platform";
import { createStorageS3Client, S3_REQUEST_BOUNDS } from "@werft-ai/storage";
import {
  assertCheckpointBucketProtection,
  type CheckpointStorageConfig,
  type CheckpointStorageEnvironment,
  checkpointStorageConfigFromEnv,
} from "../api/checkpoints.ts";
import { openJobDatabase } from "../job-database.ts";
import { LOG_SERVICES } from "../role-start.ts";

/** What a scheduled job reads of its environment: the API's own variables. */
export type JobEnvironment = CheckpointStorageEnvironment & {
  DATABASE_URL?: string;
};

/**
 * The bucket whose objects the deployment holds, or why a job has none: the
 * object store is disabled, or it names no versions, and what that means to
 * the job (`unversioned`).
 */
export function heldBucket(
  environment: JobEnvironment,
  unversioned: string,
): { config: CheckpointStorageConfig } | { config: null; reason: string } {
  const config = checkpointStorageConfigFromEnv(environment);
  if (config === "disabled") {
    return { config: null, reason: "CHECKPOINT_OBJECT_STORE=disabled" };
  }
  return config.protection === "locked"
    ? { config }
    : {
        config: null,
        reason: `CHECKPOINT_OBJECT_PROTECTION=unversioned ${unversioned}`,
      };
}

/**
 * One pass of a scheduled job over the stores it opens, which are closed
 * however it ends. What the console sets for it is read once, before it
 * touches anything: a run that cannot read it says `refused`, does nothing
 * and exits 1.
 */
export async function runScheduledJob<
  Stores extends { close(): Promise<void> },
  Settings,
>(input: {
  environment: JobEnvironment;
  logger: StructuredLogger;
  connect: (databaseUrl: string) => Promise<Stores>;
  settings: (stores: Stores) => Promise<Settings>;
  refused: string;
  /** Returns the exit code. */
  pass: (stores: Stores, settings: Settings) => Promise<number>;
}): Promise<number> {
  const databaseUrl = input.environment.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const stores = await input.connect(databaseUrl);
  try {
    let settings: Settings;
    try {
      settings = await input.settings(stores);
    } catch (error) {
      if (!(error instanceof InstallationConfigUnavailableError)) throw error;
      input.logger.error(input.refused, {
        error: error.message,
        setting: error.key,
      });
      return 1;
    }
    return await input.pass(stores, settings);
  } finally {
    await stores.close();
  }
}

/**
 * The database and object store client a one-shot job over the bucket opens,
 * once the bucket is seen to hold versions.
 */
export async function openJobConnections(input: {
  s3: CheckpointStorageConfig;
  databaseUrl: string;
  logger: StructuredLogger;
  poolName: string;
}) {
  await assertCheckpointBucketProtection(input.s3);
  const database = openJobDatabase(
    input.poolName,
    input.databaseUrl,
    input.logger,
  );
  const client = createStorageS3Client(
    { s3: input.s3 },
    S3_REQUEST_BOUNDS,
    (message, fields) => input.logger.warn(message, fields),
  );
  return {
    client,
    db: database.db,
    async close() {
      client.destroy();
      await database.close();
    },
  };
}

/**
 * Runs a job's entry point with a logger at `LOG_LEVEL` and exits with its
 * code. A `UsageError` is one `error: <message>` line, exit 1; any other throw
 * is reportFailure's, exit 1.
 */
export async function exitWithJob(
  run: (logger: StructuredLogger) => Promise<number>,
): Promise<never> {
  startProcess({ service: LOG_SERVICES.cli });
  const logger = createLogger(
    process.env.LOG_LEVEL === undefined ? {} : { level: process.env.LOG_LEVEL },
  );
  let code: number;
  try {
    code = await run(logger);
  } catch (error) {
    if (error instanceof UsageError) {
      printError(`error: ${error.message}`);
    } else {
      reportFailure(error);
    }
    code = 1;
  }
  process.exit(code);
}
