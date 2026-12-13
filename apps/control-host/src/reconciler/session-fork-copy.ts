import { createPostgresSessionForks, type Database } from "@werft-ai/db";
import { createSessionForkCopier } from "@werft-ai/platform";
import { digestParts } from "@werft-ai/runtime-codecs";
import {
  createCheckpointObjectStore,
  createStorageS3Client,
  S3_REQUEST_BOUNDS,
} from "@werft-ai/storage";
import {
  API_CHECKPOINT_CODECS,
  type CheckpointStorageEnvironment,
  checkpointStorageConfigFromEnv,
} from "../api/checkpoints.ts";
import type { ReconcilerLogger } from "./reconcile.ts";

// How long one pass goes on starting object copies for a fork. Not a limit
// on a fork: one not finished goes on in the next pass from the copies this
// one left. The pass loop kills a pass at 60s (PASS_LOOP_ROLES.reconciler),
// and the steps before this one need their share of it.
const SESSION_FORK_COPY_BUDGET_MS = 10_000;

type CopyPass = ReturnType<typeof createSessionForkCopier>["pass"];

/**
 * One pass's work on the forks waiting on their copy: the one that has
 * waited longest, for as long as the budget above. The object store is
 * opened only when a fork waits. Nothing here fails the reconciler's pass: a
 * store that cannot be reached, or settings this role was not given, is
 * logged and the fork waits, while leases and deadlines are reconciled as on
 * any pass. This role copies and holds; it never deletes or lifts a hold,
 * which is checkpoint collection's alone.
 */
export async function runSessionForkCopy(input: {
  dryRun: boolean;
  logger: ReconcilerLogger;
  /** Whether a fork waits on its copy. */
  waiting(): Promise<boolean>;
  /** Opens the object store and answers the copy pass over it. */
  open(): { close(): void; pass: CopyPass };
}): Promise<void> {
  const { logger } = input;
  try {
    if (input.dryRun || !(await input.waiting())) return;
    const store = input.open();
    try {
      const worked = await store.pass({
        budgetMs: SESSION_FORK_COPY_BUDGET_MS,
      });
      if (worked === null) return;
      const { forkId, outcome } = worked;
      if (worked.error !== undefined) {
        logger.warn("Session fork copy interrupted; the fork waits", {
          fork_id: forkId,
          error: String(worked.error),
        });
      } else if (outcome.status === "failed") {
        logger.warn("Session fork failed", {
          fork_id: forkId,
          reason: outcome.reason,
          detail: outcome.detail,
        });
      } else {
        logger.info("Session fork copy pass completed", {
          fork_id: forkId,
          status: outcome.status,
        });
      }
    } finally {
      store.close();
    }
  } catch (error) {
    logger.warn("Session fork copy skipped", { error: String(error) });
  }
}

/** The copy pass as the reconciler role runs it, over its own settings. */
export function sessionForkCopyOver(
  db: Database,
  environment: CheckpointStorageEnvironment,
  logger: ReconcilerLogger,
): Pick<Parameters<typeof runSessionForkCopy>[0], "open" | "waiting"> {
  const forks = createPostgresSessionForks(db);
  return {
    async waiting() {
      return (await forks.nextToCopy()) !== null;
    },
    open() {
      const config = checkpointStorageConfigFromEnv(environment);
      if (config === "disabled") {
        throw new Error("CHECKPOINT_OBJECT_STORE=disabled: nothing to copy in");
      }
      const client = createStorageS3Client(
        { s3: config },
        S3_REQUEST_BOUNDS,
        (message, fields) => logger.warn(message, fields),
      );
      return {
        close: () => client.destroy(),
        pass: createSessionForkCopier({
          codecs: API_CHECKPOINT_CODECS,
          digestParts,
          objects: createCheckpointObjectStore({
            bucket: config.bucket,
            client,
          }),
          store: forks,
        }).pass,
      };
    },
  };
}
