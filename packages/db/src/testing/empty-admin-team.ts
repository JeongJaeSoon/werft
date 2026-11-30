// Test fixtures only. Every agent keeps an admin row, so a test that needs an
// agent no one live administers names a team with no members its admin
// before it takes the agent's people off.
import { randomUUID } from "node:crypto";
import type { Database } from "../queries.ts";
import { agentAdminTeams, memberTeams } from "../schema.ts";

/** Names a new team with no members an admin of `agentId`; returns its id. */
export async function emptyAdminTeam(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<string> {
  const teamId = randomUUID();
  await db.insert(memberTeams).values({
    id: teamId,
    workspaceId,
    name: `empty-${teamId.slice(0, 8)}`,
  });
  await db.insert(agentAdminTeams).values({ workspaceId, agentId, teamId });
  return teamId;
}
