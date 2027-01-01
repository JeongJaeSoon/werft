import {
  INSTALLATION_CONFIG,
  OLD_SESSION_ARCHIVING_KEYS,
  sessionArchivingChangedBy,
  sessionArchivingOfOld,
} from "@werft-ai/contracts";
import { inArray, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { installationConfig } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { lockInstallationConfig } from "./installation-config-lock.ts";

export const SESSION_ARCHIVING_KEY = "session_archiving";

type SavedRow = Pick<
  typeof installationConfig.$inferSelect,
  "key" | "value" | "updatedAt"
>;

/**
 * Every saved value by key. `session_archiving` is what it is once the two
 * settings it was are taken: the release before saves them while it still
 * answers beside this one, or after a rollback, and a row older than
 * `session_archiving` is one that was decided over.
 */
function savedValues(rows: readonly SavedRow[]): Record<string, unknown> {
  const saved = Object.fromEntries(rows.map(({ key, value }) => [key, value]));
  const now = rows.find(({ key }) => key === SESSION_ARCHIVING_KEY);
  const old = Object.fromEntries(
    rows.flatMap(({ key, value, updatedAt }) =>
      (OLD_SESSION_ARCHIVING_KEYS as readonly string[]).includes(key) &&
      (now === undefined || updatedAt > now.updatedAt)
        ? [[key, value]]
        : [],
    ),
  );
  if (now === undefined) {
    const archiving = sessionArchivingOfOld(old);
    return archiving === null
      ? saved
      : { ...saved, session_archiving: archiving };
  }
  const current = INSTALLATION_CONFIG.session_archiving.schema.safeParse(
    now.value,
  );
  return current.success
    ? {
        ...saved,
        session_archiving: sessionArchivingChangedBy(current.data, old),
      }
    : saved;
}

export async function readSavedConfig(
  db: Database,
): Promise<Record<string, unknown>> {
  return savedValues(
    await db
      .select({
        key: installationConfig.key,
        value: installationConfig.value,
        updatedAt: installationConfig.updatedAt,
      })
      .from(installationConfig),
  );
}

/**
 * Every saved value by key, as an upgrade finds it: a database that was never
 * migrated has none.
 */
export async function savedInstallationConfig(
  db: Database,
): Promise<Record<string, unknown>> {
  const [table] = rowsOf<{ config: string | null }>(
    await db.execute(
      sql`SELECT to_regclass('installation_config')::text AS config`,
    ),
  );
  return table?.config == null ? {} : readSavedConfig(db);
}

/**
 * Writes `session_archiving` as it is read, and takes the two settings it was
 * away: what the console shows is what it showed.
 */
export function mergeSessionArchiving(db: Database): Promise<void> {
  return db.transaction(async (tx) => {
    await lockInstallationConfig(tx);
    const { session_archiving: value } = await readSavedConfig(tx);
    const old = await dropOldSessionArchiving(tx);
    if (old.length === 0) return;
    await tx
      .insert(installationConfig)
      .values({ key: SESSION_ARCHIVING_KEY, value, updatedAt: DB_NOW })
      .onConflictDoUpdate({
        target: installationConfig.key,
        set: { value, updatedAt: DB_NOW },
      });
  });
}

/** Under the lock of a save: what is left there would speak after a rollback. */
export const dropOldSessionArchiving = (tx: Database) =>
  tx
    .delete(installationConfig)
    .where(inArray(installationConfig.key, [...OLD_SESSION_ARCHIVING_KEYS]))
    .returning({ key: installationConfig.key });
