import {
  githubApiAddress,
  isGitHubApi,
  type SessionGitHubApi,
} from "@werft-ai/platform";
import { and, eq, isNull, ne, type SQL, sql } from "drizzle-orm";
import { agentBudgetSpent } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  catalogRepositories,
  sessions,
} from "../schema.ts";
import { attemptAskerStands } from "../sessions/index.ts";
import { githubPolicyColumns, githubPolicyOfRow } from "./github-settings.ts";

// What a session's own `gh`, scripts and `git push` need before they go to
// GitHub in the App's name, beside the gate's judgement of the repository.

/**
 * The GitHub API at `at` that an agent with GitHub on goes to in the App's
 * name; null when there is none. An Enterprise Server is known by the
 * repositories with an App of their own there, whichever agent they are for:
 * which of them a session may read is the gate's to say at each request.
 */
export async function githubApiAt(
  db: Database,
  at: Address,
): Promise<SessionGitHubApi | null> {
  if (isGitHubApi(at)) return GITHUB_API;
  return serverAt(
    await servers(
      db,
      sql`starts_with(lower(${apiBase}), ${`https://${at.host}`})`,
    ),
    at,
  );
}

/** `githubApiAt` for any number of addresses, with one read. */
export async function githubApis(
  db: Database,
): Promise<(at: Address) => SessionGitHubApi | null> {
  const rows = await servers(db);
  return (at) => (isGitHubApi(at) ? GITHUB_API : serverAt(rows, at));
}

type Address = { host: string; port: number };

const GITHUB_API: SessionGitHubApi = {
  network: "public",
  enterpriseRoot: null,
};

const apiBase = sql<string>`${catalogRepositories.auth} ->> 'api_base'`;

/** The Enterprise Servers' APIs the repositories name. */
const servers = (db: Database, which?: SQL) =>
  db
    .selectDistinct({ base: apiBase, network: catalogRepositories.network })
    .from(catalogRepositories)
    .where(
      and(
        isNull(catalogRepositories.removedAt),
        eq(catalogRepositories.authKind, "github_app_explicit"),
        which,
      ),
    );

function serverAt(
  rows: Awaited<ReturnType<typeof servers>>,
  at: Address,
): SessionGitHubApi | null {
  const there = rows.flatMap(({ base, network }) => {
    const address = githubApiAddress(base);
    return address?.host === at.host && address.port === at.port
      ? { network, root: address.root }
      : [];
  });
  const [first] = there;
  if (first === undefined) return null;
  return {
    network: there.some(({ network }) => network === "private")
      ? "private"
      : "public",
    enterpriseRoot: first.root,
  };
}

/** `githubApiAt` for a session: null as well when its agent has GitHub off. */
export async function sessionGitHubApi(
  db: Database,
  sessionId: string,
  at: { host: string; port: number },
): Promise<SessionGitHubApi | null> {
  const api = await githubApiAt(db, at);
  return api !== null && (await sessionLendsGitHub(db, sessionId)) ? api : null;
}

/**
 * Whether the App's name is there to lend: the session's agent works with
 * GitHub. Without it the session's requests to GitHub follow the allowed
 * addresses alone.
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
