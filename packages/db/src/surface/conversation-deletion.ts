import { randomUUID } from "node:crypto";
import type {
  ConversationWithdrawalRecord,
  DeletionRecords,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { transactionWithBindingRetry } from "../control-shared.ts";
import {
  advanceHiddenDeletion,
  deletedBefore,
  deleteInputs,
  deleteTopicContents,
  deleteTurns,
  dropSummaryLinesOfHidden,
  dropTopicSummariesOfMessages,
  emptyTurns,
  forgetToldOf,
  inputsWithWords,
  markCleared,
  messagesGoneTo,
  POSTS_OF_TURN,
  proposalsOfHidden,
  setHiddenDeletion,
  turnsAnswering,
  turnsEmptiedWith,
  turnsGoneWith,
} from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import {
  claimDeletionRecord,
  deletionRecordNotWritten,
  recordDeletion,
} from "../deletion-records.ts";
import { forgetHandoffsOfTurns } from "../handoffs/index.ts";
import { deletionsReplayed, forgetUntakenOf } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { deleteRoutineProposalsOf } from "../routines/index.ts";
import {
  closeToPurge,
  emptyAchievementsOf,
  emptyFailuresOf,
  endWorkspaceRetention,
  forgetEarlierThreads,
  forgetFilesOfInputs,
  insertSystemReceipt,
  lockSessionForControl,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { deleteWaitsArmedBy, forgetNotesOf } from "../waits/index.ts";
import { dropRoutineDraftsOfHidden } from "./assistant-deletions.ts";
import { clearIntroductions } from "./channel-introductions.ts";
import { shutDeletedCodeChannels } from "./code-channels.ts";
import {
  type HiddenRow,
  hiddenWith,
  lockedHidden,
  placeOfHidden,
  withdrawalOf,
} from "./conversation-hiding.ts";
import { dmPostsGone } from "./dm-posts.ts";
import { keepEarlierFiles, keepFileOrigins } from "./file-origins.ts";
import { forgetFilesOfPosts } from "./forgotten-file-names.ts";
import {
  codeChannelsOf,
  type HidingPlace,
  leftUnsettled,
  topicsAt,
  topicsWithCodeChannelsAt,
} from "./hiding-places.ts";
import {
  type WithdrawalUnkept,
  withdrawAgain,
  withdrawalUnkept,
} from "./hiding-replay.ts";
import { deleteLookAroundProposals } from "./look-around-posts.ts";
import { bookPostRemovals } from "./post-removals.ts";
import { settleDeletionNotices } from "./system-notices.ts";

// Deleting a hidden conversation for good: carried out by the daily job days
// after it was booked, and again in a database restored from a backup. Its
// row stays, so the thread it was in stays closed. Memory files are not
// reached, and in Slack only Werft's own notices are.

export type ConversationDeletionRun = {
  /** Conversations with nothing left to delete. */
  finished: number;
  /** Those a later pass has to come back to. */
  waiting: number;
  failed: number;
};

/** What one run did again of what earlier releases had deleted. */
export type EarlierDeletionsRun = {
  /** Conversations gone over, each once. */
  conversations: number;
  /** Posts, messages, answers and handed files that were still there. */
  items: number;
  /** Left as they are: someone went on in the place since. */
  inUse: number;
  failed: number;
};

/** How many rows one statement of a deletion takes. */
const ROWS_AT_ONCE = 1_000;

/** Counts what a deletion finds to delete. */
type Found = { items: number };

/** An earlier release deleted it, by what that release knew of. */
const deletedEarlier = (row: HiddenRow) =>
  row.state === "deleted" &&
  row.only_session_id === null &&
  row.cleared_at === null;

/** Its words go: for the first time, or what an earlier release left. */
const underway = (row: HiddenRow | null): row is HiddenRow =>
  row !== null && (row.state === "deleting" || deletedEarlier(row));

const NO_WORDS = sql`'{"text": ""}'::jsonb`;

type Spot = { teamId: string; channelId: string; threadTs?: string };

/** The thread, and with no `threadTs` all of each code channel. */
const spotsOf = async (db: Database, place: HidingPlace): Promise<Spot[]> => [
  ...(place.thread === null ? [] : [place.thread]),
  ...(await codeChannelsOf(db, place)),
];

/** Werft's posts there that still have their words, as rows `o`. */
const postsAt = (
  workspaceId: string,
  { teamId, channelId, threadTs }: Spot,
) => sql`o.installation_id IN (SELECT i.id FROM slack_installations i
    WHERE i.workspace_id = ${workspaceId}::uuid AND i.team_id = ${teamId})
  AND o.channel_id = ${channelId}
  ${threadTs === undefined ? sql`` : sql`AND (o.thread_ts = ${threadTs} OR o.slack_ts = ${threadTs})`}
  AND o.body <> ${NO_WORDS}`;

async function emptyPosts(tx: Database, posts: SQL): Promise<void> {
  // Emptied, a row no longer says that its post is a notice.
  await bookPostRemovals(tx, posts);
  // One in a DM itself goes on saying so: its CHECK asks for a place.
  await tx.execute(sql`
    UPDATE slack_outbox o SET body = ${NO_WORDS} || CASE
      WHEN o.body @> '{"in_talk": true}' THEN '{"in_talk": true}'::jsonb
      ELSE '{}'::jsonb END
    WHERE ${posts}`);
}

/**
 * What the turns said there, as rows `o`. An answer in a DM is in no thread,
 * which `postsAt` would find it by.
 */
const postsOf = (turns: SQL) =>
  sql`o.body - 'in_talk'::text <> ${NO_WORDS} AND o.id IN (
    SELECT o.id FROM conversation_turns ct
    JOIN slack_outbox o ON ${POSTS_OF_TURN} WHERE ct.id IN (${turns}))`;

const inputsOf = (topics: SQL) =>
  sql`SELECT i.id FROM conversation_inputs i WHERE i.topic_id IN (${topics})
    UNION SELECT i.id FROM conversation_inputs i
    WHERE i.id IN (${messagesGoneTo(topics)})`;
/** Every turn in the topics, and each that answers a message gone to one. */
const turnsOf = (topics: SQL) =>
  sql`SELECT ct.id FROM conversation_turns ct WHERE ct.topic_id IN (${topics})
    UNION ${turnsAnswering(messagesGoneTo(topics))}`;
/** Those of `turnsOf` that are deleted; the others are emptied. */
const turnsGoneOf = (topics: SQL) =>
  sql`SELECT ct.id FROM conversation_turns ct WHERE ct.topic_id IN (${topics})
    UNION ${turnsGoneWith(messagesGoneTo(topics))}`;

/** What points at the messages, which goes before them. */
async function deleteOfInputs(tx: Database, inputs: SQL): Promise<void> {
  await tx.execute(sql`
    DELETE FROM conversation_judgments WHERE input_id IN (${inputs})`);
  // A web message's copy in Slack is held to its input, and so is an answer
  // that waited for that copy.
  await tx.execute(sql`DELETE FROM slack_outbox WHERE input_id IN (${inputs})`);
  await tx.execute(sql`
    UPDATE slack_outbox SET held_for_input_id = NULL, body = ${NO_WORDS}
    WHERE held_for_input_id IN (${inputs})`);
  // Those a session took go with its purge.
  await forgetFilesOfInputs(tx, sql`(${inputs})`);
}

/** What points at the turns and would outlive them. */
async function deleteOfTurns(tx: Database, turns: SQL): Promise<void> {
  await tx.execute(sql`
    DELETE FROM conversation_judgments WHERE turn_id IN (${turns})`);
  await forgetHandoffsOfTurns(tx, turns);
  await emptyPosts(tx, postsOf(turns));
}

/**
 * Of the agent's judgments in the spot's channel after the one at `after`,
 * the next `ROWS_AT_ONCE`: deletes those that cover messages of the thread
 * alone, or in a code channel all. One that also covers another thread's
 * messages stays, as it has their ids alone. Asked while the thread's
 * messages are all there, as those tell which posts were in it. Null after
 * the last.
 */
async function deleteJudgmentsAt(
  tx: Database,
  place: HidingPlace,
  agentId: string,
  { teamId, channelId, threadTs }: Spot,
  after: { at: string; id: string } | null,
): Promise<{ at: string; id: string } | null> {
  const covered =
    threadTs === undefined
      ? sql`true`
      : sql`cardinality(page.refs) > 0 AND NOT EXISTS (
          SELECT 1 FROM unnest(page.refs) AS ref (ts)
          WHERE ref.ts IS DISTINCT FROM ${threadTs} AND NOT EXISTS (
            SELECT 1 FROM conversation_inputs i
            WHERE i.workspace_id = ${place.workspaceId}::uuid
              AND i.slack_team_id = ${teamId}
              AND i.slack_channel_id = ${channelId} AND i.slack_ts = ref.ts
              AND i.topic_id IN (${topicsWithCodeChannelsAt(place)})))`;
  const [last] = rowsOf<{ at: string; id: string; n: number }>(
    await tx.execute(sql`
      WITH page AS MATERIALIZED (
        SELECT j.id, j.created_at, j.refs FROM conversation_judgments j
        WHERE j.agent_id = ${agentId}::uuid AND j.slack_team_id = ${teamId}
          AND j.slack_channel_id = ${channelId}
          ${after === null ? sql`` : sql`AND (j.created_at, j.id) > (${after.at}::timestamptz, ${after.id}::uuid)`}
        ORDER BY j.created_at, j.id LIMIT ${ROWS_AT_ONCE}),
      gone AS (
        DELETE FROM conversation_judgments j USING page
        WHERE j.id = page.id AND ${covered})
      SELECT created_at::text AS at, id::text AS id,
        (SELECT count(*) FROM page)::int AS n
      FROM page ORDER BY created_at DESC, id DESC LIMIT 1`),
  );
  return last?.n === ROWS_AT_ONCE ? { at: last.at, id: last.id } : null;
}

/**
 * What the installation holds about the conversation's messages and turns,
 * which tell what it is: goes before any of those.
 */
async function deleteAround(
  tx: Database,
  place: HidingPlace,
  hiddenId: string,
  sessionIds: readonly string[],
  now: Date,
  found: Found,
): Promise<void> {
  const { workspaceId, thread } = place;
  const topics = topicsWithCodeChannelsAt(place);
  const talks = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT DISTINCT tp.conversation_id::text AS id
      FROM conversation_topics tp WHERE tp.id IN (${topics})`),
  );
  const handedOn = await forgetEarlierThreads(
    tx,
    sessionIds,
    talks.map(({ id }) => id),
  );
  found.items += handedOn.length;
  await keepEarlierFiles(tx, workspaceId, handedOn);
  await forgetToldOf(tx, {
    topics,
    inputs: inputsOf(topics),
    turns: turnsOf(topics),
  });
  await dropTopicSummariesOfMessages(tx, topics, messagesGoneTo(topics));
  const posts = await dmPostsGone(tx, {
    hiddenId,
    topics,
    turns: turnsOf(topics),
  });
  for (let at = 0; at < posts.length; at += ROWS_AT_ONCE) {
    const ids = `{${posts.slice(at, at + ROWS_AT_ONCE).join(",")}}`;
    await emptyPosts(tx, sql`o.id = ANY(${ids}::uuid[])`);
  }
  const emptied = turnsEmptiedWith(messagesGoneTo(topics));
  await emptyPosts(tx, postsOf(emptied));
  await deleteRoutineProposalsOf(tx, emptied);
  await tx.execute(sql`
    DELETE FROM routine_cards WHERE turn_id IN (${emptied})`);
  await deleteWaitsArmedBy(tx, emptied);
  await emptyTurns(tx, emptied);
  for (const spot of await spotsOf(tx, place)) {
    const { teamId, channelId, threadTs } = spot;
    await dropSummaryLinesOfHidden(
      tx,
      { workspaceId, teamId, channelId },
      hiddenId,
    );
    const agents = rowsOf<{ id: string }>(
      await tx.execute(sql`
        SELECT DISTINCT agent_id::text AS id FROM conversation_topics
        WHERE id IN (${topics})`),
    );
    for (const { id: agentId } of agents) {
      await clearIntroductions(
        tx,
        { agentId, teamId, channelId },
        sql`SELECT ct.id FROM conversation_turns ct WHERE ct.topic_id IN (${topics})`,
        now.toISOString(),
        sql`AND ci.topic_id IN (${topics})`,
      );
    }
    await emptyPosts(tx, postsAt(workspaceId, spot));
    // One that failed keeps what Slack sent for some days.
    await tx.execute(sql`
      UPDATE slack_inbound_events SET payload = NULL
      WHERE status = 'failed' AND payload IS NOT NULL
        AND workspace_id = ${workspaceId}::uuid AND team_id = ${teamId}
        AND ${
          threadTs === undefined
            ? sql`starts_with(conversation_key,
                slack_app_id::text || ${`:${channelId}:`})`
            : sql`conversation_key
                = slack_app_id::text || ${`:${channelId}:${threadTs}`}`
        }`);
  }
  if (thread !== null) {
    await deleteLookAroundProposals(tx, proposalsOfHidden(hiddenId));
  }
  await dropRoutineDraftsOfHidden(
    tx,
    workspaceId,
    hiddenId,
    topics,
    sessionIds,
  );
}

/** What `deleteAround` and the parts left, beside what the purge takes. */
async function deleteRest(
  tx: Database,
  place: HidingPlace,
  sessionIds: readonly string[],
): Promise<void> {
  const topics = topicsWithCodeChannelsAt(place);
  await deleteOfInputs(tx, inputsOf(topics));
  await deleteOfTurns(tx, turnsGoneOf(topics));
  await deleteTopicContents(tx, topics, sessionIds);
  await forgetNotesOf(tx, sessionIds);
  await emptyAchievementsOf(tx, sessionIds);
  await forgetUntakenOf(tx, sessionIds);
}

/**
 * Carries out, once their days are over, the deletions that owners booked. Each begins by a record outside the database, or not at all: from
 * there it cannot be called off, and a restore finishes it. A pass cut short
 * is taken up by the next, as every step finds only what is left.
 */
export function createPostgresConversationDeletion(
  db: Database,
  records: DeletionRecords,
  /** With a budget a run stops part way; the next takes up the rest. */
  options: { budgetMs?: number } = {},
) {
  /** Whether the deletion is under way; false for one called off. */
  const begin = (workspaceId: string, hiddenId: string) =>
    db.transaction(async (tx) => {
      const row = await lockedHidden(tx, workspaceId, hiddenId);
      if (row?.state === "deleting") return true;
      const at = await dbNow(tx);
      if (
        row?.state !== "delete_scheduled" ||
        row.delete_after === null ||
        new Date(row.delete_after) > at
      ) {
        return false;
      }
      // Not before the recorded deletions are applied to this very database.
      if (!(await deletionsReplayed(tx))) return false;
      await advanceHiddenDeletion(tx, hiddenId, "deleting", at);
      await recordDeletion(
        tx,
        records,
        await withdrawalOf(tx, {
          kind: "conversation_deleted",
          at,
          hiddenId,
          place: placeOfHidden(workspaceId, row),
          reason: row.reason,
          deleteReason: row.delete_reason,
          sessions: await hiddenWith(tx, hiddenId),
        }),
      );
      return true;
    });

  /**
   * What the copies left out of it have to know of the messages they came of,
   * some of which an input alone names, before the inputs go.
   */
  const keepOrigins = (workspaceId: string, hiddenId: string) =>
    db.transaction(async (tx) => {
      const row = await lockedHidden(tx, workspaceId, hiddenId);
      if (!underway(row)) return;
      for (const { id } of await sessionsOf(tx, hiddenId)) {
        await keepFileOrigins(tx, id);
      }
    });

  /**
   * Forgets what the files on the conversation's posts are called. A post says
   * no thread, so it is known by what took it in, and before the purge empties
   * the turns of the sessions; one of another thread that a session was
   * opened from is that thread's.
   */
  const forgetFileNames = (workspaceId: string, hiddenId: string) =>
    db.transaction(async (tx) => {
      const row = await lockedHidden(tx, workspaceId, hiddenId);
      if (!underway(row)) return;
      const place = placeOfHidden(workspaceId, row);
      const topics = topicsAt(place);
      // The messages that are deleted, wherever in the channel they were
      // written: a talk's own are in no thread.
      await forgetFilesOfPosts(tx, workspaceId, {
        channels: await codeChannelsOf(tx, place),
        thread: place.thread,
        topics,
        hiddenId,
        messages: sql`
          SELECT e.team_id, e.channel_id, e.ts FROM conversation_engagements e
            WHERE e.conversation_turn_id IN (${turnsOf(topics)})
          UNION SELECT i.slack_team_id, i.slack_channel_id, i.slack_ts
            FROM conversation_inputs i WHERE i.id IN (${inputsOf(topics)})`,
      });
    });

  const handOver = (sessionId: string) =>
    transactionWithBindingRetry(db, async (tx, attempt) => {
      const session = await lockSessionForControl(tx, { sessionId, attempt });
      if (session !== null) {
        await endWorkspaceRetention(tx, sessionId);
        await closeToPurge(
          tx,
          session,
          await dbNow(tx),
          "superseded by the deletion of its conversation",
          "person_deleted",
        );
      }
    });

  /**
   * Whether someone went on in the place since an earlier release deleted it:
   * what is there then is theirs, and is not gone over.
   */
  const setAsideInUse = (workspaceId: string, hiddenId: string) =>
    db.transaction(async (tx) => {
      const row = await lockedHidden(tx, workspaceId, hiddenId);
      if (row === null || !deletedEarlier(row)) return false;
      const topics = topicsWithCodeChannelsAt(placeOfHidden(workspaceId, row));
      const since = rowsOf(
        await tx.execute(sql`
          SELECT 1 FROM conversation_inputs i
          WHERE i.topic_id IN (${topics}) AND i.received_at
            > ${new Date(row.deleted_at ?? 0).toISOString()}::timestamptz
          LIMIT 1`),
      );
      if (since.length === 0) return false;
      await markCleared(tx, hiddenId);
      return true;
    });

  /** The sessions hidden with it, and those whose content is not gone yet. */
  const sessionsOf = async (tx: Database, hiddenId: string) =>
    rowsOf<{ id: string; state: string | null }>(
      await tx.execute(sql`
        SELECT hs.session_id::text AS id, c.state FROM hidden_sessions hs
        LEFT JOIN session_cleanups c ON c.session_id = hs.session_id
        WHERE hs.hidden_id = ${hiddenId}::uuid`),
    );

  /**
   * Deletes the conversation's words by parts, each in a transaction of its
   * own, in the order that leaves what the next part is told by. False once
   * `till` is past with some left.
   */
  const deleteByParts = async (
    workspaceId: string,
    hiddenId: string,
    till: number,
    took: Found,
  ): Promise<boolean> => {
    /** Null for one no longer being deleted. */
    const part = <T>(work: (tx: Database, place: HidingPlace) => Promise<T>) =>
      db.transaction(async (tx) => {
        const row = await lockedHidden(tx, workspaceId, hiddenId);
        return underway(row) ? work(tx, placeOfHidden(workspaceId, row)) : null;
      });
    const idsIn = async (tx: Database, query: SQL) =>
      rowsOf<{ id: string }>(await tx.execute(query)).map(({ id }) => id);
    const these = (ids: readonly string[]) =>
      sql`SELECT unnest(${`{${ids.join(",")}}`}::uuid[])`;

    const found = await part(async (tx, place) => {
      const spots = await spotsOf(tx, place);
      const posts: string[] = [];
      for (const spot of spots) {
        const at = postsAt(workspaceId, spot);
        posts.push(
          ...(await idsIn(
            tx,
            sql`SELECT o.id::text AS id FROM slack_outbox o WHERE ${at}`,
          )),
        );
      }
      const agents = await idsIn(
        tx,
        sql`SELECT id::text AS id FROM agents WHERE workspace_id = ${workspaceId}::uuid`,
      );
      return { spots, posts, agents };
    });
    if (found === null) return true;
    took.items += found.posts.length;
    for (let at = 0; at < found.posts.length; at += ROWS_AT_ONCE) {
      const ids = these(found.posts.slice(at, at + ROWS_AT_ONCE));
      await part((tx) => emptyPosts(tx, sql`o.id IN (${ids})`));
      if (Date.now() > till) return false;
    }
    await part(async (tx, place) => {
      const sessionIds = (await sessionsOf(tx, hiddenId)).map(({ id }) => id);
      await deleteAround(
        tx,
        place,
        hiddenId,
        sessionIds,
        await dbNow(tx),
        took,
      );
    });
    // To their end, however long: only then may a message go.
    for (const spot of found.spots) {
      for (const agentId of found.agents) {
        let after: Awaited<ReturnType<typeof deleteJudgmentsAt>> = null;
        do {
          after = await part((tx, place) =>
            deleteJudgmentsAt(tx, place, agentId, spot, after),
          );
        } while (after !== null);
      }
    }
    const steps: [
      of: (topics: SQL) => SQL,
      goes: (tx: Database, ids: SQL) => Promise<void>,
    ][] = [
      [
        (topics) => inputsWithWords(inputsOf(topics)),
        async (tx, ids) => {
          await deleteOfInputs(tx, ids);
          const answers = turnsGoneWith(ids);
          await deleteOfTurns(tx, answers);
          await deleteTurns(tx, answers);
          await deleteInputs(tx, ids);
        },
      ],
      [
        (topics) => sql`${turnsGoneOf(topics)} ORDER BY id`,
        async (tx, ids) => {
          await deleteOfTurns(tx, ids);
          await deleteTurns(tx, ids);
        },
      ],
    ];
    for (const [of, goes] of steps) {
      let taken: number | null;
      do {
        taken = await part(async (tx, place) => {
          const ids = await idsIn(
            tx,
            sql`${of(topicsWithCodeChannelsAt(place))} LIMIT ${ROWS_AT_ONCE}`,
          );
          if (ids.length > 0) await goes(tx, these(ids));
          return ids.length;
        });
        took.items += taken ?? 0;
        // With none of these left, a run out of time still begins on the next.
        if (taken === ROWS_AT_ONCE && Date.now() > till) return false;
      } while (taken === ROWS_AT_ONCE);
    }
    return true;
  };

  const finish = (workspaceId: string, hiddenId: string) =>
    db.transaction(async (tx) => {
      const row = await lockedHidden(tx, workspaceId, hiddenId);
      if (!underway(row)) return undefined;
      const now = await dbNow(tx);
      const sessions = await sessionsOf(tx, hiddenId);
      const sessionIds = sessions.map((session) => session.id);
      const place = placeOfHidden(workspaceId, row);
      await deleteAround(tx, place, hiddenId, sessionIds, now, { items: 0 });
      await deleteRest(tx, place, sessionIds);
      if (sessions.some((session) => session.state !== "purged")) {
        return "waiting" as const;
      }
      // Not before: what still ends or is tried again reads them.
      await emptyFailuresOf(tx, workspaceId, sessionIds);
      if (deletedEarlier(row)) {
        await markCleared(tx, hiddenId);
        return "finished" as const;
      }
      await advanceHiddenDeletion(tx, hiddenId, "deleted", now);
      await settleDeletionNotices(
        tx,
        { workspaceId, hiddenId },
        { state: "deleted", at: now },
      );
      await shutDeletedCodeChannels(tx, hiddenId);
      await insertSystemReceipt(tx, {
        id: randomUUID(),
        ownerId: workspaceId,
        operation: "delete_conversation",
        targetRef: {
          session_id: row.session_id,
          turn_id: null,
          request_id: null,
        },
        status: "succeeded",
        result: {
          hidden_id: hiddenId,
          topic_id: row.topic_id,
          reason: row.delete_reason,
          scheduled_by: row.delete_by_user_id,
          deleted_at: now.toISOString(),
          sessions: sessions.length,
          unsettled_work: await leftUnsettled(tx, sessionIds),
        },
        requestId: null,
      });
      return "finished" as const;
    });

  return {
    async run(
      onFailure: (error: unknown) => void,
    ): Promise<ConversationDeletionRun> {
      // In no order, so that ones that keep waiting do not hold back the rest.
      const due = rowsOf<{ id: string; workspace_id: string }>(
        await db.execute(sql`
          SELECT id::text AS id, workspace_id::text AS workspace_id
          FROM hidden_conversations
          WHERE state IN ('delete_scheduled', 'deleting')
            AND only_session_id IS NULL AND delete_after <= now()
          ORDER BY random()`),
      );
      const run = { finished: 0, waiting: 0, failed: 0 };
      const till = Date.now() + (options.budgetMs ?? Number.POSITIVE_INFINITY);
      for (const { id, workspace_id: workspaceId } of due) {
        try {
          if (!(await begin(workspaceId, id))) continue;
          await keepOrigins(workspaceId, id);
          await forgetFileNames(workspaceId, id);
          for (const session of await sessionsOf(db, id)) {
            if (session.state !== "purging" && session.state !== "purged") {
              await handOver(session.id);
            }
          }
          const outcome = (await deleteByParts(workspaceId, id, till, {
            items: 0,
          }))
            ? await finish(workspaceId, id)
            : "waiting";
          if (outcome) run[outcome] += 1;
        } catch (error) {
          run.failed += 1;
          onFailure(error);
          // The store would keep each of the rest waiting as long.
          if (deletionRecordNotWritten(error)) break;
        }
      }
      return run;
    },

    /**
     * Goes once over what an earlier release deleted, for what that release
     * did not know of. After the purge of its sessions, which does the same.
     */
    async goOverEarlier(
      onFailure: (error: unknown) => void,
    ): Promise<EarlierDeletionsRun> {
      const earlier = rowsOf<{ id: string; workspace_id: string }>(
        await db.execute(sql`
          SELECT hc.id::text AS id, hc.workspace_id::text AS workspace_id
          FROM hidden_conversations hc WHERE ${deletedBefore}
          ORDER BY random()`),
      );
      const run = { conversations: 0, items: 0, inUse: 0, failed: 0 };
      for (const { id, workspace_id: workspaceId } of earlier) {
        try {
          if (await setAsideInUse(workspaceId, id)) {
            run.inUse += 1;
            continue;
          }
          await forgetFileNames(workspaceId, id);
          const took = { items: 0 };
          const till = Number.POSITIVE_INFINITY;
          await deleteByParts(workspaceId, id, till, took);
          run.items += took.items;
          if ((await finish(workspaceId, id)) === "finished") {
            run.conversations += 1;
          }
        } catch (error) {
          run.failed += 1;
          onFailure(error);
        }
      }
      return run;
    },
  };
}

/**
 * Carries on, in a restored database, a deletion that had begun: the
 * conversation is hidden from here, and the reconciler deletes it. False when
 * it was already.
 */
export function deleteConversationAgain(
  db: Database,
  record: ConversationWithdrawalRecord,
): Promise<boolean | WithdrawalUnkept> {
  return transactionWithBindingRetry(db, async (tx, attempt) => {
    const unkept = await withdrawalUnkept(tx, record);
    if (unkept !== null) return unkept;
    if (!(await claimDeletionRecord(tx, record))) return false;
    await withdrawAgain(tx, record, attempt);
    const row = await lockedHidden(tx, record.workspace_id, record.hidden_id);
    if (row?.state !== "deleted") {
      await setHiddenDeletion(tx, record.hidden_id, {
        state: "deleting",
        reason: record.delete_reason ?? "other",
        userId: null,
        after: new Date(record.at),
      });
    }
    return true;
  });
}
