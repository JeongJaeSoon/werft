import {
  type ConversationRecordsDeletionRecord,
  deletionRecord,
} from "@werft-ai/platform";
import { and, eq, isNotNull, type SQL, sql } from "drizzle-orm";
import {
  conversationSessionSourceParticipation,
  deleteChannelEngagements,
  deleteChannelSummary,
  deleteRuntimeTurns,
  dropBufferedInputs,
  leaveMentionThreadResets,
  lockSlackChannelMarks,
  lockSlackSourceMark,
  markConversationRecordsDeletedAgain,
  runtimeTurnsOf,
} from "../conversations/index.ts";
import {
  claimDeletionRecord,
  madeBy,
  unappliedOf,
} from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { conversations } from "../schema.ts";
import {
  stopSessionsOnDeletedSource,
  turnsNamingSource,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { TxSignal } from "../tx-abort.ts";
import {
  clearIntroductions,
  lockIntroductions,
} from "./channel-introductions.ts";
import { lockNoticeApp, uncarryNotices } from "./publish-notices.ts";

/** What one delete removes. */
type ConversationRecordCounts = {
  engagements: number;
  /** Line rows of every version, the history with them. */
  summaryLines: number;
  buffered: number;
  /**
   * The conversation turns of the runtime, a routine's among them; a web
   * input's turn row stays with its input.
   */
  turns: number;
  /** What those turns, and turns deleted before, posted or were to post. */
  posts: number;
  /** Channel introductions cleared; their rows stay. */
  introductions: number;
  /** Messages newly marked deleted. */
  marked: number;
};

type Conversation = {
  id: string;
  workspace_id: string;
  agent_id: string;
  kind: "channel" | "dm";
  team_id: string | null;
  channel_id: string | null;
};

type ChannelConversation = Conversation & {
  team_id: string;
  channel_id: string;
};

/** The records of a channel conversation, as one statement each sees them. */
type Records = {
  engagementTs: string[];
  bufferedIds: string[];
  /** Every message the records name, sorted. */
  touched: string[];
  /** Of those, the ones no turn or web input row holds: the ones marked. */
  marks: string[];
};

/**
 * The outbox rows, as `o`, of the conversation's turns: `turns` narrows them
 * by the turn. By the channel, as a row may outlive its turn.
 */
const postsOf = (c: ChannelConversation, turns = sql``) => sql`
  slack_outbox o
  WHERE o.agent_id = ${c.agent_id}::uuid AND o.channel_id = ${c.channel_id}
    AND o.conversation_turn_id IS NOT NULL
    AND o.installation_id IN (
      SELECT i.id FROM slack_installations i WHERE i.team_id = ${c.team_id})
    ${turns}`;

const TURN_GONE = sql`
  NOT EXISTS (SELECT 1 FROM conversation_turns t WHERE t.id = o.conversation_turn_id)`;

/** A record written between the first look and the locks: start again. */
const recordsMoved = new TxSignal("records_moved");

/** PostgreSQL chose this transaction to end a deadlock (40P01). */
const deadlocked = (error: unknown): boolean => {
  for (let e = error; e instanceof Error; e = e.cause) {
    if ((e as { code?: unknown }).code === "40P01") return true;
  }
  return false;
};

const ATTEMPTS = 3;

const texts = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}::text`),
    sql`, `,
  );

/** The ts of each of `sources`' direct sources that is a message of the channel. */
const directTsIn = (sources: SQL, teamId: string, channelId: string) => sql`
  (SELECT d->>'ts' AS ts
   FROM jsonb_array_elements(COALESCE(${sources}->'direct', '[]'::jsonb)) d
   WHERE d ? 'ts' AND d->>'team_id' = ${teamId}::text
     AND d->>'channel_id' = ${channelId}::text) s`;

async function recordsOf(
  tx: Database,
  c: ChannelConversation,
  upTo: string,
  keepSummary: boolean,
): Promise<Records> {
  const channel = sql`${c.workspace_id}::uuid, ${c.team_id}::text, ${c.channel_id}::text`;
  const engagementTs = rowsOf<{ ts: string }>(
    await tx.execute(sql`
      SELECT ts FROM conversation_engagements
      WHERE (workspace_id, team_id, channel_id) = (${channel})
        AND agent_id = ${c.agent_id}::uuid ${madeBy("created_at", upTo)}
      ORDER BY ts`),
  ).map((row) => row.ts);
  const buffered = rowsOf<{ id: string; slack_ts: string }>(
    await tx.execute(sql`
      SELECT i.id, i.slack_ts FROM conversation_inputs i
      JOIN conversation_topics t ON t.id = i.topic_id
      WHERE t.conversation_id = ${c.id}::uuid
        AND i.agent_id = ${c.agent_id}::uuid
        AND i.buffer_expires_at IS NOT NULL ${madeBy("i.received_at", upTo)}
      ORDER BY i.id`),
  );
  const summaryTs = rowsOf<{ ts: string }>(
    await tx.execute(sql`
      SELECT DISTINCT ts FROM channel_summary_line_sources
      WHERE (workspace_id, team_id, channel_id) = (${channel})
        AND NOT ${keepSummary}`),
  ).map((row) => row.ts);
  const turnTs = rowsOf<{ ts: string }>(
    await tx.execute(sql`
      SELECT DISTINCT s.ts
      FROM (SELECT ct.sources FROM ${runtimeTurnsOf(c.id, upTo)}) ct
      CROSS JOIN LATERAL ${directTsIn(sql`ct.sources`, c.team_id, c.channel_id)}`),
  ).map((row) => row.ts);
  const touched = [
    ...new Set([
      ...engagementTs,
      ...turnTs,
      ...buffered.map((row) => row.slack_ts),
      ...summaryTs,
    ]),
  ].sort();
  // A turn's input, or a web input, is the session's: it stays, and so does
  // the message it was, unmarked (its session goes on). A turn names its
  // message as a direct source before its input row is written, in another
  // transaction, so the turn counts too; a turn inserted later takes the
  // message's mark lock first.
  const held = new Set(
    touched.length === 0
      ? []
      : rowsOf<{ ts: string }>(
          await tx.execute(sql`
            SELECT m.ts FROM unnest(ARRAY[${texts(touched)}]) AS m(ts)
            WHERE EXISTS (
                SELECT 1 FROM conversation_inputs i
                WHERE (i.workspace_id, i.slack_team_id, i.slack_channel_id) = (${channel})
                  AND i.buffer_expires_at IS NULL AND i.slack_ts = m.ts)
              OR EXISTS (
                ${turnsNamingSource(
                  {
                    workspaceId: c.workspace_id,
                    teamId: c.team_id,
                    channelId: c.channel_id,
                  },
                  "m.ts",
                )})`),
        ).map((row) => row.ts),
  );
  return {
    engagementTs,
    bufferedIds: buffered.map((row) => row.id),
    touched,
    marks: touched.filter((ts) => !held.has(ts)),
  };
}

const introduced = (c: ChannelConversation) => ({
  agentId: c.agent_id,
  teamId: c.team_id,
  channelId: c.channel_id,
});

const turnIdsOf = (c: ChannelConversation, upTo: string) =>
  sql`SELECT ct.id FROM ${runtimeTurnsOf(c.id, upTo)}`;

const within = (inner: readonly string[], outer: readonly string[]) => {
  const all = new Set(outer);
  return inner.every((ts) => all.has(ts));
};

/**
 * Carries out a recorded delete in a restored database: the rows made by its
 * time, and the channel's summary whole. Names nobody and writes no receipt,
 * as the record does not say who. False when it was already.
 *
 * Marked applied last, so that a start cut short before the sessions stopped
 * does it over.
 */
export async function deleteConversationRecordsAgain(
  db: Database,
  record: ConversationRecordsDeletionRecord,
): Promise<boolean> {
  await removeConversationRecords(db, {
    conversationId: record.conversation_id,
    upTo: record.at,
  });
  return claimDeletionRecord(db, record);
}

/**
 * Finishes the deletes of a release that left the outbox rows of the
 * conversation's answers and its routine turns. Every delete that removed
 * anything left its time on the conversation, so that finds them all. What
 * the conversation has since stays, its channel's summary too: the delete
 * took the one there was. Each is done once, noted as its deletion record is
 * when applied; one made by a release that took these rows is noted already.
 * Answers how many it finished; one that fails goes to `onFailure` and waits
 * for the next call.
 */
export async function finishEarlierRecordDeletes(
  db: Database,
  options: {
    budgetMs: number;
    onFailure: (conversationId: string, error: unknown) => void;
  },
): Promise<number> {
  const until = Date.now() + options.budgetMs;
  // In no order, so that ones that keep failing do not hold back the rest.
  const deletes = await db
    .select({
      id: conversations.id,
      workspace_id: conversations.workspaceId,
      at: conversations.recordsDeletedAt,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.kind, "channel"),
        isNotNull(conversations.recordsDeletedAt),
      ),
    )
    .orderBy(sql`random()`);
  const records = deletes.map(
    ({ id, workspace_id, at }) =>
      deletionRecord({
        kind: "conversation_records_deleted",
        workspace_id,
        conversation_id: id,
        at: at as Date,
      }) as ConversationRecordsDeletionRecord,
  );
  let finished = 0;
  for (const record of await unappliedOf(db, records)) {
    if (Date.now() >= until) break;
    try {
      await removeConversationRecords(db, {
        conversationId: record.conversation_id,
        upTo: record.at,
        keepSummary: true,
      });
      if (await claimDeletionRecord(db, record)) finished += 1;
    } catch (error) {
      options.onFailure(record.conversation_id, error);
    }
  }
  return finished;
}

/**
 * Removes one channel conversation's records made by `upTo`: the agent's
 * engagement rows in the channel, the channel's summary with its history, the
 * conversation's turns of the conversation runtime with the outbox rows that
 * post for them, and the agent's buffered messages of the conversation. A
 * post still waiting is not sent. Sessions, their turns, inputs, events,
 * transcripts and checkpoints stay; so does the conversation row, which takes
 * the time. Null for a DM conversation or an unknown one.
 *
 * Before anything goes, every message the records name that no turn or web
 * input holds is marked deleted (reason `admin_deleted`): a send or a turn
 * with it among its sources is refused from then, and after the commit each
 * session holding it stops (stopSessionsOnDeletedSource). A session with only
 * its own input goes on. Calling again removes nothing more, but stops what a
 * failure after an earlier commit left running.
 */
export async function removeConversationRecords(
  db: Database,
  input: { conversationId: string; upTo: string; keepSummary?: true },
): Promise<{
  counts: ConversationRecordCounts;
  /** Sessions stopped for a message such a delete marked, this call. */
  sessionsStopped: string[];
} | null> {
  const { upTo, keepSummary = false } = input;
  const find = async (tx: Database, lock: boolean) =>
    rowsOf<Conversation>(
      await tx.execute(sql`
        SELECT id, workspace_id, agent_id, kind, team_id, channel_id
        FROM conversations WHERE id = ${input.conversationId.toLowerCase()}::uuid
        ${lock ? sql`FOR UPDATE` : sql``}`),
    )[0];
  const first = await find(db, false);
  if (first?.kind !== "channel") return null;
  const conversation = first as ChannelConversation;
  const place = {
    workspaceId: conversation.workspace_id,
    teamId: conversation.team_id,
    channelId: conversation.channel_id,
  };

  let counts: ConversationRecordCounts | undefined;
  for (let attempt = 1; counts === undefined; attempt++) {
    try {
      counts = await db.transaction(async (tx) => {
        const seen = await recordsOf(tx, conversation, upTo, keepSummary);
        // The app before its posts, as its delete takes them; the posts
        // before the mark locks, as a send does.
        await lockNoticeApp(tx, conversation.agent_id);
        await tx.execute(
          sql`SELECT 1 FROM ${postsOf(conversation)} ORDER BY o.id FOR UPDATE OF o`,
        );
        // Then mark locks, which every write naming a message takes first;
        // then the summary row before the conversation: a Slack channel delete
        // holds the summary while it waits on a buffer hold, which waits on
        // the conversation.
        await tx.execute(lockSlackChannelMarks(place, "shared"));
        for (const ts of seen.touched) {
          await tx.execute(lockSlackSourceMark({ ...place, ts }));
        }
        // An introduction's own pass holds it while it writes its turn or
        // its post, which wait on the conversation and the turn.
        await tx.execute(lockIntroductions(introduced(conversation)));
        // With no summary row this attempt has none to lock or delete; one
        // made since names a message not seen, so the attempt starts again
        // and takes it.
        const summaryHeld =
          !keepSummary &&
          rowsOf(
            await tx.execute(sql`
            SELECT 1 FROM channel_summaries
            WHERE (workspace_id, team_id, channel_id) =
              (${place.workspaceId}::uuid, ${place.teamId}, ${place.channelId})
            FOR UPDATE`),
          ).length > 0;
        await find(tx, true);
        const records = await recordsOf(tx, conversation, upTo, keepSummary);
        if (!within(records.touched, seen.touched)) throw recordsMoved.abort();
        const marked =
          records.marks.length === 0
            ? 0
            : rowsOf(
                await tx.execute(sql`
                  INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at, reason, marked_at)
                  SELECT ${place.workspaceId}::uuid, ${place.teamId}, ${place.channelId}, m.ts, now(), 'admin_deleted', clock_timestamp()
                  FROM unnest(ARRAY[${texts(records.marks)}]) AS m(ts)
                  ON CONFLICT DO NOTHING
                  RETURNING ts`),
              ).length;
        if (records.marks.length > 0) {
          await tx.execute(sql`
            DELETE FROM edited_sources
            WHERE (workspace_id, team_id, channel_id) =
                (${place.workspaceId}::uuid, ${place.teamId}, ${place.channelId})
              AND ts IN (${texts(records.marks)})`);
        }
        const summary = summaryHeld
          ? await deleteChannelSummary(tx, place)
          : { lines: 0, sourceTs: [] };
        if (!within(summary.sourceTs, seen.touched)) throw recordsMoved.abort();
        // A mention turn under way leaves its thread "processing", and the
        // rows that would set it back go below: the thread is left to be
        // set back on its own.
        await tx.execute(leaveMentionThreadResets(conversation.id));
        // An engagement is written without the conversation's lock: all of
        // the conversation's go, and one not seen before starts again.
        const engagementTs = await deleteChannelEngagements(
          tx,
          { ...place, agentId: conversation.agent_id },
          upTo,
        );
        if (!within(engagementTs, seen.touched)) throw recordsMoved.abort();
        const engagements = engagementTs.length;
        // After the engagements that point at them, before the buffer, so
        // the topics they leave empty go with it. A turn under way finds
        // its row gone and writes no result; its calls stay, unlinked.
        // A turn begun since names messages under the locks it took, which
        // need not be these: one not seen starts again.
        const gone = await deleteRuntimeTurns(tx, conversation.id, upTo);
        const turns = gone.length;
        const turnTs = gone.flatMap(({ sources }) =>
          (sources?.direct ?? []).flatMap((s) =>
            s.ts !== undefined &&
            s.team_id === place.teamId &&
            s.channel_id === place.channelId
              ? [s.ts]
              : [],
          ),
        );
        if (!within(turnTs, seen.touched)) throw recordsMoved.abort();
        const introductions = await clearIntroductions(
          tx,
          introduced(conversation),
          turnIdsOf(conversation, upTo),
          upTo,
        );
        const deleted = rowsOf<{ dedupe_key: string; status: string }>(
          await tx.execute(sql`
              DELETE FROM ${postsOf(conversation, sql`AND ${TURN_GONE}`)}
              RETURNING o.dedupe_key, o.status`),
        );
        const posts = deleted.length;
        await uncarryNotices(
          tx,
          conversation.agent_id,
          deleted.flatMap((post) =>
            ["sending", "sent", "uncertain"].includes(post.status)
              ? []
              : [post.dedupe_key],
          ),
        );
        const buffered = await dropBufferedInputs(tx, records.bufferedIds);
        // M1's judgments name the posts they judged: they go with them.
        await tx.execute(sql`
            DELETE FROM conversation_judgments
            WHERE conversation_id = ${conversation.id}::uuid
              ${madeBy("created_at", upTo)}`);
        const removed = {
          engagements,
          summaryLines: summary.lines,
          buffered,
          turns,
          posts,
          introductions,
          marked,
        };
        if (Object.values(removed).some((n) => n > 0)) {
          await markConversationRecordsDeletedAgain(tx, conversation.id, upTo);
        }
        return removed;
      });
    } catch (error) {
      // Each attempt rolls back whole, so a deadlock with a write that takes
      // the same rows in another order (an archive's buffer purge) retries.
      const retry = recordsMoved.caught(error) || deadlocked(error);
      if (!retry || attempt >= ATTEMPTS) throw error;
    }
  }

  // After the commit, each session in its own transaction, as a Slack delete
  // does. Every such mark of the channel, so a call again finishes what an
  // earlier one's failure left.
  const adminMarks = rowsOf<{ ts: string }>(
    await db.execute(sql`
      SELECT ts FROM deleted_sources
      WHERE (workspace_id, team_id, channel_id) =
          (${place.workspaceId}::uuid, ${place.teamId}, ${place.channelId})
        AND reason = 'admin_deleted'
      ORDER BY ts`),
  );
  const sessionsStopped: string[] = [];
  for (const { ts } of adminMarks) {
    sessionsStopped.push(
      ...(await stopSessionsOnDeletedSource(
        db,
        { ...place, ts },
        conversationSessionSourceParticipation,
      )),
    );
  }
  return { counts, sessionsStopped };
}
