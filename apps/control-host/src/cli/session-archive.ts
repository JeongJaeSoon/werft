import {
  type ArchiveObjectStore,
  archiveModelCalls,
  archiveSessionEvents,
  type Database,
  deletionsReplayed,
  movedCallsUnread,
  restoreSessionEvents,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import { UsageError } from "@werft-ai/platform";
import { createCheckpointObjectStore } from "@werft-ai/storage";
import type { CheckpointStorageConfig } from "../api/checkpoints.ts";
import { WAITING_REASON } from "../pass-loop/loop.ts";
import { installationConfigOf } from "../wiring/installation-config.ts";
import {
  exitWithJob,
  heldBucket,
  type JobEnvironment,
  openJobConnections,
  runScheduledJob,
} from "./one-shot-job.ts";

const BATCH_SIZE = 100;

type Stores = {
  db: Database;
  objects: ArchiveObjectStore;
  /** movedCallsUnread, of `db`. */
  unread(): Promise<string | undefined>;
  close(): Promise<void>;
};

/**
 * One archiving pass, then exit, on the API image with the API's object
 * store settings: moves `events` of sessions idle longer than the console's
 * archive days into held objects under `session-archive/`, then the model
 * calls of days older than that under `model-call-archive/`. Both settings
 * come from one read at the start; the dry run, which only counts, is the
 * default.
 *
 * `restore <session id>` puts that session's archived events back instead,
 * whatever the settings say.
 *
 * Only a `locked` deployment archives: the held version is what makes the
 * object a safe place for rows the database then deletes. Nor does a pass
 * before the API has carried out the recorded deletions. Returns the exit
 * code: 1 when any session or day failed, or the settings could not be read.
 */
export async function runSessionArchive(input: {
  argv?: readonly string[];
  environment: JobEnvironment;
  logger: StructuredLogger;
  /** Tests substitute the stores; the product path builds them from env. */
  connect?: (config: {
    bucket: string;
    databaseUrl: string;
  }) => Promise<Stores>;
}): Promise<number> {
  const { environment, logger } = input;
  const [command, sessionId, ...rest] = input.argv ?? [];
  if (
    (command !== undefined && command !== "restore") ||
    (command === "restore" && (sessionId === undefined || rest.length > 0))
  ) {
    throw new UsageError("Usage: session-archive.ts [restore <session id>]");
  }
  const held = heldBucket(environment, "cannot hold archived events");
  if (held.config === null) {
    if (command === "restore") {
      throw new Error(`Cannot restore archived events: ${held.reason}`);
    }
    logger.info("Session archive skipped", { reason: held.reason });
    return 0;
  }
  const { config } = held;
  const { bucket } = config;
  return runScheduledJob({
    environment,
    logger,
    connect: (databaseUrl) =>
      (input.connect ?? connect(config, logger))({ bucket, databaseUrl }),
    // A restore goes by none.
    settings: async (stores) => {
      if (sessionId !== undefined) return null;
      const read = await installationConfigOf(stores.db, logger).read();
      return {
        afterDays: read.get("session_archive_after_days"),
        dryRun: read.get("session_archive_dry_run"),
      };
    },
    refused: "Session archive refused: its settings cannot be read",
    pass: (stores, settings) =>
      settings === null
        ? restoreSession(stores, sessionId ?? "", logger)
        : archivePass(stores, settings, logger),
  });
}

async function restoreSession(
  stores: Stores,
  sessionId: string,
  logger: StructuredLogger,
): Promise<number> {
  const restored = await restoreSessionEvents(
    stores.db,
    stores.objects,
    sessionId,
  );
  logger.info("Session archive restored", {
    session_id: sessionId,
    ...restored,
  });
  return 0;
}

async function archivePass(
  stores: Stores,
  { afterDays, dryRun }: { afterDays: number; dryRun: boolean },
  logger: StructuredLogger,
): Promise<number> {
  if (afterDays === 0) {
    logger.info("Session archive skipped", {
      reason: "session_archive_after_days is 0",
    });
    return 0;
  }
  // A restored database still shows sessions deleted since its backup.
  if (!(await deletionsReplayed(stores.db))) {
    logger.info("Session archive skipped", { reason: WAITING_REASON });
    return 0;
  }
  const totals = await archiveSessionEvents(stores.db, stores.objects, {
    afterDays,
    batchSize: BATCH_SIZE,
    dryRun,
    onSession(id, result) {
      if (result.status === "failed") {
        logger.error("Session archive failed for a session", {
          error: String(result.error),
          session_id: id,
        });
      } else if (result.events > 0) {
        logger.info(
          dryRun
            ? "Session archive would move a session"
            : "Session archive moved a session",
          { session_id: id, ...withoutStatus(result) },
        );
      }
    },
  });
  logger.info("Session archive completed", {
    after_days: afterDays,
    dry_run: dryRun,
    ...totals,
  });
  const { waiting, ...calls } = await archiveModelCalls(
    stores.db,
    stores.objects,
    {
      afterDays,
      dryRun,
      unread: stores.unread,
      onDay({ workspaceId, day }, result) {
        const of = { day, workspace_id: workspaceId };
        if ("error" in result) {
          logger.error("Model call archive failed for a day", {
            ...of,
            error: String(result.error),
          });
        } else if (result.calls > 0) {
          logger.info(
            dryRun
              ? "Model call archive would move a day"
              : "Model call archive moved a day",
            { ...of, ...result },
          );
        }
      },
    },
  );
  if (waiting !== undefined) {
    logger.warn("Model call archive stopped; the next pass goes on", {
      reason: waiting,
    });
  }
  logger.info("Model call archive completed", {
    after_days: afterDays,
    dry_run: dryRun,
    ...calls,
  });
  return totals.failed + calls.failed > 0 ? 1 : 0;
}

function withoutStatus<T extends { status: string }>({
  status: _,
  ...rest
}: T) {
  return rest;
}

function connect(config: CheckpointStorageConfig, logger: StructuredLogger) {
  return async ({
    bucket,
    databaseUrl,
  }: {
    bucket: string;
    databaseUrl: string;
  }): Promise<Stores> => {
    const { client, db, close } = await openJobConnections({
      s3: config,
      databaseUrl,
      logger,
      poolName: "session-archive",
    });
    const objects = createCheckpointObjectStore({ bucket, client });
    const hold = objects.hold?.bind(objects);
    if (hold === undefined) {
      throw new Error("The checkpoint object store cannot hold versions");
    }
    return {
      db,
      objects: {
        get: (key, version) => objects.get(key, version),
        hold,
        putImmutable: (key, body) => objects.putImmutable(key, body),
      },
      unread: () => movedCallsUnread(db),
      close,
    };
  };
}

export async function runCommand(): Promise<void> {
  await exitWithJob((logger) =>
    runSessionArchive({
      argv: process.argv.slice(2),
      environment: process.env,
      logger,
    }),
  );
}

if (import.meta.main) {
  await runCommand();
}
