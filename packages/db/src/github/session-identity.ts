import { and, eq, ne, sql } from "drizzle-orm";
import { agentBudgetSpent } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  sessions,
} from "../schema.ts";
import {
  attemptAskerStands,
  privateSession,
  sessionAlias,
} from "../sessions/index.ts";
import { githubPolicyColumns, githubPolicyOfRow } from "./github-settings.ts";

// What a session's own `gh`, scripts and `git push` need before they go to
// GitHub in the App's name, beside the gate's judgement of the repository.

/**
 * Whether the App's name is there to lend: the session is shared, not one
 * person's alone, and its agent works with GitHub. Without it the session's
 * requests to GitHub follow the allowed addresses alone.
 */
export async function sessionLendsGitHub(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = await db
    .select(githubPolicyColumns)
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .leftJoin(agentGitHubSettings, eq(agentGitHubSettings.agentId, agents.id))
    .where(
      and(
        eq(sessions.id, sessionId),
        eq(agents.githubEnabled, true),
        ne(agents.status, "archived"),
        sql`NOT ${privateSession(sessionAlias("sessions"))}`,
      ),
    );
  return row !== undefined && githubPolicyOfRow(row).enabledAtStart;
}

export type GitHubLendRefusal = "access_lost" | "budget_spent";

/** Why the App's name is not lent to an attempt now; null when it is. */
export async function githubLendRefusal(
  db: Database,
  attempt: {
    sessionId: string;
    attemptId: string;
    workspaceId: string;
    agentId: string;
  },
): Promise<GitHubLendRefusal | null> {
  const [stands, spent] = await Promise.all([
    attemptAskerStands(db, attempt),
    agentBudgetSpent(db, attempt.workspaceId, attempt.agentId),
  ]);
  return stands ? (spent ? "budget_spent" : null) : "access_lost";
}

/** Both of the above for a push, which knows its attempt alone. */
export async function sessionPushLendRefusal(
  db: Database,
  attempt: { sessionId: string; attemptId: string },
): Promise<GitHubLendRefusal | "not_lent" | null> {
  const [agent] = await db
    .select({ agentId: agents.id, workspaceId: agents.workspaceId })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, attempt.sessionId));
  return agent !== undefined &&
    (await sessionLendsGitHub(db, attempt.sessionId))
    ? githubLendRefusal(db, { ...attempt, ...agent })
    : "not_lent";
}
