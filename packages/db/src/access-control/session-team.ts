import type { AgentUsageSpan } from "@werft-ai/platform";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { insideTeamNames } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  agentTeamPeriods,
  memberTeamMembers,
  memberTeams,
  sessionShares,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { uuidOrNull } from "./conversation-visibility.ts";
import { insideAgent, liveMember, workspaceAdmin } from "./relations.ts";

// The team a session belongs to: the one that managed its agent at a moment of
// the session's, by its id. A later change of the agent's managing team opens
// none of the sessions before it to the new team, and takes none from the old.

/**
 * The moment the session the enclosing query reads from `sessions` was opened
 * to "the team": its last change to that share, else when it was made.
 * greatest passes a null over.
 */
export const openedToTeamAt = sql`greatest(sessions.created_at, (SELECT osh.updated_at FROM ${sessionShares} osh WHERE osh.session_id = sessions.id AND osh.scope = 'workspace' AND osh.revision > 0))`;

/**
 * The moment that says which team sees what the session cost, and counts it as
 * its work. What a team spent goes by when it was spent (session-parts.ts).
 */
export const sessionMadeAt = sql`sessions.created_at`;

/** The period `tp` of the agent `agentId` that holds the moment `at`. */
export const periodAt = (agentId: SQL, at: SQL): SQL =>
  sql`tp.agent_id = ${agentId} AND tp.started_at <= ${at} AND tp.ended_at > ${at}`;

/** When the team that manages the agent `agentId` now came to it. */
export const presentTeamSince = (agentId: SQL): SQL =>
  sql`coalesce((SELECT np.started_at FROM ${agentTeamPeriods} np WHERE np.agent_id = ${agentId} AND np.ended_at = 'infinity'), '-infinity')`;

/**
 * What fell in one of the periods `lp` of an agent, of a total over all of
 * them: its own `sum` in a later one, and in the `first` whatever those leave.
 * So the parts add up to the total, with what no call explains in the first.
 */
export const partOf = (total: SQL, sum: SQL, first: SQL): SQL =>
  sql`CASE WHEN ${first} THEN ${total} - coalesce(sum(${sum}) FILTER (WHERE NOT ${first}) OVER (), 0)
    ELSE coalesce(${sum}, 0) END`;

// `where` may read the period `tp` and its team `tt`.
const teamAt = (at: SQL, where: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM ${agentReleases} tr JOIN ${agentTeamPeriods} tp ON ${periodAt(sql`tr.agent_id`, at)} JOIN ${memberTeams} tt ON tt.id = tp.team_id WHERE tr.id = sessions.agent_release_id AND ${where})`;

/** The names of the teams the session was opened to; null without an agent. */
export const openedToTeamNames = () =>
  sql<
    string[] | null
  >`(SELECT CASE WHEN tp.ended_at = 'infinity' THEN ${insideTeamNames(sql`tp.agent_id`, sql`tp.team_id`)} ELSE jsonb_build_array(tt.name) END FROM ${agentReleases} tr JOIN ${agentTeamPeriods} tp ON ${periodAt(sql`tr.agent_id`, openedToTeamAt)} JOIN ${memberTeams} tt ON tt.id = tp.team_id WHERE tr.id = sessions.agent_release_id AND tt.archived_at IS NULL)`;

/**
 * The team the session was opened to is not deleted. Every workspace owner is
 * inside it then (`personInsideTeamAt`), and nobody is once it is.
 */
export const openedToLiveTeam: SQL = teamAt(
  openedToTeamAt,
  sql`tt.archived_at IS NULL`,
);

/** The session was opened to this team, which still manages its agent. */
export const openedToPresentTeam = (teamId: string): SQL =>
  teamAt(
    openedToTeamAt,
    sql`tt.id = ${teamId}::uuid AND tt.archived_at IS NULL AND tp.ended_at = 'infinity'`,
  );

/**
 * The team the session was opened to, for a caller that holds the row of its
 * agent `agentId`; `present`: it still manages the agent.
 */
export async function openedToTeam(
  tx: Database,
  sessionId: string,
  agentId: string,
): Promise<{ id: string; present: boolean; holdsUnassigned: boolean } | null> {
  const [team] = rowsOf<{ id: string; present: boolean; holds: boolean }>(
    await tx.execute(sql`
      SELECT tt.id, tp.ended_at = 'infinity' AS present, tt.holds_unassigned AS holds
      FROM sessions
      JOIN ${agentTeamPeriods} tp ON ${periodAt(sql`${agentId}`, openedToTeamAt)}
      JOIN ${memberTeams} tt ON tt.id = tp.team_id
      WHERE sessions.id = ${sessionId}`),
  );
  return team === undefined
    ? null
    : { id: team.id, present: team.present, holdsUnassigned: team.holds };
}

/**
 * No team limits who sees the session as the team's: it has no agent, or the
 * holding team of migration 0243 has it, whose agents stay as visible as when
 * they had none. `ofThousands` as in sessionVisibleTo.
 */
export function openToWorkspace(ofThousands = false): SQL {
  const held = teamAt(openedToTeamAt, sql`tt.holds_unassigned`);
  return sql`(sessions.agent_release_id IS NULL OR ${
    ofThousands
      ? sql`(sessions.agent_release_id IN (SELECT hr.id FROM ${memberTeams} ht JOIN ${agentTeamPeriods} hp ON hp.team_id = ht.id JOIN ${agentReleases} hr ON hr.agent_id = hp.agent_id WHERE ht.holds_unassigned) AND ${held})`
      : held
  })`;
}

/**
 * Whether `userId` is inside the team of the period `tp`: of the present one,
 * whoever is inside the agent now; of one that ended, its people and the
 * workspace's owners, not the agent's.
 */
const insidePeriod = (
  db: Database,
  workspaceId: SQL,
  userId: string | SQLWrapper,
): SQL =>
  sql`(CASE WHEN tp.ended_at = 'infinity' THEN ${insideAgent(db, workspaceId, userId, sql`tp.agent_id`)} ELSE ${liveMember(db, workspaceId, userId)} AND (${workspaceAdmin(db, workspaceId, userId)} OR EXISTS (SELECT 1 FROM ${memberTeamMembers} tm WHERE tm.team_id = tp.team_id AND tm.user_id = ${userId} AND tm.removed_at IS NULL)) END)`;

/** `UsageReader.agentSpans`. */
export async function agentSpans(
  db: Database,
  workspaceId: string,
  userId: string,
): Promise<AgentUsageSpan[]> {
  const rows = rowsOf<{
    agent_id: string;
    since: string | null;
    until: string | null;
  }>(
    await db.execute(sql`
      SELECT tp.agent_id, nullif(tp.started_at, '-infinity')::text AS since,
             nullif(tp.ended_at, 'infinity')::text AS until
      FROM ${agentTeamPeriods} tp
      JOIN ${agents} ta ON ta.id = tp.agent_id AND ta.deleted_at IS NULL
      JOIN ${memberTeams} tt ON tt.id = tp.team_id AND tt.archived_at IS NULL
      WHERE tp.workspace_id = ${workspaceId}
        AND ${insidePeriod(db, sql`${workspaceId}::uuid`, sql`${userId}::uuid`)}
      ORDER BY tp.agent_id, tp.started_at`),
  );
  return rows.map(({ agent_id, since, until }) => ({
    agentId: agent_id,
    since,
    until,
  }));
}

/** What the agent `agentId` did at `at` is in one of `spans`. */
export function withinSpans(
  agentId: SQL,
  at: SQL,
  spans: readonly AgentUsageSpan[],
): SQL {
  if (spans.length === 0) return sql`false`;
  return sql`(${sql.join(
    spans.map(
      (span) =>
        sql`(${agentId} = ${span.agentId}::uuid${
          span.since === null
            ? sql``
            : sql` AND ${at} >= ${span.since}::timestamptz`
        }${
          span.until === null
            ? sql``
            : sql` AND ${at} < ${span.until}::timestamptz`
        })`,
    ),
    sql` OR `,
  )})`;
}

/**
 * Whether a person is inside the team the session had at `at`. A deleted team
 * has no one inside, and no one takes its place.
 */
export const personInsideTeamAt = (
  db: Database,
  userId: string | SQLWrapper,
  at: SQL,
): SQL =>
  teamAt(
    at,
    sql`tt.archived_at IS NULL AND ${insidePeriod(db, sql`sessions.workspace_id`, userId)}`,
  );

/**
 * The ways `viewer` is inside the team the session had at `at`: an agent key
 * of its agent while that team still manages it, or a person
 * (`personInsideTeamAt`). `ofThousands`: the agents one team has always
 * managed are looked up once for all, and only the sessions of the others one
 * by one.
 */
export function insideTeamAt(
  db: Database,
  viewer: { userId: string | null; keyAgentId?: string | null },
  at: SQL,
  ofThousands = false,
): SQL[] {
  const userId = uuidOrNull(viewer.userId);
  const keyAgentId = uuidOrNull(viewer.keyAgentId ?? null);
  return [
    ...(keyAgentId === null
      ? []
      : [
          teamAt(
            at,
            sql`tr.agent_id = ${keyAgentId} AND tp.ended_at = 'infinity' AND tt.archived_at IS NULL`,
          ),
        ]),
    ...(userId === null
      ? []
      : ofThousands
        ? [
            sql`(sessions.agent_release_id, sessions.workspace_id) IN (SELECT iar.id, ia.workspace_id FROM ${agentReleases} iar JOIN ${agents} ia ON ia.id = iar.agent_id JOIN ${agentTeamPeriods} ip ON ip.agent_id = ia.id AND ip.started_at = '-infinity' AND ip.ended_at = 'infinity' JOIN ${memberTeams} it ON it.id = ip.team_id AND it.archived_at IS NULL WHERE ${insideAgent(db, sql`ia.workspace_id`, userId, sql`ia.id`)})`,
            sql`(sessions.agent_release_id IN (SELECT mr.id FROM ${agentTeamPeriods} mp JOIN ${agentReleases} mr ON mr.agent_id = mp.agent_id WHERE mp.started_at > '-infinity') AND ${personInsideTeamAt(db, userId, at)})`,
          ]
        : [personInsideTeamAt(db, userId, at)]),
  ];
}
