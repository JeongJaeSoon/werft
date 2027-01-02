import {
  applyDeletionRecords,
  type Database,
  deletionRecordNotWritten,
  deletionsReplayed,
  markDeletionsReplayed,
  matchUnusedDeletions,
  restartBookedDeletions,
  servedBy,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  DELETION_RECORDS_PREFIX,
  type DeletionRecordStore,
  type DeletionRecords,
  deletionRecordKey,
} from "@werft-ai/platform";
import type { CheckpointObjectStore } from "@werft-ai/runtime-core";
import {
  createCheckpointObjectStore,
  createStorageS3Client,
  isObjectStoreRefusal,
  isObjectStoreUnreachable,
  S3_REQUEST_BOUNDS,
} from "@werft-ai/storage";
import {
  type CheckpointStorageEnvironment,
  checkpointStorageConfigFromEnv,
} from "./checkpoints.ts";
import type { StartupWait } from "./startup-wait.ts";

/**
 * How long a deletion's transaction waits for its record to be stored. It
 * holds the agent's memory folder and a pooled connection meanwhile: shorter
 * than the pool lets others wait for a connection (`LINE_STALL_MS`), so that
 * a store that does not answer fails deletions and nothing else.
 */
export const DELETION_RECORD_WRITE_MS = 4_000;

/** The deletion records in the checkpoint bucket. */
export function deletionRecordStore(
  objects: Pick<CheckpointObjectStore, "get" | "list" | "putImmutable">,
  logger: Pick<StructuredLogger, "warn">,
  writeMs = DELETION_RECORD_WRITE_MS,
): DeletionRecordStore {
  return {
    async write(record) {
      const key = deletionRecordKey(record);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const stored = await Promise.race([
          // The key ends with a hash of what the record says.
          objects.putImmutable(
            key,
            new TextEncoder().encode(JSON.stringify(record)),
            { contentAddressed: true },
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`No answer within ${writeMs} ms`)),
              writeMs,
            );
          }),
        ]);
        if (stored.outcome !== "conflict") return "stored";
        logger.warn("Another object is stored under a deletion record's key", {
          key,
        });
        return "refused";
      } catch (error) {
        const refused = isObjectStoreRefusal(error);
        logger.warn(
          refused
            ? "The object store refused a deletion record"
            : "It is not known whether the object store has a deletion record",
          { key, ...(error instanceof Error ? { error } : {}) },
        );
        if (refused) return "refused";
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
    list: () => objects.list(DELETION_RECORDS_PREFIX),
    async read(key) {
      const body = await objects.get(key);
      if (body === undefined) {
        throw new Error(`Deletion record ${key} was listed but is gone`);
      }
      return new TextDecoder().decode(body);
    },
  };
}

/**
 * Runs `work` with the deletion records of a job or a command, which are in
 * the bucket the API writes to. Settings that name no bucket fail each write,
 * and so the deletions alone: the job's other work goes on.
 */
export async function withDeletionRecords<T>(
  logger: Pick<StructuredLogger, "warn">,
  environment: CheckpointStorageEnvironment,
  work: (records: DeletionRecords) => Promise<T>,
): Promise<T> {
  let config: ReturnType<typeof checkpointStorageConfigFromEnv>;
  try {
    config = checkpointStorageConfigFromEnv(environment);
  } catch (error) {
    const unusable = () => Promise.reject(error);
    return work({ write: unusable, list: unusable, read: unusable });
  }
  if (config === "disabled") return work("disabled");
  const client = createStorageS3Client(
    { s3: config },
    S3_REQUEST_BOUNDS,
    (message, fields) => logger.warn(message, fields),
  );
  try {
    return await work(
      deletionRecordStore(
        createCheckpointObjectStore({ bucket: config.bucket, client }),
        logger,
      ),
    );
  } finally {
    client.destroy();
  }
}

/** A purge's failure, as its job logs it. */
export const purgeFailure = (purge: string, error: unknown) =>
  deletionRecordNotWritten(error)
    ? `${purge} stopped until its next run: a deletion record could not be written, so what is left stays past its day`
    : `${purge} failed`;

const SKIPPED = {
  unreadable:
    "A deletion record could not be read by this release and was not applied; what it deleted may be back",
  other_workspace:
    "A deletion record names another workspace than the one its target is in and was not applied",
  place_deleted:
    "A deletion record names a conversation in whose place another one is deleted and was not applied; sessions only it names may be shown",
  hidden_since:
    "A deletion record names a conversation that was hidden again after it and was not applied: what was hidden since stays as it is, and sessions only the record names may be shown",
} as const;

/**
 * Carries out every recorded deletion that the database lacks, counts the days
 * of the booked ones that may have been called off since anew, then says so in
 * it, which the slack, scheduler and reconciler roles wait for.
 */
async function replayDeletions(
  db: Database,
  records: Pick<DeletionRecordStore, "list" | "read"> | "disabled",
  logger: Pick<StructuredLogger, "error" | "warn">,
): Promise<void> {
  // Before the listing: a database put in this one's place meanwhile may lack
  // more than the listed records, and is not marked.
  const since = await servedBy(db);
  const keys = records === "disabled" ? [] : await records.list();
  if (records !== "disabled") {
    const applied = await applyDeletionRecords(db, records, keys, (key, why) =>
      logger[why === "unreadable" ? "warn" : "error"](SKIPPED[why], { key }),
    );
    if (applied > 0) {
      logger.warn(
        "Deletions that this database did not have were carried out again, as after a restore from an older backup",
        { records: applied },
      );
    }
  }
  await db.transaction((tx) => matchUnusedDeletions(tx));
  const restarted = await restartBookedDeletions(db, keys);
  if (restarted > 0) {
    logger.warn(
      "The seven days of booked deletions are counted from now, as this database may have been restored from an older backup; their workspaces' primary owners are told",
      { deletions: restarted },
    );
  }
  await markDeletionsReplayed(db, since);
}

type StartDeps = {
  /** Absent where the installation keeps no object store. */
  objects: Parameters<typeof deletionRecordStore>[0] | undefined;
  db: Database;
  startupWait: StartupWait;
  logger: Pick<StructuredLogger, "error" | "warn">;
};

/**
 * The deletion records for this API, once every deletion they hold that the
 * database lacks is carried out again: a database restored from an older
 * backup has back what was deleted since. Runs before the API takes a
 * request, so nobody reads it. From then on the API keeps it so.
 */
export async function deletionRecordsAtStart(
  deps: StartDeps,
): Promise<DeletionRecords> {
  const records = await replayedAtStart(deps);
  keepDeletionsReplayed({ ...deps, records });
  return records;
}

/** deletionRecordsAtStart without what goes on after it. */
export async function replayedAtStart(
  deps: StartDeps,
): Promise<DeletionRecords> {
  const { db, logger, objects } = deps;
  if (objects === undefined) {
    logger.warn(
      "The object store is disabled, so deletions leave no record: restoring a backup brings back what was deleted after it",
      {},
    );
    await replayDeletions(db, "disabled", logger);
    return "disabled";
  }
  const records = deletionRecordStore(objects, logger);
  const wait = <T>(step: () => Promise<T>) =>
    deps.startupWait("object store", step, isObjectStoreUnreachable);
  await replayDeletions(
    db,
    {
      list: () => wait(records.list),
      read: (key) => wait(() => records.read(key)),
    },
    logger,
  );
  return records;
}

const REPLAY_CHECK_MS = 5_000;

/**
 * Looks at the records again whenever another database server process answers
 * than the one last marked: it may serve an older copy, and the roles stand
 * still until it is marked. A look that fails is made again at the next check.
 * Until the answer is called, or the process ends.
 */
export function keepDeletionsReplayed(
  deps: {
    db: Database;
    records: DeletionRecords;
    logger: Pick<StructuredLogger, "error" | "warn">;
  },
  everyMs = REPLAY_CHECK_MS,
): () => void {
  const { db, logger, records } = deps;
  const check = async () => {
    // A database that does not answer is told by all that reads it.
    const due = await deletionsReplayed(db).then(
      (replayed) => !replayed,
      () => false,
    );
    if (due) {
      logger.warn(
        "The database server was started or replaced since the recorded deletions were last carried out; looking at them again",
        {},
      );
      await replayDeletions(db, records, logger).catch((error: unknown) =>
        logger.error(
          "The recorded deletions could not be carried out again; slack, scheduler and reconciler wait until they are",
          error instanceof Error ? { error } : {},
        ),
      );
    }
    next();
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const next = () => {
    if (!stopped) timer = setTimeout(check, everyMs).unref();
  };
  next();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
