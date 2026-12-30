import { sql } from "drizzle-orm";
import {
  endFollowUpsOfClosed,
  holdFollowUpsOfStop,
} from "../conversations/index.ts";
import { stopsHandedOn } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import type {
  ClosedWorkParticipation,
  RemindersParticipation,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { cancelPostsOf } from "./channel-stop.ts";
import { stopsAccountWaits } from "./connection-wait-rule.ts";
import { MENTION_RETRY_NOTICE_KEY_PREFIX } from "./ports/mentions-waiting.ts";

/** Cancels what the turns have still to post; those whose words went already. */
async function takeBackPosts(
  tx: Database,
  turnIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (turnIds.length === 0) return new Set();
  const theirs = sql`conversation_turn_id = ANY(${`{${turnIds.join(",")}}`}::uuid[])
    AND left(dedupe_key, ${MENTION_RETRY_NOTICE_KEY_PREFIX.length})
      <> ${MENTION_RETRY_NOTICE_KEY_PREFIX}`;
  await cancelPostsOf(tx, theirs, "work_stopped");
  const went = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT conversation_turn_id::text AS id FROM slack_outbox
      WHERE ${theirs} AND status IN ('sending', 'sent', 'uncertain')`),
  );
  return new Set(went.map((row) => row.id));
}

/** The part of the thread's reminders in a stop of its work, or its close. */
export const stopsReminders: RemindersParticipation & ClosedWorkParticipation =
  {
    remindersStopped: (tx, sessionId) =>
      holdFollowUpsOfStop(tx, sessionId, (turnIds) =>
        takeBackPosts(tx, turnIds),
      ),
    workClosed: endFollowUpsOfClosed,
  };

/** What a stop of a session ends beside its turns: work handed on, or waiting. */
export const stopsWork = {
  ...stopsHandedOn,
  ...stopsAccountWaits,
  ...stopsReminders,
};
