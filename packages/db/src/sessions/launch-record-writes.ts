import type { WorkerUnitOfWork } from "@werft-ai/platform";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { launchPlans } from "../schema.ts";

/** Completes the record of the launch the claim took up. */
export async function recordLaunch(
  db: Database,
  {
    executionId,
    disk,
    skills,
    mcp_servers,
  }: Parameters<WorkerUnitOfWork["recordLaunch"]>[0],
) {
  await db
    .update(launchPlans)
    .set({ disk, extensions: { skills, mcp_servers }, launchedAt: DB_NOW })
    .where(
      and(
        eq(launchPlans.workerLaunchId, executionId),
        // A replayed claim leaves the first claim's record.
        isNull(launchPlans.launchedAt),
        // A reservation by a scheduler older than these columns started no
        // record, so there is none to complete.
        isNotNull(launchPlans.generation),
      ),
    );
}
