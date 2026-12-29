import type { TeamMemberRole } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { agentNamesOf, agentsManagedBy } from "../agents/index.ts";
import { findPgError } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

// The rule of migration managing_team_keep_one: an agent's managing team keeps
// an active member, a live row of a person enabled in the agent's workspace.
// Agents of the holding team (migration 0243), archived agents and deleted
// ones are not held to it. The store answers first, under the team-row lock
// the trigger takes too, so the trigger only meets a change the store missed.

const TEAM_MANAGER: TeamMemberRole = "manager";

const KEEP_ONE = [
  "member_team_members_keep_one",
  "agents_managing_team_keep_one",
  "member_teams_keep_one",
];

/** The agents a refusal of the rule's trigger names; null for any other error. */
export function emptiedByTrigger(error: unknown): string[] | null {
  const found = findPgError(error, "23514");
  if (!found || !KEEP_ONE.includes(String(found.constraint))) return null;
  return String(found.detail ?? "")
    .split(",")
    .filter((id) => id !== "");
}

/** An active person of the team, of those who manage it where `who` says so. */
const activeMember = (
  team: ReturnType<typeof sql>,
  leaving: string | null,
  who: "anyone" | "manager" = "anyone",
) =>
  sql`exists (
    select 1 from member_team_members mm
    join memberships m on m.workspace_id = mm.workspace_id and m.user_id = mm.user_id
    join users u on u.id = mm.user_id
    where mm.team_id = ${team} and mm.removed_at is null
      and m.disabled_at is null and u.disabled_at is null
      ${who === "anyone" ? sql`` : sql`and mm.role = ${TEAM_MANAGER}`}
      ${leaving === null ? sql`` : sql`and mm.user_id <> ${leaving}::uuid`})`;

/** The rule of migration workspace_owner_team_manager refused the write. */
export const leftWithoutManager = (error: unknown): boolean =>
  findPgError(error, "23514")?.constraint === "team_managers_keep_one";

/**
 * Whether the locked team has an active manager besides `except`. The holding
 * team is held to none: null.
 */
export async function hasOtherManager(
  tx: Database,
  teamId: string,
  except: string | null = null,
): Promise<boolean | null> {
  const result = await tx.execute(
    sql`select case when t.holds_unassigned then null
        else ${activeMember(sql`t.id`, except, "manager")} end as ok
      from member_teams t where t.id = ${teamId}::uuid`,
  );
  return rowsOf<{ ok: boolean | null }>(result)[0]?.ok ?? null;
}

/** Whether the locked team has an active person besides `except`. */
export async function hasOtherMember(
  tx: Database,
  teamId: string,
  except: string,
): Promise<boolean> {
  const result = await tx.execute(
    sql`select ${activeMember(sql`${teamId}::uuid`, except)} as ok`,
  );
  return rowsOf<{ ok: boolean }>(result)[0]?.ok === true;
}

/** Locks `teamIds` FOR NO KEY UPDATE in id order, as the trigger does; returns them sorted. */
export async function lockTeamsForRule(
  tx: Database,
  teamIds: readonly string[],
): Promise<string[]> {
  const ids = [...new Set(teamIds)].sort();
  if (ids.length === 0) return ids;
  await tx.execute(
    sql`select 1 from member_teams where id in (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}) order by id for no key update`,
  );
  return ids;
}

/**
 * Locks `teamIds` as `lockTeamsForRule` does, and
 * names the agents held to the rule that they manage and that would have no
 * active member, or no active manager where `who` asks for one, once
 * `leaving` (if given) is not counted. Read after the lock, so a change on these teams that committed meanwhile is seen.
 */
export async function agentsLeftEmpty(
  tx: Database,
  workspaceId: string,
  teamIds: readonly string[],
  leaving: string | null = null,
  who: "anyone" | "manager" = "anyone",
): Promise<string[]> {
  if (teamIds.length === 0) return [];
  const ids = await lockTeamsForRule(tx, teamIds);
  const emptied = rowsOf<{ id: string }>(
    await tx.execute(
      sql`select t.id from member_teams t
        where t.id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
          and not t.holds_unassigned
          and (t.archived_at is not null or not ${activeMember(sql`t.id`, leaving, who)})`,
    ),
  ).map((row) => row.id);
  const held = await agentsManagedBy(tx, workspaceId, emptied);
  return held.map((agent) => agent.id);
}

/**
 * Whether `teamId` may manage an agent under the rule: the holding team (not
 * held to it) or a team with an active manager. Locks the team row as
 * `agentsLeftEmpty` does, so a removal that would take the last one waits or
 * is seen.
 */
export async function teamHasManager(
  tx: Database,
  teamId: string,
): Promise<boolean> {
  // Two statements: one waiting on the lock reads its snapshot from before
  // the wait, so the members are read only once the lock is held.
  await lockTeamsForRule(tx, [teamId]);
  const result = await tx.execute(
    sql`select t.holds_unassigned or ${activeMember(sql`t.id`, null, "manager")} as ok
      from member_teams t where t.id = ${teamId}::uuid`,
  );
  return rowsOf<{ ok: boolean }>(result)[0]?.ok === true;
}

/**
 * After a person is disabled in `workspaceId` (or everywhere): the agents
 * of that workspace whose managing team they managed, held to the rule, that
 * now has no active manager. The disable is never refused; this is what it
 * warns of. The teams are locked first, as `agentsLeftEmpty` does.
 */
export async function agentsEmptiedByDisable(
  tx: Database,
  workspaceId: string,
  userId: string,
): Promise<{ id: string; name: string }[]> {
  const teams = rowsOf<{ team_id: string }>(
    await tx.execute(
      sql`select distinct mm.team_id from member_team_members mm
        where mm.workspace_id = ${workspaceId} and mm.user_id = ${userId}::uuid
          and mm.removed_at is null and mm.role = ${TEAM_MANAGER}`,
    ),
  ).map((row) => row.team_id);
  const managing = await agentsManagedBy(tx, workspaceId, teams);
  const ids = await agentsLeftEmpty(
    tx,
    workspaceId,
    managing.map((agent) => agent.managingTeamId),
    null,
    "manager",
  );
  return agentNamesOf(tx, ids);
}
