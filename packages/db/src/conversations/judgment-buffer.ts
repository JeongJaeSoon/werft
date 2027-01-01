import { randomUUID } from "node:crypto";
import type { ConversationInputId } from "@werft-ai/contracts";
import type {
  BufferedInputReceipt,
  ChannelConversationKey,
  JudgmentBufferPlace,
  JudgmentBufferStore,
} from "@werft-ai/platform";
import {
  ANSWER_RESUME_MS,
  ENGAGED_THREAD_WINDOW_MS,
  JUDGMENT_BUFFER_DISK_BYTES_DEFAULT,
  M1_CHANNEL_WINDOW_MS,
  OVERHEARD_FRESH_MS,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  workspaceStopHolds,
  workspaceStoppedOf,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  heardListen,
  recordSlackPostAuthors,
  requestReplyJudgment,
} from "../surface/index.ts";
import {
  awaitingReplyJudgment,
  heldForReply,
} from "./conversation-judgments.ts";
import { threadEngagedBefore } from "./engaged-thread.ts";
import { topicIdHidden } from "./hidden-conversations.ts";
import { lockSlackSourceMark } from "./source-mark-lock.ts";
import { noteProposalReply } from "./task-proposals.ts";

/**
 * How long a reply held for its own judgment stays in the judgment buffer,
 * unless it is a person's reply waiting still (`awaitingReplyJudgment`). An
 * overheard message stays till its judgment or a catch-up reads it.
 */
export const JUDGMENT_BUFFER_TTL_MS = 10 * 60_000;

/** One Slack channel in one workspace, with what else names the row. */
type SlackChannelOf<T> = T & {
  workspaceId: string;
  teamId: string;
  channelId: string;
};

/** One Slack message in one workspace. */
type SlackMessage = SlackChannelOf<{ ts: string }>;

/**
 * Whether the agent still holds unmentioned messages of the channel: it is
 * active with its switch `shadow` or `on`, the channel is bound in use
 * (`ready`, mode `on`, hearing `free`, or `mention` for a reply held for
 * its own judgment, `heldForReply`, as `heardListen` reads them) and not
 * shared with another organization, its conversation is not archived or
 * deleted, and no owner hid the topic. The receive path asks the same through
 * the handling table; this is its database side, for what changes afterwards.
 */
export function stillListened(row: {
  agentId: SQL;
  channelId: SQL;
  topicId: SQL;
  heldForReply?: SQL;
}) {
  const heard = heardListen("b");
  const listens =
    row.heldForReply === undefined
      ? sql`${heard} = 'free'`
      : sql`(${heard} = 'free' OR (${heard} = 'mention' AND ${row.heldForReply}))`;
  return sql`(EXISTS (
    SELECT 1 FROM agents a
    WHERE a.id = ${row.agentId} AND a.status = 'active'
      AND a.conversation_rollout IN ('shadow', 'on'))
  AND EXISTS (
    SELECT 1 FROM surface_bindings b
    WHERE b.agent_id = ${row.agentId} AND b.surface = 'slack'
      AND b.external_surface_id = ${row.channelId}
      AND b.status = 'ready' AND b.mode = 'on' AND ${listens}
      AND NOT b.external_shared)
  AND NOT EXISTS (
    SELECT 1 FROM conversation_topics t
    JOIN conversations c ON c.id = t.conversation_id
    WHERE t.id = ${row.topicId} AND c.channel_state <> 'active')
  AND NOT ${topicIdHidden(row.topicId)})`;
}

export const rowColumns = {
  agentId: sql.raw("i.agent_id"),
  channelId: sql.raw("i.slack_channel_id"),
  topicId: sql.raw("i.topic_id"),
  heldForReply: heldForReply(),
};

/**
 * Removes the buffered rows `where` picks (over alias `i`) whole, and the
 * topics they leave with no input. A topic another transaction holds is
 * left: it is taking an input. Returns how many rows went.
 */
async function dropBuffered(tx: Database, where: SQL): Promise<number> {
  return (await dropBufferedRows(tx, where)).length;
}

type DroppedRow = SlackChannelOf<{
  id: string;
  topic_id: string;
  agentId: string;
  judged: boolean;
}>;

async function dropBufferedRows(
  tx: Database,
  where: SQL,
): Promise<DroppedRow[]> {
  const gone = await deleteBufferedRows(tx, where);
  // In one order, so two removals never wait on each other.
  const topics = [...new Set(gone.map((row) => row.topic_id))].sort();
  for (const topicId of topics) await dropTopicIfEmpty(tx, topicId);
  return gone;
}

async function deleteBufferedRows(
  tx: Database,
  where: SQL,
): Promise<DroppedRow[]> {
  return rowsOf<DroppedRow>(
    await tx.execute(sql`
      DELETE FROM conversation_inputs i
      WHERE i.buffer_expires_at IS NOT NULL AND ${where}
      RETURNING i.id, i.topic_id, i.workspace_id AS "workspaceId",
        i.agent_id AS "agentId", i.slack_team_id AS "teamId",
        i.slack_channel_id AS "channelId",
        EXISTS (
          SELECT 1 FROM judgment_batches b
          WHERE b.id = i.judgment_batch_id AND b.state = 'judged'
            AND b.model_called) AS judged`),
  );
}

/** Why removed messages went unread, as the tally column that counts them. */
type DropTally = "unjudged_count" | "unlistened_count";

/**
 * Adds the removed messages no judgment read to their channels' tallies;
 * `all`, every one of them. Its insert takes each agent's key share: a
 * caller takes it before any row it locks, as an archive locks the agent
 * first and its bindings and buffered rows after.
 */
async function tallyUnjudged(
  tx: Database,
  gone: readonly DroppedRow[],
  all = false,
  column: DropTally = "unjudged_count",
) {
  const byChannel = new Map<string, DroppedRow & { count: number }>();
  for (const row of gone) {
    if (row.judged && !all) continue;
    const key = `${row.agentId}:${row.teamId}:${row.channelId}`;
    const seen = byChannel.get(key);
    if (seen) seen.count += 1;
    else byChannel.set(key, { ...row, count: 1 });
  }
  // In one order, so two passes never wait on each other.
  for (const [, row] of [...byChannel].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const count = sql.raw(column);
    await tx.execute(sql`
      INSERT INTO judgment_channel_tallies (
        workspace_id, agent_id, slack_team_id, slack_channel_id,
        ${count}, updated_at
      ) VALUES (
        ${row.workspaceId}::uuid, ${row.agentId}::uuid, ${row.teamId},
        ${row.channelId}, ${row.count}, now()
      )
      ON CONFLICT (agent_id, slack_team_id, slack_channel_id) DO UPDATE SET
        ${count} = judgment_channel_tallies.${count} + EXCLUDED.${count},
        updated_at = EXCLUDED.updated_at`);
  }
  return [...byChannel.values()].reduce((sum, row) => sum + row.count, 0);
}

/**
 * Adds one to the channel's tally of unasked turns dropped unrun: the turn
 * of an overheard post not handed out while the post was still fresh.
 */
export async function tallyStaleTurn(
  tx: Database,
  channel: SlackChannelOf<{ workspaceId: string; agentId: string }>,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO judgment_channel_tallies (
      workspace_id, agent_id, slack_team_id, slack_channel_id,
      stale_count, updated_at
    ) VALUES (
      ${channel.workspaceId}::uuid, ${channel.agentId}::uuid,
      ${channel.teamId}, ${channel.channelId}, 1, now()
    )
    ON CONFLICT (agent_id, slack_team_id, slack_channel_id) DO UPDATE SET
      stale_count = judgment_channel_tallies.stale_count + 1,
      updated_at = EXCLUDED.updated_at`);
}

/**
 * Removes a topic that has no input and no conversation turn left. Two transactions emptying one
 * topic take its lock in turn, so the later one judges it after the earlier
 * one's rows are gone. A topic another transaction holds is left: it is
 * taking an input, or will judge the topic itself.
 */
export async function dropTopicIfEmpty(tx: Database, topicId: string) {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('conversation_topic_drop'), hashtext(${topicId}::text))`,
  );
  await tx.execute(sql`
    DELETE FROM conversation_topics
    WHERE id IN (
      SELECT t.id FROM conversation_topics t
      WHERE t.id = ${topicId}::uuid
        AND NOT EXISTS (
          SELECT 1 FROM conversation_inputs o WHERE o.topic_id = t.id)
        AND NOT EXISTS (
          SELECT 1 FROM conversation_turns ct WHERE ct.topic_id = t.id)
      FOR UPDATE SKIP LOCKED)`);
}

/**
 * Takes the key share of the agents `ids` names (a uuid or a query of them),
 * in id order, for a transaction that may then call dropUnlistenedBuffer:
 * before it locks a binding, a conversation or a buffered row, which an
 * archive takes after its agent's row lock.
 */
export async function lockAgentsForTally(tx: Database, ids: SQL) {
  await tx.execute(sql`
    SELECT 1 FROM agents WHERE id IN (${ids}) ORDER BY id FOR KEY SHARE`);
}

/** lockAgentsForTally for the agents of the surface bindings `where` picks. */
export function lockBindingAgents(tx: Database, where: SQL | undefined) {
  return lockAgentsForTally(
    tx,
    sql`SELECT agent_id FROM surface_bindings WHERE ${where ?? sql`false`}`,
  );
}

/**
 * Removes the buffered rows of an agent, or of one of its channels, that it
 * no longer listens to: called in the transaction that archived the agent,
 * left or lost the channel, or turned its listening off. Those no judgment
 * read are counted on their channels' unlistened tallies; the caller holds
 * the agent's key share already (tallyUnjudged). Returns how many went.
 */
export async function dropUnlistenedBuffer(
  tx: Database,
  scope: { agentId: string; channelId?: string },
): Promise<number> {
  const gone = await dropBufferedRows(
    tx,
    sql`i.agent_id = ${scope.agentId}::uuid${
      scope.channelId === undefined
        ? sql``
        : sql` AND i.slack_channel_id = ${scope.channelId}`
    } AND NOT ${stillListened(rowColumns)}`,
  );
  await tallyUnjudged(tx, gone, false, "unlistened_count");
  return gone.length;
}

/**
 * Removes the overheard posts `covered` picks (over alias `i`), in an
 * emergency stop's transaction: none is judged during the stop or after it.
 * They stay in Slack, where a turn asked for later reads them. The caller
 * holds what a hold takes shared, so none is held behind it. A whole
 * workspace's may be many: their topics go in one statement, with no lock of
 * their own each, and one emptied by two removals at once may stay.
 */
export async function dropOverheard(tx: Database, covered: SQL): Promise<void> {
  const gone = await deleteBufferedRows(
    tx,
    sql`${covered} AND NOT ${heldForReply()}`,
  );
  if (gone.length === 0) return;
  await tx.execute(sql`
    DELETE FROM conversation_topics
    WHERE id IN (
      SELECT t.id FROM conversation_topics t
      WHERE t.id = ANY(${`{${gone.map((row) => row.topic_id).join(",")}}`}::uuid[])
        AND NOT EXISTS (
          SELECT 1 FROM conversation_inputs o WHERE o.topic_id = t.id)
        AND NOT EXISTS (
          SELECT 1 FROM conversation_turns ct WHERE ct.topic_id = t.id)
      FOR UPDATE SKIP LOCKED)`);
  await tallyUnjudged(tx, gone, false, "unlistened_count");
}

/** Removes the buffered rows named, with the topics they leave empty. */
export function dropBufferedInputs(
  tx: Database,
  ids: readonly string[],
): Promise<number> {
  if (ids.length === 0) return Promise.resolve(0);
  return dropBuffered(
    tx,
    sql`i.id IN (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`,
  );
}

/**
 * Puts an overheard post back for the channel's next batch, as the answer its
 * judgment decided on never started: as if just heard, but fresh no longer
 * than ANSWER_RESUME_MS from the post.
 */
export async function holdOverheardAgain(tx: Database, id: string) {
  await tx.execute(sql`
    UPDATE conversation_inputs
    SET judgment_batch_id = NULL,
      received_at = least(now(), to_timestamp(slack_ts::float8)
        + make_interval(secs => ${(ANSWER_RESUME_MS - OVERHEARD_FRESH_MS) / 1000})),
      buffer_expires_at = now() + make_interval(secs => ${JUDGMENT_BUFFER_TTL_MS / 1000})
    WHERE id = ${id}::uuid AND buffer_expires_at IS NOT NULL`);
}

/**
 * Removes the buffered rows named, as dropBufferedInputs does, adding every
 * one to its channel's unjudged tally. Returns how many went.
 */
export async function dropUnjudgedInputs(
  tx: Database,
  ids: readonly string[],
): Promise<number> {
  if (ids.length === 0) return 0;
  const gone = await dropBufferedRows(
    tx,
    sql`i.id IN (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`,
  );
  await tallyUnjudged(tx, gone, true);
  return gone.length;
}

/** Removes every agent's buffered row of a message Slack deleted. */
export function dropBufferedMessage(
  tx: Database,
  message: SlackMessage,
): Promise<number> {
  return dropBuffered(
    tx,
    sql`i.workspace_id = ${message.workspaceId}::uuid
      AND i.slack_team_id = ${message.teamId}
      AND i.slack_channel_id = ${message.channelId}
      AND i.slack_ts = ${message.ts}`,
  );
}

/**
 * Gives every agent's buffered row of an edited message its new text. The
 * caller holds the message's mark lock and has just written the edit mark;
 * an edit older than the one already marked changes nothing, nor does one the
 * rows already hold. Returns how many rows it changed.
 */
export async function editBufferedMessage(
  tx: Database,
  message: SlackMessage & { at: Date; body: string },
): Promise<number> {
  const rows = rowsOf(
    await tx.execute(sql`
      UPDATE conversation_inputs
      SET body = ${message.body},
        body_edited_at = ${message.at.toISOString()}::timestamptz
      WHERE buffer_expires_at IS NOT NULL
        AND workspace_id = ${message.workspaceId}::uuid
        AND slack_team_id = ${message.teamId}
        AND slack_channel_id = ${message.channelId}
        AND slack_ts = ${message.ts}
        AND (body IS DISTINCT FROM ${message.body}
          OR body_edited_at IS DISTINCT FROM ${message.at.toISOString()}::timestamptz)
        AND EXISTS (
          SELECT 1 FROM edited_sources m
          WHERE (m.workspace_id, m.team_id, m.channel_id, m.ts) =
            (${message.workspaceId}::uuid, ${message.teamId}, ${message.channelId}, ${message.ts})
            AND m.edited_at = ${message.at.toISOString()}::timestamptz)
      RETURNING id`),
  );
  return rows.length;
}

/** What a hold did. `edited`: a later edit's text waits to be put in its row. */
export type HoldOutcome = {
  outcome: "held" | "marked" | "edited" | "not_held";
};

/**
 * Holds a message in the buffer, in the transaction that completes its inbox
 * row. However many a channel holds, none goes before its time is up: an
 * overheard message waits for its judgment, never for room. Nothing is held
 * when the message has a delete mark already (its event came late), or the
 * mark of an edit later than the text given, when the agent already has the
 * message, or when the channel stopped listening since the receive path
 * judged it.
 */
export async function holdBufferedInput(
  tx: Database,
  row: { workspaceId: string; agentId: string; teamId: string },
  input: BufferedInputReceipt,
): Promise<HoldOutcome> {
  const message = {
    workspaceId: row.workspaceId,
    teamId: row.teamId,
    channelId: input.channelId,
    ts: input.ts,
  };
  await tx.execute(lockSlackSourceMark(message));
  const key = sql`(${row.workspaceId}::uuid, ${row.teamId}, ${input.channelId}, ${input.ts})`;
  const editedAt = input.buffered.editedAt ?? null;
  const [marked] = rowsOf<{ text_kept: boolean }>(
    await tx.execute(sql`
      SELECT false AS text_kept FROM deleted_sources
      WHERE (workspace_id, team_id, channel_id, ts) = ${key}
      UNION ALL
      SELECT edited_ciphertext IS NOT NULL FROM edited_sources
      WHERE (workspace_id, team_id, channel_id, ts) = ${key}
        AND (${editedAt}::timestamptz IS NULL
          OR edited_at > ${editedAt}::timestamptz)
      LIMIT 1`),
  );
  // The topic was found or made for this message; one left with no input
  // goes with it.
  const dropEmptyTopic = () => dropTopicIfEmpty(tx, input.topicId);
  if (marked !== undefined) {
    await dropEmptyTopic();
    return { outcome: marked.text_kept ? "edited" : "marked" };
  }
  // What stops the listening updates one of these rows: shared, they make
  // that change wait for this hold, or this hold see it once committed, so
  // its removal of the channel's buffer never misses the row held here.
  if (await workspaceStopHolds(tx, row.workspaceId, "share")) {
    await dropEmptyTopic();
    return { outcome: "not_held" };
  }
  await tx.execute(sql`
    SELECT 1 FROM agents WHERE id = ${row.agentId}::uuid FOR SHARE`);
  await tx.execute(sql`
    SELECT 1 FROM surface_bindings
    WHERE agent_id = ${row.agentId}::uuid AND surface = 'slack'
      AND external_surface_id = ${input.channelId}
    ORDER BY id FOR SHARE`);
  await tx.execute(sql`
    SELECT 1 FROM conversations c
    JOIN conversation_topics t ON t.conversation_id = c.id
    WHERE t.id = ${input.topicId}::uuid FOR SHARE OF c`);
  const [heldRow] = rowsOf<{ id: ConversationInputId }>(
    await tx.execute(sql`
      INSERT INTO conversation_inputs (
        id, workspace_id, agent_id, topic_id, seq,
        slack_team_id, slack_channel_id, slack_ts,
        requester_kind, requester_id, body, buffer_expires_at
      )
      SELECT ${randomUUID()}::uuid, ${row.workspaceId}::uuid,
        ${row.agentId}::uuid, ${input.topicId}::uuid,
        COALESCE(MAX(i.seq), 0) + 1,
        ${row.teamId}, ${input.channelId}, ${input.ts},
        'slack_user', ${input.buffered.slackUserId}, ${input.buffered.body},
        now() + make_interval(secs => ${JUDGMENT_BUFFER_TTL_MS / 1000})
      FROM conversation_inputs i WHERE i.topic_id = ${input.topicId}::uuid
      HAVING ${stillListened({
        agentId: sql`${row.agentId}::uuid`,
        channelId: sql`${input.channelId}`,
        topicId: sql`${input.topicId}::uuid`,
        ...(input.judgment === undefined ? {} : { heldForReply: sql`true` }),
      })}
      ON CONFLICT (agent_id, slack_team_id, slack_channel_id, slack_ts)
        DO NOTHING
      RETURNING id`),
  );
  if (heldRow !== undefined) {
    // A person's post: the receive path holds no bot's.
    await recordSlackPostAuthors(tx, row.workspaceId, [
      {
        place: message,
        writer: { kind: "slack_user", id: input.buffered.slackUserId },
      },
    ]);
    await noteProposalReply(tx, { topicId: input.topicId, ts: input.ts });
    if (input.judgment !== undefined) {
      const bound = input.judgment === "m1_engaged" ? null : input.judgment;
      await requestReplyJudgment(tx, {
        ...message,
        agentId: row.agentId,
        topicId: input.topicId,
        inputId: heldRow.id,
        sessionId: null,
        ...(bound === null
          ? { rule: { decision: "none", reason: "stray_reply" } }
          : {
              heldAs: bound.grade,
              rule: bound.rule,
              ...(bound.workSessionId === undefined
                ? {}
                : { workSessionId: bound.workSessionId }),
            }),
      });
    }
    return { outcome: "held" };
  }
  await dropEmptyTopic();
  return { outcome: "not_held" };
}

/**
 * The bytes of text the judgment buffer holds, as its rows' bodies measure:
 * what removing a row gives back, as the table's size on disk, which a
 * delete never shrinks, does not tell. Null when it could not be read.
 */
export async function bufferedBytes(db: Database): Promise<number | null> {
  try {
    const [row] = rowsOf<{ bytes: number | string | null }>(
      await db.execute(sql`
        SELECT coalesce(sum(octet_length(body)), 0) AS bytes
        FROM conversation_inputs WHERE buffer_expires_at IS NOT NULL`),
    );
    const bytes = Number(row?.bytes);
    return Number.isFinite(bytes) ? bytes : null;
  } catch {
    return null;
  }
}

/** What one purge of the judgment buffer removed. */
export type JudgmentBufferPurge = {
  expired: number;
  /** Of `expired`, the messages no judgment that called the model read. */
  unjudged: number;
  /** Of the channels no longer listened to; their unread ones counted. */
  unlistened: number;
  /**
   * Overheard messages removed unread, oldest first, as the buffer had
   * passed its disk; counted with the unjudged on their channels' tallies.
   */
  diskDropped: number;
  /** False: the buffer's size could not be read, so none was removed for it. */
  diskRead: boolean;
  /** Ended judgment batches past M1's cap window. */
  batches: number;
};

/**
 * Removes buffered rows of replies held for their own judgment whose time is
 * up (by `now`, the database clock when unset), but one still waiting for its
 * judgment (`awaitingReplyJudgment`), and rows whose channel the agent no
 * longer listens to, up to `limit` each, with the topics they leave empty,
 * adding the ones no judgment read to their channels' tallies (unjudged and
 * unlistened). An agent an archive or an edit holds waits for a later pass. An
 * overheard message is never removed for its time: it waits for its judgment
 * or a catch-up, which removes it. Only once the buffer holds more than
 * `diskBytes` of text (JUDGMENT_BUFFER_DISK_BYTES_DEFAULT unset) are the
 * oldest overheard messages not being judged removed, unread, till it is back
 * under, counted; when its size cannot be read, none is. Then ended judgment
 * batches past M1's window, which no buffered row outlives. Returns how many
 * of each it removed; a dry run counts them. The reconciler runs it every
 * pass.
 */
export async function purgeJudgmentBuffer(
  db: Database,
  options: { limit: number; dryRun: boolean; now?: Date; diskBytes?: number },
): Promise<JudgmentBufferPurge> {
  const now =
    options.now === undefined
      ? sql`now()`
      : sql`${options.now.toISOString()}::timestamptz`;
  const pick = (which: SQL) => sql`
    SELECT i.id FROM conversation_inputs i
    WHERE i.buffer_expires_at IS NOT NULL AND ${which}
    ORDER BY i.buffer_expires_at
    LIMIT ${options.limit}`;
  const expiredRows = sql`i.buffer_expires_at <= ${now} AND ${heldForReply()} AND NOT ${awaitingReplyJudgment()}`;
  // A reply held for its own judgment past its time is the expiry's to judge.
  const unlistenedRows = sql`NOT ${stillListened(rowColumns)} AND (i.buffer_expires_at > ${now} OR NOT ${heldForReply()})`;
  const bytes = await bufferedBytes(db);
  const over =
    bytes === null
      ? 0
      : bytes - (options.diskBytes ?? JUDGMENT_BUFFER_DISK_BYTES_DEFAULT);
  // The oldest overheard rows, none a judgment holds, whose text comes to
  // what the buffer is over by.
  const diskRows = sql`i.id IN (
    SELECT o.id FROM (
      SELECT d.id, sum(octet_length(d.body))
          OVER (ORDER BY d.received_at, d.id) - octet_length(d.body) AS before
      FROM conversation_inputs d
      LEFT JOIN judgment_batches bb ON bb.id = d.judgment_batch_id
      WHERE d.buffer_expires_at IS NOT NULL
        AND bb.state IS DISTINCT FROM 'judging'
        AND NOT ${heldForReply(sql`d.id`)}
    ) o
    WHERE o.before < ${over})`;
  // A batch a buffered message still points at stays, so the message keeps
  // whether it was judged until it goes.
  const endedBatches = sql`
    SELECT b.id FROM judgment_batches b
    WHERE b.state <> 'judging'
      AND NOT EXISTS (
        SELECT 1 FROM conversation_inputs i WHERE i.judgment_batch_id = b.id)
      AND b.closed_at <= ${now} - make_interval(secs => ${M1_CHANNEL_WINDOW_MS / 1000})
    ORDER BY b.closed_at
    LIMIT ${options.limit}`;
  if (options.dryRun) {
    const count = async (which: SQL) =>
      rowsOf(await db.execute(pick(which))).length;
    const [unjudged] = rowsOf<{ count: number | string }>(
      await db.execute(sql`
        SELECT count(*) AS count FROM conversation_inputs i
        WHERE i.id IN (${pick(expiredRows)})
          AND NOT EXISTS (
            SELECT 1 FROM judgment_batches b
            WHERE b.id = i.judgment_batch_id AND b.state = 'judged'
              AND b.model_called)`),
    );
    return {
      expired: await count(expiredRows),
      unjudged: Number(unjudged?.count ?? 0),
      unlistened: await count(unlistenedRows),
      diskDropped: over > 0 ? await count(diskRows) : 0,
      diskRead: bytes !== null,
      batches: rowsOf(await db.execute(endedBatches)).length,
    };
  }
  const locked = (which: SQL) =>
    sql`i.id IN (${pick(which)} FOR UPDATE OF i SKIP LOCKED)`;
  // Removes the rows `which` picks, adding those no judgment read (`all`:
  // every one) to their channels' tallies.
  const dropTallied = (
    which: SQL,
    all = false,
    column: DropTally = "unjudged_count",
  ) =>
    db.transaction(async (tx) => {
      // The agents the tallies' keys point at, key-share locked before any
      // row goes, so their insert waits on nothing; an agent an archive
      // holds is skipped, and the archive removes its rows itself.
      const agents = rowsOf<{ id: string }>(
        await tx.execute(sql`
          SELECT a.id FROM agents a
          WHERE a.id IN (SELECT i.agent_id FROM (${pick(which)}) p
            JOIN conversation_inputs i ON i.id = p.id)
          ORDER BY a.id
          FOR KEY SHARE SKIP LOCKED`),
      );
      if (agents.length === 0) return { count: 0, unjudged: 0 };
      const gone = await dropBufferedRows(
        tx,
        locked(
          sql`${which} AND i.agent_id IN (${sql.join(
            agents.map((agent) => sql`${agent.id}::uuid`),
            sql`, `,
          )})`,
        ),
      );
      return {
        count: gone.length,
        unjudged: await tallyUnjudged(tx, gone, all, column),
      };
    });
  const expired = await dropTallied(expiredRows);
  const unlistened = await dropTallied(
    unlistenedRows,
    false,
    "unlistened_count",
  );
  const disk = over > 0 ? await dropTallied(diskRows, true) : { count: 0 };
  const batches = rowsOf(
    await db.execute(sql`
      DELETE FROM judgment_batches
      WHERE id IN (${endedBatches} FOR UPDATE OF b SKIP LOCKED)
      RETURNING id`),
  ).length;
  return {
    expired: expired.count,
    unjudged: expired.unjudged,
    unlistened: unlistened.count,
    diskDropped: disk.count,
    diskRead: bytes !== null,
    batches,
  };
}

export function createPostgresJudgmentBufferStore(
  db: Database,
): JudgmentBufferStore {
  return {
    async place(key: ChannelConversationKey): Promise<JudgmentBufferPlace> {
      const [row] = rowsOf<{
        rollout: JudgmentBufferPlace["rollout"];
        status: string;
        channel_state: JudgmentBufferPlace["channelState"] | null;
        workspace_stopped: boolean;
        shadow_since: unknown;
        awaits_invite: boolean;
        agent_stop: string | null;
      }>(
        await db.execute(sql`
          SELECT a.conversation_rollout AS rollout, a.status,
            a.conversation_shadow_since AS shadow_since,
            a.conversation_shadow_awaits_invite AS awaits_invite,
            extract(epoch FROM a.emergency_stopped_at)::text AS agent_stop,
            ${workspaceStoppedOf(sql`a.workspace_id`)} AS workspace_stopped,
            (SELECT c.channel_state FROM conversations c
              WHERE c.agent_id = a.id AND c.kind = 'channel'
                AND c.team_id = ${key.teamId}
                AND c.channel_id = ${key.channelId}) AS channel_state
          FROM agents a
          WHERE a.id = ${key.agentId}::uuid
            AND a.workspace_id = ${key.workspaceId}::uuid`),
      );
      if (row === undefined) {
        return {
          rollout: "off",
          agentActive: false,
          channelState: "active",
        };
      }
      return {
        rollout: row.rollout,
        agentActive: row.status === "active",
        ...(row.agent_stop === null ? {} : { agentStop: row.agent_stop }),
        ...(row.status === "archived" ? { agentDeleted: true } : {}),
        channelState: row.channel_state ?? "active",
        ...(row.workspace_stopped ? { workspaceStopped: true } : {}),
        // A person's choice of the switch leaves no `since`.
        ...(row.rollout === "shadow" && row.shadow_since !== null
          ? { shadowListening: true }
          : {}),
        ...(row.awaits_invite ? { awaitsInvite: true } : {}),
      };
    },

    async engagedThread(key) {
      const rows = rowsOf(
        await db.execute(sql`
          SELECT 1 WHERE ${threadEngagedBefore(
            {
              workspaceId: sql`${key.workspaceId}::uuid`,
              agentId: sql`${key.agentId}::uuid`,
              teamId: sql`${key.teamId}`,
              channelId: sql`${key.channelId}`,
              threadTs: sql`${key.threadTs}`,
              ts: sql`${key.ts}`,
            },
            sql`e.created_at > now() - make_interval(secs => ${ENGAGED_THREAD_WINDOW_MS / 1000})`,
          )}`),
      );
      return rows.length > 0;
    },
  };
}
