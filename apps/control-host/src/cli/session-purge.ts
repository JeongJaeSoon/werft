import {
  createPostgresCheckpointStore,
  createPostgresMessageFiles,
  createPostgresSessionPurge,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createCheckpointCollector,
  InstallationConfigUnavailableError,
  purgeDeletedSessions,
} from "@werft-ai/platform";
import {
  createCheckpointObjectCollector,
  createCheckpointObjectStore,
} from "@werft-ai/storage";
import {
  API_CHECKPOINT_CODECS,
  assertCheckpointBucketProtection,
  type CheckpointStorageConfig,
  type CheckpointStorageEnvironment,
  checkpointStorageConfigFromEnv,
} from "../api/checkpoints.ts";
import { purgeFailure, withDeletionRecords } from "../api/deletion-records.ts";
import { openJobDatabase } from "../job-database.ts";
import { installationConfigOf } from "../wiring/installation-config.ts";
import { exitWithJob, openJobConnections } from "./one-shot-job.ts";

type Stores = {
  db: Database;
  /** What lets go of a session's objects; null where nothing is held. */
  objects: Parameters<typeof purgeDeletedSessions>[0]["objects"];
  close(): Promise<void>;
};

/**
 * One purge pass, then exit, on the API image with the API's object store
 * settings: each session deleted as long unused whose restore days ran out
 * loses its objects, then its content rows, and keeps its skeleton and a
 * receipt. The uploads of messages and sessions that are gone go last, whatever
 * the checkpoint collection's dry run says. It reads the cleanup's setting
 * once, before it touches anything, and only so: a run that cannot read it
 * deletes nothing and exits 1, and the next run that can purges the same
 * sessions. Its value is not used: a session is deleted only while the cleanup
 * is on, and one already deleted is purged whatever the setting says since.
 *
 * Read: the API's checkpoint storage variables (checkpoints.ts) and
 * `DATABASE_URL`. A deployment that is `unversioned` or has its object store
 * `disabled` names no versions to delete, so its objects are left where they
 * are: the rows still go, and each receipt says the objects were not counted.
 * A session's purge starts once its deletion record is in the object store;
 * while the store does not take one, this run starts no other.
 *
 * A line names no session. Returns the exit code: 1 when any session failed.
 * Must not run while a backup is being taken.
 */
export async function runSessionPurge(input: {
  environment: CheckpointStorageEnvironment & { DATABASE_URL?: string };
  logger: StructuredLogger;
  /** Tests substitute the stores; the product path builds them from env. */
  connect?: (config: { databaseUrl: string }) => Promise<Stores>;
}): Promise<number> {
  const { environment, logger } = input;
  const config = checkpointStorageConfigFromEnv(environment);
  const locked =
    config !== "disabled" && config.protection === "locked" ? config : null;
  const databaseUrl = environment.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  if (locked === null) {
    logger.info("Session purge leaves objects where they are", {
      reason:
        config === "disabled"
          ? "CHECKPOINT_OBJECT_STORE=disabled"
          : "CHECKPOINT_OBJECT_PROTECTION=unversioned names no versions to delete",
    });
  }
  const stores = await (input.connect ?? connect(locked, logger))({
    databaseUrl,
  });
  try {
    try {
      await installationConfigOf(stores.db, logger).get(
        "session_cleanup_after_days",
      );
    } catch (error) {
      if (!(error instanceof InstallationConfigUnavailableError)) throw error;
      logger.error("Session purge refused: its setting cannot be read", {
        error: error.message,
        setting: error.key,
      });
      return 1;
    }
    const run = await withDeletionRecords(logger, environment, (records) =>
      purgeDeletedSessions({
        steps: createPostgresSessionPurge(stores.db, records),
        objects: locked === null ? null : stores.objects,
        onFailure: (error) =>
          logger.error(purgeFailure("Session purge", error), {
            error: String(error),
          }),
      }),
    );
    logger.info("Session purge completed", {
      purged_count: run.purged,
      taken_over_count: run.takenOver,
      waiting_count: run.waiting,
      failed_count: run.failed,
      events: run.events,
      turns: run.turns,
      checkpoints: run.checkpoints,
      other_rows: run.otherRows,
      objects: run.objects,
      archive_objects: run.archiveObjects,
      objects_not_counted_count: run.objectsNotCounted,
      uploads: run.uploads,
    });
    return run.failed > 0 ? 1 : 0;
  } finally {
    await stores.close();
  }
}

function connect(
  locked: CheckpointStorageConfig | null,
  logger: StructuredLogger,
) {
  return async ({ databaseUrl }: { databaseUrl: string }): Promise<Stores> => {
    if (locked === null) {
      const { db, close } = openJobDatabase(
        "session-purge",
        databaseUrl,
        logger,
      );
      return { db, objects: null, close };
    }
    await assertCheckpointBucketProtection(locked);
    const { client, db, close } = openJobConnections({
      s3: locked,
      databaseUrl,
      logger,
      poolName: "session-purge",
    });
    return {
      db,
      objects: createCheckpointCollector({
        codecs: API_CHECKPOINT_CODECS,
        collector: createCheckpointObjectCollector({
          bucket: locked.bucket,
          client,
        }),
        objectProtection: locked.protection,
        objects: createCheckpointObjectStore({ bucket: locked.bucket, client }),
        store: createPostgresCheckpointStore(db),
        uploads: createPostgresMessageFiles(db),
      }),
      close,
    };
  };
}

export async function runCommand(): Promise<void> {
  await exitWithJob((logger) =>
    runSessionPurge({ environment: process.env, logger }),
  );
}

if (import.meta.main) {
  await runCommand();
}
