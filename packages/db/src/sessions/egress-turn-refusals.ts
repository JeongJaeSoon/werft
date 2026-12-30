import type { SessionViewer } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { sessionShownTo, userKindNow } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { turnAskersOf } from "./attempt-requesters.ts";
import { refusalRows } from "./egress-denials.ts";

/**
 * The session, of those `viewer` may view or the one named, where the agent
 * was refused the address in a turn that ran the person's own request, the
 * latest first. Null for none, and for anyone who is no member of the
 * workspace.
 */
export async function refusedTurnAskedBy(
  db: Database,
  of: {
    workspaceId: string;
    agentId: string;
    userId: string;
    address: { host: string; port: number };
  } & ({ viewer: SessionViewer } | { sessionId: string }),
): Promise<string | null> {
  const userId = of.userId.toLowerCase();
  if ((await userKindNow(db, of.workspaceId, userId)) !== "member") return null;
  const refused = rowsOf<{ session_id: string; sequence: number | string }>(
    await db.execute(sql`
      SELECT r.session_id, t.sequence
      FROM (${refusalRows(of)}) r
      JOIN turns t ON t.id = r.turn_id
      JOIN ${sessions} ON ${sessions.id} = r.session_id
      -- Only where a turn names them, the refused one or one it answers to.
      WHERE EXISTS (SELECT 1 FROM turns own
          WHERE own.session_id = r.session_id
            AND (own.requester_id = ${userId}
              OR strpos(own.requester_auth::text, ${userId}) > 0))
        AND ${
          "viewer" in of
            ? sessionShownTo(db, of.viewer)
            : sql`r.session_id = ${of.sessionId}::uuid`
        }
      GROUP BY r.session_id, t.sequence
      ORDER BY max(r.last_at) DESC`),
  );
  for (const { session_id, sequence } of refused) {
    const { askers } = await turnAskersOf(db, {
      sessionId: session_id,
      sequence: Number(sequence),
      prepended: null,
    });
    if (askers.some((asker) => asker.toLowerCase() === userId)) {
      return session_id;
    }
  }
  return null;
}
