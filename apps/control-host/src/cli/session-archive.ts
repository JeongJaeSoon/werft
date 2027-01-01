import type { SessionArchiving } from "@werft-ai/contracts";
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
import {
  InstallationConfigUnavailableError,
  UsageError,
} from "@werft-ai/platform";
import { createCheckpointObjectStore } from "@werft-ai/storage";
import {
  assertCheckpointBucketProtection,
  type CheckpointStorageEnvironment,
  checkpointStorageConfigFromEnv,
} from "../api/checkpoints.ts";
import { WAITING_REASON } from "../pass-loop/loop.ts";
import { installationConfigOf } from "../wiring/installation-config.ts";
import { exitWithJob, openJobConnections } from "./one-shot-job.ts";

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
 * calls of days older than that under `model-call-archive/`. The setting is
 * read once at the start; only counting is the default.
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
  environment: CheckpointStorageEnvironment & { DATABASE_URL?: string };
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
  const config = checkpointStorageConfigFromEnv(environment);
  if (config === "disabled" || config.protection !== "locked") {
    const reason =
      config === "disabled"
        ? "CHECKPOINT_OBJECT_STORE=disabled"
        : "CHECKPOINT_OBJECT_PROTECTION=unversioned cannot hold archived events";
    if (command === "restore") {
      throw new Error(`Cannot restore archived events: ${reason}`);
    }
    logger.info("Session archive skipped", { reason });
    return 0;
  }
  const databaseUrl = environment.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const stores = await (input.connect ?? connect(config, logger))({
    bucket: config.bucket,
    databaseUrl,
  });
  try {
    if (command === "restore" && sessionId !== undefined) {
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
    let setting: SessionArchiving;
    try {
      setting = await installationConfigOf(stores.db, logger).get(
        "session_archiving",
      );
    } catch (error) {
      if (!(error instanceof InstallationConfigUnavailableError)) throw error;
      logger.error("Session archive refused: its settings cannot be read", {
        error: error.message,
        setting: error.key,
      });
      return 1;
    }
    if (setting.mode === "off") {
      logger.info("Session archive skipped", {
        reason: "session_archiving is off",
      });
      return 0;
    }
    const afterDays = setting.after_days;
    const dryRun = setting.mode !== "move";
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
  } finally {
    await stores.close();
  }
}

function withoutStatus<T extends { status: string }>({
  status: _,
  ...rest
}: T) {
  return rest;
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
  }): Promise<Stores> => {
    await assertCheckpointBucketProtection(config);
    const { client, db, close } = openJobConnections({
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
