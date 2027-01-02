import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { uuidOrNull } from "./conversation-visibility.ts";
import { insideAgent } from "./relations.ts";
import { shareScope } from "./session-shares.ts";
import { openedToPresentTeam } from "./session-team.ts";

/** The team of the talk `c`, a conversations row, manages its agent now. */
export const teamTalkOpen = (c: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM agents ta WHERE ta.id = ${c}.agent_id
    AND ta.managing_team_id = ${c}.managing_team_id)`;

/**
 * `userId` may read and write in the team's talk `c`, a conversations row:
 * they are inside the agent, and its team is the one that manages it now.
 * Asked for a team's talk alone: every read of conversations of all kinds
 * (`conversationSeenBy`) leaves one out.
 */
export const teamTalkOpenTo = (
  db: Database,
  userId: string | null,
  c: SQL,
): SQL => {
  const person = uuidOrNull(userId);
  return person === null
    ? sql`false`
    : sql`(${c}.kind = 'team' AND ${teamTalkOpen(c)}
        AND ${insideAgent(db, sql`${c}.workspace_id`, sql`${person}::uuid`, sql`${c}.agent_id`)})`;
};

/**
 * Everyone who reads the open talk of the agent's team sees the session the
 * enclosing query reads from `sessions`, one of that agent's.
 */
export const seenByWholeTalk = (): SQL => sql`(${shareScope} = 'workspace'
  AND ${openedToPresentTeam}
  AND NOT EXISTS (SELECT 1 FROM code_channels cc
    WHERE cc.session_id = sessions.id))`;

/**
 * Whether a routine's runs may open in the talk of `teamId` with the agent: it
 * is the team that manages the agent now, and `byUserId`, who put the routine
 * there, may write in it.
 */
export const routineTalkOpen = (
  db: Database,
  of: { agentId: SQL; teamId: SQL; byUserId: SQL },
): SQL => sql`EXISTS (SELECT 1 FROM agents ra WHERE ra.id = ${of.agentId}
  AND ra.deleted_at IS NULL AND ra.managing_team_id = ${of.teamId}
  AND ${insideAgent(db, sql`ra.workspace_id`, of.byUserId, sql`ra.id`)})`;

/** `RoutineStore.talkStanding`. */
export async function routineTalkStanding(
  db: Database,
  routineId: string,
): Promise<"open" | "closed" | "writer_gone"> {
  const [row] = rowsOf<{ open: boolean; managed: boolean }>(
    await db.execute(sql`
      SELECT a.deleted_at IS NULL
          AND a.managing_team_id = r.talk_team_id AS managed,
        ${routineTalkOpen(db, {
          agentId: sql`r.agent_id`,
          teamId: sql`r.talk_team_id`,
          byUserId: sql`r.talk_by_user_id`,
        })} AS open
      FROM routines r JOIN agents a ON a.id = r.agent_id
      WHERE r.id = ${routineId}::uuid`),
  );
  if (row?.open) return "open";
  return row?.managed ? "writer_gone" : "closed";
}

/**
 * Whether a run of the routine may open a thread in the talk now. The
 * routine's row and its agent's are held.
 */
async function talkOpenToRoutine(
  tx: Database,
  conversationId: string,
  routineId: string,
): Promise<boolean> {
  return (
    rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM conversations c JOIN routines r ON r.agent_id = c.agent_id
          AND r.talk_team_id = c.managing_team_id
        WHERE c.id = ${conversationId}::uuid AND c.kind = 'team'
          AND r.id = ${routineId}::uuid
          AND ${routineTalkOpen(tx, {
            agentId: sql`r.agent_id`,
            teamId: sql`r.talk_team_id`,
            byUserId: sql`r.talk_by_user_id`,
          })}`),
    ).length > 0
  );
}

/** Whether whoever a session is opened for may open it as a thread of the talk. */
export const talkOpens = (
  tx: Database,
  conversationId: string,
  by: { userId: string | null; routineId: string | null },
): Promise<boolean> =>
  by.routineId === null
    ? talkOpenTo(tx, conversationId, by.userId)
    : talkOpenToRoutine(tx, conversationId, by.routineId);

/**
 * Whether `userId` may speak in the talk now: their own DM with an agent that
 * takes one-to-one conversations, or their team's.
 */
export async function talkOpenTo(
  tx: Database,
  conversationId: string,
  userId: string | null,
): Promise<boolean> {
  const person = uuidOrNull(userId);
  if (person === null) return false;
  return (
    rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM conversations c WHERE c.id = ${conversationId}::uuid
          AND ((c.kind = 'dm' AND c.person_user_id = ${person}::uuid
              AND EXISTS (SELECT 1 FROM agents da
                WHERE da.id = c.agent_id AND da.dm_enabled))
            OR ${teamTalkOpenTo(tx, person, sql`c`)})`),
    ).length > 0
  );
}
