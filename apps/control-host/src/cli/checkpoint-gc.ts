import {
  createPostgresCheckpointStore,
  createPostgresHandedFiles,
  createPostgresMessageFiles,
  createPostgresSessionFiles,
  createPostgresSessionForks,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type CheckpointCollectorDependencies,
  createCheckpointCollector,
  InstallationConfigUnavailableError,
  UsageError,
} from "@werft-ai/platform";
import {
  createCheckpointObjectCollector,
  createCheckpointObjectStore,
} from "@werft-ai/storage";
import {
  API_CHECKPOINT_CODECS,
  assertCheckpointBucketProtection,
  type CheckpointStorageEnvironment,
  checkpointStorageConfigFromEnv,
} from "../api/checkpoints.ts";
import { installationConfigOf } from "../wiring/installation-config.ts";
import { exitWithJob, openJobConnections } from "./one-shot-job.ts";

const BATCH_SIZE = 100;

/**
 * One checkpoint garbage collection pass over every session, then exit
 * the same one-shot shape as `main.ts reconciler --once`, run on the API
 * image with the API's object store settings, since releasing a hold needs
 * the control plane's credentials.
 *
 * Read: the API's checkpoint storage variables (checkpoints.ts),
 * `DATABASE_URL`, and the console's `checkpoint_gc_dry_run` at the start of
 * the run (a dry run reports what would go and deletes nothing).
 * `--dry-run` makes this run one whatever the console says; nothing turns a
 * dry run off. A deployment that is `unversioned` or has its object store
 * `disabled` holds nothing and names no versions, so the pass says so and
 * exits 0.
 *
 * Returns the exit code: 1 when any session failed, or the setting could
 * not be read. Must not run while a backup is being taken.
 */
export async function runCheckpointGc(input: {
  argv?: readonly string[];
  environment: CheckpointStorageEnvironment & { DATABASE_URL?: string };
  logger: StructuredLogger;
  /**
   * Tests substitute the stores; the product path checks the bucket holds
   * versions and builds them from env.
   */
  connect?: (config: { bucket: string; databaseUrl: string }) => Promise<
    Pick<
      CheckpointCollectorDependencies,
      | "collector"
      | "files"
      | "forks"
      | "handed"
      | "objects"
      | "store"
      | "uploads"
    > & {
      /** The console's `checkpoint_gc_dry_run`; throws while it is blocked. */
      dryRun(): Promise<boolean>;
      close(): Promise<void>;
    }
  >;
}): Promise<number> {
  const { environment, logger } = input;
  const argv = input.argv ?? [];
  if (argv.some((arg) => arg !== "--dry-run")) {
    throw new UsageError("Usage: checkpoint-gc.ts [--dry-run]");
  }
  const config = checkpointStorageConfigFromEnv(environment);
  if (config === "disabled" || config.protection !== "locked") {
    logger.info("Checkpoint GC skipped", {
      reason:
        config === "disabled"
          ? "CHECKPOINT_OBJECT_STORE=disabled"
          : "CHECKPOINT_OBJECT_PROTECTION=unversioned holds nothing and pins no versions",
    });
    return 0;
  }
  const databaseUrl = environment.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const stores = await (input.connect ?? connect(config, logger))({
    bucket: config.bucket,
    databaseUrl,
  });
  try {
    let dryRun = argv.includes("--dry-run");
    if (!dryRun) {
      try {
        dryRun = await stores.dryRun();
      } catch (error) {
        if (!(error instanceof InstallationConfigUnavailableError)) throw error;
        logger.error("Checkpoint GC refused: its setting cannot be read", {
          error: error.message,
          setting: error.key,
        });
        return 1;
      }
    }
    const collector = createCheckpointCollector({
      ...stores,
      codecs: API_CHECKPOINT_CODECS,
      objectProtection: config.protection,
    });
    const totals = await collector.collect({
      batchSize: BATCH_SIZE,
      dryRun,
      onSession(sessionId, result) {
        if (result.status === "failed") {
          logger.error("Checkpoint GC failed for a session", {
            error: String(result.error),
            session_id: sessionId,
          });
        } else if (result.status === "skipped") {
          logger.info("Checkpoint GC skipped a session", {
            reason: result.reason,
            session_id: sessionId,
          });
        } else if (result.purged > 0) {
          logger.info("Checkpoint GC collected a session", {
            dry_run: dryRun,
            kept: result.kept,
            purged: result.purged,
            session_id: sessionId,
          });
        }
      },
    });
    // What the copies of failed forks left: the copy pass records the
    // failure and deletes nothing, so this is where they go.
    const forks = await collector.purgeFailedForks({
      batchSize: BATCH_SIZE,
      dryRun,
    });
    const uploads = await collector.purgeUploads({ dryRun });
    logger.info("Checkpoint GC completed", {
      dry_run: dryRun,
      ...totals,
      uploads,
      failed_forks: forks.forks,
      failed_fork_objects: forks.purged,
    });
    return totals.failed > 0 ? 1 : 0;
  } finally {
    await stores.close();
  }
}

function connect(
  config: Exclude<
    ReturnType<typeof checkpointStorageConfigFromEnv>,
    "disabled"
  >,
  logger: StructuredLogger,
) {
  return async ({
    bucket,
    databaseUrl,
  }: {
    bucket: string;
    databaseUrl: string;
  }) => {
    await assertCheckpointBucketProtection(config);
    const { client, db, close } = openJobConnections({
      s3: config,
      databaseUrl,
      logger,
      poolName: "checkpoint-gc",
    });
    return {
      collector: createCheckpointObjectCollector({ bucket, client }),
      objects: createCheckpointObjectStore({ bucket, client }),
      ...checkpointGcDatabase(db, logger),
      close,
    };
  };
}

/** What a run reads from its database, the console's dry run with it. */
export function checkpointGcDatabase(db: Database, logger: StructuredLogger) {
  return {
    files: createPostgresSessionFiles(db),
    forks: createPostgresSessionForks(db),
    handed: createPostgresHandedFiles(db),
    uploads: createPostgresMessageFiles(db),
    store: createPostgresCheckpointStore(db),
    dryRun: () => installationConfigOf(db, logger).get("checkpoint_gc_dry_run"),
  };
}

export async function runCommand(): Promise<void> {
  await exitWithJob((logger) =>
    runCheckpointGc({
      argv: process.argv.slice(2),
      environment: process.env,
      logger,
    }),
  );
}

if (import.meta.main) {
  await runCommand();
}
