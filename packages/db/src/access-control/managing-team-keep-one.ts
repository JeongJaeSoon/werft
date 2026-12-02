import { sql } from "drizzle-orm";
import { findPgError } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

// The rule of migration managing_team_keep_one: an agent's managing team keeps
// an active member, a live row of a person enabled in the agent's workspace.
// Agents of the holding team (migration 0243), archived agents and deleted
// ones are not held to it. The store answers first, under the team-row lock
// the trigger takes too, so the trigger only meets a change the store missed.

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

const activeMember = (team: ReturnType<typeof sql>, leaving: string | null) =>
  sql`exists (
    select 1 from member_team_members mm
    join memberships m on m.workspace_id = mm.workspace_id and m.user_id = mm.user_id
    join users u on u.id = mm.user_id
    where mm.team_id = ${team} and mm.removed_at is null
      and m.disabled_at is null and u.disabled_at is null
      ${leaving === null ? sql`` : sql`and mm.user_id <> ${leaving}::uuid`})`;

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
 * active member once `leaving` (if given) is not counted. Read after the
 * lock, so a change on these teams that committed meanwhile is seen.
 */
export async function agentsLeftEmpty(
  tx: Database,
  workspaceId: string,
  teamIds: readonly string[],
  leaving: string | null = null,
): Promise<string[]> {
  if (teamIds.length === 0) return [];
  const ids = await lockTeamsForRule(tx, teamIds);
  const result = await tx.execute(
    sql`select a.id from agents a
      join member_teams t on t.id = a.managing_team_id
      where a.workspace_id = ${workspaceId}
        and a.managing_team_id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
        and a.deleted_at is null and a.status <> 'archived'
        and not t.holds_unassigned
        and (t.archived_at is not null or not ${activeMember(sql`t.id`, leaving)})
      order by a.id`,
  );
  return rowsOf<{ id: string }>(result).map((row) => row.id);
}

/**
 * Whether `teamId` may manage an agent under the rule: the holding team (not
 * held to it) or a team with an active member. Locks the team row as
 * `agentsLeftEmpty` does, so a removal that would empty it waits or is seen.
 */
export async function teamKeepsAdmin(
  tx: Database,
  teamId: string,
): Promise<boolean> {
  // Two statements: one waiting on the lock reads its snapshot from before
  // the wait, so the members are read only once the lock is held.
  await lockTeamsForRule(tx, [teamId]);
  const result = await tx.execute(
    sql`select t.holds_unassigned or ${activeMember(sql`t.id`, null)} as ok
      from member_teams t where t.id = ${teamId}::uuid`,
  );
  return rowsOf<{ ok: boolean }>(result)[0]?.ok === true;
}

/**
 * After a person is disabled in `workspaceId` (or everywhere): the agents
 * of that workspace whose managing team they were in, held to the rule, that
 * now have no active member. The disable is never refused; this is what it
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
        join agents a on a.managing_team_id = mm.team_id
        where mm.workspace_id = ${workspaceId} and mm.user_id = ${userId}::uuid
          and mm.removed_at is null and a.deleted_at is null`,
    ),
  ).map((row) => row.team_id);
  const ids = await agentsLeftEmpty(tx, workspaceId, teams);
  if (ids.length === 0) return [];
  const result = await tx.execute(
    sql`select id, name from agents where id in (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )}) order by name, id`,
  );
  return rowsOf<{ id: string; name: string }>(result);
}
