import { and, eq, gt, inArray, isNotNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { readEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents } from "../schema.ts";
import { type ReadRelease, readable, readReleases } from "./agent-history.ts";

const newer = alias(agentReleases, "newer");

/** A release of the agent made after this one has been activated. */
export async function releaseSuperseded(
  db: Database,
  agentId: string,
  releaseId: string,
  workspaceId?: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: newer.id })
    .from(newer)
    .innerJoin(agents, eq(agents.id, newer.agentId))
    .innerJoin(
      agentReleases,
      and(
        eq(agentReleases.agentId, newer.agentId),
        eq(agentReleases.id, releaseId),
      ),
    )
    .where(
      and(
        eq(newer.agentId, agentId),
        workspaceId === undefined
          ? undefined
          : eq(agents.workspaceId, workspaceId),
        isNotNull(newer.approvedAt),
        gt(newer.createdAt, agentReleases.createdAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** AgentStore.findRelease. */
export const findRelease = readEach(
  async (
    db,
    asked: [workspaceId: string, releaseId: string][],
  ): Promise<(ReadRelease | null)[]> => {
    const read = await Promise.all(
      [...new Set(asked.map(([workspaceId]) => workspaceId))].map(
        async (workspaceId) => ({
          workspaceId,
          releases: await readReleases(
            db,
            and(
              eq(agents.workspaceId, workspaceId),
              inArray(
                agentReleases.id,
                asked.flatMap(([of, id]) => (of === workspaceId ? [id] : [])),
              ),
            ),
          ),
        }),
      ),
    );
    return asked.map(
      ([of, releaseId]) =>
        read
          .find(({ workspaceId }) => workspaceId === of)
          ?.releases.find(
            (release) =>
              (readable(release) ? release.id : release.unreadable.id) ===
              releaseId.toLowerCase(),
          ) ?? null,
    );
  },
);
