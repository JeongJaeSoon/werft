// Test fixtures only: an agent row needs a managing team, so a test that
// inserts one directly takes the workspace's fixture team from here.
import { randomUUID } from "node:crypto";
import type { TeamMemberRole } from "@werft-ai/contracts";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agents,
  agentTeamChanges,
  agentTeamPeriods,
  memberTeamMembers,
  memberTeams,
} from "../schema.ts";

const FIXTURE_TEAM_NAME = "fixture team";

/** The workspace's fixture team, made on first use. */
export async function fixtureTeam(
  db: Database,
  workspaceId: string,
): Promise<string> {
  // Named columns, not a drizzle insert: that names every column of today's
  // schema, and a test on a database migrated only part way has not got the
  // newest ones.
  await db.execute(
    sql`INSERT INTO member_teams (id, workspace_id, name)
        VALUES (${randomUUID()}, ${workspaceId}, ${FIXTURE_TEAM_NAME})
        ON CONFLICT DO NOTHING`,
  );
  const [team] = await db
    .select({ id: memberTeams.id })
    .from(memberTeams)
    .where(
      and(
        eq(memberTeams.workspaceId, workspaceId),
        eq(memberTeams.name, FIXTURE_TEAM_NAME),
        isNull(memberTeams.archivedAt),
      ),
    );
  if (!team) throw new Error("fixture team missing");
  return team.id;
}

/**
 * Puts a member on the workspace's fixture team: a manager of it, and so of
 * every agent it manages, unless `role` or `holdFixtureTeam` says otherwise.
 */
export async function joinFixtureTeam(
  db: Database,
  workspaceId: string,
  userId: string,
  role?: TeamMemberRole,
): Promise<void> {
  const teamId = await fixtureTeam(db, workspaceId);
  const [team] = await db
    .select({ held: memberTeams.holdsUnassigned })
    .from(memberTeams)
    .where(eq(memberTeams.id, teamId));
  await db
    .insert(memberTeamMembers)
    .values({
      id: randomUUID(),
      workspaceId,
      teamId,
      userId,
      role: role ?? (team?.held ? "member" : "manager"),
    })
    .onConflictDoNothing();
}

/**
 * Marks the workspace's fixture team as the holding team of migration 0243:
 * its people, plain members of it, stay inside every agent it manages but
 * manage none, for a test about someone inside an agent who is not its
 * manager. Workspace-wide sessions of its agents reach every member.
 */
export async function holdFixtureTeam(
  db: Database,
  workspaceId: string,
): Promise<void> {
  const teamId = await fixtureTeam(db, workspaceId);
  await db
    .update(memberTeams)
    .set({ holdsUnassigned: true })
    .where(eq(memberTeams.id, teamId));
  await db
    .update(memberTeamMembers)
    .set({ role: "member" })
    .where(eq(memberTeamMembers.teamId, teamId));
}

/**
 * Gives the agent this managing team as though it had never had another, for
 * a test whose sessions are dated before it runs.
 */
export async function managedAllAlong(
  db: Database,
  agentId: string,
  teamId: string,
): Promise<void> {
  await db
    .update(agents)
    .set({ managingTeamId: teamId })
    .where(eq(agents.id, agentId));
  await db
    .delete(agentTeamPeriods)
    .where(eq(agentTeamPeriods.agentId, agentId));
  await db
    .delete(agentTeamChanges)
    .where(eq(agentTeamChanges.agentId, agentId));
  await db.execute(
    sql`INSERT INTO agent_team_periods (agent_id, workspace_id, team_id, started_at)
        SELECT id, workspace_id, managing_team_id, '-infinity' FROM agents WHERE id = ${agentId}`,
  );
}

/**
 * As though the agent's managing team had come to it at `at`: what is dated
 * before is of an earlier time.
 */
export async function cameToItsTeam(
  db: Database,
  agentId: string,
  at: Date,
): Promise<void> {
  await db
    .delete(agentTeamPeriods)
    .where(eq(agentTeamPeriods.agentId, agentId));
  await db.execute(
    sql`INSERT INTO agent_team_periods (agent_id, workspace_id, team_id, started_at, ended_at)
        SELECT id, workspace_id, managing_team_id, since::timestamptz, until::timestamptz
        FROM agents, (VALUES ('-infinity', ${at.toISOString()}), (${at.toISOString()}, 'infinity')) AS period(since, until)
        WHERE id = ${agentId}`,
  );
}

interface Queryable {
  query(
    text: string,
    values: unknown[],
  ): PromiseLike<{ rows: Record<string, unknown>[] }>;
}

/** `fixtureTeam` for a test that talks to Postgres through a pool or client. */
export async function fixtureTeamSql(
  pool: Queryable,
  workspaceId: string,
): Promise<string> {
  await pool.query(
    "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
    [randomUUID(), workspaceId, FIXTURE_TEAM_NAME],
  );
  const { rows } = await pool.query(
    "SELECT id FROM member_teams WHERE workspace_id = $1 AND name = $2 AND archived_at IS NULL",
    [workspaceId, FIXTURE_TEAM_NAME],
  );
  const id = rows[0]?.id;
  if (typeof id !== "string") throw new Error("fixture team missing");
  return id;
}
