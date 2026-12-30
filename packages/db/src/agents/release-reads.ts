import { and, eq, inArray } from "drizzle-orm";
import { readEach } from "../one-read.ts";
import { agentReleases, agents } from "../schema.ts";
import { type ReadRelease, readable, readReleases } from "./agents.ts";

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
