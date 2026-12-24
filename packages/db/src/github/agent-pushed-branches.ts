import type { AgentPushedBranches } from "@werft-ai/platform";
import { isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentPushedBranches } from "../schema.ts";

/**
 * How long a branch takes no push once a run may start on it: past the one
 * request that starts it, which is given 15 seconds and not sent again.
 */
const RUN_STARTS_WITHIN = sql`interval '1 minute'`;

/**
 * Both sides write the branch's one row, each only where the other has not
 * been: whichever comes second sees the first.
 */
export function createPostgresAgentPushedBranches(
  db: Database,
): AgentPushedBranches {
  const { githubRepositoryId, branch, pushedAt, runStartsBefore } =
    agentPushedBranches;
  const target = [githubRepositoryId, branch];
  return {
    async markPushed(repository, name) {
      const marked = await db
        .insert(agentPushedBranches)
        .values({
          githubRepositoryId: repository,
          branch: name,
          pushedAt: sql`now()`,
        })
        .onConflictDoUpdate({
          target,
          set: { pushedAt: sql`coalesce(${pushedAt}, now())` },
          setWhere: sql`${runStartsBefore} IS NULL OR ${runStartsBefore} < now()`,
        })
        .returning({ branch });
      if (marked.length === 0) {
        throw new Error("A workflow run is being started on the branch");
      }
    },

    async holdForRun(repository, name) {
      const held = await db
        .insert(agentPushedBranches)
        .values({
          githubRepositoryId: repository,
          branch: name,
          runStartsBefore: sql`now() + ${RUN_STARTS_WITHIN}`,
        })
        .onConflictDoUpdate({
          target,
          set: { runStartsBefore: sql`now() + ${RUN_STARTS_WITHIN}` },
          setWhere: isNull(pushedAt),
        })
        .returning({ branch });
      return held.length > 0;
    },
  };
}
