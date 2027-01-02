import {
  createPostgresCheckpointStore,
  createPostgresConversationDeletion,
  createPostgresMessageFiles,
  createPostgresSessionCleanup,
  createPostgresSessionPurge,
  type Database,
  matchUnusedDeletions,
  purgeEndedWorkerCredentials,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createCheckpointCollector,
  purgeDeletedSessions,
} from "@werft-ai/platform";
import {
  createCheckpointObjectCollector,
  createCheckpointObjectStore,
} from "@werft-ai/storage";
import {
  API_CHECKPOINT_CODECS,
  type CheckpointStorageConfig,
} from "../api/checkpoints.ts";
import { purgeFailure, withDeletionRecords } from "../api/deletion-records.ts";
import { openJobDatabase } from "../job-database.ts";
import { installationConfigOf } from "../wiring/installation-config.ts";
import {
  exitWithJob,
  heldBucket,
  type JobEnvironment,
  openJobConnections,
  runScheduledJob,
} from "./one-shot-job.ts";

type Stores = {
  db: Database;
  /** What lets go of a session's objects; null where nothing is held. */
  objects: Parameters<typeof purgeDeletedSessions>[0]["objects"];
  close(): Promise<void>;
};

/**
 * One pass over every deletion whose days ran out, then exit, on the API image
 * with the API's object store settings. Of a conversation its words go, its
 * sessions and their files, and then it is deleted. Of a session long unused
 * its objects go, then its content rows, and it keeps its skeleton and a
 * receipt. Each deletion is gone over once to its end, those made before this
 * job marked it so. A pass cut short is taken up by the next. The
 * uploads of messages and sessions that are gone go last, whatever
 * the checkpoint collection's dry run says, and then the worker tokens that
 * ended some days ago. It reads the cleanup's setting
 * once, before it touches anything, and only so: a run that cannot read it
 * deletes nothing and exits 1, and the next run that can purges the same
 * sessions. A booked deletion the setting would not make any more is let go
 * before anything is deleted, and a purge that began is gone on with.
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
  environment: JobEnvironment;
  logger: StructuredLogger;
  /** Tests substitute the stores; the product path builds them from env. */
  connect?: (config: { databaseUrl: string }) => Promise<Stores>;
}): Promise<number> {
  const { environment, logger } = input;
  const held = heldBucket(environment, "names no versions to delete");
  const locked = held.config;
  return runScheduledJob({
    environment,
    logger,
    connect: (databaseUrl) => {
      if (held.config === null) {
        logger.info("Session purge leaves objects where they are", {
          reason: held.reason,
        });
      }
      return (input.connect ?? connect(locked, logger))({ databaseUrl });
    },
    settings: ({ db }) =>
      installationConfigOf(db, logger).get("session_cleanup_after_days"),
    refused: "Session purge refused: its setting cannot be read",
    async pass(stores, periodDays) {
      const { run, deleted, earlier, closing } = await withDeletionRecords(
        logger,
        environment,
        async (records) => {
          const heard = (purge: string) => (error: unknown) =>
            logger.error(purgeFailure(purge, error), { error: String(error) });
          const { db } = stores;
          await db.transaction((tx) => matchUnusedDeletions(tx));
          const closing = await createPostgresSessionCleanup(db).closeDue(
            periodDays,
            heard("Closing an unused session"),
          );
          const deletion = createPostgresConversationDeletion(db, records);
          const onFailure = heard("Conversation deletion");
          // It hands its sessions to the purge, and is over once they are gone.
          const handed = await deletion.run(onFailure);
          const run = await purgeDeletedSessions({
            steps: createPostgresSessionPurge(db, records),
            objects: locked === null ? null : stores.objects,
            onFailure: heard("Session purge"),
          });
          const ended =
            handed.waiting + handed.failed > 0
              ? await deletion.run(onFailure)
              : { finished: 0, waiting: 0, failed: 0 };
          return {
            run,
            deleted: { ...ended, finished: handed.finished + ended.finished },
            earlier: await deletion.goOverEarlier(onFailure),
            closing,
          };
        },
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
        conversations_deleted_count: deleted.finished,
        conversations_waiting_count: deleted.waiting,
        conversations_failed_count: deleted.failed,
      });
      if (run.earlier + earlier.conversations + earlier.inUse > 0) {
        logger.info("Deletions were gone over to their end", {
          session_count: run.earlier,
          session_rows: run.earlierRows,
          session_objects: run.earlierObjects,
          conversation_count: earlier.conversations,
          conversation_items: earlier.items,
          conversations_in_use_count: earlier.inUse,
        });
      }
      const tokens = await purgeEndedWorkerCredentials(stores.db);
      if (tokens > 0) {
        logger.info("Worker tokens that ended were deleted", { count: tokens });
      }
      const failed =
        run.failed + deleted.failed + earlier.failed + closing.failed;
      return failed > 0 ? 1 : 0;
    },
  });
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
    const { client, db, close } = await openJobConnections({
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
