import { randomUUID } from "node:crypto";
import {
  CLOSING_ADMISSION_STATES,
  type ConversationId,
  type ConversationInputId,
  type ConversationJudgmentId,
  type ConversationTopicId,
  conversationJudgmentIdSchema,
  type JudgmentFailedReason,
  type JudgmentNotCalledReason,
  type JudgmentRule,
  type JudgmentVoidedReason,
  M1_PROMPT_VERSION,
  type TaskProposalStartResult,
} from "@werft-ai/contracts";
import {
  ANSWER_RESUME_MS,
  type ClaimedReplyJudgment,
  type ConversationUnsolicitedTurnInput,
  JUDGMENT_BATCH_DEADLINE_MS,
  type JudgmentAnswerStore,
  type M1JudgmentStore,
  type M1Place,
  type M1Record,
  m1CallKey,
  type StoredSourceSet,
  type SummaryFoldStore,
  sourceSetOf,
  storedSourceSet,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { conversationGate } from "../agents/index.ts";
import {
  appendChannelSummaryLines,
  batchWaitingUntil,
  channelMarksSettledAt,
  createChannelSummaryFoldStore,
  dropBufferedInputs,
  dropUnjudgedInputs,
  JUDGMENT_BUFFER_TTL_MS,
  lockedReadChanges,
  lockTurnTopic,
  type ReadChanges,
  type ReadMessage,
  sessionWorkClosed,
  tallyStaleTurn,
  tellPlaceFreed,
  tellReplyWaiting,
  threadEngagedBefore,
  threadWorkAdmission,
  turnOutOnTopic,
  turnOutOnTopicSince,
  workAdmission,
} from "../conversations/index.ts";
import { lastAttemptOfKeys } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { joinTurn, sessionAdmission } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { TxSignal } from "../tx-abort.ts";
import {
  answerDue,
  answerStarted,
  answerTooLateAt,
  heldWorkClosed,
  owedAnswer,
  resumeAnswers,
  unlessResumedElsewhere,
} from "./answer-resumes.ts";
import { replyKeyOf } from "./conversation-replies.ts";

/**
 * Writes the waiting judgment of an unmentioned reply, in the transaction that
 * takes it: `m1_to_task` while its session's work is open, `m1` once it is
 * closed (`sessionWorkClosed`), `m1_engaged` for one held with no session, or
 * the bound thread's grade a held one names (`heldAs`). A reply already waiting
 * or judged adds none.
 */
export async function requestReplyJudgment(
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    teamId: string;
    channelId: string;
    ts: string;
    topicId: ConversationTopicId;
    inputId: ConversationInputId;
    /** The session the reply became a turn of; none for one held. */
    sessionId: string | null;
    /** A held reply of a thread bound to work. */
    heldAs?: "m1" | "m1_to_task";
    /** Of one held `m1_to_task`: the session whose work it waits on. */
    workSessionId?: string;
    rule: JudgmentRule;
  },
): Promise<void> {
  let grade: string = input.heldAs ?? "m1_engaged";
  let workSessionId = input.workSessionId ?? null;
  if (input.sessionId !== null) {
    workSessionId = input.sessionId;
    const admission = await sessionAdmission(tx, input.sessionId);
    grade = sessionWorkClosed(admission) ? "m1" : "m1_to_task";
  }
  await tx.execute(sql`
    INSERT INTO conversation_judgments (
      id, workspace_id, agent_id, conversation_id, grade, slack_team_id,
      slack_channel_id, refs, input_id, prompt_version, rule_decision,
      rule_reason, work_session_id
    )
    SELECT ${randomUUID()}::uuid, ${input.workspaceId}::uuid,
      ${input.agentId}::uuid, t.conversation_id, ${grade}, ${input.teamId},
      ${input.channelId}, ARRAY[${input.ts}]::text[], ${input.inputId}::uuid,
      ${M1_PROMPT_VERSION}, ${input.rule.decision}, ${input.rule.reason},
      ${grade === "m1_to_task" ? workSessionId : null}::uuid
    FROM conversation_topics t
    JOIN agents a ON a.id = t.agent_id
    WHERE t.id = ${input.topicId}::uuid
      -- The gate as far as this transaction can see it; the judge asks it
      -- again before the call and the record.
      AND a.conversation_rollout <> 'off'
      AND NOT EXISTS (
        SELECT 1 FROM surface_bindings b
        WHERE b.agent_id = t.agent_id AND b.surface = 'slack'
          AND b.external_surface_id = ${input.channelId} AND b.external_shared)
    ON CONFLICT (input_id) WHERE input_id IS NOT NULL DO NOTHING`);
  await tellReplyWaiting(tx);
}

export async function takeJudgmentForTurn(
  tx: Database,
  input: ConversationUnsolicitedTurnInput,
) {
  const untaken = sql`NOT EXISTS (
    SELECT 1 FROM conversation_inputs i
    WHERE i.agent_id = ${input.agentId}::uuid
      AND i.slack_team_id = ${input.teamId}
      AND i.slack_channel_id = ${input.channelId}
      AND i.slack_ts = conversation_judgments.target_ts
      AND i.turn_id IS NOT NULL)`;
  // The admission of the work the reply was held for (its session as
  // the receive path read it; on a record from before that was kept,
  // the thread's latest link by the time it was held), read unlocked:
  // should a close fail back to open work after this, a session taking
  // the reply then is refused by its answered judgment
  // (takeSlackTurnInput). The receive path waits out a closing, so a
  // close failing back before this leaves the reply to the work. No
  // session there is closed work, as sessionWorkClosed reads it.
  const workClosed = sql`COALESCE(CASE
    WHEN conversation_judgments.work_session_id IS NOT NULL THEN (
      SELECT ${workAdmission} FROM sessions s
      WHERE s.id = conversation_judgments.work_session_id)
    ELSE ${threadWorkAdmission(
      sql`${input.agentId}::uuid`,
      sql`${input.topicId}::uuid`,
      sql`(SELECT i.received_at FROM conversation_inputs i
        WHERE i.agent_id = ${input.agentId}::uuid
          AND i.slack_team_id = ${input.teamId}
          AND i.slack_channel_id = ${input.channelId}
          AND i.slack_ts = conversation_judgments.target_ts)`,
    )} END, 'closed') IN (${sql.join(
      CLOSING_ADMISSION_STATES.map((state) => sql`${state}`),
      sql`, `,
    )})`;
  return rowsOf(
    await tx.execute(sql`
      UPDATE conversation_judgments SET turn_id = ${input.turnId}::uuid
      WHERE id = ${input.judgmentId}::uuid
        AND agent_id = ${input.agentId}::uuid
        -- A session owns any post it already took. Of its untaken replies,
        -- only closed work and side questions can be answered here.
        -- The answered judgment then keeps takeSlackTurnInput and the
        -- receive path from handing that reply to the session.
        AND (grade IN ('buffer_m1', 'm1_engaged')
          OR (grade = 'm1' AND ${untaken})
          OR (grade = 'm1_to_task' AND ${untaken}
            AND (task_reply_kind = 'btw' OR ${workClosed})))
        AND decision = 'speak' AND target_ts IS NOT NULL
        -- A try again moves the judgment off the try it follows,
        -- once: a second pass finds it moved.
        AND turn_id IS NOT DISTINCT FROM ${input.retryOf ?? null}::uuid
        AND answer IS NULL
        -- One unasked turn a reply: the same post held again (a
        -- second event of it) is not answered twice. The post's
        -- mark, locked by the caller, orders two such issues.
        AND NOT (grade IN ('m1', 'm1_engaged', 'm1_to_task') AND EXISTS (
          SELECT 1 FROM conversation_judgments o
          WHERE o.agent_id = ${input.agentId}::uuid
            AND o.slack_team_id = ${input.teamId}
            AND o.slack_channel_id = ${input.channelId}
            AND o.target_ts = conversation_judgments.target_ts
            AND o.grade IN ('m1', 'm1_engaged', 'm1_to_task')
            AND o.turn_id IS NOT NULL
            AND o.id <> conversation_judgments.id))
      RETURNING id`),
  );
}

const secs = (ms: number) => sql`make_interval(secs => ${ms / 1000})`;

const stamp = (date: Date) => sql`${date.toISOString()}::timestamptz`;

/**
 * Till when a waiting reply's judgment (alias `j`) is worth making: a reply
 * of work going on as long as the buffer holds it, which then goes on to the
 * work; one judged again as its answer never started, till that answer is too
 * late; null for a person's reply in a thread the agent took part in, kept
 * until it is judged (`awaitingReplyJudgment`). Built when asked: the
 * buffer's time is another module's, not yet set while this one loads.
 */
const replyFreshTill = () => sql`least(
  CASE WHEN j.grade = 'm1_to_task'
    THEN j.created_at + ${secs(JUDGMENT_BUFFER_TTL_MS)} END,
  CASE WHEN j.answer_due_at IS NOT NULL
    THEN ${answerTooLateAt(sql`j.refs[1]`)} END)`;

/** Whether a waiting reply's judgment (alias `j`) is still worth making at `at`. */
const replyFresh = (at: SQL) =>
  sql`((${at} < ${replyFreshTill()}) IS NOT FALSE)`;

/**
 * The gate a judgment passes before its call and again before its record:
 * the switch raised, and the channel not shared with another organization.
 * With `lock`, in the writing transaction, a lowering waits for the write or
 * is seen by it.
 */
async function gateOpenIn(
  db: Database,
  place: M1Place,
  lock: boolean,
): Promise<boolean> {
  const gate = await conversationGate(db, place, { lock });
  if (!gate.open) return false;
  // Locked, a share recorded meanwhile waits for the write, whose rows its
  // buffer drop then finds. An emergency stop of the agent in the channel
  // closes it too, so no judgment is asked or called while it holds.
  const bindings = rowsOf<{ external_shared: boolean; stopped: boolean }>(
    await db.execute(sql`
      SELECT b.external_shared,
        (b.emergency_stopped_at IS NOT NULL AND i.team_id = ${place.teamId}) AS stopped
      FROM surface_bindings b
      JOIN slack_installations i ON i.id = b.installation_id
      WHERE b.agent_id = ${place.agentId}::uuid AND b.surface = 'slack'
        AND b.external_surface_id = ${place.channelId}
      ORDER BY b.id
      ${lock ? sql`FOR SHARE OF b` : sql``}`),
  );
  return !bindings.some(
    (binding) => binding.external_shared || binding.stopped,
  );
}

/**
 * Whether replies of the topic's thread are being judged at `at`, claimed
 * after `since` and not waiting out a 429, in SQL: their judgment's call
 * takes the topic's one call place.
 */
export const repliesJudgedOnTopic = (
  topicId: SQL,
  since: SQL,
  at: SQL,
) => sql`EXISTS (
  SELECT 1 FROM conversation_judgments judged
  JOIN conversation_inputs judged_input ON judged_input.id = judged.input_id
  WHERE judged_input.topic_id = ${topicId}
    AND judged.outcome IS NULL AND judged.claimed_at > ${since}
    AND (judged.waiting_until IS NULL OR judged.waiting_until <= ${at}))`;

/**
 * The gate a reply's waiting judgment is written under, in the transaction
 * that receives it: closed, the reply asks for no judgment.
 */
export function m1GateOpenForWrite(
  tx: Database,
  place: M1Place,
): Promise<boolean> {
  return gateOpenIn(tx, place, true);
}

/** A record's verdict and what it read, as its columns hold them. */
function verdictColumns(record: M1Record) {
  const sources = storedSourceSet({
    direct: record.sources.keys,
    inherited: [],
    overflow: record.sources.overflow,
  });
  return {
    sources: sources === null ? null : JSON.stringify(sources),
    outcome: record.verdict.outcome,
    decision: record.verdict.decision,
    reason: record.verdict.reason,
    // What a speak answers; a record that kept quiet names none.
    target: record.verdict.decision === "speak" ? record.target : null,
    taskReplyKind:
      record.verdict.decision === "speak"
        ? (record.taskReplyKind ?? null)
        : null,
  };
}

/**
 * The delete check for a record about to be written: a judged result whose
 * messages were deleted or edited while the model ran, or a context message it
 * read deleted, is voided. The marks of what it read are locked to the end of
 * `tx` either way, so call it before the gate, as a hold takes a mark's lock
 * before the agent's row. A called judgment that failed is voided alike, so it
 * keeps no deleted message's place; one never called read nothing.
 */
async function voidedBy(
  tx: Database,
  place: Pick<M1Place, "workspaceId" | "teamId" | "channelId">,
  record: M1Record,
  messages: readonly ReadMessage[],
  /** When the call's input was read: the batch's close, the reply's claim. */
  readAt: SQL,
): Promise<{
  reason: JudgmentVoidedReason;
  changes: ReadChanges;
  /** Now, under the marks' locks: when a judgment again reads its input. */
  at: string;
} | null> {
  if (record.attempts === 0 || messages.length === 0) return null;
  const changes = await lockedReadChanges(tx, {
    ...place,
    messages,
    context: record.sources.keys,
    readAt,
    overflow: record.sources.overflow,
  });
  const reason: JudgmentVoidedReason | null =
    changes.deleted.length > 0 || changes.contextDeleted
      ? "voided_by_delete"
      : changes.edited.length > 0 || changes.contextEdited
        ? "voided_by_edit"
        : null;
  if (reason === null) return null;
  const [clock] = rowsOf<{ at: string }>(
    await tx.execute(sql`SELECT clock_timestamp()::text AS at`),
  );
  return { reason, changes, at: clock?.at ?? new Date().toISOString() };
}

const textArray = (values: readonly string[]): SQL =>
  sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;

type WaitingRow = {
  id: ConversationJudgmentId;
  workspace_id: string;
  agent_id: string;
  conversation_id: ConversationId;
  grade: "m1" | "m1_to_task" | "m1_engaged";
  slack_team_id: string;
  slack_channel_id: string;
  input_id: ConversationInputId | null;
  refs: string[];
  /** Its input is held in the buffer: no session's turn took the reply. */
  held: boolean;
};

/** A waiting row's judgment as `keepUnread` kept it, the reply's edit mark then beside its sources. */
type UnreadJudgment = {
  sources: StoredSourceSet & { edit_mark: string | null };
  release_id: string | null;
  call_key: M1Record["callKey"];
  attempts: number;
};

const unreadRecord = (
  ts: string,
  { sources: kept, ...call }: UnreadJudgment,
): M1Record => {
  const { edit_mark: _, ...stored } = kept;
  const sources = sourceSetOf(stored);
  return {
    verdict: { outcome: "failed", decision: "quiet", reason: "malformed" },
    refs: [ts],
    target: null,
    sources: { keys: [...sources.direct], overflow: sources.overflow },
    releaseId: call.release_id,
    callKey: call.call_key,
    attempts: call.attempts,
    summary: null,
  };
};

/** A waiting row's `held`, over alias `j`. */
const heldInput = sql`EXISTS (
  SELECT 1 FROM conversation_inputs hi
  WHERE hi.id = j.input_id AND hi.buffer_expires_at IS NOT NULL) AS held`;

/**
 * Whether a held reply's text goes with its judgment. A reply of work going
 * on (`m1_to_task`) keeps it for the receive path, whose turn of the work
 * takes the row or which lets it go.
 */
const ownsHeldText = (row: Pick<WaitingRow, "grade" | "held">) =>
  row.held && row.grade !== "m1_to_task";

// Lock order, as the switch's lowering and an admin's delete take theirs:
// the agent (the gate), then buffered inputs, then judgment rows.

/** A held reply of work going on (`m1_to_task`), its text the receive path's. */
const heldForWork = (row: Pick<WaitingRow, "grade" | "held">) =>
  row.held && row.grade === "m1_to_task";

/**
 * Whether a reply of work going on keeps its record when dropped: held, or
 * its row gone from under it (the buffer's limit), so the receive path
 * finds it was held once and does not hold it again. A shadow record beside
 * a row a session took goes, as before.
 */
const keepsWorkRecord = (
  row: Pick<WaitingRow, "grade" | "held" | "input_id">,
) => row.grade === "m1_to_task" && (row.held || row.input_id === null);

/** Why a waiting reply's judgment ended unjudged, for one that keeps its row. */
type Unjudged =
  | { outcome: "failed"; reason: JudgmentFailedReason }
  | { outcome: "not_called"; reason: JudgmentNotCalledReason };

/**
 * Drops a waiting reply's row, its held text first when it has one. A reply
 * of work going on keeps its row (keepsWorkRecord), ended `unjudged`: the
 * record keeps the held row from M1's batches until the work's turn takes it.
 */
async function dropReply(
  tx: Database,
  row: Pick<WaitingRow, "id" | "grade" | "input_id" | "held">,
  unjudged: Unjudged,
  /** A further condition on the row, as finishReply's claim. */
  mine: SQL = sql.empty(),
): Promise<boolean> {
  if (keepsWorkRecord(row)) {
    return (
      rowsOf(
        await tx.execute(sql`
          UPDATE conversation_judgments SET outcome = ${unjudged.outcome},
            decision = 'quiet', reason = ${unjudged.reason}, judged_at = now()
          WHERE id = ${row.id}::uuid AND outcome IS NULL ${mine}
          RETURNING id`),
      ).length > 0
    );
  }
  if (ownsHeldText(row) && row.input_id !== null) {
    await dropBufferedInputs(tx, [row.input_id]);
  }
  return (
    rowsOf(
      await tx.execute(sql`
        DELETE FROM conversation_judgments
        WHERE id = ${row.id}::uuid AND outcome IS NULL ${mine}
        RETURNING id`),
    ).length > 0
  );
}

/**
 * Gives up, for good, every unasked answer of the judgments `covered` picks
 * (over alias `j`) that is not in Slack yet, in an emergency stop's
 * transaction: a reply still waiting for its judgment is judged no more, and
 * an answer decided on is not started, judged again or sent again, during the
 * stop or after it. The stop cancels the posts after this, as a look at an
 * unconfirmed send takes its judgment before its post.
 */
export async function giveUpAnswers(tx: Database, covered: SQL): Promise<void> {
  const waiting = rowsOf<
    Pick<WaitingRow, "id" | "grade" | "input_id" | "held">
  >(
    await tx.execute(sql`
      SELECT j.id, j.grade, j.input_id, ${heldInput}
      FROM conversation_judgments j
      WHERE j.outcome IS NULL AND ${covered}
      ORDER BY j.id`),
  );
  for (const row of waiting) {
    await dropReply(tx, row, {
      outcome: "not_called",
      reason: "model_unavailable",
    });
  }
  const owed = rowsOf<{ input_id: string }>(
    await tx.execute(sql`
      SELECT j.input_id::text AS input_id FROM conversation_judgments j
      WHERE j.answer_due_at IS NOT NULL AND j.outcome IS NOT NULL
        AND j.grade <> 'm1_to_task' AND j.input_id IS NOT NULL
        AND ${covered}
      ORDER BY j.input_id`),
  );
  await dropBufferedInputs(
    tx,
    owed.map((row) => row.input_id),
  );
  // Of those not due, only one Slack could still be given: past
  // ANSWER_RESUME_MS nothing starts or sends it.
  await tx.execute(sql`
    UPDATE conversation_judgments j
    SET answer_resume = 'stopped', answer_due_at = NULL,
      answer = CASE WHEN j.turn_id IS NULL THEN 'not_started' ELSE j.answer END,
      input_id = CASE WHEN j.answer_due_at IS NULL OR j.grade = 'm1_to_task'
        THEN j.input_id END
    WHERE j.target_ts IS NOT NULL
      AND (j.answer IS NULL OR j.answer = 'replied')
      AND j.answer_resume IS DISTINCT FROM 'unconfirmed'
      AND (j.answer_due_at IS NOT NULL
        OR j.judged_at > now() - ${secs(ANSWER_RESUME_MS)}
          -- A shadow's judgment answers nothing.
          AND (j.turn_id IS NOT NULL OR EXISTS (SELECT 1 FROM agents a
            WHERE a.id = j.agent_id AND a.conversation_rollout = 'on')))
      AND NOT EXISTS (SELECT 1 FROM slack_outbox o
        WHERE o.dedupe_key = ${replyKeyOf(sql`j.turn_id`)}
          AND o.status = 'sent')
      AND ${covered}`);
}

/**
 * Takes the lock the channel's batches are closed under: an engaged reply's
 * claim counts in the window a batch reads.
 */
async function lockChannelWindow(
  tx: Database,
  row: Pick<WaitingRow, "agent_id" | "slack_team_id" | "slack_channel_id">,
) {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('judgment_batch'), hashtext(${`${row.agent_id}:${row.slack_team_id}:${row.slack_channel_id}`}::text))`,
  );
}

/** A summary write that found the channel deleted, to roll it back. */
const channelGone = new TxSignal("channel_gone");

/** A late judge's write whose claim is no longer the row's, to roll it back. */
const claimGone = new TxSignal("claim_gone");

/**
 * Whether no agent's binding of the channel is gone; read with the summary's
 * row held, after any channel delete that took it first has ended.
 */
async function channelThere(
  tx: Database,
  place: Pick<M1Place, "workspaceId" | "teamId" | "channelId">,
): Promise<boolean> {
  return (
    rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM surface_bindings b
        JOIN slack_installations i ON i.id = b.installation_id
        WHERE b.workspace_id = ${place.workspaceId}::uuid
          AND b.surface = 'slack' AND i.team_id = ${place.teamId}
          AND b.external_surface_id = ${place.channelId}
          AND b.revoked_at IS NULL AND b.status = 'gone'
        LIMIT 1`),
    ).length === 0
  );
}

/**
 * M1's judgment records over PostgreSQL. A record holds Slack ts, codes and
 * ids; a held reply's text goes once it is judged or given up, but a reply
 * of work going on keeps its row for the turn that takes it.
 */
export function createPostgresM1JudgmentStore(db: Database): M1JudgmentStore {
  // The claimed replies of the reply's thread: one judge judges them in turn.
  const claimedThreadOf = (reply: string) => sql`
    j.outcome IS NULL AND j.claimed_at IS NOT NULL
    AND j.agent_id = (SELECT agent_id FROM conversation_judgments
      WHERE id = ${reply}::uuid)
    AND (j.id = ${reply}::uuid OR j.input_id IN (
      SELECT thread_input.id FROM conversation_inputs thread_input
      WHERE thread_input.topic_id = (
        SELECT reply_input.topic_id
        FROM conversation_judgments reply_judgment
        JOIN conversation_inputs reply_input
          ON reply_input.id = reply_judgment.input_id
        WHERE reply_judgment.id = ${reply}::uuid)))`;
  return {
    gateOpen: (place) => gateOpenIn(db, place, false),

    async waiting(on, until) {
      await db.transaction(async (tx) => {
        if ("batch" in on) {
          await batchWaitingUntil(tx, on.batch, stamp(until));
        } else {
          await tx.execute(sql`
            UPDATE conversation_judgments j
            SET waiting_until = ${stamp(until)}
            WHERE ${claimedThreadOf(on.reply)}`);
        }
        await tellPlaceFreed(tx);
      });
    },

    async waited(on, line = {}) {
      const at = line.now === undefined ? sql`now()` : stamp(line.now);
      // What it holds, given back till `until`; null: taken back. A batch
      // taken back keeps the time it was, which its judge's deadline is
      // counted from; a thread's replies keep their claim's.
      const giveBack = async (tx: Database, until: SQL | null) => {
        if ("batch" in on) {
          await batchWaitingUntil(tx, on.batch, until ?? at);
          return;
        }
        await tx.execute(sql`
          UPDATE conversation_judgments j
          SET waiting_until = ${until ?? sql`NULL`}
          WHERE ${claimedThreadOf(on.reply)}`);
      };
      // The thread's other claimed replies of one that ends without its
      // retry wait unclaimed again: their claim asks for the thread anew,
      // and reads what was said meanwhile.
      const unclaimRest = async (tx: Database) => {
        if ("batch" in on) return;
        await tx.execute(sql`
          UPDATE conversation_judgments j
          SET claimed_at = NULL, waiting_until = NULL
          WHERE ${claimedThreadOf(on.reply)} AND j.id <> ${on.reply}::uuid`);
      };
      return db.transaction(async (tx) => {
        if ("reply" in on) {
          const [thread] = rowsOf<{ topic_id: string | null }>(
            await tx.execute(sql`
              SELECT i.topic_id::text AS topic_id
              FROM conversation_judgments j
              JOIN conversation_inputs i ON i.id = j.input_id
              WHERE j.id = ${on.reply}::uuid`),
          );
          if (thread?.topic_id != null) {
            // Under the topic's lock a lease takes: one handed out since is
            // seen here, and the thread taken back is seen by the next lease.
            // Claimed, the thread had no turn out: one out still or ended
            // since the claim was handed out while it waited, and read the
            // thread as the judgment's context no longer does.
            await lockTurnTopic(tx, thread.topic_id);
            const [turn] = rowsOf<{ out: boolean }>(
              await tx.execute(sql`
                SELECT ${turnOutOnTopicSince(
                  sql`${thread.topic_id}::uuid`,
                  sql`(SELECT claimed_at FROM conversation_judgments
                    WHERE id = ${on.reply}::uuid)`,
                )} AS out`),
            );
            if (turn?.out === true) {
              // It holds nothing more, till its judge's deadline, by when
              // it has ended: it makes no other call.
              await unclaimRest(tx);
              await giveBack(
                tx,
                sql`j.claimed_at + ${secs(JUDGMENT_BATCH_DEADLINE_MS)}`,
              );
              await tellPlaceFreed(tx);
              return false;
            }
          }
        }
        await giveBack(tx, null);
        return true;
      });
    },

    async dropCaughtUp(batch, posts, options = {}) {
      if (posts.length === 0) return 0;
      return db.transaction(async (tx) => {
        if (!(await gateOpenIn(tx, batch, true))) return 0;
        // Only rows the batch still holds: one moved since is not its own.
        const held = rowsOf<{ id: string }>(
          await tx.execute(sql`
            SELECT id FROM conversation_inputs
            WHERE judgment_batch_id = ${batch.id}::uuid
              AND id IN (${sql.join(
                posts.map((post) => sql`${post}::uuid`),
                sql`, `,
              )})`),
        );
        const drop =
          options.unjudged === true ? dropUnjudgedInputs : dropBufferedInputs;
        return drop(
          tx,
          held.map((row) => row.id),
        );
      });
    },

    async writeSummaryLine(batch, line) {
      try {
        return await db.transaction(async (tx) => {
          // Locks: the sources' marks, this agent's binding (the gate), the
          // summary's row, as a record takes the marks, then the gate, and a
          // channel delete its binding, then the summary's row. A delete of
          // any agent's, committed first, keeps the summary gone: its binding
          // is read with the row held, after that delete ends.
          const written = await appendChannelSummaryLines(tx, {
            gateOpen: () => gateOpenIn(tx, batch, true),
            channelThere: () => channelThere(tx, batch),
            place: {
              workspaceId: batch.workspaceId,
              teamId: batch.teamId,
              channelId: batch.channelId,
            },
            expectedVersion: line.expectedVersion,
            agentId: batch.agentId,
            lines: [{ text: line.text, sources: line.sources }],
          });
          if (written.outcome === "channel_gone") throw channelGone.abort();
          return written;
        });
      } catch (error) {
        // Rolled back, the summary row it made goes too.
        if (channelGone.caught(error)) {
          return { outcome: "channel_gone" as const };
        }
        throw error;
      }
    },

    async recordBatch(batch, record, judged, options = {}) {
      return db.transaction(async (tx) => {
        const voided = await voidedBy(
          tx,
          batch,
          record,
          judged.map((post) => ({
            ts: post.ts,
            editMark: post.editMark,
            buffered: { inputId: post.inputId, body: post.body },
          })),
          (options.readAt ?? batch.readAt) === undefined
            ? sql`(SELECT closed_at FROM judgment_batches WHERE id = ${batch.id}::uuid)`
            : sql`${options.readAt ?? batch.readAt}::timestamptz`,
        );
        if (!(await gateOpenIn(tx, batch, true))) {
          return { outcome: "closed" };
        }
        if (voided !== null) {
          // The call's row, linked by its key; no decision, no place.
          await tx.execute(sql`
            INSERT INTO conversation_judgments (
              id, workspace_id, agent_id, conversation_id, grade,
              slack_team_id, slack_channel_id, refs, judgment_batch_id,
              release_id, call_key, attempts, prompt_version, outcome,
              reason, judged_at
            ) VALUES (
              ${randomUUID()}::uuid, ${batch.workspaceId}::uuid,
              ${batch.agentId}::uuid, ${batch.conversationId}::uuid,
              'buffer_m1', ${batch.teamId}, ${batch.channelId},
              '{}'::text[], ${batch.id}::uuid, ${record.releaseId},
              ${record.callKey}, ${record.attempts}, ${M1_PROMPT_VERSION},
              'voided', ${voided.reason}, now()
            )`);
          const left = new Set([
            ...voided.changes.deleted,
            ...voided.changes.gone,
          ]);
          const edited = new Map(
            voided.changes.edited.map((post) => [post.ts, post.body]),
          );
          // A post edited with no new text held cannot be read again.
          const remaining = judged
            .filter(
              (post) => !left.has(post.ts) && edited.get(post.ts) !== null,
            )
            .map((post) => ({
              ...post,
              body: edited.get(post.ts) ?? post.body,
              editMark: voided.changes.editMarks[post.ts] ?? null,
            }));
          if (options.final !== true) {
            return {
              outcome: "voided",
              reason: voided.reason,
              remaining,
              readAt: voided.at,
            };
          }
          // Judged once more and voided again: the batch's buffered rows go,
          // so no third call, but those it had no room for, for a later batch.
          const roomless = new Set<string>(options.left ?? []);
          const held = rowsOf<{ id: string }>(
            await tx.execute(sql`
              SELECT id FROM conversation_inputs
              WHERE judgment_batch_id = ${batch.id}::uuid
                AND buffer_expires_at IS NOT NULL`),
          );
          await dropBufferedInputs(
            tx,
            held.flatMap((row) => (roomless.has(row.id) ? [] : [row.id])),
          );
          return {
            outcome: "voided",
            reason: voided.reason,
            remaining: [],
            readAt: voided.at,
          };
        }
        const columns = verdictColumns(record);
        const judgmentId = conversationJudgmentIdSchema.parse(randomUUID());
        const owed = await owedAnswer(
          tx,
          batch.agentId,
          columns.target,
          judged,
        );
        // Let go of while it was judged, by an emergency stop or a channel no
        // longer heard: not answered, though the gate is open again.
        if (owed !== undefined) {
          const held = rowsOf(
            await tx.execute(sql`
              SELECT 1 FROM conversation_inputs
              WHERE id = ${owed}::uuid AND buffer_expires_at IS NOT NULL`),
          );
          if (held.length === 0) return { outcome: "closed" };
        }
        await tx.execute(sql`
          INSERT INTO conversation_judgments (
            id, workspace_id, agent_id, conversation_id, grade,
            slack_team_id, slack_channel_id, refs, sources,
            judgment_batch_id, release_id, call_key, attempts,
            prompt_version, outcome, decision, reason, summary, target_ts,
            input_id, answer_due_at, judged_at
          ) VALUES (
            ${judgmentId}::uuid, ${batch.workspaceId}::uuid,
            ${batch.agentId}::uuid, ${batch.conversationId}::uuid,
            'buffer_m1', ${batch.teamId}, ${batch.channelId},
            ${textArray(record.refs)}, ${columns.sources}::jsonb,
            ${batch.id}::uuid, ${record.releaseId}, ${record.callKey},
            ${record.attempts}, ${M1_PROMPT_VERSION}, ${columns.outcome},
            ${columns.decision}, ${columns.reason}, ${record.summary},
            ${columns.target}, ${owed ?? null}::uuid, ${answerDue(owed)}, now()
          )`);
        await dropBufferedInputs(
          tx,
          judged.flatMap((post) =>
            post.inputId === owed ? [] : [post.inputId],
          ),
        );
        return { outcome: "written", judgmentId };
      });
    },

    async claimReplies(options = {}) {
      const at =
        options.now === undefined
          ? sql`now()`
          : sql`${options.now.toISOString()}::timestamptz`;
      // A reply of work going on unjudged past the buffer's time, or one
      // taken by a judge that died: given up, as a buffered message expires
      // unjudged. A person's reply in a thread the agent took part in is
      // never given up: its dead judge's claim is let go, as a judge that
      // waited it out lets it go, and it waits at its place in line.
      const lapsed = rowsOf<
        Pick<WaitingRow, "id" | "grade" | "input_id" | "held"> & {
          fresh: boolean;
        }
      >(
        await db.execute(sql`
          SELECT id, grade, input_id, ${heldInput}, ${replyFresh(at)} AS fresh
          FROM conversation_judgments j
          WHERE outcome IS NULL
            AND (NOT ${replyFresh(at)}
              OR claimed_at <= ${at} - ${secs(JUDGMENT_BATCH_DEADLINE_MS)})
          ORDER BY created_at
          LIMIT 100`),
      );
      for (const row of lapsed) {
        if (row.grade === "m1_to_task") {
          await db.transaction((tx) =>
            dropReply(tx, row, { outcome: "failed", reason: "timed_out" }),
          );
          continue;
        }
        if (!row.fresh) {
          // Judged again too late: its record stays and says so.
          await db.transaction(async (tx) => {
            if (row.input_id !== null) {
              await dropBufferedInputs(tx, [row.input_id]);
            }
            await tx.execute(sql`
              UPDATE conversation_judgments SET outcome = 'failed',
                decision = 'quiet', reason = 'timed_out', judged_at = now(),
                answer_due_at = NULL, answer_resume = 'too_late'
              WHERE id = ${row.id}::uuid AND outcome IS NULL`);
          });
          continue;
        }
        // Judged again under the row's own condition: a judge that wrote
        // since keeps it.
        await db.execute(sql`
          UPDATE conversation_judgments
          SET claimed_at = NULL, waiting_until = NULL
          WHERE id = ${row.id}::uuid AND outcome IS NULL
            AND claimed_at <= ${at} - ${secs(JUDGMENT_BATCH_DEADLINE_MS)}`);
      }
      const skip = options.skip ?? [];
      const skipped =
        skip.length === 0
          ? sql``
          : sql`AND (j.agent_id, j.slack_team_id, j.slack_channel_id) NOT IN (${sql.join(
              skip.map(
                (channel) =>
                  sql`(${channel.agentId}::uuid, ${channel.teamId}, ${channel.channelId})`,
              ),
              sql`, `,
            )})`;
      // A released reply keeps its place in line (created_at), taken no
      // sooner than the provider's wait it was in ends.
      const waiting = sql`j.outcome IS NULL AND j.claimed_at IS NULL
        AND ${replyFresh(at)}
        AND (j.waiting_until IS NULL OR j.waiting_until <= ${at})`;
      for (;;) {
        // A thread's waiting replies taken together in one transaction;
        // every `m1_engaged` one is judged, however many the channel had in
        // the hour.
        const taken = await db.transaction(async (tx) => {
          // The first waiting reply of its thread: one with an earlier reply
          // still open, taken or not, is that one's judge's to take. A
          // thread whose turn is out waits for that turn's end: a topic
          // takes one call at a time, and the judgment's would be refused
          // beside the turn's, or the turn's next one beside it.
          const [head] = rowsOf<WaitingRow>(
            await tx.execute(sql`
              SELECT j.id, j.workspace_id, j.agent_id, j.conversation_id,
                j.grade, j.slack_team_id, j.slack_channel_id, j.input_id,
                j.refs, ${heldInput}
              FROM conversation_judgments j
              WHERE ${waiting} ${skipped}
                AND NOT EXISTS (
                  SELECT 1 FROM conversation_judgments o
                  JOIN conversation_inputs oi ON oi.id = o.input_id
                  JOIN conversation_inputs ji ON ji.id = j.input_id
                  WHERE o.outcome IS NULL AND o.agent_id = j.agent_id
                    AND oi.topic_id = ji.topic_id
                    AND (o.created_at, o.id) < (j.created_at, j.id))
                AND NOT EXISTS (
                  SELECT 1 FROM conversation_inputs ti
                  WHERE ti.id = j.input_id
                    AND ${turnOutOnTopic(sql`ti.topic_id`, at)})
              ORDER BY j.created_at, j.id
              LIMIT 1
              FOR UPDATE OF j SKIP LOCKED`),
          );
          if (head === undefined) return null;
          const rest: WaitingRow[] = [];
          if (head.input_id !== null) {
            // Asked again under the topic's lock, which a lease of its turn
            // holds: one handed out since the list was read is seen here,
            // and this claim is seen by the next lease.
            const [topic] = rowsOf<{ topic_id: string }>(
              await tx.execute(sql`
                SELECT topic_id::text AS topic_id FROM conversation_inputs
                WHERE id = ${head.input_id}::uuid`),
            );
            if (topic !== undefined) {
              await lockTurnTopic(tx, topic.topic_id);
              const [turn] = rowsOf<{ out: boolean }>(
                await tx.execute(sql`
                  SELECT ${turnOutOnTopic(sql`${topic.topic_id}::uuid`, at)} AS out`),
              );
              if (turn?.out === true) return null;
            }
            const inThread = sql`${waiting} AND j.id <> ${head.id}::uuid
              AND j.agent_id = ${head.agent_id}::uuid
              AND ji.topic_id = (
                SELECT topic_id FROM conversation_inputs
                WHERE id = ${head.input_id}::uuid)`;
            const ordered = rowsOf<Pick<WaitingRow, "id">>(
              await tx.execute(sql`
                SELECT j.id
                FROM conversation_judgments j
                JOIN conversation_inputs ji ON ji.id = j.input_id
                WHERE ${inThread}
                ORDER BY j.created_at, j.id`),
            );
            const locked = new Map(
              rowsOf<WaitingRow>(
                await tx.execute(sql`
                  SELECT j.id, j.workspace_id, j.agent_id,
                    j.conversation_id, j.grade, j.slack_team_id,
                    j.slack_channel_id, j.input_id, j.refs, ${heldInput}
                  FROM conversation_judgments j
                  JOIN conversation_inputs ji ON ji.id = j.input_id
                  WHERE ${inThread}
                  ORDER BY j.created_at, j.id
                  FOR UPDATE OF j SKIP LOCKED`),
              ).map((row) => [row.id, row]),
            );
            // A reply locked elsewhere ends the take: the replies after it
            // would be judged before it.
            for (const { id } of ordered) {
              const row = locked.get(id);
              if (row === undefined) break;
              rest.push(row);
            }
          }
          const thread = [head, ...rest];
          // A person's reply is judged whatever the channel's window holds;
          // it only counts there, against the overheard batches.
          for (const row of thread) {
            if (row.grade === "m1_engaged") await lockChannelWindow(tx, row);
            await tx.execute(sql`
              UPDATE conversation_judgments
              SET claimed_at = ${at}, waiting_until = NULL
              WHERE id = ${row.id}::uuid`);
          }
          return thread;
        });
        if (taken === null) return [];
        const claims: ClaimedReplyJudgment[] = [];
        for (const row of taken) {
          const inputId = row.input_id;
          const ts = row.refs[0];
          const [post] =
            inputId === null
              ? []
              : rowsOf<{
                  topic_id: ConversationTopicId;
                  received_at: Date | string;
                  body: string | null;
                  edit_mark: string | null;
                  fresh_till: Date | string | null;
                  claim: string | null;
                  unread: UnreadJudgment | null;
                  replier: string | null;
                  called: boolean;
                  bot_user_ids: string[];
                }>(
                  await db.execute(sql`
                  SELECT i.topic_id, i.received_at,
                    COALESCE(i.body, t.message) AS body,
                    CASE WHEN i.requester_kind = 'slack_user'
                      THEN i.requester_id END AS replier,
                    ARRAY(
                      SELECT n.external_principal_id FROM agent_identities n
                      JOIN slack_installations s ON s.id = n.installation_id
                      WHERE n.agent_id = i.agent_id
                        AND n.workspace_id = i.workspace_id
                        AND n.provider = 'slack_bot' AND n.status = 'active'
                        AND s.team_id = i.slack_team_id) AS bot_user_ids,
                    -- A mention of the agent in the thread before the reply.
                    ${threadEngagedBefore(
                      {
                        workspaceId: sql`i.workspace_id`,
                        agentId: sql`i.agent_id`,
                        teamId: sql`i.slack_team_id`,
                        channelId: sql`i.slack_channel_id`,
                        threadTs: sql`(SELECT tp.slack_thread_ts
                          FROM conversation_topics tp WHERE tp.id = i.topic_id)`,
                        ts: sql`i.slack_ts`,
                      },
                      sql`e.kind = 'mention'`,
                    )} AS called,
                    -- When a later claim's look gives the reply up: as long
                    -- as it is fresh, or its judge is taken to have died.
                    (SELECT least(${replyFreshTill()},
                        j.claimed_at + ${secs(JUDGMENT_BATCH_DEADLINE_MS)})
                      FROM conversation_judgments j
                      WHERE j.id = ${row.id}::uuid) AS fresh_till,
                    -- Which claim this is, for the write that ends it.
                    (SELECT j.claimed_at::text FROM conversation_judgments j
                      WHERE j.id = ${row.id}::uuid) AS claim,
                    (SELECT jsonb_build_object('sources', j.sources,
                        'release_id', j.release_id, 'call_key', j.call_key,
                        'attempts', j.attempts)
                      FROM conversation_judgments j
                      WHERE j.id = ${row.id}::uuid
                        AND j.sources IS NOT NULL) AS unread,
                    -- In one snapshot with the text, for the write's check.
                    (SELECT m.marked_at::text FROM edited_sources m
                      WHERE m.workspace_id = i.workspace_id
                        AND m.team_id = i.slack_team_id
                        AND m.channel_id = i.slack_channel_id
                        AND m.ts = i.slack_ts) AS edit_mark
                  FROM conversation_inputs i
                  ${joinTurn("LEFT JOIN", "t", "i.turn_id")}
                  WHERE i.id = ${inputId}::uuid`),
                );
          if (
            inputId === null ||
            ts === undefined ||
            post === undefined ||
            post.body === null
          ) {
            // Its input went (a delete, an admin's): nothing left to judge.
            await db.transaction((tx) =>
              dropReply(tx, row, {
                outcome: "failed",
                reason: "provider_error",
              }),
            );
            continue;
          }
          // Calls of an earlier judgment of it that waited out its claim.
          const lastAttempt = await lastAttemptOfKeys(db, {
            agentId: row.agent_id,
            callKeys: [m1CallKey(inputId), m1CallKey(inputId, true)],
          });
          const claimed: ClaimedReplyJudgment = {
            id: row.id,
            held: row.held,
            called: post.called,
            botUserIds: post.bot_user_ids,
            freshTill: new Date(post.fresh_till ?? 0),
            ...(post.claim === null ? {} : { claim: post.claim }),
            ...(post.replier === null ? {} : { replier: post.replier }),
            ...(lastAttempt === 0 ? {} : { lastAttempt }),
            ...(post.unread === null ||
            post.unread.sources.edit_mark !== post.edit_mark
              ? {}
              : { unread: unreadRecord(ts, post.unread) }),
            // Before the judgment reads its context.
            readAt: await channelMarksSettledAt(db, {
              workspaceId: row.workspace_id,
              teamId: row.slack_team_id,
              channelId: row.slack_channel_id,
            }),
            subject: {
              grade: row.grade,
              workspaceId: row.workspace_id,
              agentId: row.agent_id,
              conversationId: row.conversation_id,
              teamId: row.slack_team_id,
              channelId: row.slack_channel_id,
              topicId: post.topic_id,
              key: inputId,
              posts: [
                {
                  inputId,
                  ts,
                  body: post.body,
                  receivedAt: new Date(post.received_at),
                  editMark: post.edit_mark,
                  sources: [
                    {
                      inputId,
                      place: {
                        teamId: row.slack_team_id,
                        channelId: row.slack_channel_id,
                        ts,
                      },
                    },
                  ],
                },
              ],
            },
          };
          claims.push(claimed);
        }
        if (claims.length > 0) return claims;
      }
    },

    async answerStarted(id) {
      await unlessResumedElsewhere(db, (tx) => answerStarted(tx, id));
    },

    async resumeAnswers(options = {}) {
      const at = options.now === undefined ? sql`now()` : stamp(options.now);
      return resumeAnswers(db, at);
    },

    heldWorkClosed: (id) => heldWorkClosed(db, id),

    async keepUnread(id, record, editMark) {
      const { sources } = record;
      const kept: UnreadJudgment["sources"] = {
        ...(storedSourceSet({
          direct: sources.keys,
          inherited: [],
          overflow: sources.overflow,
        }) ?? { direct: [], inherited: [] }),
        edit_mark: editMark,
      };
      await db.execute(sql`
        UPDATE conversation_judgments
        SET sources = ${JSON.stringify(kept)}::jsonb,
          release_id = ${record.releaseId}, call_key = ${record.callKey},
          attempts = ${record.attempts}
        WHERE id = ${id}::uuid AND outcome IS NULL`);
    },

    async finishReply(id, record, options = {}) {
      const [row] = rowsOf<WaitingRow>(
        await db.execute(sql`
          SELECT id, workspace_id, agent_id, grade, slack_team_id,
            slack_channel_id, input_id, refs, ${heldInput}
          FROM conversation_judgments j
          WHERE id = ${id}::uuid AND outcome IS NULL`),
      );
      // The other claimed replies of the thread of a reply waited out,
      // which its judge leaves unjudged, wait unclaimed again.
      const unclaimRest = async (tx: Database) => {
        const thread = options.waitedOut;
        if (thread === undefined || thread.topicId === null) return;
        await tx.execute(sql`
          UPDATE conversation_judgments j
          SET claimed_at = NULL, waiting_until = NULL
          WHERE j.outcome IS NULL AND j.claimed_at IS NOT NULL
            AND j.agent_id = ${thread.agentId}::uuid AND j.id <> ${id}::uuid
            AND j.input_id IN (
              SELECT thread_input.id FROM conversation_inputs thread_input
              WHERE thread_input.topic_id = ${thread.topicId}::uuid)`);
      };
      if (row === undefined) {
        // Given up already, by a claim's look at the same moment.
        await unclaimRest(db);
        return "dropped";
      }
      const place = {
        workspaceId: row.workspace_id,
        agentId: row.agent_id,
        teamId: row.slack_team_id,
        channelId: row.slack_channel_id,
      };
      // A judge's late write, its claim let go since (a dead judge's, as a
      // claim's look takes it) and maybe taken by another: it writes nothing
      // and touches nothing, the claim's now is the one that judges. Each
      // write of the row holds only under the judge's claim and undoes the
      // whole transaction when none matched. Compared in the write, which a
      // claim committed meanwhile is rechecked against, not under a lock
      // taken first: the row's lock comes last, after the marks, the agent
      // and the buffered input, as a delete and the switch's lowering go.
      const mine =
        options.claim === undefined
          ? sql.empty()
          : options.letGo === true
            ? sql`AND (claimed_at IS NULL OR claimed_at::text = ${options.claim})`
            : sql`AND claimed_at::text = ${options.claim}`;
      const stillMine = (wrote: boolean) => {
        if (!wrote && options.claim !== undefined) throw claimGone.abort();
        return wrote;
      };
      try {
        return await db.transaction(async (tx) => {
          // However it ends, the reply's judgment gives its thread's call
          // place back.
          await tellPlaceFreed(tx);
          const [ts] = row.refs;
          const { read } = options;
          // A held reply's text is in the buffer; a bound one's is kept
          // nowhere past its turn, so any edit mark changed it.
          const voided =
            record === null || ts === undefined
              ? null
              : await voidedBy(
                  tx,
                  place,
                  record,
                  [
                    {
                      ts,
                      editMark: read?.editMark ?? null,
                      buffered:
                        row.held && read !== undefined
                          ? { inputId: row.input_id, body: read.body }
                          : null,
                    },
                  ],
                  options.readAt === undefined
                    ? sql`(SELECT claimed_at FROM conversation_judgments WHERE id = ${id}::uuid)`
                    : sql`${options.readAt}::timestamptz`,
                );
          if (
            record === null &&
            options.waitedOut !== undefined &&
            row.grade !== "m1_to_task"
          ) {
            // A person's reply in a thread the agent took part in is never
            // given up for its age: unclaimed at its place in line, its text
            // kept, nothing recorded.
            const until = options.waitedOut.askAgainAt;
            stillMine(
              rowsOf(
                await tx.execute(sql`
                UPDATE conversation_judgments
                SET claimed_at = NULL,
                  waiting_until = ${until === undefined ? sql`NULL` : stamp(until)}
                WHERE id = ${id}::uuid AND outcome IS NULL ${mine}
                RETURNING id`),
              ).length > 0,
            );
            await unclaimRest(tx);
            return "released";
          }
          if (record === null && options.waitedOut !== undefined) {
            // Given up as a reply never claimed in time is, its judgment rows
            // locked after its text, as every drop locks them.
            stillMine(
              await dropReply(
                tx,
                row,
                { outcome: "failed", reason: "timed_out" },
                mine,
              ),
            );
            await unclaimRest(tx);
            return "dropped";
          }
          if (record === null) {
            stillMine(
              await dropReply(
                tx,
                row,
                { outcome: "failed", reason: "provider_error" },
                mine,
              ),
            );
            return "dropped";
          }
          if (!(await gateOpenIn(tx, place, true))) {
            stillMine(
              await dropReply(
                tx,
                row,
                { outcome: "not_called", reason: "model_unavailable" },
                mine,
              ),
            );
            return "dropped";
          }
          if (voided !== null) {
            // A held reply still there is judged once more: on the buffer's new
            // text when it was edited, else on the text read when only its
            // context went. A bound reply's is not, but a held reply of work
            // going on is judged once more too, its wait still counted from its
            // hold; voided again, it could not be judged and its work takes it,
            // its record kept.
            const [edit] = voided.changes.edited;
            const replyLeft =
              voided.changes.deleted.length > 0 ||
              voided.changes.gone.length > 0;
            const body = edit === undefined ? (read?.body ?? null) : edit.body;
            const rejudge =
              (ownsHeldText(row) || heldForWork(row)) &&
              !replyLeft &&
              options.final !== true &&
              body !== null
                ? {
                    body,
                    editMark: voided.changes.editMarks[ts ?? ""] ?? null,
                    readAt: voided.at,
                  }
                : null;
            // A reply of work going on keeps its record unless deleted, its
            // row evicted while judged or not: dropped, it would be held again.
            if (
              rejudge !== null ||
              (keepsWorkRecord(row) && voided.changes.deleted.length === 0)
            ) {
              // The voided call's row beside the reply's, which waits for its
              // judgment again; read under the reply row's lock.
              stillMine(
                rowsOf(
                  await tx.execute(sql`
              INSERT INTO conversation_judgments (
                id, workspace_id, agent_id, conversation_id, grade,
                slack_team_id, slack_channel_id, refs, release_id, call_key,
                attempts, prompt_version, outcome, reason, rule_decision,
                rule_reason, claimed_at, created_at, judged_at
              )
              SELECT ${randomUUID()}::uuid, workspace_id, agent_id,
                conversation_id, grade, slack_team_id, slack_channel_id,
                '{}'::text[], ${record.releaseId}, ${record.callKey},
                ${record.attempts}, prompt_version, 'voided',
                ${voided.reason}, rule_decision, rule_reason, claimed_at,
                created_at, now()
              FROM conversation_judgments
              WHERE id = ${id}::uuid AND outcome IS NULL ${mine}
              FOR UPDATE
              RETURNING id`),
                ).length > 0,
              );
              if (rejudge === null) {
                await tx.execute(sql`
                UPDATE conversation_judgments SET outcome = 'failed',
                  decision = 'quiet', reason = 'provider_error',
                  judged_at = clock_timestamp()
                WHERE id = ${id}::uuid AND outcome IS NULL`);
              } else {
                // What `keepUnread` kept was of the text as it was.
                await tx.execute(sql`
                UPDATE conversation_judgments SET sources = NULL
                WHERE id = ${id}::uuid AND outcome IS NULL`);
              }
              return { voided: voided.reason, rejudge };
            }
            if (ownsHeldText(row) && row.input_id !== null) {
              await dropBufferedInputs(tx, [row.input_id]);
            }
            stillMine(
              rowsOf(
                await tx.execute(sql`
                UPDATE conversation_judgments SET
                  refs = '{}'::text[], sources = NULL, input_id = NULL,
                  release_id = ${record.releaseId}, call_key = ${record.callKey},
                  attempts = ${record.attempts}, outcome = 'voided',
                  decision = NULL, reason = ${voided.reason}, judged_at = now()
                WHERE id = ${id}::uuid AND outcome IS NULL ${mine}
                RETURNING id`),
              ).length > 0,
            );
            return { voided: voided.reason, rejudge: null };
          }
          const columns = verdictColumns(record);
          // A held reply's speak answers the reply itself; one that only asks
          // (`btw`) goes to its work when no turn answers it.
          const owed =
            row.held && row.input_id !== null && columns.taskReplyKind !== "btw"
              ? await owedAnswer(tx, row.agent_id, columns.target, [
                  { inputId: row.input_id, ts: columns.target ?? "" },
                ])
              : undefined;
          if (
            ownsHeldText(row) &&
            row.input_id !== null &&
            owed === undefined
          ) {
            await dropBufferedInputs(tx, [row.input_id]);
          }
          const written = rowsOf(
            await tx.execute(sql`
            UPDATE conversation_judgments SET
              refs = ${textArray(record.refs)},
              sources = ${columns.sources}::jsonb,
              release_id = ${record.releaseId}, call_key = ${record.callKey},
              attempts = ${record.attempts}, outcome = ${columns.outcome},
              decision = ${columns.decision}, reason = ${columns.reason},
              -- When it was written, not when its wait for locks began: a
              -- reply of work going on keeps a quiet only within its wait.
              target_ts = ${columns.target},
              task_reply_kind = ${columns.taskReplyKind},
              answer_due_at = ${answerDue(owed)},
              judged_at = clock_timestamp()
            WHERE id = ${id}::uuid AND outcome IS NULL ${mine}
            RETURNING id`),
          );
          return stillMine(written.length > 0) ? "written" : "dropped";
        });
      } catch (error) {
        if (!claimGone.caught(error)) throw error;
        const [still] = rowsOf(
          await db.execute(sql`
            SELECT 1 FROM conversation_judgments
            WHERE id = ${id}::uuid AND outcome IS NULL`),
        );
        return still === undefined ? "dropped" : "released";
      }
    },
  };
}

/**
 * What came of a reply judged as starting its thread's proposal, on its
 * record: written once, so a pass that runs again changes nothing.
 */
export async function recordProposalStart(
  db: Database,
  judgmentId: ConversationJudgmentId,
  result: TaskProposalStartResult,
): Promise<void> {
  await db.execute(sql`
    UPDATE conversation_judgments SET start_result = ${result}
    WHERE id = ${judgmentId}::uuid AND task_reply_kind = 'start'
      AND start_result IS NULL`);
}

/**
 * What became of M1's judgments that spoke, on their records: each written
 * once, so a pass that runs again changes nothing.
 */
export function createPostgresJudgmentAnswers(
  db: Database,
): JudgmentAnswerStore {
  return {
    async notStarted(judgmentId, answer) {
      await db.execute(sql`
        UPDATE conversation_judgments SET answer = ${answer}
        WHERE id = ${judgmentId}::uuid AND target_ts IS NOT NULL
          AND turn_id IS NULL AND answer IS NULL`);
    },

    async ended(turnId, stale) {
      // Written and never queued: its writer died in between, so its answer
      // never started, and its judgment goes on with it (`resumeAnswers`).
      const lost = rowsOf(
        await db.execute(sql`
          UPDATE conversation_judgments j
          SET turn_id = NULL, answer_due_at = now()
          WHERE j.turn_id = ${turnId}::uuid AND j.answer IS NULL
            AND j.answer_due_at IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM conversation_turn_queue q
              WHERE q.turn_id = j.turn_id)
          RETURNING j.id`),
      );
      if (lost.length > 0) return false;
      // Read off the ended turn: its decision, or the refusal its permit
      // kept. A turn a delete voided answered nothing. One dropped unrun
      // is counted with the write, so once.
      return db.transaction(async (tx) => {
        const [written] = rowsOf<{
          workspace_id: string;
          agent_id: string;
          slack_team_id: string;
          slack_channel_id: string;
        }>(
          await tx.execute(sql`
            UPDATE conversation_judgments j SET answer = CASE
                WHEN t.state = 'decided' AND t.decision = 'reply' THEN 'replied'
                WHEN t.state = 'decided' THEN 'no_reply'
                WHEN t.state = 'voided_by_delete' THEN 'source_deleted'
                WHEN p.refusal = 'budget' THEN 'budget_refused'
                ELSE 'no_decision'
              END
            FROM conversation_turns t
            LEFT JOIN conversation_turn_permits p ON p.turn_id = t.id
            WHERE t.id = ${turnId}::uuid AND j.turn_id = t.id
              AND t.state <> 'running' AND j.answer IS NULL
            RETURNING j.workspace_id, j.agent_id, j.slack_team_id,
              j.slack_channel_id`),
        );
        if (written === undefined) return false;
        if (stale) {
          await tallyStaleTurn(tx, {
            workspaceId: written.workspace_id,
            agentId: written.agent_id,
            teamId: written.slack_team_id,
            channelId: written.slack_channel_id,
          });
        }
        return true;
      });
    },
  };
}

/**
 * A channel summary's fold over PostgreSQL. Its write asks the folding agent's
 * gate again under the agent's row, then holds the summary's row, as a line's
 * write does; once any agent's binding of the channel is gone it writes
 * nothing.
 */
export function createPostgresSummaryFoldStore(db: Database): SummaryFoldStore {
  return createChannelSummaryFoldStore(db, {
    gateOpen: (tx, subject) => gateOpenIn(tx, subject, true),
    channelThere: (tx, subject) => channelThere(tx, subject),
  });
}
