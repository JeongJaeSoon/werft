import type { HandoffId } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentHandoffs } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { hastenLines } from "./handoff-lines.ts";
import { stopHandoffs } from "./handoff-stops.ts";

// What the two agents wrote, taken out again with what it came from. The
// rows stay, so who handed what to whom, and how it ended, still reads.

/**
 * Empties the messages `which` picks out as `m`, of the handoffs as `h`, and
 * the title and the person's ask of one whose request is. Returns how many
 * messages it emptied.
 */
async function emptyMessages(tx: Database, which: SQL): Promise<number> {
  const emptied = rowsOf<{ handoff_id: HandoffId; kind: string }>(
    await tx.execute(sql`
      UPDATE handoff_messages m SET body = NULL
      FROM agent_handoffs h
      WHERE h.id = m.handoff_id AND m.body IS NOT NULL AND ${which}
      RETURNING m.handoff_id, m.kind`),
  );
  if (emptied.length > 0) {
    const ids = new Set(emptied.map(({ handoff_id }) => handoff_id));
    await hastenLines(tx, [...ids]);
  }
  const requests = emptied.filter(({ kind }) => kind === "request");
  if (requests.length > 0) {
    await tx.execute(sql`
      UPDATE agent_handoffs SET title = NULL, asked_text = NULL
      WHERE id IN (${sql.join(
        requests.map(({ handoff_id }) => sql`${handoff_id}::uuid`),
        sql`, `,
      )})`);
  }
  return emptied.length;
}

/**
 * Empties the ask of every handoff whose request a release that did not know
 * of asks has emptied, which empties the title too: read by that one's index.
 */
export const emptyAsksLeft = (db: Database) =>
  db.execute(sql`
    UPDATE agent_handoffs h SET asked_text = NULL
    FROM handoff_messages m
    WHERE h.asked_text IS NOT NULL AND h.title IS NULL
      AND m.handoff_id = h.id AND m.kind = 'request' AND m.body IS NULL`);

/** All of one handoff: the work rested on a message that is deleted. */
export const emptyHandoffWords = (
  tx: Database,
  id: HandoffId,
): Promise<number> => emptyMessages(tx, sql`h.id = ${id}::uuid`);

/** Those written by a turn that had read the Slack message. */
export function emptyHandoffWordsOfSource(
  tx: Database,
  mark: { workspaceId: string; teamId: string; channelId: string; ts: string },
): Promise<number> {
  const holds = (list: "direct" | "inherited") =>
    sql`m.sources @> ${JSON.stringify({
      [list]: [
        { team_id: mark.teamId, channel_id: mark.channelId, ts: mark.ts },
      ],
    })}::jsonb`;
  return emptyMessages(
    tx,
    sql`h.workspace_id = ${mark.workspaceId}::uuid
      AND (${holds("direct")} OR ${holds("inherited")})`,
  );
}

/** Those of the work a session handed on, or was handed. */
export const emptyHandoffWordsOfSession = (
  tx: Database,
  sessionId: string,
): Promise<number> =>
  emptyMessages(
    tx,
    sql`(h.giver_session_id = ${sessionId}::uuid
      OR h.receiver_session_id = ${sessionId}::uuid)`,
  );

/**
 * The conversation turns `turnIds` picks out are deleted: what they handed
 * on ends with no one to tell, and keeps no words.
 */
export async function forgetHandoffsOfTurns(
  tx: Database,
  turnIds: SQL,
): Promise<number> {
  await stopHandoffs(
    tx,
    sql`${agentHandoffs.giverTurnId} IN (${turnIds})`,
    "giver_stopped",
  );
  return emptyMessages(tx, sql`h.giver_turn_id IN (${turnIds})`);
}
