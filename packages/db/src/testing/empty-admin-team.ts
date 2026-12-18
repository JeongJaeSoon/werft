// Test fixtures only. Every agent keeps an admin row, so a test that needs an
// agent no one live administers names a team with no members its admin
// before it takes the agent's people off.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentAdminTeams } from "../schema.ts";

/** Names a new team with no members an admin of `agentId`; returns its id. */
export async function emptyAdminTeam(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<string> {
  const teamId = randomUUID();
  // Named columns: a test on a database migrated part way has not got the
  // newest columns of member_teams, which a drizzle insert would name.
  await db.execute(
    sql`INSERT INTO member_teams (id, workspace_id, name)
        VALUES (${teamId}, ${workspaceId}, ${`empty-${teamId.slice(0, 8)}`})`,
  );
  await db.insert(agentAdminTeams).values({ workspaceId, agentId, teamId });
  return teamId;
}
