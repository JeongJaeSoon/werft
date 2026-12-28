import { createHash, randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { Client } from "pg";
import {
  type AppRoleSession,
  MIGRATE_SERVICE,
  migrateStepLine,
  startMigrateStep,
} from "../app-role.ts";

// Compose mounts this file from the checkout into the migrate container
// beside app-role.ts, and for the same reason: it may run in the image of the
// release before. It imports only that file, pg and Node's own modules.

/**
 * The installation's audit export key: what proves to the database that a
 * confirmation comes from the export. The file is the record of it. The
 * chart writes it as a Secret, Compose's migrate step makes it in a volume,
 * and either way every run of that step puts the file's key in the database.
 * Only the migrate step and the reconciler are given the file.
 */
export const AUDIT_EXPORT_KEY_FILE = "/run/werft/audit-export/key";

const KEY = /^[A-Za-z0-9]{64}$/;

/** The key in the file; null when there is no file or no key in it. */
export function readAuditExportKey(file = AUDIT_EXPORT_KEY_FILE) {
  let text: string;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return KEY.test(text) ? text : null;
}

/** Renamed into place, so that a reader sees all of it or the one before. */
function writeAuditExportKey(file: string): string {
  const made = randomBytes(32).toString("hex");
  writeFileSync(`${file}.new`, made, { mode: 0o400 });
  renameSync(`${file}.new`, file);
  return made;
}

/** As werft_private.audit_export_proof makes it. */
export function auditExportProof(
  key: string,
  purpose: "confirm" | "match",
  text: string,
): string {
  const hex = (value: string) =>
    createHash("sha256").update(value, "utf8").digest("hex");
  return hex(`${key}:${purpose}:${hex(text)}`);
}

export type AuditExportKeyStep = "set" | "missing" | "too_early";

/**
 * Puts the file's key in the database and moves the version sequence up to
 * the time in microseconds. The second is for a database restored from a
 * backup: its sequence went back, and a row written since would go out at a
 * version below that of its copy already in the bucket, which a reader takes
 * as the newer one.
 *
 * `create` makes the file where there is no key in it. "missing" when it may
 * not and there is none: the export then waits, and nothing else does.
 * "too_early" before the migration that made the place for the key, as when
 * this runs in the image of the release before: nothing is written.
 */
export async function alignAuditExportKey(
  db: AppRoleSession,
  options: { file: string; create: boolean },
): Promise<AuditExportKeyStep> {
  await db.query("BEGIN");
  try {
    // Two runs at once would each make a file and leave the other's key here.
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtext('db:audit-export-key'))",
    );
    const ready = await db.query(
      "SELECT to_regclass('werft_private.audit_export_key') IS NOT NULL AS made",
    );
    if (!(ready.rows[0] as { made: boolean }).made) {
      await db.query("COMMIT");
      return "too_early";
    }
    await db.query(
      "SELECT setval('public.audit_export_version_seq', now_us) FROM public.audit_export_version_seq s, (SELECT (extract(epoch FROM clock_timestamp()) * 1000000)::bigint AS now_us) t WHERE s.last_value < now_us",
    );
    const key =
      readAuditExportKey(options.file) ??
      (options.create ? writeAuditExportKey(options.file) : null);
    if (key !== null) {
      // The server logs a statement slower than its limit with its values.
      await db.query(
        "SELECT set_config('log_min_duration_statement', '-1', true) FROM pg_roles WHERE rolname = current_user AND rolsuper",
      );
      await db.query(
        "INSERT INTO werft_private.audit_export_key (value) VALUES ($1) ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value",
        [key],
      );
    }
    await db.query("COMMIT");
    return key === null ? "missing" : "set";
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

if (import.meta.main) {
  await startMigrateStep();
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString)
    throw new Error("DATABASE_URL is required to set the audit export key");
  const client = new Client({
    connectionString,
    application_name: MIGRATE_SERVICE,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 60_000,
    query_timeout: 90_000,
  });
  await client.connect();
  try {
    const step = await alignAuditExportKey(client, {
      file: AUDIT_EXPORT_KEY_FILE,
      create: process.argv.includes("--create"),
    });
    console.log(
      migrateStepLine(process.env, `db.audit_export_key.${step}`, {
        file: AUDIT_EXPORT_KEY_FILE,
      }),
    );
  } finally {
    await client.end();
  }
}
