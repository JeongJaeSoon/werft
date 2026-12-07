import { randomUUID } from "node:crypto";
import {
  type ConversationId,
  type ConversationInputId,
  type ConversationTopicId,
  type JudgmentBatchId,
  judgmentBatchIdSchema,
} from "@werft-ai/contracts";
import {
  CATCH_UP_AGAIN_MS,
  CHANNEL_LIMITED_CLASS,
  type ClosedJudgmentBatch,
  CONVERSATION_CALL_LIMITS,
  JUDGMENT_BATCH_DEADLINE_MS,
  JUDGMENT_BATCH_MAX_WAIT_MS,
  JUDGMENT_BATCH_QUIET_MS,
  JUDGMENT_BUFFER_DISK_BYTES_DEFAULT,
  type JudgmentBatchInput,
  type JudgmentBatchStore,
  M1_CHANNEL_WINDOW_MS,
  OVERHEARD_FRESH_MS,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  engagedJudgmentsInWindow,
  heldForReply,
  m1ChannelCap,
} from "./conversation-judgments.ts";
import { judgmentSlotFree } from "./conversation-slots.ts";
import { tellSlotFreed } from "./conversation-turn-queue.ts";
import { channelMarksSettledAt } from "./deleted-sources.ts";
import { bufferedBytes, rowColumns, stillListened } from "./judgment-buffer.ts";

/** Channels a close looks at in one call; the rest wait for the next. */
const CLOSE_CANDIDATES = 20;

const secs = (ms: number) => sql`make_interval(secs => ${ms / 1000})`;

/**
 * The batches (alias `b`) that count against M1's cap: one that called the
 * model, or may have (judging, or failed whatever it reached). One stopped
 * before the model (budget, the concurrency cap, its size) or past the cap
 * does not.
 */
const countsAgainstM1Cap = sql`(b.state = 'judging' OR (b.state IN ('judged', 'failed') AND b.model_called IS NOT FALSE))`;

/**
 * Rows (alias `i`, batch `b` left-joined) a close may take to judge: buffered,
 * in no batch or in one past the cap, and not held for a reply's own
 * judgment. However long one has waited, it is taken: an overheard post is
 * never dropped for its age.
 */
const takeable = sql`i.buffer_expires_at IS NOT NULL AND (i.judgment_batch_id IS NULL OR b.state = 'rate_limited') AND NOT ${heldForReply()}`;

/**
 * Rows (alias `i`, batch `b`) whose batch ended without reading them (its
 * judge died or threw, its call failed or was not made, or a catch-up's was
 * not), CATCH_UP_AGAIN_MS since: a catch-up takes them again.
 */
const endedUnread = (at: SQL) =>
  sql`(b.state IN ('judged', 'failed') AND b.ended_at <= ${at} - ${secs(CATCH_UP_AGAIN_MS)})`;

/** Rows a catch-up may take: those to judge, and those ended unread. */
const catchUpTakeable = (at: SQL) =>
  sql`i.buffer_expires_at IS NOT NULL AND (i.judgment_batch_id IS NULL OR b.state = 'rate_limited' OR ${endedUnread(at)}) AND NOT ${heldForReply()}`;

/**
 * Of those, the rows a catch-up takes: past OVERHEARD_FRESH_MS, when no
 * answer to them is worth saying, or ended unread; every one while the buffer
 * is past half its disk (`pressed`).
 */
const behind = (at: SQL, pressed: boolean) =>
  pressed
    ? sql`true`
    : sql`(i.received_at < ${at} - ${secs(OVERHEARD_FRESH_MS)} OR ${endedUnread(at)})`;

type ChannelColumns = { agentId: SQL; teamId: SQL; channelId: SQL };

/** How many judgments the channel's M1 window holds. */
const m1WindowUsed = (channel: ChannelColumns, at: SQL) => sql`((
  SELECT count(*) FROM judgment_batches b
  WHERE b.agent_id = ${channel.agentId}
    AND b.slack_team_id = ${channel.teamId}
    AND b.slack_channel_id = ${channel.channelId}
    AND b.closed_at > ${at} - ${secs(M1_CHANNEL_WINDOW_MS)}
    AND ${countsAgainstM1Cap}) + ${engagedJudgmentsInWindow({ ...channel, at })})`;

/** Whether the channel's M1 window has room for another judgment. */
const m1WindowRoom = (channel: ChannelColumns, at: SQL) =>
  sql`(${m1WindowUsed(channel, at)} < ${m1ChannelCap(channel)})`;

/**
 * Whether a batch's M1 call would find no place, as holdConversationCallLimitsIn
 * counts them: the channel's M1 calls in progress at their limit, one of
 * unknown end among them until it is settled or an operator releases it. A
 * batch closed then could only be put off.
 */
const m1PlaceTaken = (channel: ChannelColumns, at: SQL) => {
  const inProgress = sql`(k.state = 'in_flight' OR (k.state = 'reserved' AND k.expires_at > ${at}))`;
  return sql`((
    SELECT count(*) FROM conversation_calls k
    JOIN conversations v ON v.id = k.conversation_id
    WHERE k.agent_id = ${channel.agentId}
      AND k.call_class = ${CHANNEL_LIMITED_CLASS}
      AND v.kind = 'channel' AND v.team_id = ${channel.teamId}
      AND v.channel_id = ${channel.channelId}
      AND ${inProgress}) >= ${CONVERSATION_CALL_LIMITS.channel})`;
};

type Channel = {
  workspace_id: string;
  agent_id: string;
  slack_team_id: string;
  slack_channel_id: string;
};

type HeldRow = {
  id: string;
  topic_id: string;
  slack_ts: string;
  requester_id: string;
  body: string;
  received_at: Date | string;
  body_edited_at: Date | string | null;
  rate_limited: boolean;
  edit_mark: string | null;
};

const dateOf = (value: Date | string) =>
  value instanceof Date ? value : new Date(value);

const atOf = (now: Date | undefined) =>
  now === undefined ? sql`now()` : sql`${now.toISOString()}::timestamptz`;

/**
 * Ends the judging batches past their deadline as failed: their judge died.
 * Their messages stay in them, for a catch-up (`endedUnread`). A judge that
 * waited is given its deadline from its wait's end (`batchWaitingUntil`): one
 * waiting still is not dead.
 */
async function failOverdue(tx: Database, at: SQL) {
  await tx.execute(sql`
    UPDATE judgment_batches SET state = 'failed', ended_at = ${at}
    WHERE state = 'judging'
      AND greatest(closed_at, waiting_until)
        <= ${at} - ${secs(JUDGMENT_BATCH_DEADLINE_MS)}`);
}

/**
 * Closes one channel's batch under its lock, or returns null when the
 * channel is not due after all: another caller closed it, its judgment is
 * still running, it stopped being heard, or the installation has no slot for
 * its judgment (`slotFree`, asked last). `catchUp`: a catch-up batch of the
 * rows `behind`, which the cap does not hold (`pressed`: the buffer is past
 * half its disk).
 */
async function closeChannel(
  tx: Database,
  channel: Channel,
  at: SQL,
  slotFree: () => Promise<boolean>,
  catchUp: { pressed: boolean } | null,
): Promise<ClosedJudgmentBatch | null> {
  const [locked] = rowsOf<{ locked: boolean }>(
    await tx.execute(
      sql`SELECT pg_try_advisory_xact_lock(hashtext('judgment_batch'), hashtext(${`${channel.agent_id}:${channel.slack_team_id}:${channel.slack_channel_id}`}::text)) AS locked`,
    ),
  );
  if (!locked?.locked) return null;
  const same = sql`agent_id = ${channel.agent_id}::uuid
    AND slack_team_id = ${channel.slack_team_id}
    AND slack_channel_id = ${channel.slack_channel_id}`;
  const [judging] = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM judgment_batches WHERE ${same} AND state = 'judging'`),
  );
  if (judging !== undefined) return null;
  // The switch, the agent, the binding and the channel's state, as the
  // buffer holds and keeps a message; and a release to judge with.
  // What the batch's keys point at, key-share locked before any message row,
  // so the insert's key checks wait on nothing: one that a delete or an
  // archive holds is skipped this time, like a held row.
  const [agent] = rowsOf<{ release_id: string | null }>(
    await tx.execute(sql`
      SELECT active_release_id AS release_id FROM agents
      WHERE id = ${channel.agent_id}::uuid
      FOR KEY SHARE SKIP LOCKED`),
  );
  if (!agent?.release_id) return null;
  const [keys] = rowsOf<{ conversation_id: string }>(
    await tx.execute(sql`
      SELECT c.id AS conversation_id
      FROM conversations c, agent_releases r
      WHERE c.agent_id = ${channel.agent_id}::uuid AND c.kind = 'channel'
        AND c.team_id = ${channel.slack_team_id}
        AND c.channel_id = ${channel.slack_channel_id}
        AND r.agent_id = ${channel.agent_id}::uuid AND r.id = ${agent.release_id}
      FOR KEY SHARE SKIP LOCKED`),
  );
  if (keys === undefined) return null;
  const rows = rowsOf<HeldRow>(
    await tx.execute(sql`
      SELECT i.id, i.topic_id, i.slack_ts, i.requester_id,
        i.body, i.received_at, i.body_edited_at,
        i.judgment_batch_id IS NOT NULL AS rate_limited,
        -- Read with the text, for the write's check (a1/J6).
        (SELECT m.marked_at::text FROM edited_sources m
          WHERE m.workspace_id = i.workspace_id
            AND m.team_id = i.slack_team_id
            AND m.channel_id = i.slack_channel_id
            AND m.ts = i.slack_ts) AS edit_mark
      FROM conversation_inputs i
      LEFT JOIN judgment_batches b ON b.id = i.judgment_batch_id
      WHERE i.agent_id = ${channel.agent_id}::uuid
        AND i.slack_team_id = ${channel.slack_team_id}
        AND i.slack_channel_id = ${channel.slack_channel_id}
        AND ${
          catchUp === null
            ? takeable
            : sql`${catchUpTakeable(at)} AND ${behind(at, catchUp.pressed)}`
        }
        AND ${stillListened(rowColumns)}
      ORDER BY i.received_at, i.id
      FOR UPDATE OF i SKIP LOCKED`),
  );
  if (catchUp !== null) {
    if (rows.length === 0 || !(await slotFree())) return null;
    return openBatch(tx, channel, agent.release_id, keys, rows, "catch_up", at);
  }
  const fresh = rows.filter((row) => !row.rate_limited);
  const [clock] = rowsOf<{ at: Date | string }>(
    await tx.execute(sql`SELECT ${at} AS at`),
  );
  const now = dateOf(clock?.at ?? new Date()).getTime();
  const received = fresh.map((row) => dateOf(row.received_at).getTime());
  const freshDue =
    fresh.length > 0 &&
    (now - Math.max(...received) >= JUDGMENT_BATCH_QUIET_MS ||
      now - Math.min(...received) >= JUDGMENT_BATCH_MAX_WAIT_MS);
  const columns = {
    agentId: sql`${channel.agent_id}::uuid`,
    teamId: sql`${channel.slack_team_id}`,
    channelId: sql`${channel.slack_channel_id}`,
  };
  const [place] = rowsOf<{ room: boolean; taken: boolean }>(
    await tx.execute(
      sql`SELECT ${m1WindowRoom(columns, at)} AS room, ${m1PlaceTaken(columns, at)} AS taken`,
    ),
  );
  const room = place?.room === true;
  // Messages past the cap go with the first batch the window has room for.
  const taken = room
    ? freshDue || fresh.length < rows.length
      ? rows
      : []
    : freshDue
      ? fresh
      : [];
  // Its messages wait in the buffer for the place; past the cap, the window
  // is what holds them, as before.
  if (room && place?.taken === true) return null;
  if (taken.length === 0) return null;
  const state = room ? "judging" : "rate_limited";
  // Its messages wait in the buffer for a slot; a batch past the cap takes none.
  if (state === "judging" && !(await slotFree())) return null;
  return openBatch(tx, channel, agent.release_id, keys, taken, state, at);
}

/**
 * Writes a closed batch over `taken`: judging (a catch-up's too), or ended
 * at once past the cap, counted on the channel's tally.
 */
async function openBatch(
  tx: Database,
  channel: Channel,
  releaseId: string,
  keys: { conversation_id: string },
  taken: readonly HeldRow[],
  outcome: ClosedJudgmentBatch["outcome"],
  at: SQL,
): Promise<ClosedJudgmentBatch> {
  const state = outcome === "rate_limited" ? "rate_limited" : "judging";
  const id = judgmentBatchIdSchema.parse(randomUUID());
  await tx.execute(sql`
    INSERT INTO judgment_batches (
      id, workspace_id, agent_id, conversation_id, slack_team_id,
      slack_channel_id, release_id, state, closed_at, ended_at
    ) VALUES (
      ${id}::uuid, ${channel.workspace_id}::uuid, ${channel.agent_id}::uuid,
      ${keys.conversation_id}::uuid, ${channel.slack_team_id},
      ${channel.slack_channel_id}, ${releaseId}, ${state}, ${at},
      ${state === "judging" ? null : at}
    )`);
  await tx.execute(sql`
    UPDATE conversation_inputs SET judgment_batch_id = ${id}::uuid
    WHERE id IN (${sql.join(
      taken.map((row) => sql`${row.id}::uuid`),
      sql`, `,
    )})`);
  if (state === "rate_limited") {
    await tx.execute(sql`
      INSERT INTO judgment_channel_tallies (
        workspace_id, agent_id, slack_team_id, slack_channel_id,
        rate_limited_count, updated_at
      ) VALUES (
        ${channel.workspace_id}::uuid, ${channel.agent_id}::uuid,
        ${channel.slack_team_id}, ${channel.slack_channel_id}, 1, ${at}
      )
      ON CONFLICT (agent_id, slack_team_id, slack_channel_id) DO UPDATE SET
        rate_limited_count = judgment_channel_tallies.rate_limited_count + 1,
        updated_at = EXCLUDED.updated_at`);
  }
  const inputs: JudgmentBatchInput[] = taken.map((row) => ({
    inputId: row.id as ConversationInputId,
    topicId: row.topic_id as ConversationTopicId,
    ts: row.slack_ts,
    slackUserId: row.requester_id,
    body: row.body,
    receivedAt: dateOf(row.received_at),
    editedAt: row.body_edited_at === null ? null : dateOf(row.body_edited_at),
    editMark: row.edit_mark,
  }));
  return {
    outcome,
    batch: {
      id,
      workspaceId: channel.workspace_id,
      agentId: channel.agent_id,
      conversationId: keys.conversation_id as ConversationId,
      teamId: channel.slack_team_id,
      channelId: channel.slack_channel_id,
      releaseId,
      inputs,
    },
  };
}

/**
 * Until when (a time in SQL) a judging batch's judge waits, on the
 * provider's limit or in line for a slot, holding no slot (`slotsInUse`).
 * Taking its slot back it writes the time it did: from then it holds one
 * again, and its judge's deadline is counted (`failOverdue`).
 */
export async function batchWaitingUntil(
  db: Database,
  id: string,
  until: SQL,
): Promise<void> {
  await db.execute(sql`
    UPDATE judgment_batches SET waiting_until = ${until}
    WHERE id = ${id}::uuid AND state = 'judging'`);
}

/**
 * Locks a batch's row to the end of `tx`. Its judge takes it before the
 * slots' lock, so what it writes of the batch under that lock waits on
 * nothing: a close that fails the batch overdue holds the row, then asks
 * for the slots' lock.
 */
export async function lockJudgingBatch(
  tx: Database,
  id: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT 1 FROM judgment_batches WHERE id = ${id}::uuid FOR UPDATE`,
  );
}

/**
 * Batches of the judgment buffer. Each channel is closed under a lock of its
 * own that a second caller skips, and a channel has one judging batch at a
 * time (a partial unique index), so however many replicas close at once one
 * judgment runs per channel. A close never waits on a message's row: one a
 * Slack edit, a delete or a removal holds is skipped and goes to a later
 * batch, if it is still there, with its new text. Waiting on none, a close
 * is in no deadlock with the removals, which lock rows in no set order.
 */
export function createPostgresJudgmentBatchStore(
  db: Database,
): JudgmentBatchStore {
  return {
    async closeNext(options = {}) {
      const at = atOf(options.now);
      const columns = {
        agentId: sql`i.agent_id`,
        teamId: sql`i.slack_team_id`,
        channelId: sql`i.slack_channel_id`,
      };
      const room = m1WindowRoom(columns, at);
      const skip = options.skip ?? [];
      const skipped =
        skip.length === 0
          ? sql``
          : sql`AND (i.agent_id, i.slack_team_id, i.slack_channel_id) NOT IN (${sql.join(
              skip.map(
                (channel) =>
                  sql`(${channel.agentId}::uuid, ${channel.teamId}, ${channel.channelId})`,
              ),
              sql`, `,
            )})`;
      const { slots } = options;
      // Read apart from the close: one that cannot be read presses nothing.
      const bytes = await bufferedBytes(db);
      const pressed =
        bytes !== null &&
        bytes * 2 >= (options.diskBytes ?? JUDGMENT_BUFFER_DISK_BYTES_DEFAULT);
      const closed = await db.transaction(async (tx) => {
        // Asked once: the slots' lock is held from then until the close ends.
        let free: Promise<boolean> | undefined;
        const slotFree = () => {
          if (slots === undefined) return Promise.resolve(true);
          free ??= judgmentSlotFree(tx, at, slots);
          return free;
        };
        await failOverdue(tx, at);
        // Cheap first look; each channel is judged again under its lock.
        const candidates = async (rows: SQL, having: SQL, order: SQL) =>
          rowsOf<Channel>(
            await tx.execute(sql`
              SELECT i.workspace_id, i.agent_id, i.slack_team_id,
                i.slack_channel_id
              FROM conversation_inputs i
              LEFT JOIN judgment_batches b ON b.id = i.judgment_batch_id
              WHERE ${rows}
                AND ${stillListened(rowColumns)}
                AND EXISTS (
                  SELECT 1 FROM agents a
                  WHERE a.id = i.agent_id AND a.active_release_id IS NOT NULL)
                AND NOT EXISTS (
                  SELECT 1 FROM judgment_batches j
                  WHERE j.agent_id = i.agent_id
                    AND j.slack_team_id = i.slack_team_id
                    AND j.slack_channel_id = i.slack_channel_id
                    AND j.state = 'judging')
                ${skipped}
              GROUP BY 1, 2, 3, 4
              HAVING ${having}
              ORDER BY ${order}, 2, 3, 4
              LIMIT ${CLOSE_CANDIDATES}`),
          );
        // As closeChannel judges it, so a channel it would pass over takes no
        // candidate's place. The channel judged least in the window first,
        // then the one with the newest message: one judged late is worth no
        // answer. A channel whose newest message is past OVERHEARD_FRESH_MS
        // is caught up instead, below; past half the disk, every one is.
        const channels = pressed
          ? []
          : await candidates(
              takeable,
              sql`max(i.received_at) >= ${at} - ${secs(OVERHEARD_FRESH_MS)}
              AND (NOT ${room} OR NOT ${m1PlaceTaken(columns, at)}) AND (
                (bool_or(i.judgment_batch_id IS NOT NULL) AND ${room})
                -- New messages only: those past the cap make no batch of their own.
                OR max(i.received_at) FILTER (WHERE i.judgment_batch_id IS NULL)
                  <= ${at} - ${secs(JUDGMENT_BATCH_QUIET_MS)}
                OR min(i.received_at) FILTER (WHERE i.judgment_batch_id IS NULL)
                  <= ${at} - ${secs(JUDGMENT_BATCH_MAX_WAIT_MS)})`,
              sql`${m1WindowUsed(columns, at)}, max(i.received_at) DESC`,
            );
        for (const channel of channels) {
          const closed = await closeChannel(tx, channel, at, slotFree, null);
          if (closed !== null) return closed;
        }
        // Then the channels behind, on their own look, the one waiting
        // longest first: what no answer is worth saying to is read into the
        // summary, never dropped.
        const behindChannels = await candidates(
          sql`${catchUpTakeable(at)} AND ${behind(at, pressed)}`,
          sql`true`,
          sql`min(i.received_at)`,
        );
        for (const channel of behindChannels) {
          const closed = await closeChannel(tx, channel, at, slotFree, {
            pressed,
          });
          if (closed !== null) return closed;
        }
        return null;
      });
      if (closed === null || closed.outcome === "rate_limited") return closed;
      // Before the judgment reads its context.
      return {
        ...closed,
        batch: {
          ...closed.batch,
          readAt: await channelMarksSettledAt(db, closed.batch),
        },
      };
    },

    async finish(id: JudgmentBatchId, result, options = {}) {
      const at = atOf(options.now);
      return db.transaction(async (tx) => {
        const ended = rowsOf(
          await tx.execute(sql`
            UPDATE judgment_batches
            SET state = 'judged', model_called = ${result.modelCalled},
              ended_at = ${at}
            WHERE id = ${id}::uuid AND state = 'judging'
            RETURNING id`),
        );
        if (ended.length === 0) return "late";
        await tellSlotFreed(tx);
        if (result.left.length > 0) {
          await tx.execute(sql`
            UPDATE conversation_inputs SET judgment_batch_id = NULL
            WHERE judgment_batch_id = ${id}::uuid
              AND id IN (${sql.join(
                result.left.map((input) => sql`${input}::uuid`),
                sql`, `,
              )})`);
        }
        return "finished";
      });
    },

    async fail(id: JudgmentBatchId, options = {}) {
      await db.transaction(async (tx) => {
        await tx.execute(sql`
          UPDATE judgment_batches SET state = 'failed', ended_at = ${atOf(options.now)}
          WHERE id = ${id}::uuid AND state = 'judging'`);
        await tellSlotFreed(tx);
      });
    },
  };
}
