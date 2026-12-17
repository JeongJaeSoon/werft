import {
  AUDIT_EXPORT_TABLES,
  confirmAuditExportBundle,
  type Database,
  markAuditExportBacklog,
  pickAuditExportBundle,
} from "@werft-ai/db";
import { type AuditExportPass, createAuditExporter } from "@werft-ai/platform";
import {
  createCheckpointObjectStore,
  createStorageS3Client,
  S3_REQUEST_BOUNDS,
} from "@werft-ai/storage";
import {
  type CheckpointStorageEnvironment,
  checkpointStorageConfigFromEnv,
} from "../api/checkpoints.ts";
import type { ReconcilerLogger } from "./reconcile.ts";

// How long one pass goes on starting bundles. Not a limit on what is
// exported: rows still marked go out in the next pass. The pass loop kills a
// pass at 60s (PASS_LOOP_ROLES.reconciler), and the other steps need their
// share of it.
const AUDIT_EXPORT_BUDGET_MS = 5_000;
// The budget is looked at between bundles, and one upload a bucket never
// answers runs to the client's retries, past the pass loop's 60s. The step
// stops waiting here and closes the store, which ends the upload.
const AUDIT_EXPORT_STOP_MS = 20_000;
// A receipt is written when its change starts and written again when the
// change settles; one taken between the two would go out twice.
const RECEIPT_SETTLED_FOR_MS = 60_000;

type ExportPass = (input: { budgetMs: number }) => Promise<AuditExportPass>;

/**
 * One pass's copy of marked audit rows to the bucket, for as long as the
 * budget above. Nothing here fails the reconciler's pass, and nothing that
 * writes an audit row waits on it: a bucket that cannot be reached, or
 * settings this role was not given, is logged, the marks stay up, and the
 * rows go out in a later pass. An installation without a bucket whose
 * versions can be held exports nothing and marks no row from before the
 * triggers: its audit rows are in the database alone, and the log says why.
 */
export async function runAuditExport(input: {
  dryRun: boolean;
  logger: ReconcilerLogger;
  /**
   * Opens the object store and answers the export pass over it, or says why
   * this installation exports nothing.
   */
  open(): { close(): void; pass: ExportPass } | { unavailable: string };
  /** How long the step waits on a pass; the constant above unless a test says. */
  stopAfterMs?: number;
}): Promise<void> {
  const { logger } = input;
  try {
    if (input.dryRun) return;
    const store = input.open();
    if ("unavailable" in store) {
      logger.info("Audit export is off; audit rows stay in the database", {
        reason: store.unavailable,
      });
      return;
    }
    const stopAfterMs = input.stopAfterMs ?? AUDIT_EXPORT_STOP_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const pass = store.pass({ budgetMs: AUDIT_EXPORT_BUDGET_MS });
      // Left behind once the step stops waiting: its failure is the closed
      // store's, and nothing is confirmed that was not read back.
      pass.catch(() => {});
      const done = await Promise.race([
        pass,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), stopAfterMs);
        }),
      ]);
      if (done === null) {
        logger.warn("Audit export stopped waiting; the rows wait", {
          waited_ms: stopAfterMs,
        });
        return;
      }
      for (const { table, error } of done.failed) {
        logger.warn("Audit export interrupted; the rows wait", {
          table,
          error: String(error),
        });
      }
      if (done.bundles > 0 || done.backlogMarked > 0) {
        logger.info("Audit export pass completed", {
          bundles: done.bundles,
          rows: done.rows,
          bytes: done.bytes,
          failed: done.failed.length,
          backlog_marked: done.backlogMarked,
        });
      }
    } finally {
      clearTimeout(timer);
      store.close();
    }
  } catch (error) {
    logger.warn("Audit export skipped", { error: String(error) });
  }
}

/** The export pass as the reconciler role runs it, over its own settings. */
export function auditExportOver(
  db: Database,
  environment: CheckpointStorageEnvironment,
  logger: ReconcilerLogger,
): Pick<Parameters<typeof runAuditExport>[0], "open"> {
  return {
    open() {
      const config = checkpointStorageConfigFromEnv(environment);
      if (config === "disabled") {
        return { unavailable: "CHECKPOINT_OBJECT_STORE=disabled" };
      }
      if (config.protection !== "locked") {
        return {
          unavailable:
            "CHECKPOINT_OBJECT_PROTECTION=unversioned: a copy there could be overwritten or deleted",
        };
      }
      const client = createStorageS3Client(
        { s3: config },
        S3_REQUEST_BOUNDS,
        (message, fields) => logger.warn(message, fields),
      );
      return {
        close: () => client.destroy(),
        pass: auditExportPass(
          db,
          createCheckpointObjectStore({ bucket: config.bucket, client }),
        ),
      };
    },
  };
}

type Objects = ReturnType<typeof createCheckpointObjectStore>;

/** The export pass over this database and an object store whose versions hold. */
export function auditExportPass(
  db: Database,
  objects: Pick<Objects, "get" | "hold" | "putImmutable">,
): ExportPass {
  const hold = objects.hold?.bind(objects);
  if (hold === undefined) {
    throw new Error("The checkpoint object store cannot hold versions");
  }
  return createAuditExporter({
    objects: {
      get: (key, version) => objects.get(key, version),
      hold,
      putImmutable: (key, body) => objects.putImmutable(key, body),
    },
    store: {
      pick: (input) => pickAuditExportBundle(db, input),
      confirm: (input) => confirmAuditExportBundle(db, input),
      markBacklog: (input) => markAuditExportBacklog(db, input),
    },
    tables: AUDIT_EXPORT_TABLES.map((name) => ({
      name,
      settledForMs: name === "receipts" ? RECEIPT_SETTLED_FOR_MS : 0,
    })),
  }).pass;
}
