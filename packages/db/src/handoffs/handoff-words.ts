import type { HandoffId } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { lockHandoff, moveHandoff } from "./handoff-rows.ts";

// What the two agents wrote, taken out again with what it came from. The
// rows stay, so who handed what to whom, and how it ended, still reads.

/**
 * Empties the messages `which` picks out as `m`, of the handoffs as `h`, and
 * the title of one whose request is. Returns how many messages it emptied.
 */
async function emptyMessages(tx: Database, which: SQL): Promise<number> {
  const emptied = rowsOf<{ handoff_id: string; kind: string }>(
    await tx.execute(sql`
      UPDATE handoff_messages m SET body = NULL
      FROM agent_handoffs h
      WHERE h.id = m.handoff_id AND m.body IS NOT NULL AND ${which}
      RETURNING m.handoff_id, m.kind`),
  );
  const requests = emptied.filter(({ kind }) => kind === "request");
  if (requests.length > 0) {
    await tx.execute(sql`
      UPDATE agent_handoffs SET title = NULL
      WHERE id IN (${sql.join(
        requests.map(({ handoff_id }) => sql`${handoff_id}::uuid`),
        sql`, `,
      )})`);
  }
  return emptied.length;
}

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
  const made = rowsOf<{ id: HandoffId }>(
    await tx.execute(sql`
      SELECT h.id FROM agent_handoffs h
      WHERE h.giver_turn_id IN (${turnIds}) ORDER BY h.id`),
  );
  for (const { id } of made) {
    const handoff = await lockHandoff(tx, { id });
    if (handoff !== null && handoff.state !== "ended") {
      await moveHandoff(tx, handoff, {
        state: "ended",
        reason: "giver_stopped",
      });
    }
  }
  return emptyMessages(tx, sql`h.giver_turn_id IN (${turnIds})`);
}
