import { eq, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { installationConfig } from "../schema.ts";

/**
 * Written by the `slack` role, never by an owner: every bot scope a build that
 * ran here asked agent apps for. A scope that is not in it is new with this
 * build.
 */
const KEY = "slack_asked_scopes";

export async function askedSlackScopes(
  db: Database,
): Promise<readonly string[]> {
  const [row] = await db
    .select({ value: installationConfig.value })
    .from(installationConfig)
    .where(eq(installationConfig.key, KEY));
  return (row?.value ?? []) as string[];
}

/** Held until the commit: one role at a time reads and adds to the list. */
export async function lockAskedSlackScopes(tx: Database): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${KEY}))`);
}

export async function saveAskedSlackScopes(
  tx: Database,
  value: readonly string[],
): Promise<void> {
  await tx
    .insert(installationConfig)
    .values({ key: KEY, value })
    .onConflictDoUpdate({
      target: installationConfig.key,
      set: { value, updatedAt: DB_NOW },
    });
}
