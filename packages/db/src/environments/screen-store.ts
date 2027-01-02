import type {
  EnvironmentKey,
  EnvironmentScreenStore,
  EnvironmentSession,
  SessionViewer,
} from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { agentIdOfRelease, agentNameOfRelease } from "../agents/index.ts";
import { DB_NOW } from "../db-clock.ts";
import { repositoriesOfAgents } from "../github/index.ts";
import { openPullRequest, shownTo } from "../package-security/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { sessionCleanedUp } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { readEnvironments } from "./facts.ts";
import { environmentBuilds, repositoryEnvironments } from "./schema.ts";

const ofKey = ({ workspaceId, repositoryId }: EnvironmentKey) =>
  and(
    eq(repositoryEnvironments.workspaceId, workspaceId),
    eq(repositoryEnvironments.repositoryId, repositoryId),
  );

/** The sessions asked for the commands that are at it, or whose PR is open. */
async function readAsked(
  db: Database,
  workspaceId: string,
  viewer: SessionViewer,
): Promise<Map<string, EnvironmentSession>> {
  const rows = rowsOf<{
    repository_id: string;
    session_id: string;
    agent_id: string;
    agent_name: string;
    started_at: Date | string;
    seen: boolean;
    number: string | null;
    url: string | null;
    branch: string | null;
  }>(
    await db.execute(sql`
      SELECT u.repository_id, u.session_id, ${sessions.createdAt} AS started_at,
        ${agentIdOfRelease(sessions.agentReleaseId)} AS agent_id,
        ${agentNameOfRelease(sessions.agentReleaseId)} AS agent_name,
        ${shownTo(db, viewer)} AS seen,
        o.external_id AS number, o.url, o.metadata ->> 'head' AS branch
      FROM (SELECT repository_id, asked_session_id AS session_id
        FROM ${repositoryEnvironments}
        WHERE workspace_id = ${workspaceId}::uuid) u
      JOIN ${sessions} ON ${sessions.id} = u.session_id
      LEFT JOIN LATERAL (${openPullRequest()}) o ON true
      WHERE NOT ${sessionCleanedUp(sessions.id)}
        AND (o.url IS NOT NULL
          OR ${sessions.status} IN ('queued', 'running', 'needs_input'))`),
  );
  return new Map(
    rows.map((row) => [
      row.repository_id,
      {
        seen: row.seen,
        sessionId: row.session_id,
        agent: { id: row.agent_id, name: row.agent_name },
        startedAt: new Date(row.started_at),
        pullRequest:
          row.url === null || row.branch === null
            ? null
            : { number: Number(row.number), url: row.url, branch: row.branch },
      },
    ]),
  );
}

/** What the repository's page and the lists' marks read and change. */
export const createPostgresEnvironmentScreenStore = (
  db: Database,
): EnvironmentScreenStore => ({
  async list({
    workspaceId,
    viewer,
    minReleaseAgeDays,
    agentId,
    repositoryId,
  }) {
    const [rows, asked] = await Promise.all([
      readEnvironments(
        db,
        sql`e.workspace_id = ${workspaceId}::uuid
          ${repositoryId === undefined ? sql`` : sql`AND e.repository_id = ${repositoryId}`}
          ${agentId === undefined ? sql`` : sql`AND e.repository_id IN (SELECT used.repository_id FROM (${repositoriesOfAgents}) used WHERE used.agent_id = ${agentId}::uuid)`}`,
      ),
      readAsked(db, workspaceId, viewer),
    ]);
    return rows.map(({ baseHash, image, ...row }) => ({
      ...row,
      baseHash: image === null ? null : baseHash({ image, minReleaseAgeDays }),
      session: asked.get(row.repositoryId) ?? null,
    }));
  },

  async log(id) {
    const [build] = await db
      .select({ log: environmentBuilds.log })
      .from(environmentBuilds)
      .where(eq(environmentBuilds.id, id));
    return build?.log ?? "";
  },

  async again(key) {
    await db
      .update(repositoryEnvironments)
      .set({ askedAt: DB_NOW })
      .where(ofKey(key));
  },

  async hold(key) {
    // One never let go, its server gone, is over after two minutes.
    const held = await db
      .update(repositoryEnvironments)
      .set({ askHeldAt: DB_NOW })
      .where(
        and(
          ofKey(key),
          sql`(${repositoryEnvironments.askHeldAt} IS NULL OR ${repositoryEnvironments.askHeldAt} < now() - interval '2 minutes')`,
        ),
      )
      .returning({ id: repositoryEnvironments.repositoryId });
    return held.length > 0;
  },

  async release(key, sessionId) {
    await db
      .update(repositoryEnvironments)
      .set({
        askHeldAt: null,
        ...(sessionId === null ? {} : { askedSessionId: sessionId }),
      })
      .where(ofKey(key));
  },
});
