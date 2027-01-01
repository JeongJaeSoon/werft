import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { installationConfig } from "../schema.ts";
import { markMentionsSince } from "./mentions-since.ts";

/**
 * Written by the migrate run that found the database empty, and removed by
 * the next one: while it stands, no control-host started before that run
 * ever served this database.
 */
export const FRESH_DATABASE_KEY = "fresh_database";

export async function noteFreshDatabase(
  db: Database,
  fresh: boolean,
): Promise<void> {
  if (!fresh) {
    await takeFreshDatabase(db);
    return;
  }
  await db
    .insert(installationConfig)
    .values({ key: FRESH_DATABASE_KEY, value: sql`'true'::jsonb` })
    .onConflictDoNothing();
  // No older release ran on it, so calls need no rollout to be over.
  await markMentionsSince(db);
}

/**
 * Whether the note stands. It is removed as it is read, so it answers for one
 * rollout only: the Pods of that one are the next one's old Pods.
 */
export async function takeFreshDatabase(db: Database): Promise<boolean> {
  const taken = await db
    .delete(installationConfig)
    .where(eq(installationConfig.key, FRESH_DATABASE_KEY))
    .returning({ key: installationConfig.key });
  return taken.length > 0;
}
