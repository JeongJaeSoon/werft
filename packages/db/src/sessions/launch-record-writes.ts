import type { WorkerBinding, WorkerUnitOfWork } from "@werft-ai/platform";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  executions,
  launchPlans,
  workerImageRefusals,
  workerLaunches,
} from "../schema.ts";

type ImageRuntime = NonNullable<WorkerBinding["launchRuntime"]>;

/**
 * Records the refusal and gives the launch's slot back the way a kill does:
 * the bootstrap door shut and the execution asked to go. Its failure count
 * is left alone, and so is the session, which stays waiting for a launch.
 */
export async function refuseWorkerImage(
  tx: Database,
  launch: typeof workerLaunches.$inferSelect,
  assumed: ImageRuntime,
  claimed: ImageRuntime,
): Promise<void> {
  const image = launch.image ?? "(unpinned)";
  await tx
    .insert(workerImageRefusals)
    .values({
      image,
      assumedEngine: assumed.engine,
      assumedSdkVersion: assumed.sdkVersion,
      assumedCliVersion: assumed.cliVersion,
      assumedProfileScheme: assumed.profileDigestScheme,
      claimed,
      executionId: launch.executionId,
    })
    .onConflictDoNothing();
  await tx
    .update(workerLaunches)
    .set({
      nonceHash: null,
      launchRetryAt: null,
      replacementReason: null,
      lastLaunchError: `worker image ${image} runs ${JSON.stringify(claimed)}, not the configured ${JSON.stringify(assumed)}`,
    })
    .where(eq(workerLaunches.executionId, launch.executionId));
  await tx
    .update(executions)
    .set({ desiredState: "terminated" })
    .where(
      and(
        eq(executions.id, launch.executionId),
        eq(executions.generation, launch.generation),
      ),
    );
}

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
