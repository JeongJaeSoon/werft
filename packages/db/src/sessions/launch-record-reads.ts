import {
  isolationDecidedBySchema,
  isolationDeviationSchema,
  launchDiskSchema,
  type SessionDocker,
  type WorkerRuntime,
  workerRuntimeSchema,
} from "@werft-ai/contracts";
import {
  InvalidCursorError,
  imageIdentity,
  type LaunchRecordReadStore,
} from "@werft-ai/platform";
import { and, desc, eq, isNotNull, isNull, lt } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  type LaunchExtensions,
  launchPlans,
  workerLaunches,
} from "../schema.ts";
import { sessionAgentOf } from "./egress-denials.ts";

const dockerOf = (plan: {
  readonly docker: boolean;
  readonly dockerDeviation: string | null;
}): SessionDocker | null =>
  plan.docker
    ? "on"
    : plan.dockerDeviation === "docker_unavailable"
      ? "unavailable"
      : null;

/** How the worker that took up the session and still holds its slot was launched. */
export async function runningLaunchOf(
  db: Database,
  executionId: string | null,
): Promise<{
  running_runtime: WorkerRuntime | null;
  docker: SessionDocker | null;
}> {
  if (executionId === null) return { running_runtime: null, docker: null };
  const [running] = await db
    .select({
      runtime: launchPlans.runtime,
      docker: launchPlans.docker,
      dockerDeviation: launchPlans.dockerDeviation,
    })
    .from(workerLaunches)
    .innerJoin(launchPlans, eq(launchPlans.id, workerLaunches.planId))
    .where(
      and(
        eq(workerLaunches.executionId, executionId),
        isNull(workerLaunches.slotReleasedAt),
        isNotNull(launchPlans.launchedAt),
      ),
    );
  return {
    running_runtime: running
      ? workerRuntimeSchema.parse(running.runtime)
      : null,
    docker: running ? dockerOf(running) : null,
  };
}

/** A cursor is the generation of the last record of the page before. */
function generationOf(cursor: string): number {
  const generation = Number(cursor);
  // `generation` is an int4 column: a larger number would fail the query.
  if (!/^\d{1,9}$/.test(cursor)) throw new InvalidCursorError();
  return generation;
}

export function createPostgresLaunchRecordRead(
  db: Database,
): LaunchRecordReadStore {
  return {
    sessionAgent: (sessionId) => sessionAgentOf(db, sessionId),

    async listOfSession({ sessionId, cursor, limit }) {
      const rows = await db
        .select()
        .from(launchPlans)
        .where(
          and(
            eq(launchPlans.sessionId, sessionId),
            isNotNull(launchPlans.launchedAt),
            cursor === undefined
              ? undefined
              : lt(launchPlans.generation, generationOf(cursor)),
          ),
        )
        .orderBy(desc(launchPlans.generation))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      return {
        // `launched_at` marks a record complete: the reservation wrote the
        // launch, generation and image before it, and the claim the rest.
        items: page.map((row) => ({
          execution_id: row.workerLaunchId as string,
          generation: row.generation as number,
          launched_at: (row.launchedAt as Date).toISOString(),
          runtime: workerRuntimeSchema.parse(row.runtime),
          decided_by: isolationDecidedBySchema.parse(row.decidedBy),
          deviation: isolationDeviationSchema.nullable().parse(row.deviation),
          image_digest: imageIdentity(row.image as string),
          disk: launchDiskSchema.parse(row.disk),
          skills: (row.extensions as LaunchExtensions).skills,
          mcp_servers: (row.extensions as LaunchExtensions).mcp_servers,
        })),
        nextCursor:
          rows.length > limit ? String(page.at(-1)?.generation) : null,
      };
    },
  };
}
