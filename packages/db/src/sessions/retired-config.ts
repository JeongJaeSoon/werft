import {
  OLD_SESSION_ARCHIVING_KEYS,
  sessionArchivingOfOld,
} from "@werft-ai/contracts";
import { DEFAULT_WORKSPACE_GC_MIN_AGE_SEC } from "@werft-ai/contracts/execution";
import { eq, inArray, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { installationConfig } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { lockInstallationConfig } from "./installation-config-lock.ts";

const WORKSPACE_GC_AGE_KEY = "workspace_gc_min_age_sec";

/** `{ age_sec, before }`: no setting, so nothing lists or exports it. */
export const WORKSPACES_KEPT_KEY = "workspaces_kept";

/**
 * Every saved row by key, as an upgrade finds it: a database that was never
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
  if (table?.config == null) return {};
  const rows = await db
    .select({ key: installationConfig.key, value: installationConfig.value })
    .from(installationConfig);
  return Object.fromEntries(rows.map(({ key, value }) => [key, value]));
}

/**
 * Turns the two archive settings into `session_archiving`, and takes them away.
 * Rows a rolled-back release saved again are newer than what is here, so they
 * are always taken.
 */
export function mergeSessionArchiving(db: Database): Promise<void> {
  return db.transaction(async (tx) => {
    await lockInstallationConfig(tx);
    const old = await tx
      .delete(installationConfig)
      .where(inArray(installationConfig.key, [...OLD_SESSION_ARCHIVING_KEYS]))
      .returning({
        key: installationConfig.key,
        value: installationConfig.value,
      });
    const value = sessionArchivingOfOld(
      Object.fromEntries(old.map((row) => [row.key, row.value])),
    );
    if (value === null) return;
    await tx
      .insert(installationConfig)
      .values({ key: "session_archiving", value })
      .onConflictDoUpdate({
        target: installationConfig.key,
        set: { value, updatedAt: DB_NOW },
      });
  });
}

/**
 * Keeps an installation's longer workspace GC age for the workspaces made
 * until now: the age is fixed from here on, and without this the first pass
 * would take what the owner had set to keep. Every migrate runs it, and only
 * the first one, or one after the age was changed again, moves the time.
 */
export function keepWorkspaceGcAge(db: Database): Promise<void> {
  return db.transaction(async (tx) => {
    await lockInstallationConfig(tx);
    const rows = await tx
      .select({ key: installationConfig.key, value: installationConfig.value })
      .from(installationConfig)
      .where(
        inArray(installationConfig.key, [
          WORKSPACE_GC_AGE_KEY,
          WORKSPACES_KEPT_KEY,
        ]),
      );
    const saved = new Map(rows.map(({ key, value }) => [key, value]));
    const age = saved.get(WORKSPACE_GC_AGE_KEY);
    if (typeof age !== "number" || age <= DEFAULT_WORKSPACE_GC_MIN_AGE_SEC) {
      await tx
        .delete(installationConfig)
        .where(eq(installationConfig.key, WORKSPACES_KEPT_KEY));
      return;
    }
    const kept = saved.get(WORKSPACES_KEPT_KEY) as
      | { age_sec?: unknown }
      | undefined;
    if (kept?.age_sec === age) return;
    const value = sql`jsonb_build_object('age_sec', ${age}::bigint, 'before', clock_timestamp())`;
    await tx
      .insert(installationConfig)
      .values({ key: WORKSPACES_KEPT_KEY, value })
      .onConflictDoUpdate({
        target: installationConfig.key,
        set: { value, updatedAt: DB_NOW },
      });
  });
}
