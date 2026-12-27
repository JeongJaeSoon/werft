import type { AgentPushedBranches } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentPushedBranches } from "../schema.ts";

/**
 * How long a branch takes no push once a run may start on it: past the one
 * request that starts it, which the gate lets go only in the first half of
 * this and which is given 15 seconds.
 */
const RUN_STARTS_WITHIN = sql`interval '1 minute'`;

/** Whether an agent ever pushed to the branch, or merged or may have merged into it. */
export async function agentHasPushed(
  db: Database,
  repository: number,
  name: string,
): Promise<boolean> {
  const { githubRepositoryId, branch, pushedAt, mergesOpen } =
    agentPushedBranches;
  const [row] = await db
    .select({
      pushed: sql<boolean>`${pushedAt} IS NOT NULL OR ${mergesOpen} > 0`,
    })
    .from(agentPushedBranches)
    .where(and(eq(githubRepositoryId, repository), eq(branch, name)));
  return row?.pushed === true;
}

/**
 * Both sides write the branch's one row, each only where the other has not
 * been: whichever comes second sees the first.
 */
export function createPostgresAgentPushedBranches(
  db: Database,
): AgentPushedBranches {
  const {
    githubRepositoryId,
    branch,
    pushedAt,
    taggedAt,
    mergesOpen,
    runStartsBefore,
  } = agentPushedBranches;
  const target = [githubRepositoryId, branch];
  const noRunStarting = sql`${runStartsBefore} IS NULL OR ${runStartsBefore} < now()`;
  return {
    async markPushed(repository, { name, kind }) {
      const tag = kind === "tag";
      const marked = await db
        .insert(agentPushedBranches)
        .values({
          githubRepositoryId: repository,
          branch: name,
          pushedAt: sql`now()`,
          ...(tag ? { taggedAt: sql`now()` } : {}),
        })
        .onConflictDoUpdate({
          target,
          set: {
            pushedAt: sql`coalesce(${pushedAt}, now())`,
            ...(tag ? { taggedAt: sql`coalesce(${taggedAt}, now())` } : {}),
          },
          ...(kind === "default_branch" ? {} : { setWhere: noRunStarting }),
        })
        .returning({ branch });
      return marked.length > 0;
    },

    async startMerge(repository, { name, kind }) {
      const started = await db
        .insert(agentPushedBranches)
        .values({ githubRepositoryId: repository, branch: name, mergesOpen: 1 })
        .onConflictDoUpdate({
          target,
          set: { mergesOpen: sql`${mergesOpen} + 1` },
          ...(kind === "default_branch" ? {} : { setWhere: noRunStarting }),
        })
        .returning({ branch });
      return started.length > 0;
    },

    // Counted down, not cleared: another merge into the branch, or a push to
    // it, may have come meanwhile.
    async endMerge(repository, name, merged) {
      await db
        .update(agentPushedBranches)
        .set({
          mergesOpen: sql`${mergesOpen} - 1`,
          ...(merged ? { pushedAt: sql`coalesce(${pushedAt}, now())` } : {}),
        })
        .where(and(eq(githubRepositoryId, repository), eq(branch, name)));
    },

    async holdForRun(repository, { name, kind }) {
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
          setWhere:
            kind === "default_branch"
              ? sql`${taggedAt} IS NULL`
              : sql`${pushedAt} IS NULL AND ${mergesOpen} = 0`,
        })
        .returning({ branch });
      return held.length > 0;
    },
  };
}
