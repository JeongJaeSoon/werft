import {
  type ConversationInputId,
  TURN_CONVERSATION_HIDDEN_REASON,
} from "@werft-ai/contracts";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { proposalOfHidden, threadHidden } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";
import {
  putAway,
  sessionHiddenByAdmin,
  stopJoiningSession,
} from "../sessions/index.ts";
import { slackSessionStopParticipation } from "./channel-stop.ts";
import { tellsHiddenRun } from "./routine-digest-rows.ts";
import { closeHeldOfFailedMirror } from "./slack-input-holds.ts";
import { released } from "./slack-shared.ts";

/**
 * A session that joins a thread an owner hid (made as it was hidden, linked
 * after) is hidden with it, and stopped as the hide stopped the others. The
 * caller holds the thread (`lockedThreadHiding`) and the session.
 */
export async function hideJoiningSession(
  tx: Database,
  sessionId: string,
  hiddenId: string,
): Promise<void> {
  await putAway(tx, {
    cause: "person_hid",
    hiddenId,
    sessions: [{ sessionId, relation: "own" }],
  });
  await stopJoiningSession(
    tx,
    sessionId,
    slackSessionStopParticipation,
    TURN_CONVERSATION_HIDDEN_REASON,
  );
}

/**
 * The start of the key of the one line a hidden thread still takes, which
 * asks for a new thread (the Slack adapter's slack-hidden-work.ts).
 */
const HIDDEN_THREAD_LINE_KEY = "thread_notice:hidden_thread:";

/**
 * Whether outbox row `row` is of work an owner hid: its session's, one to a
 * hidden thread, one that says such work ended, a look-around's telling of a
 * post there, or what tells of its run.
 */
export const postOfHidden = (row: SQL): SQL => sql`(
  NOT starts_with(${row}.dedupe_key, ${HIDDEN_THREAD_LINE_KEY})
  AND (${sessionHiddenByAdmin(sql`${row}.session_id`)}
    OR ${threadHidden({
      workspaceId: sql`${row}.workspace_id`,
      teamId: sql`(SELECT hi.team_id FROM slack_installations hi
        WHERE hi.id = ${row}.installation_id)`,
      channelId: sql`${row}.channel_id`,
      threadTs: sql`${row}.thread_ts`,
    })}
    OR CASE ${row}.kind
      WHEN 'look_around_proposal' THEN EXISTS (SELECT 1 FROM task_proposals p
        WHERE p.id = (${row}.body ->> 'proposal_id')::uuid
          AND ${proposalOfHidden()})
      WHEN 'look_around_post' THEN EXISTS (SELECT 1 FROM task_proposals p
        WHERE p.routine_run_id = split_part(${row}.dedupe_key, ':', 2)::uuid
          AND ${proposalOfHidden()})
      WHEN 'routine_notice' THEN ${tellsHiddenRun(row)}
      WHEN 'finish_dm' THEN ${sessionHiddenByAdmin(sql`(${row}.body #>> '{finished,session_id}')::uuid`)}
      ELSE false END))`;

/**
 * Ends claimed row `id`, which the caller holds, when an owner hid its work
 * since it was written: it never goes out. Whether it did.
 */
export async function endHiddenPost(
  tx: Database,
  id: string,
): Promise<boolean> {
  const t = slackOutbox;
  const [ended] = await tx
    .update(t)
    .set({
      status: "failed",
      errorCode: TURN_CONVERSATION_HIDDEN_REASON,
      ...released,
    })
    .where(and(eq(t.id, id), postOfHidden(sql.raw('"slack_outbox"'))))
    .returning({ inputId: t.inputId });
  if (ended?.inputId) {
    await closeHeldOfFailedMirror(tx, ended.inputId as ConversationInputId);
  }
  return ended !== undefined;
}
