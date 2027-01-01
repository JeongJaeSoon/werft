import {
  UNFINISHED_TURN_STATUSES,
  type WaitId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import type { GitHubMentionStore } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import {
  mentionOf,
  sessionsLeftByMentions,
  turnMentionRepliesOff,
} from "../github/index.ts";
import type { Database } from "../queries.ts";
import { githubMentions, sessions } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { cancelWait, dropOpenEvent } from "./wait-store.ts";

/** What is left of the calls on GitHub in turns and waits. */
export type MentionsLeft = {
  /** Taken out of line, their calls looked at anew once calls begin again. */
  turnsWithdrawn: number;
  waitsEnded: number;
  /** The sessions with a turn for a call that has not ended yet. */
  sessionsAtWork: string[];
};

const forMention = sql`t.requester_auth -> 'root' ->> 'mention_id' IS NOT NULL`;

const lockSession = (tx: Database, id: string) =>
  tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.id, id))
    .for("update");

/**
 * Takes the calls that have not begun out of line, ends the waits armed for
 * calls and lets no more be armed for their pull requests, for an installation
 * that goes back to an older release. What runs goes on, and may arm a wait
 * again: done once no session is at work.
 */
export async function clearMentions(
  db: Database,
  store: Pick<GitHubMentionStore, "withdraw">,
): Promise<MentionsLeft> {
  const inLine = rowsOf<{ mention: string; session: string; turn: string }>(
    await db.execute(sql`
      SELECT t.requester_auth ->> 'mention_id' AS mention,
        t.session_id AS session, t.id::text AS turn
      FROM turns t
      WHERE t.status = 'queued' AND t.requester_auth ->> 'method' = 'github_mention'
        AND t.requester_auth -> 'carried_from' IS NULL
      ORDER BY t.id`),
  );
  let turnsWithdrawn = 0;
  for (const { mention: id, session: sessionId, turn } of inLine) {
    const [row] = await db
      .select()
      .from(githubMentions)
      .where(eq(githubMentions.id, id));
    if (row === undefined) continue;
    const mention = mentionOf(row);
    const turnId = Number(turn);
    if (await store.withdraw({ mention, sessionId, turnId }, "again")) {
      turnsWithdrawn += 1;
    }
  }

  const waits = rowsOf<{
    id: WaitId;
    workspace: WorkspaceId;
    session: string;
  }>(
    await db.execute(sql`
      SELECT w.id, w.workspace_id AS workspace, w.session_id AS session
      FROM agent_waits w
      JOIN turns t ON t.session_id = w.session_id
        AND t.sequence = w.armed_turn_sequence
      WHERE w.state <> 'ended' AND ${forMention}
      ORDER BY w.id`),
  );
  let waitsEnded = 0;
  for (const { id, workspace, session } of waits) {
    const ended = await db.transaction(async (tx) => {
      await lockSession(tx, session);
      const now = await dbNow(tx);
      const wait = await cancelWait(tx, workspace, id, "person", now);
      if (wait === null) return false;
      await dropOpenEvent(tx, workspace, id, "target_ended", now);
      return true;
    });
    if (ended) waitsEnded += 1;
  }
  for (const session of await sessionsLeftByMentions(db)) {
    await db.transaction(async (tx) => {
      await lockSession(tx, session);
      await turnMentionRepliesOff(tx, session, await dbNow(tx));
    });
  }

  const atWork = rowsOf<{ session: string }>(
    await db.execute(sql`
      SELECT DISTINCT t.session_id AS session FROM turns t
      WHERE t.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)})
        AND ${forMention}
      ORDER BY 1`),
  );
  return {
    turnsWithdrawn,
    waitsEnded,
    sessionsAtWork: atWork.map(({ session }) => session),
  };
}
