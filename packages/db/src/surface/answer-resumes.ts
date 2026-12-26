import type {
  AnswerResume,
  ConversationJudgmentId,
  JudgmentGrade,
} from "@werft-ai/contracts";
import { ANSWER_RESUME_MS } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  dropBufferedInputs,
  holdOverheardAgain,
  sessionWorkClosed,
  threadWorkAdmission,
  workAdmission,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { fromSessions } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { TxSignal } from "../tx-abort.ts";

/**
 * How long an answer decided on may take to start: past it, whatever was to
 * start it is taken to have died.
 */
export const ANSWER_START_MS = 60_000;

const secs = (ms: number) => sql`make_interval(secs => ${ms / 1000})`;

/** When an answer owed to the held post `owed` is taken for lost, in SQL. */
export const answerDue = (owed: string | undefined) =>
  owed === undefined
    ? sql`NULL::timestamptz`
    : sql`now() + ${secs(ANSWER_START_MS)}`;

/** When going on with an answer to the post at `ts` (SQL) is too late. */
export const answerTooLateAt = (ts: SQL) =>
  sql`(to_timestamp(${ts}::float8) + ${secs(ANSWER_RESUME_MS)})`;

/**
 * The held post a record's unasked turn answers, when the agent's rollout is
 * `on`: its buffered row stays till that answer has started. An agent on its
 * first day answers no post it only overheard. Read under the gate's lock on
 * the agent.
 */
export async function owedAnswer(
  tx: Database,
  agentId: string,
  target: string | null,
  posts: readonly { inputId: string; ts: string }[],
  heard: "overheard" | "in_thread",
): Promise<string | undefined> {
  const post = posts.find((each) => each.ts === target);
  if (post === undefined) return undefined;
  const [agent] = rowsOf<{ on: boolean; first_day: boolean }>(
    await tx.execute(sql`
      SELECT conversation_rollout = 'on' AS on,
        conversation_shadow_since IS NOT NULL AS first_day
      FROM agents WHERE id = ${agentId}::uuid`),
  );
  if (agent?.on !== true) return undefined;
  return agent.first_day && heard === "overheard" ? undefined : post.inputId;
}

/**
 * Whether the work of a reply held for its judgment is closed now: the work it
 * was held for; a record from before that was kept, by the thread's links as
 * of its hold.
 */
export async function heldWorkClosed(db: Database, id: ConversationJudgmentId) {
  const [row] = rowsOf<{ admission: string | null }>(
    await db.execute(sql`
      SELECT CASE WHEN j.work_session_id IS NOT NULL THEN (
          SELECT ${workAdmission} ${fromSessions("s")}
          WHERE s.id = j.work_session_id)
        ELSE ${threadWorkAdmission(
          sql`j.agent_id`,
          sql`i.topic_id`,
          sql`i.received_at`,
        )} END AS admission
      FROM conversation_judgments j
      JOIN conversation_inputs i ON i.id = j.input_id
      WHERE j.id = ${id}::uuid AND j.grade = 'm1_to_task'
        AND i.buffer_expires_at IS NOT NULL`),
  );
  return row !== undefined && sessionWorkClosed(row.admission ?? undefined);
}

/**
 * The answer the judgment decided on has started, or will not: nothing goes on
 * with it, and its post's text goes, but a reply's of work, the receive path's.
 * One being judged again already is the new judgment's.
 */
export async function answerStarted(tx: Database, id: ConversationJudgmentId) {
  const [row] = rowsOf<{ grade: JudgmentGrade; input_id: string | null }>(
    await tx.execute(sql`
      SELECT grade, input_id FROM conversation_judgments
      WHERE id = ${id}::uuid AND answer_due_at IS NOT NULL
        AND outcome IS NOT NULL`),
  );
  if (row === undefined) return;
  // The held text before the judgment's row, as every drop locks them.
  if (row.grade !== "m1_to_task" && row.input_id !== null) {
    await dropBufferedInputs(tx, [row.input_id]);
  }
  const written = rowsOf(
    await tx.execute(sql`
      UPDATE conversation_judgments SET answer_due_at = NULL
      WHERE id = ${id}::uuid AND outcome IS NOT NULL
      RETURNING id`),
  );
  if (written.length === 0) throw resumedElsewhere.abort();
}

/** An answer another replica went on with first, to roll this one back. */
const resumedElsewhere = new TxSignal("resumed_elsewhere");

/** Runs `step` in a transaction; null, changing nothing, once resumed elsewhere. */
export async function unlessResumedElsewhere<T>(
  db: Database,
  step: (tx: Database) => Promise<T>,
): Promise<T | null> {
  try {
    return await db.transaction(step);
  } catch (error) {
    if (resumedElsewhere.caught(error)) return null;
    throw error;
  }
}

/** Goes on with every answer due at `at`; how many ended how. */
export async function resumeAnswers(
  db: Database,
  at: SQL,
): Promise<Partial<Record<AnswerResume, number>>> {
  const due = rowsOf<{ id: ConversationJudgmentId }>(
    await db.execute(sql`
      SELECT id FROM conversation_judgments
      WHERE answer_due_at <= ${at} AND outcome IS NOT NULL
      ORDER BY answer_due_at LIMIT 100`),
  );
  const resumed: Partial<Record<AnswerResume, number>> = {};
  for (const { id } of due) {
    const what = await unlessResumedElsewhere(db, (tx) =>
      resumeAnswer(tx, id, at),
    );
    if (what !== null) resumed[what] = (resumed[what] ?? 0) + 1;
  }
  return resumed;
}

/**
 * Goes on with an answer decided on that nothing started: its post is judged
 * again on its text and its thread as they are now, whatever changed since,
 * and the answer that judgment decides on is checked as any is. Null: it had
 * started after all, or its turn has yet to be ended (`ended`).
 */
async function resumeAnswer(
  tx: Database,
  id: ConversationJudgmentId,
  at: SQL,
): Promise<AnswerResume | null> {
  const [row] = rowsOf<{
    grade: JudgmentGrade;
    input_id: string | null;
    held: boolean;
    started: boolean;
    turn_out: boolean;
    deleted: boolean;
    late: boolean;
  }>(
    await tx.execute(sql`
      SELECT j.grade, j.input_id,
        i.buffer_expires_at IS NOT NULL AS held,
        (j.target_ts IS NULL OR j.answer IS NOT NULL
          OR j.start_result IS NOT NULL OR i.turn_id IS NOT NULL
          OR EXISTS (SELECT 1 FROM conversation_turn_queue q
            WHERE q.turn_id = j.turn_id)
          -- The proposal it started, though its result was not written.
          OR (j.task_reply_kind = 'start' AND EXISTS (
            SELECT 1 FROM task_proposals p
            WHERE p.topic_id = i.topic_id AND p.start_reply_ts = j.target_ts))
        ) AS started,
        j.turn_id IS NOT NULL AS turn_out,
        EXISTS (SELECT 1 FROM deleted_sources d
          WHERE (d.workspace_id, d.team_id, d.channel_id, d.ts) =
            (j.workspace_id, j.slack_team_id, j.slack_channel_id, j.target_ts)
        ) AS deleted,
        ${answerTooLateAt(sql`j.target_ts`)} <= ${at} AS late
      FROM conversation_judgments j
      LEFT JOIN conversation_inputs i ON i.id = j.input_id
      WHERE j.id = ${id}::uuid AND j.answer_due_at <= ${at}
        AND j.outcome IS NOT NULL`),
  );
  if (row === undefined) return null;
  // Work open again takes its reply itself.
  if (
    row.started ||
    (row.grade === "m1_to_task" && row.held && !(await heldWorkClosed(tx, id)))
  ) {
    await answerStarted(tx, id);
    return null;
  }
  if (row.turn_out) return null;
  const resume: AnswerResume = row.deleted
    ? "source_deleted"
    : row.late
      ? "too_late"
      : row.held
        ? "judged_again"
        : "text_gone";
  const again = resume === "judged_again";
  // The held text before the judgment's row, as every drop locks them.
  if (row.input_id !== null && row.grade !== "m1_to_task") {
    if (!again) await dropBufferedInputs(tx, [row.input_id]);
    else if (row.grade === "buffer_m1") {
      await holdOverheardAgain(tx, row.input_id);
    }
  }
  const written = rowsOf(
    await tx.execute(sql`
      UPDATE conversation_judgments SET answer_resume = ${resume},
        ${
          again && row.grade !== "buffer_m1"
            ? // It waits for its judgment again; its due time stays, so past
              // the answer's time it is given up (`claimReplies`). Waiting, it
              // names the reply it answers and no other.
              sql`outcome = NULL, decision = NULL, reason = NULL,
                refs = ARRAY[target_ts]::text[],
                sources = NULL, target_ts = NULL, task_reply_kind = NULL,
                judged_at = NULL, claimed_at = NULL, waiting_until = NULL`
            : sql`answer = ${row.deleted ? "source_deleted" : "not_started"},
                answer_due_at = NULL,
                input_id = CASE WHEN grade = 'm1_to_task' THEN input_id END`
        }
      WHERE id = ${id}::uuid AND answer_due_at <= ${at}
        AND outcome IS NOT NULL
      RETURNING id`),
  );
  if (written.length === 0) throw resumedElsewhere.abort();
  return resume;
}
