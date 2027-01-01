import { randomUUID } from "node:crypto";
import {
  type ConversationInputId,
  type ConversationJudgmentId,
  type ConversationTurnId,
  formatSurfaceRef,
  receiptIdSchema,
} from "@werft-ai/contracts";
import type {
  BoundReplyStore,
  SurfaceInboundFence,
  TaskReply,
  TaskReplyRoute,
} from "@werft-ai/platform";
import { and, desc, eq, type SQL, sql } from "drizzle-orm";
import {
  sessionsOnlyViewedBy,
  workspaceStopHolds,
} from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import {
  codeChannelHidingOf,
  dropBufferedInputs,
  holdBufferedInput,
  JUDGMENT_BUFFER_TTL_MS,
  lockSlackSourceMark,
  postEngaged,
  sessionWorkClosed,
  threadHidingOf,
  threadWorkSession,
  withdrawUntakenTurn,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sessionLinks } from "../schema.ts";
import {
  CLOSE,
  endedByPerson,
  fromSessions,
  hiddenSession,
  lastTurnOf,
  repliedQuestion,
  sessionAdmission,
  sessionAlias,
  sessionHidingOf,
  stopKeyedAfter,
  stoppedWork,
  TERMINATE,
  waitsForPerson,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { emergencyStopHolds } from "./emergency-stop-hold.ts";
import { handedPostTaken, handedPostUnderWay } from "./handed-posts.ts";
import { showsProgressMessage } from "./link-posting.ts";
import { m1GateOpenForWrite } from "./m1-judgments.ts";
import { releaseUnusedSession } from "./unused-deletions.ts";

const secs = (ms: number) => sql`make_interval(secs => ${ms / 1000})`;

type Post = { agentId: string; teamId: string; channelId: string; ts: string };

/** The post's channel, over alias `a`. */
const atPost = (post: Post, alias: string) => {
  const a = sql.raw(alias);
  return sql`${a}.agent_id = ${post.agentId}::uuid
    AND ${a}.slack_team_id = ${post.teamId}
    AND ${a}.slack_channel_id = ${post.channelId}`;
};

/**
 * The unasked turn of the post held for its work, by the post: its held row
 * may be gone. A By The Way turn answers it only once it replied: until then
 * the post waits on it, and one that did not reply leaves it to the work.
 */
const answeredOf = (post: Post): SQL => sql`
  SELECT 1 FROM conversation_judgments j
  WHERE ${atPost(post, "j")} AND j.grade = 'm1_to_task'
    AND j.target_ts = ${post.ts} AND j.turn_id IS NOT NULL
    AND (j.task_reply_kind IS DISTINCT FROM 'btw' OR j.answer = 'replied')
  LIMIT 1`;

/** The post's `m1_to_task` records still in the buffer's time (alias `j`). */
const taskJudgmentsOf = (post: Post): SQL => sql`${atPost(post, "j")}
  AND j.grade = 'm1_to_task' AND j.refs = ARRAY[${post.ts}]::text[]
  AND j.created_at > now() - ${secs(JUDGMENT_BUFFER_TTL_MS)}`;

type Ended = {
  outcome: string | null;
  decision: string | null;
  reason: string | null;
  in_time: boolean | null;
};

/**
 * A By The Way verdict, the reply only asking (alias `j`): `turn`, the unasked
 * turn made of it; `answer`, how that turn ended, or why none was made;
 * `lapsed`, its wait has passed since it was written. Else null.
 */
const btwOf = (waitMs: number) => sql`CASE
  WHEN j.outcome = 'judged' AND j.decision = 'speak'
    AND j.task_reply_kind = 'btw'
  THEN jsonb_build_object(
    'turn', j.turn_id, 'answer', j.answer,
    'lapsed', j.judged_at <= now() - ${secs(waitMs)}) END`;

type Btw = {
  turn: ConversationTurnId | null;
  answer: string | null;
  lapsed: boolean;
} | null;

/**
 * Where a By The Way reply goes: it waits for the unasked turn its verdict
 * makes, which answers it in place of the work, then for that turn's end. A
 * turn not made, or not taken by a runtime within the wait, leaves it to the
 * work, as an unsure verdict would; the turn is then kept from any runtime, so
 * the post never has two answers. So does a turn that ended with no reply: it
 * failed, or chose not to reply to a mention. Undefined: not By The Way.
 */
async function btwRoute(
  tx: Database,
  btw: Btw,
  mentioned: boolean,
  session: TaskReplyRoute,
): Promise<TaskReplyRoute | undefined> {
  if (btw === null) return undefined;
  if (btw.answer !== null) {
    const answered =
      btw.answer === "replied" || (btw.answer === "no_reply" && !mentioned);
    return answered ? "quiet" : session;
  }
  if (btw.turn === null) return btw.lapsed ? session : "waiting";
  if (!btw.lapsed) return "answering";
  return (await withdrawUntakenTurn(tx, btw.turn)) === "withdrawn"
    ? session
    : "answering";
}

/**
 * The Slack ts of the latest stop word of the reply's channel written after
 * it whose stop of the session ran: the stop cancelled the input queued then
 * (its writer's alone, when they may not control the session), which the
 * reply, waiting on its By The Way turn, would have been. Null for none.
 */
const stoppedAfter = (tx: Database, reply: TaskReply) =>
  stopKeyedAfter(tx, {
    sessionId: reply.sessionId,
    keyPrefix: reply.stopKeyPrefix,
    after: reply.ts,
    writer: reply,
  });

/**
 * Ends a waiting record unjudged and keeps it (alias `j`), so its post is
 * not held again: a retry after the work failed to take it finds it held
 * once, and a judge finds nothing left to judge.
 */
const endUnjudged = (where: SQL) => sql`
  UPDATE conversation_judgments j SET outcome = 'failed', decision = 'quiet',
    reason = 'provider_error', judged_at = clock_timestamp()
  WHERE ${where} AND j.outcome IS NULL`;

/**
 * Only a judgment that kept quiet within the wait, the model's or for the
 * other agents it names alone, keeps the reply from its work: a verdict past
 * it, or any other, is the work's.
 */
const keptQuiet = (ended: Ended) =>
  (ended.outcome === "judged" || ended.reason === "addressed_to_other_agent") &&
  ended.decision === "quiet" &&
  ended.in_time === true;

/** Holds the inbox row as its completion does; false: the claim is lost. */
async function claimHeld(tx: Database, fence: SurfaceInboundFence) {
  const rows = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM slack_inbound_events
      WHERE id = ${fence.id}::uuid AND claim_token = ${fence.claimToken}::uuid
        AND lease_expires_at > now()
      FOR UPDATE`),
  );
  return rows.length > 0;
}

/**
 * The thread's last link, as its readers find it: the open one, else the
 * newest closed one. Null when that is revoked or holds no session.
 */
async function lastLinkOf(
  db: Database,
  installationId: string,
  surfaceRef: string,
) {
  const [link] = await db
    .select({
      id: sessionLinks.id,
      sessionId: sessionLinks.sessionId,
      closedAt: sessionLinks.closedAt,
      revokedAt: sessionLinks.revokedAt,
    })
    .from(sessionLinks)
    .where(
      and(
        eq(sessionLinks.installationId, installationId.toLowerCase()),
        eq(sessionLinks.surfaceRef, surfaceRef),
      ),
    )
    .orderBy(
      sql`${sessionLinks.closedAt} IS NULL DESC`,
      desc(sessionLinks.createdAt),
      desc(sessionLinks.id),
    )
    .limit(1);
  if (!link || link.revokedAt !== null || link.sessionId === null) return null;
  return { ...link, sessionId: link.sessionId };
}

/**
 * A bound thread's replies once the rollout is on, over PostgreSQL. A reply of
 * work going on is held in the buffer for its `m1_to_task` judgment; the turn
 * that takes it then takes the held row. The held row keeps a judgment record
 * until then, ended or not, so M1's batches never take it.
 */
export function createPostgresBoundReplyStore(db: Database): BoundReplyStore {
  return {
    async work(sessionId) {
      const admission = await sessionAdmission(db, sessionId);
      return sessionWorkClosed(admission) ? "closed" : "open";
    },

    async progressShown(sessionLinkId) {
      const [shown] = await db
        .select({ id: sessionLinks.id })
        .from(sessionLinks)
        .where(
          and(
            eq(sessionLinks.id, sessionLinkId),
            showsProgressMessage(sql.raw('"session_links"')),
          ),
        );
      return shown !== undefined;
    },

    repliedQuestion(sessionId, answerKey) {
      return repliedQuestion(db, sessionId, answerKey);
    },

    async stoppedWork(sessionId) {
      const stopped = await stoppedWork(db, sessionId);
      if (stopped === null) return null;
      return {
        ...stopped,
        emergencyStopHolds: await emergencyStopHolds(db, sessionId),
      };
    },

    async waitsForPerson(sessionId) {
      const [session] = rowsOf<{ waits: boolean }>(
        await db.execute(sql`SELECT ${waitsForPerson(db)} AS waits
          ${fromSessions("sessions")}
          WHERE sessions.id = ${sessionId}::uuid`),
      );
      return session?.waits === true;
    },

    async viewsOnly(sessionId, userId) {
      const viewer = { userId, apiKeyId: null };
      return (await sessionsOnlyViewedBy(db, [sessionId], viewer)).size > 0;
    },

    async hiddenByAdmin({ installationId, channelId, threadTs }) {
      if (!UUID.test(installationId)) return null;
      const at = { installationId, channelId };
      const moved = await codeChannelHidingOf(db, at);
      if (moved !== null) return { id: moved, inCodeChannel: true };
      const link = await lastLinkOf(
        db,
        installationId,
        formatSurfaceRef(channelId, threadTs),
      );
      const id =
        (await threadHidingOf(db, { ...at, threadTs })) ??
        (link === null ? null : await sessionHidingOf(db, link.sessionId));
      return id === null ? null : { id, inCodeChannel: false };
    },

    async hiddenWork(installationId, surfaceRef) {
      if (!UUID.test(installationId)) return null;
      const link = await lastLinkOf(db, installationId, surfaceRef);
      if (link === null) return null;
      const hidden = await hiddenSession(db, link.sessionId);
      return (
        hidden && {
          ...hidden,
          sessionId: link.sessionId,
          // A closed link takes no new outbox row: the line goes to the
          // session's thread by the session alone.
          sessionLinkId: link.closedAt === null ? link.id : null,
        }
      );
    },

    async useAgain(sessionId, { workspaceId, teamId, slackUserId }) {
      const [account] = rowsOf<{ user_id: string }>(
        await db.execute(sql`
          SELECT user_id::text FROM linked_accounts
          WHERE workspace_id = ${workspaceId}::uuid AND provider = 'slack'
            AND external_tenant = ${teamId}
            AND external_user_id = ${slackUserId} AND status = 'active'`),
      );
      return releaseUnusedSession(db, sessionId, {
        receiptId: randomUUID(),
        userId: account?.user_id ?? null,
      });
    },

    async holdFrom(hold) {
      // The line's row, by the outbox's key index. A Slack ts orders as the
      // number it reads as. A hidden session's line keeps its kind with it.
      await db.execute(sql`
        UPDATE slack_outbox SET body = body || jsonb_build_object(
          'held_from_ts', ${hold.ts}::text, 'held_turns', ${hold.turns}::int)
          || ${hold.bots ? sql`jsonb_build_object('held_kind', 'bot_talk')` : sql`'{}'::jsonb`}
        WHERE dedupe_key = ${hold.dedupeKey}
          AND session_id = ${hold.sessionId}::uuid
          AND (body->>'held_from_ts' IS NULL
            OR body->>'held_turns' IS NULL
            OR (body->>'held_turns')::int < ${hold.turns}::int
            OR ((body->>'held_turns')::int = ${hold.turns}::int
              AND (body->>'held_from_ts')::numeric > ${hold.ts}::numeric))`);
    },

    async heldSince(sessionId) {
      // By the outbox's session index; a session never stopped has no such
      // row, and its turns are not read.
      const lines = rowsOf<{
        ts: string;
        at_turn: number;
        hidden: boolean;
        bots: boolean;
      }>(
        await db.execute(sql`
          SELECT o.body->>'held_from_ts' AS ts,
            (o.body->>'held_turns')::int AS at_turn,
            o.body->>'held_kind' IS NOT DISTINCT FROM 'hidden' AS hidden,
            o.body->>'held_kind' IS NOT DISTINCT FROM 'bot_talk' AS bots
          FROM slack_outbox o
          WHERE o.session_id = ${sessionId}::uuid
            AND o.kind = 'failure_notice'
            AND o.body->>'held_from_ts' IS NOT NULL
          ORDER BY (o.body->>'held_from_ts')::numeric`),
      );
      if (lines.length === 0) return null;
      const last = await lastTurnOf(db, sessionId);
      const since = lines.filter((line) => line.at_turn === last);
      const first = since[0];
      if (first === undefined) return null;
      return {
        ts: first.ts,
        hidden: since.some((line) => line.hidden),
        bots: since.some((line) => line.bots),
      };
    },

    async deletedPosts(place, tss) {
      if (tss.length === 0) return [];
      return rowsOf<{ ts: string }>(
        await db.execute(sql`
          SELECT ts FROM deleted_sources
          WHERE workspace_id = ${place.workspaceId}::uuid
            AND team_id = ${place.teamId}
            AND channel_id = ${place.channelId}
            AND ts IN (${sql.join(
              tss.map((ts) => sql`${ts}`),
              sql`, `,
            )})`),
      ).map((row) => row.ts);
    },

    async ownPosts(place, tss) {
      if (tss.length === 0) return [];
      // An instruction and a mirrored input are a person's words, and a
      // reaction's ts is that of the post it is on.
      return rowsOf<{ ts: string }>(
        await db.execute(sql`
          SELECT slack_ts AS ts FROM slack_outbox
          WHERE channel_id = ${place.channelId}
            AND slack_ts IN (${sql.join(
              tss.map((ts) => sql`${ts}`),
              sql`, `,
            )})
            AND workspace_id = ${place.workspaceId}::uuid
            AND agent_id = ${place.agentId}::uuid
            AND kind NOT IN ('instruction', 'input_mirror', 'reaction')`),
      ).map((row) => row.ts);
    },

    async closedWork(sessionId) {
      // The receipt its end waits on, by the owner's index: a control writes
      // it under the session owner's partition, whoever asked (another owner
      // is not_found). Read only while it settles, newest first, so the scan
      // stops at it.
      const settling = sql`(s.admission_state = 'closing'
        OR s.execution_id IS NOT NULL)`;
      const [session] = rowsOf<{
        admission_state: string;
        settling: boolean;
        receipt_id: string | null;
        by_person: boolean;
      }>(
        await db.execute(sql`
          SELECT s.admission_state, ${settling} AS settling,
            ${endedByPerson(sessionAlias("s"))} AS by_person,
            CASE WHEN ${settling} THEN (
              SELECT r.id FROM receipts r
              WHERE r.owner_id = s.owner_id::text
                AND r.operation IN (${CLOSE}, ${TERMINATE})
                AND r.status = 'accepted'
                AND r.target_ref->>'session_id' = s.id::text
              ORDER BY r.created_at DESC LIMIT 1) END AS receipt_id
          ${fromSessions("s")} WHERE s.id = ${sessionId}::uuid`),
      );
      if (!session || !sessionWorkClosed(session.admission_state)) return null;
      return {
        state: session.settling ? "settling" : "done",
        endReceiptId:
          session.receipt_id === null
            ? null
            : receiptIdSchema.parse(session.receipt_id),
        endedByPerson: session.by_person,
      };
    },

    async heldForWork(post) {
      // Its held row's, or one whose text went (kept quiet, or evicted); a
      // record beside a row a session took is the shadow's, not a hold.
      const rows = rowsOf(
        await db.execute(sql`
          SELECT 1 FROM conversation_judgments j
          WHERE ${taskJudgmentsOf(post)}
            AND NOT EXISTS (
              SELECT 1 FROM conversation_inputs i
              WHERE i.id = j.input_id AND i.buffer_expires_at IS NULL)
          LIMIT 1`),
      );
      return rows.length > 0;
    },

    async heldWorkSession(post) {
      // Its newest hold, its held row's at any age as taskReply reads it; a
      // record from before the column names the thread's work as of its
      // hold, as M1 reads it.
      const [row] = rowsOf<{ session_id: string | null; spoke: boolean }>(
        await db.execute(sql`
          SELECT j.decision IS NOT DISTINCT FROM 'speak' AND j.turn_id IS NULL
              AS spoke,
            COALESCE(j.work_session_id, ${threadWorkSession(
              sql`j.agent_id`,
              sql`i.topic_id`,
              sql`i.received_at`,
            )}) AS session_id
          FROM conversation_judgments j
          LEFT JOIN conversation_inputs i ON i.id = j.input_id
          WHERE ${atPost(post, "j")} AND j.grade = 'm1_to_task'
            AND j.refs = ARRAY[${post.ts}]::text[]
          ORDER BY j.created_at DESC LIMIT 1`),
      );
      return row === undefined
        ? null
        : { sessionId: row.session_id, spokeUnanswered: row.spoke };
    },

    async answerAgain(post) {
      if (rowsOf(await db.execute(answeredOf(post))).length > 0) return true;
      // Due now, `resumeAnswers` judges it again under the gate as it is then,
      // unless the post is too old or deleted by then. What a stop or a hide
      // gave up stays so (`giveUpAnswers`).
      const rows = rowsOf(
        await db.execute(sql`
          UPDATE conversation_judgments j SET answer = NULL,
            answer_due_at = now()
          FROM conversation_inputs i
          WHERE ${taskJudgmentsOf(post)} AND i.id = j.input_id
            AND i.buffer_expires_at IS NOT NULL
            AND j.target_ts = ${post.ts} AND j.turn_id IS NULL
            AND (j.answer IS NULL OR j.answer = 'not_started')
            AND j.answer_resume IS DISTINCT FROM 'stopped'
          RETURNING j.id`),
      );
      return rows.length > 0;
    },

    async answeredUnasked(post) {
      return rowsOf(await db.execute(answeredOf(post))).length > 0;
    },

    async takenByTurn(post) {
      const rows = rowsOf(
        await db.execute(sql`
          SELECT 1 FROM conversation_inputs i
          WHERE ${atPost(post, "i")} AND i.slack_ts = ${post.ts}
            AND i.turn_id IS NOT NULL`),
      );
      return rows.length > 0;
    },

    engagedBefore: (post) => postEngaged(db, post),

    async taskReply(reply) {
      // A mention is the agent's to answer: a quiet never drops it.
      const kept = (ended: Ended) =>
        reply.mentioned !== true && keptQuiet(ended);
      return db.transaction(async (tx): Promise<TaskReplyRoute> => {
        // The inbox row first, as its completion takes it: a claim lost
        // writes nothing, and its defer then finds it lost. Two owners of
        // one event never hold or give up its post at once; the work's
        // append after this is outside it.
        if (!(await claimHeld(tx, reply.fence))) return "waiting";
        // An unasked turn answered it, the work closed when M1 spoke or a By
        // The Way turn replied: one post, one answer, whatever the rollout is now.
        if (rowsOf(await tx.execute(answeredOf(reply))).length > 0) {
          return "quiet";
        }
        // A person's emoji gave it to an agent, whose ask holds it whole once
        // that is work.
        if (reply.mentioned !== true) {
          const at = {
            workspaceId: sql`${reply.workspaceId}::uuid`,
            teamId: sql`${reply.teamId}::text`,
            channelId: sql`${reply.channelId}::text`,
            ts: sql`${reply.ts}::text`,
          };
          const [post] = rowsOf<{ taken: boolean; under_way: boolean }>(
            await tx.execute(
              sql`SELECT ${handedPostTaken(at)} AS taken,
                ${handedPostUnderWay(at)} AS under_way`,
            ),
          );
          if (post?.taken === true) return "quiet";
          if (post?.under_way === true) return "waiting";
        }
        // Before the agent's row, as every holder of both: the hold below
        // reads the workspace's stop under this share.
        await workspaceStopHolds(tx, reply.workspaceId, "share");
        // The rollout as of now, held against a switch until this ends: one
        // lowered since the event's read takes the current path (the work).
        const [agent] = rowsOf<{ on: boolean }>(
          await tx.execute(sql`
            SELECT conversation_rollout = 'on' AS on FROM agents
            WHERE id = ${reply.agentId}::uuid FOR SHARE`),
        );
        if (agent?.on !== true) return "session";
        // An edit marks its row; its decoded text can read as the post's.
        const session = (row: {
          body: string | null;
          edited: boolean;
        }): TaskReplyRoute =>
          row.edited && row.body !== null ? { edited: row.body } : "session";
        const [held] = rowsOf<
          {
            id: ConversationInputId;
            held: boolean;
            body: string | null;
            edited: boolean;
            judgment_id: ConversationJudgmentId | null;
            grade: string | null;
            lapsed: boolean | null;
            btw: Btw;
          } & Ended
        >(
          await tx.execute(sql`
            SELECT i.id, i.buffer_expires_at IS NOT NULL AS held, i.body,
              i.body_edited_at IS NOT NULL AS edited,
              j.id AS judgment_id, j.grade, j.outcome, j.decision, j.reason,
              j.created_at <= now() - ${secs(reply.waitMs)} AS lapsed,
              j.judged_at <= j.created_at + ${secs(reply.waitMs)} AS in_time,
              ${btwOf(reply.waitMs)} AS btw
            FROM conversation_inputs i
            LEFT JOIN conversation_judgments j ON j.input_id = i.id
            WHERE ${atPost(reply, "i")} AND i.slack_ts = ${reply.ts}`),
        );
        if (held !== undefined) {
          // A turn took it already, its judgment went with its text (a
          // delete), or it was held for another grade.
          if (
            !held.held ||
            held.judgment_id === null ||
            held.grade !== "m1_to_task"
          ) {
            return "session";
          }
          let ended: (Ended & { btw: Btw }) | undefined = held;
          if (held.outcome === null) {
            if (held.lapsed !== true) return "waiting";
            // Given up at the wait: the record ends failed and stays, so
            // a verdict after it writes nothing.
            const given = rowsOf(
              await tx.execute(sql`
                UPDATE conversation_judgments SET outcome = 'failed',
                  decision = 'quiet', reason = 'timed_out', judged_at = now()
                WHERE id = ${held.judgment_id}::uuid AND outcome IS NULL
                RETURNING id`),
            );
            if (given.length > 0) return session(held);
            // Its judge wrote it first.
            [ended] = rowsOf<Ended & { btw: Btw }>(
              await tx.execute(sql`
                SELECT j.outcome, j.decision, j.reason,
                  j.judged_at <= j.created_at + ${secs(reply.waitMs)} AS in_time,
                  ${btwOf(reply.waitMs)} AS btw
                FROM conversation_judgments j
                WHERE j.id = ${held.judgment_id}::uuid`),
            );
            if (ended === undefined) return session(held);
          }
          const btw = await btwRoute(
            tx,
            ended.btw,
            reply.mentioned === true,
            session(held),
          );
          if (
            btw === "session" ||
            (typeof btw === "object" && "edited" in btw)
          ) {
            const stopTs = await stoppedAfter(tx, reply);
            if (stopTs !== null) {
              return { stopped: { stopTs, heldInputId: held.id } };
            }
          }
          if (btw !== undefined) return btw;
          if (!kept(ended)) return session(held);
          await dropBufferedInputs(tx, [held.id]);
          return "quiet";
        }
        // Nothing held: kept quiet and its text let go since, or the
        // buffer's limit took it. Held once, it is not held again.
        const [before] = rowsOf<Ended & { id: ConversationJudgmentId }>(
          await tx.execute(sql`
            SELECT j.id, j.outcome, j.decision, j.reason,
              j.judged_at <= j.created_at + ${secs(reply.waitMs)} AS in_time
            FROM conversation_judgments j
            WHERE ${taskJudgmentsOf(reply)}
            ORDER BY j.created_at DESC LIMIT 1`),
        );
        if (before !== undefined) {
          if (kept(before)) return "quiet";
          // The work takes it; a record still waiting ends kept. Its judge
          // writing first, its verdict stands as the hold's would.
          const ended = rowsOf(
            await tx.execute(
              sql`${endUnjudged(sql`j.id = ${before.id}::uuid`)} RETURNING j.id`,
            ),
          );
          if (ended.length === 0 && before.outcome === null) {
            const [now] = rowsOf<Ended>(
              await tx.execute(sql`
                SELECT outcome, decision, reason,
                  judged_at <= created_at + ${secs(reply.waitMs)} AS in_time
                FROM conversation_judgments WHERE id = ${before.id}::uuid`),
            );
            if (now !== undefined && kept(now)) return "quiet";
          }
          return "session";
        }
        // The gate under the agent's lock, then the post's mark before its
        // topic, the order a session's append of the post takes them in.
        if (!(await m1GateOpenForWrite(tx, reply))) return "session";
        await tx.execute(
          lockSlackSourceMark({
            workspaceId: reply.workspaceId,
            teamId: reply.teamId,
            channelId: reply.channelId,
            ts: reply.ts,
          }),
        );
        const topic = rowsOf(
          await tx.execute(sql`
            SELECT id FROM conversation_topics
            WHERE id = ${reply.topicId}::uuid
              AND workspace_id = ${reply.workspaceId}::uuid
              AND agent_id = ${reply.agentId}::uuid
            FOR NO KEY UPDATE`),
        );
        if (topic.length === 0) {
          throw new Error(
            `topic ${reply.topicId} is no topic of the reply's agent`,
          );
        }
        const hold = await holdBufferedInput(tx, reply, {
          topicId: reply.topicId,
          channelId: reply.channelId,
          ts: reply.ts,
          buffered: {
            body: reply.body,
            slackUserId: reply.slackUserId,
            ...(reply.editedAt === undefined
              ? {}
              : { editedAt: reply.editedAt }),
          },
          judgment: {
            grade: "m1_to_task",
            rule: reply.rule,
            workSessionId: reply.sessionId,
          },
        });
        if (hold.outcome === "marked" || hold.outcome === "edited") {
          return "session";
        }
        const [still] = rowsOf(
          await tx.execute(sql`
            SELECT 1 FROM conversation_inputs i
            WHERE ${atPost(reply, "i")} AND i.slack_ts = ${reply.ts}
              AND i.buffer_expires_at IS NOT NULL`),
        );
        return still === undefined ? "session" : "waiting";
      });
    },
  };
}
