import {
  AUDIT_EXPORT_KEY_FILE,
  AUDIT_EXPORT_TABLES,
  type AuditExportState,
  auditExportKeyMatches,
  confirmAuditExportBundle,
  type Database,
  markAuditExportBacklog,
  noteAuditExportPass,
  pickAuditExportBundle,
  readAuditExportKey,
  startAuditExport,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  AUDIT_EXPORT_KEY_GRACE_MS,
  type AuditExportObjects,
  createAuditExporter,
} from "@werft-ai/platform";
import {
  createCheckpointObjectStore,
  createStorageS3Client,
  S3_REQUEST_BOUNDS,
} from "@werft-ai/storage";
import {
  type CheckpointStorageEnvironment,
  checkpointStorageConfigFromEnv,
} from "../api/checkpoints.ts";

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
// Between tries at an object store that failed, so that what it did take
// before it failed does not pile up a pass at a time.
const OBJECT_STORE_RETRY_MS = 5 * 60_000;
// Between lines of one standing problem.
const PROBLEM_LOG_MS = 5 * 60_000;

type Objects = AuditExportObjects & { close(): void };
type Logger = Pick<StructuredLogger, "error" | "info" | "warn">;

/** The object store as this role's settings name it; null where turned off. */
export function auditExportObjectsOf(
  environment: CheckpointStorageEnvironment,
  logger: Pick<Logger, "warn">,
): Objects | null {
  const config = checkpointStorageConfigFromEnv(environment);
  if (config === "disabled") return null;
  const client = createStorageS3Client(
    { s3: config },
    S3_REQUEST_BOUNDS,
    (message, fields) => logger.warn(message, fields),
  );
  const store = createCheckpointObjectStore({ bucket: config.bucket, client });
  return {
    close: () => client.destroy(),
    get: (key, version) => store.get(key, version),
    putImmutable: (key, body) => store.putImmutable(key, body),
    ...(config.protection === "locked" && store.hold !== undefined
      ? { hold: store.hold }
      : {}),
  };
}

/**
 * The reconciler's copy of marked audit rows to the bucket while an admin has
 * the export on: a few seconds of it a pass. Nothing here fails the
 * reconciler's pass, and nothing that writes an audit row waits on it. What
 * stands in the way is noted for the console's status line, the marks stay
 * up, and the rows go out in a later pass.
 *
 * One of these lives as long as the process: it remembers when to try a
 * failed object store again and when it last logged a problem.
 */
export function createAuditExportStep(
  options: {
    keyFile?: string;
    now?: () => number;
    objectsOf?: typeof auditExportObjectsOf;
    stopAfterMs?: number;
  } = {},
) {
  const {
    keyFile = AUDIT_EXPORT_KEY_FILE,
    now = Date.now,
    objectsOf = auditExportObjectsOf,
    stopAfterMs = AUDIT_EXPORT_STOP_MS,
  } = options;
  let retryAt = 0;
  let logAt = 0;

  /** What became of one pass; null when it says nothing of the export. */
  async function exportOnce(
    db: Database,
    objects: Objects,
    logger: Logger,
  ): Promise<{ state: AuditExportState; uploaded: boolean } | null> {
    if ((await startAuditExport(db)) === "busy") {
      logger.info("Audit export start waits for writes under way");
      return null;
    }
    // Read each pass: an upgrade replaces the file under a running process.
    // Compared before anything is uploaded, as an object no confirmation
    // follows would be left in the bucket.
    const key = readAuditExportKey(keyFile);
    if (key === null) return { state: "key_missing", uploaded: false };
    if (!(await auditExportKeyMatches(db, key))) {
      return { state: "key_differs", uploaded: false };
    }
    let asking = 0;
    const asked = async <T>(request: Promise<T>): Promise<T> => {
      asking += 1;
      try {
        return await request;
      } finally {
        asking -= 1;
      }
    };
    const { hold } = objects;
    const pass = createAuditExporter({
      objects: {
        get: (...of) => asked(objects.get(...of)),
        putImmutable: (...of) => asked(objects.putImmutable(...of)),
        ...(hold === undefined
          ? {}
          : { hold: (...of: Parameters<typeof hold>) => asked(hold(...of)) }),
      },
      store: {
        pick: (input) => pickAuditExportBundle(db, input),
        confirm: (input) => confirmAuditExportBundle(db, key, input),
        markBacklog: (input) => markAuditExportBacklog(db, input),
      },
      tables: AUDIT_EXPORT_TABLES.map((name) => ({
        name,
        settledForMs: name === "receipts" ? RECEIPT_SETTLED_FOR_MS : 0,
      })),
    }).pass({ budgetMs: AUDIT_EXPORT_BUDGET_MS });
    // Left behind once the step stops waiting: its failure is the closed
    // store's, and nothing is confirmed that was not read back.
    pass.catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = await Promise.race([
      pass,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), stopAfterMs);
      }),
    ]).finally(() => clearTimeout(timer));
    if (done === null) {
      logger.warn("Audit export stopped waiting; the rows wait", {
        waited_ms: stopAfterMs,
        waited_on: asking > 0 ? "object_store" : "database",
      });
      return {
        state: asking > 0 ? "object_store_failed" : "rows_failed",
        uploaded: false,
      };
    }
    for (const { table, error } of done.failed) {
      logger.warn("Audit export interrupted; the rows wait", {
        table,
        error: String(error),
      });
    }
    const uploaded = done.bundles > 0;
    if (uploaded || done.backlogMarked > 0) {
      logger.info("Audit export pass completed", {
        bundles: done.bundles,
        rows: done.rows,
        bytes: done.bytes,
        failed: done.failed.length,
        backlog_marked: done.backlogMarked,
      });
    }
    const state = done.failed.length > 0 ? "rows_failed" : "running";
    return { state: done.stopped ?? state, uploaded };
  }

  return async function runAuditExport(input: {
    db: Database;
    dryRun: boolean;
    enabled(): Promise<boolean>;
    environment: CheckpointStorageEnvironment;
    logger: Logger;
  }): Promise<void> {
    const { db, logger } = input;
    try {
      if (input.dryRun || !(await input.enabled()) || now() < retryAt) return;
      const objects = objectsOf(input.environment, logger);
      let ended: Awaited<ReturnType<typeof exportOnce>>;
      try {
        ended =
          objects === null
            ? { state: "object_store_disabled", uploaded: false }
            : await exportOnce(db, objects, logger);
      } finally {
        objects?.close();
      }
      if (ended === null) return;
      const { state, uploaded } = ended;
      const { stateSince } = await noteAuditExportPass(db, {
        state,
        locked: objects === null ? null : objects.hold !== undefined,
        uploaded,
      });
      if (state === "running") {
        logAt = 0;
        return;
      }
      if (state === "object_store_failed") {
        retryAt = now() + OBJECT_STORE_RETRY_MS;
      }
      // The file reaches a running container a little after an upgrade put
      // the new key in the database.
      const settling =
        (state === "key_differs" || state === "key_missing") &&
        now() - stateSince.getTime() < AUDIT_EXPORT_KEY_GRACE_MS;
      if (settling || now() < logAt) return;
      logAt = now() + PROBLEM_LOG_MS;
      logger.error("Audit export is stopped; the rows wait in the database", {
        reason: state,
        since: stateSince.toISOString(),
      });
    } catch (error) {
      logger.warn("Audit export skipped", { error: String(error) });
    }
  };
}
