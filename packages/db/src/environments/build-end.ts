import { and, eq, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { environmentBuilds } from "./schema.ts";

/**
 * Ends one that is not to be kept. `stopped` says nothing of the repository,
 * so one whose worker had already told that a command failed is `failed`.
 */
export async function endEnvironmentBuild(
  db: Database,
  id: string,
  state: "stopped" | "failed",
): Promise<void> {
  const { reportedAt, sha256, stops } = environmentBuilds;
  const failed = sql`(${state} = 'failed' OR (${reportedAt} IS NOT NULL AND ${sha256} IS NULL))`;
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
