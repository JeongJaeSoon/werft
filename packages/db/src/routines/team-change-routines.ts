import type { RoutineTeam } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { readEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import { agentTeamChanges } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

// Routines go over to an agent's next managing team, stopped: its people read
// what each does and where it writes, and turn on the ones they want.

const onOf = (agentId: string) =>
  sql`FROM routines WHERE agent_id = ${agentId}::uuid AND state = 'on'`;

const count = async (db: Database, from: ReturnType<typeof onOf>) =>
  Number(
    rowsOf<{ n: number | string }>(
      await db.execute(sql`SELECT count(*) AS n ${from}`),
    )[0]?.n ?? 0,
  );

// Those a guest is not to know of are not counted for one.
const seenBy = (guest: boolean) =>
  guest ? sql`AND told_updates IS NULL` : sql``;

/** How many routines of the agent a change of managing team would stop. */
export const countRoutinesOn = (
  db: Database,
  agentId: string,
  guest: boolean,
) => count(db, sql`${onOf(agentId)} ${seenBy(guest)}`);

/** Those a change stopped that no one turned on again, or deleted. */
const countRoutinesStoppedByTeam = (
  db: Database,
  agentId: string,
  guest: boolean,
) =>
  count(
    db,
    sql`FROM routines WHERE agent_id = ${agentId}::uuid
      AND state = 'paused' AND paused_reason = 'managing_team_changed'
      ${seenBy(guest)}`,
  );

/**
 * The agent's routines that are on, held before its sessions and its row, as
 * a routine's run takes them.
 */
async function lockRoutinesOn(tx: Database, agentId: string): Promise<void> {
  await tx.execute(sql`SELECT id ${onOf(agentId)} ORDER BY id FOR UPDATE`);
}

/**
 * Stops the agent's routines, under its row: one being made waits for that row
 * (`insertRoutine`), so none is missed. Answers which.
 */
async function stopRoutinesOfTeam(
  tx: Database,
  agentId: string,
): Promise<string[]> {
  return rowsOf<{ id: string }>(
    await tx.execute(sql`
      UPDATE routines SET state = 'paused', paused_reason = 'managing_team_changed'
      WHERE agent_id = ${agentId}::uuid AND state = 'on'
      RETURNING id`),
  ).map((row) => row.id);
}

/** What a change of managing team does with the agent's routines. */
export const teamChangeRoutines = {
  countOn: countRoutinesOn,
  countStopped: countRoutinesStoppedByTeam,
  lock: lockRoutinesOn,
  stop: stopRoutinesOfTeam,
};

/** `RoutineStore.teamChangedAt`. */
export async function teamChangedAtOf(
  db: Database,
  agentId: string,
): Promise<string | null> {
  const [row] = rowsOf<{ changed_at: string }>(
    await db.execute(sql`
      SELECT c.changed_at::text AS changed_at FROM ${agentTeamChanges} c
      WHERE c.agent_id = ${agentId}::uuid`),
  );
  return row?.changed_at ?? null;
}

/**
 * Whether the agent's managing team is the one a routine was judged under, as
 * of `changedAt`; none manages a deleted agent. Its row is held, so a change
 * or a deletion waits for this transaction.
 */
export async function lockedTeamStands(
  tx: Database,
  agentId: string,
  changedAt: string | null,
): Promise<boolean> {
  const [agent] = rowsOf<{ deleted: boolean }>(
    await tx.execute(sql`
      SELECT deleted_at IS NOT NULL AS deleted FROM agents
      WHERE id = ${agentId}::uuid FOR SHARE`),
  );
  return (
    agent?.deleted !== true &&
    (await teamChangedAtOf(tx, agentId)) === changedAt
  );
}

/** `RoutineStore.teamOf`. */
export const routineTeamOf = readEach(
  async (db, asked: [routineId: string][]): Promise<RoutineTeam[]> => {
    const rows = rowsOf<{
      id: string;
      changed_at: string | null;
      earlier: boolean | null;
      agent_deleted: boolean;
    }>(
      await db.execute(sql`
        SELECT r.id, c.changed_at::text AS changed_at, r.created_at <= c.changed_at AS earlier,
          a.deleted_at IS NOT NULL AS agent_deleted
        FROM routines r
        JOIN agents a ON a.id = r.agent_id
        LEFT JOIN ${agentTeamChanges} c ON c.agent_id = r.agent_id
        WHERE r.id = ANY(${sql.param(asked.flat())}::uuid[])`),
    );
    return asked.map(([routineId]) => {
      const row = rows.find(({ id }) => id === routineId.toLowerCase());
      return {
        changedAt: row?.changed_at ?? null,
        madeForEarlier: row?.earlier === true,
        agentDeleted: row?.agent_deleted === true,
      };
    });
  },
);
