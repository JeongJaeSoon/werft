import { randomUUID } from "node:crypto";
import type {
  ConversationWithdrawalRecord,
  DeletionRecords,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { transactionWithBindingRetry } from "../control-shared.ts";
import {
  advanceHiddenDeletion,
  deleteTopicContents,
  dropSummaryLinesOfHidden,
  proposalsOfHidden,
  setHiddenDeletion,
} from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import {
  claimDeletionRecord,
  deletionRecordNotWritten,
  recordDeletion,
} from "../deletion-records.ts";
import { forgetHandoffsOfTurns } from "../handoffs/index.ts";
import {
  deleteMemoryOf,
  deletionsReplayed,
  forgetUntakenOf,
} from "../memory/index.ts";
import type { Database } from "../queries.ts";
import {
  closeToPurge,
  emptyAchievementsOf,
  emptyFailuresOf,
  endWorkspaceRetention,
  forgetFilesOfInputs,
  insertSystemReceipt,
  lockSessionForControl,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { forgetNotesOf } from "../waits/index.ts";
import { clearIntroductions } from "./channel-introductions.ts";
import { shutDeletedCodeChannels } from "./code-channels.ts";
import {
  hiddenWith,
  lockedHidden,
  placeOfHidden,
  type WithdrawalUnkept,
  withdrawAgain,
  withdrawalOf,
  withdrawalUnkept,
} from "./conversation-hiding.ts";
import { keepFileOrigins } from "./file-origins.ts";
import {
  codeChannelsOf,
  type HidingPlace,
  leftUnsettled,
  topicsAt,
  topicsWithCodeChannelsAt,
} from "./hiding-places.ts";
import { deleteLookAroundProposals } from "./look-around-posts.ts";
import { bookPostRemovals } from "./post-removals.ts";

// Deleting a hidden conversation for good: carried out by the reconciler days
// after it was booked, and again in a database restored from a backup. Its
// row stays, so the thread it was in stays closed. What its sessions wrote in
// memory goes with it only where that was booked too, and in Slack only
// Werft's own notices do.

const DELETIONS_PER_RUN = 20;

export type ConversationDeletionRun = {
  /** Conversations with nothing left to delete. */
  finished: number;
  /** Those a later pass has to come back to. */
  waiting: number;
  failed: number;
};

/**
 * What the installation holds of the conversation beside what the purge of
 * its sessions takes. A judgment that also covers another thread's messages
 * stays, as it has their ids alone.
 */
async function deleteContents(
  tx: Database,
  place: HidingPlace,
  hiddenId: string,
  sessionIds: readonly string[],
  now: Date,
): Promise<void> {
  const { workspaceId, thread } = place;
  const topics = topicsWithCodeChannelsAt(place);
  const inputs = sql`(SELECT i.id FROM conversation_inputs i
    WHERE i.topic_id IN (${topics}))`;
  // With no thread, all of a code channel.
  const codeChannels = await codeChannelsOf(tx, place);
  const spots: { teamId: string; channelId: string; threadTs?: string }[] = [
    ...(thread === null ? [] : [thread]),
    ...codeChannels,
  ];
  for (const { teamId, channelId, threadTs } of spots) {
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
    const posts = sql`o.installation_id IN (SELECT i.id FROM slack_installations i
          WHERE i.workspace_id = ${workspaceId}::uuid AND i.team_id = ${teamId})
        AND o.channel_id = ${channelId}
        ${threadTs === undefined ? sql`` : sql`AND (o.thread_ts = ${threadTs} OR o.slack_ts = ${threadTs})`}`;
    // Emptied, a row no longer says that its post is a notice.
    await bookPostRemovals(tx, posts);
    await tx.execute(sql`
      UPDATE slack_outbox o SET body = '{"text": ""}'::jsonb WHERE ${posts}`);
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
    if (threadTs === undefined) {
      await tx.execute(sql`
        DELETE FROM conversation_judgments
        WHERE workspace_id = ${workspaceId}::uuid
          AND slack_team_id = ${teamId} AND slack_channel_id = ${channelId}`);
    }
  }
  if (thread !== null) {
    await deleteLookAroundProposals(tx, proposalsOfHidden(hiddenId));
  }
  await tx.execute(sql`
    DELETE FROM conversation_judgments j
    WHERE j.workspace_id = ${workspaceId}::uuid AND (
      j.input_id IN ${inputs}
      OR j.turn_id IN (SELECT ct.id FROM conversation_turns ct
        WHERE ct.topic_id IN (${topics}))
      OR (j.slack_team_id = ${thread?.teamId ?? null}
        AND j.slack_channel_id = ${thread?.channelId ?? null}
        AND cardinality(j.refs) > 0
        AND j.refs <@ ARRAY(SELECT ${thread?.threadTs ?? null}::text
          UNION SELECT i.slack_ts FROM conversation_inputs i
          WHERE i.topic_id IN (${topics}) AND i.slack_ts IS NOT NULL)))`);
  // A web message's copy in Slack is held to its input, and so is an answer
  // that waited for that copy.
  await tx.execute(sql`DELETE FROM slack_outbox WHERE input_id IN ${inputs}`);
  await tx.execute(sql`
    UPDATE slack_outbox SET held_for_input_id = NULL, body = '{"text": ""}'::jsonb
    WHERE held_for_input_id IN ${inputs}`);
  await forgetHandoffsOfTurns(
    tx,
    sql`SELECT ct.id FROM conversation_turns ct WHERE ct.topic_id IN (${topics})`,
  );
  // Those a session took go with its purge.
  await forgetFilesOfInputs(tx, inputs);
  await deleteTopicContents(tx, topics, sessionIds);
  await forgetNotesOf(tx, sessionIds);
  await emptyAchievementsOf(tx, sessionIds);
  await forgetUntakenOf(tx, sessionIds);
}

/**
 * Carries out, once their days are over, the deletions the primary owner
 * booked. Each begins by a record outside the database, or not at all: from
 * there it cannot be called off, and a restore finishes it. A pass cut short
 * is taken up by the next, as every step finds only what is left.
 */
export function createPostgresConversationDeletion(
  db: Database,
  records: DeletionRecords,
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
          memory: row.delete_memory === true,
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
      if (row?.state !== "deleting") return;
      for (const { id } of await sessionsOf(tx, hiddenId)) {
        await keepFileOrigins(tx, id);
      }
    });

  /**
   * Forgets what the files on the thread's posts are called. A post says no
   * thread, so it is known by what took it in, and before the purge empties
   * the turns of the sessions; one of another thread that a session was
   * opened from is that thread's.
   */
  const forgetFileNames = (workspaceId: string, hiddenId: string) =>
    db.transaction(async (tx) => {
      const row = await lockedHidden(tx, workspaceId, hiddenId);
      if (row?.state !== "deleting") return;
      const place = placeOfHidden(workspaceId, row);
      if (place.thread === null) return;
      // The post first, as whoever writes both does.
      const forgetOf = async (posts: SQL) => {
        await tx.execute(sql`
          UPDATE slack_post_authors p SET files = NULL
          WHERE p.workspace_id = ${workspaceId}::uuid AND p.files IS NOT NULL
            AND ${posts}`);
        await tx.execute(sql`
          DELETE FROM slack_held_files h USING slack_post_authors p
          WHERE (h.workspace_id, h.team_id, h.channel_id, h.ts)
              = (p.workspace_id, p.team_id, p.channel_id, p.ts)
            AND p.workspace_id = ${workspaceId}::uuid AND ${posts}`);
      };
      for (const at of await codeChannelsOf(tx, place)) {
        await forgetOf(sql`p.team_id = ${at.teamId}
          AND p.channel_id = ${at.channelId}`);
      }
      const { teamId, channelId, threadTs } = place.thread;
      const topics = topicsAt(place);
      const named = (sources: SQL) => sql`${sources} -> 'direct' @>
        jsonb_build_array(jsonb_build_object('team_id', p.team_id,
          'channel_id', p.channel_id, 'ts', p.ts))`;
      await forgetOf(sql`p.team_id = ${teamId}
          AND p.channel_id = ${channelId}
          AND (p.ts = ${threadTs}
            OR EXISTS (SELECT 1 FROM conversation_inputs i
              WHERE i.topic_id IN (${topics}) AND i.slack_ts = p.ts)
            OR EXISTS (SELECT 1 FROM conversation_turns ct
              WHERE ct.topic_id IN (${topics}) AND ${named(sql`ct.sources`)})
            OR EXISTS (SELECT 1 FROM hidden_sessions hs
              JOIN turns t ON t.session_id = hs.session_id
              WHERE hs.hidden_id = ${hiddenId}::uuid
                AND ${named(sql`t.sources`)})
              AND NOT EXISTS (SELECT 1 FROM conversation_topics tp
                WHERE tp.workspace_id = p.workspace_id
                  AND tp.slack_team_id = p.team_id
                  AND tp.slack_channel_id = p.channel_id
                  AND tp.slack_thread_ts <> ${threadTs}
                  AND (tp.slack_thread_ts = p.ts
                    OR EXISTS (SELECT 1 FROM conversation_inputs i
                      WHERE i.topic_id = tp.id AND i.slack_ts = p.ts)
                    OR EXISTS (SELECT 1 FROM conversation_turns ct
                      WHERE ct.topic_id = tp.id
                        AND ${named(sql`ct.sources`)}))))`);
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

  /** The sessions hidden with it, and those whose content is not gone yet. */
  const sessionsOf = async (tx: Database, hiddenId: string) =>
    rowsOf<{ id: string; state: string | null }>(
      await tx.execute(sql`
        SELECT hs.session_id::text AS id, c.state FROM hidden_sessions hs
        LEFT JOIN session_cleanups c ON c.session_id = hs.session_id
        WHERE hs.hidden_id = ${hiddenId}::uuid`),
    );

  const finish = (workspaceId: string, hiddenId: string) =>
    db.transaction(async (tx) => {
      const row = await lockedHidden(tx, workspaceId, hiddenId);
      if (row?.state !== "deleting") return undefined;
      const now = await dbNow(tx);
      const sessions = await sessionsOf(tx, hiddenId);
      const sessionIds = sessions.map((session) => session.id);
      const place = placeOfHidden(workspaceId, row);
      await deleteContents(tx, place, hiddenId, sessionIds, now);
      if (row.delete_memory) await deleteMemoryOf(tx, workspaceId, sessionIds);
      if (sessions.some((session) => session.state !== "purged")) {
        return "waiting" as const;
      }
      // Not before: what still ends or is tried again reads them.
      await emptyFailuresOf(tx, workspaceId, sessionIds);
      await advanceHiddenDeletion(tx, hiddenId, "deleted", now);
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
            AND delete_after <= now()
          ORDER BY random() LIMIT ${DELETIONS_PER_RUN}`),
      );
      const run = { finished: 0, waiting: 0, failed: 0 };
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
          const outcome = await finish(workspaceId, id);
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
        memory: record.delete_memory === true,
      });
    }
    return true;
  });
}
