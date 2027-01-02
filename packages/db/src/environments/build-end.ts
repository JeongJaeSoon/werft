import { and, eq, type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { environmentBuilds } from "./schema.ts";

/**
 * Ends one that is not to be kept: `failed`, or `stopped`, which says nothing
 * of the repository.
 */
export async function endEnvironmentBuild(
  db: Database,
  id: string,
  failed: SQL,
): Promise<void> {
  const { stops } = environmentBuilds;
  await db
    .update(environmentBuilds)
    .set({
      state: sql`CASE WHEN ${failed} THEN 'failed' ELSE 'stopped' END`,
      finishedAt: DB_NOW,
      stops: sql`CASE WHEN ${failed} THEN 0 ELSE ${stops} + 1 END`,
    })
    .where(
      and(eq(environmentBuilds.id, id), eq(environmentBuilds.state, "running")),
    );
}
