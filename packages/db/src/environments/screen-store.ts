import { builtinToolPermissionsOf } from "@werft-ai/contracts";
import {
  ENVIRONMENT_ASK_WAITS_MS,
  type EnvironmentKey,
  type EnvironmentScreenStore,
  type EnvironmentSession,
  type SessionViewer,
} from "@werft-ai/platform";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { agentNamedInSession } from "../access-control/index.ts";
import { agentIdOfRelease, agentNameOfRelease } from "../agents/index.ts";
import { DB_NOW } from "../db-clock.ts";
import { repositoriesOfAgents } from "../github/index.ts";
import { openPullRequest, shownTo } from "../package-security/index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  catalogRepositories,
  pendingRequests,
  sessions,
  turns,
} from "../schema.ts";
import { sessionCleanedUp } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { readEnvironments } from "./facts.ts";
import { environmentBuilds, repositoryEnvironments } from "./schema.ts";

const ofKey = ({ workspaceId, repositoryId }: EnvironmentKey) =>
  and(
    eq(repositoryEnvironments.workspaceId, workspaceId),
    eq(repositoryEnvironments.repositoryId, repositoryId),
  );

/** Enough that one that waited long may still bring its pull request. */
const ASKED_KEPT = 10;

// What the session was asked for is its first turn and those that carry it
// on. What a person has it do after is another matter.
const ofAsked = (turn: SQL) =>
  sql`coalesce(${turn}.asked_sequence, ${turn}.sequence) = 1`;

const atWork = sql`${sessions.admissionState} IN ('active', 'resuming')`;
const heldForAnswer = sql`${sessions.pauseReason} IS NOT DISTINCT FROM 'awaiting_input'`;

/**
 * Whether the joined session works at what it was asked for, or waits for a
 * person in it. An answer still counts past a request's time while the session
 * is held for it.
 */
const atIt = sql`(
  ${atWork} AND EXISTS (
    SELECT 1 FROM ${turns} t WHERE t.session_id = ${sessions.id}
      AND ${ofAsked(sql`t`)}
      AND (t.status IN ('queued', 'running') OR (t.status = 'needs_input'
        AND NOT EXISTS (SELECT 1 FROM ${pendingRequests} p
          WHERE p.turn_id = t.id AND p.resolved_at IS NULL))))
  OR (${atWork} OR ${heldForAnswer}) AND EXISTS (
    SELECT 1 FROM ${pendingRequests} p JOIN ${turns} t ON t.id = p.turn_id
    WHERE p.session_id = ${sessions.id} AND ${ofAsked(sql`t`)}
      AND (p.resolved_at IS NULL OR (${heldForAnswer}
        AND p.parked_at IS NOT NULL AND p.settled_outcome = 'expired'))
      AND p.created_at > now()
        - ${ENVIRONMENT_ASK_WAITS_MS}::double precision * interval '1 millisecond'))`;

// Whether an open pull request changes the repository's setup, which the
// read of its state notes (outcome-refresher.ts): null until it is known.
const changesSetup = sql`(o.metadata ->> 'changes_environment')::boolean`;

// Merged anywhere else, it changes nothing of what is prepared.
const toRegistered = sql`o.metadata ->> 'base' = (
  SELECT ${catalogRepositories.branch} FROM ${catalogRepositories}
  WHERE ${catalogRepositories.id} = o.repository_id)`;

/**
 * An open pull request of the joined session may yet prove to be one. It is
 * waited for while the session goes on, and no longer than a person is.
 */
const mayPropose = sql`((${atWork} OR ${heldForAnswer}) AND EXISTS (
  ${openPullRequest(sql`${toRegistered} AND ${changesSetup} IS NULL AND o.created_at > now()
    - ${ENVIRONMENT_ASK_WAITS_MS}::double precision * interval '1 millisecond'`)}))`;

/**
 * Of each repository, the session last asked for the commands while it is at
 * it, or else the latest pull request any of those asked has open for them,
 * or else one that may be.
 */
async function readAsked(
  db: Database,
  workspaceId: string,
  viewer: SessionViewer,
): Promise<Map<string, EnvironmentSession>> {
  const agentId = agentIdOfRelease(sessions.agentReleaseId);
  const rows = rowsOf<{
    repository_id: string;
    session_id: string;
    agent: { id: string; name: string } | null;
    started_at: Date | string;
    seen: boolean;
    number: string | null;
    url: string | null;
    branch: string | null;
  }>(
    await db.execute(sql`
      SELECT DISTINCT ON (u.repository_id)
        u.repository_id, u.session_id, ${sessions.createdAt} AS started_at,
        CASE WHEN ${agentNamedInSession(db, workspaceId, viewer, agentId)}
          THEN jsonb_build_object('id', ${agentId},
            'name', ${agentNameOfRelease(sessions.agentReleaseId)}) END AS agent,
        ${shownTo(db, viewer)} AS seen,
        o.external_id AS number, o.url, o.metadata ->> 'head' AS branch
      FROM (
        SELECT e.repository_id, a.session_id,
          a.place = cardinality(e.asked_session_ids) AS last
        FROM ${repositoryEnvironments} e
        CROSS JOIN LATERAL unnest(e.asked_session_ids)
          WITH ORDINALITY AS a (session_id, place)
        WHERE e.workspace_id = ${workspaceId}::uuid) u
      JOIN ${sessions} ON ${sessions.id} = u.session_id
      CROSS JOIN LATERAL (SELECT u.last AND ${atIt} AS on) at_it
      LEFT JOIN LATERAL (${openPullRequest(sql`${toRegistered} AND ${changesSetup}`)}) o ON true
      WHERE NOT ${sessionCleanedUp(sessions.id)}
        AND (o.url IS NOT NULL OR at_it.on OR ${mayPropose})
      ORDER BY u.repository_id, (o.url IS NULL AND NOT at_it.on),
        o.created_at DESC NULLS FIRST, u.session_id`),
  );
  return new Map(
    rows.map((row) => [
      row.repository_id,
      {
        seen: row.seen,
        sessionId: row.session_id,
        agent: row.agent,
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

  async asked({ sessionId, repositoryId }) {
    const rows = await db
      .select({ id: repositoryEnvironments.repositoryId })
      .from(repositoryEnvironments)
      .where(
        and(
          eq(repositoryEnvironments.repositoryId, repositoryId),
          sql`${sessionId}::uuid = ANY(${repositoryEnvironments.askedSessionIds})`,
        ),
      );
    return rows.length > 0;
  },

  async shellBlocked(agentIds) {
    const rows = await db
      .select({ id: agents.id, kept: agents.builtinTools })
      .from(agents)
      .where(inArray(agents.id, [...agentIds]));
    return rows
      .filter(({ kept }) => builtinToolPermissionsOf(kept).shell === "block")
      .map(({ id }) => id);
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
        ...(sessionId === null
          ? {}
          : {
              askedSessionIds: sql`(array_append(${repositoryEnvironments.askedSessionIds}, ${sessionId}::uuid))[greatest(1, cardinality(${repositoryEnvironments.askedSessionIds}) + 2 - ${ASKED_KEPT}::int):]`,
            }),
      })
      .where(ofKey(key));
  },
});
