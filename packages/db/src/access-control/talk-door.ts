import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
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
    WHERE cc.session_id = ${sessions}.id))`;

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
