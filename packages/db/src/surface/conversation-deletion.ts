import { randomUUID } from "node:crypto";
import {
  CONVERSATION_DELETE_AFTER_DAYS,
  type ConversationDeleteReason,
} from "@werft-ai/contracts";
import {
  type ConversationWithdrawalRecord,
  type DeletionRecords,
  type HiddenChange,
  type HidingAct,
  receiptActorOf,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { transactionWithBindingRetry } from "../control-shared.ts";
import {
  advanceHiddenDeletion,
  deleteProposalsOfHidden,
  deleteTopicContents,
  dropSummaryLinesOfHidden,
  setHiddenDeletion,
} from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import {
  claimDeletionRecord,
  deletionRecordNotWritten,
  recordDeletion,
} from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import {
  closeToPurge,
  insertPrincipalReceipt,
  insertSystemReceipt,
  lockSessionForControl,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { clearIntroductions } from "./channel-introductions.ts";
import {
  hiddenWith,
  lockedHidden,
  placeOfHidden,
  withdrawAgain,
  withdrawalOf,
} from "./conversation-hiding.ts";
import { type HidingPlace, topicsAt } from "./hiding-places.ts";
import {
  lookAroundPostKey,
  lookAroundProposalKey,
} from "./look-around-posts.ts";

// Deleting a hidden conversation for good: booked, carried out days later by
// the reconciler, and carried out again in a database restored from a backup.
// Its row stays, so the thread it was in stays closed. Memory files and what
// is in Slack are not reached.

const DELETIONS_PER_RUN = 20;
const DAY_MS = 24 * 60 * 60_000;

export type ConversationDeletionRun = {
  /** Conversations with nothing left to delete. */
  finished: number;
  /** Those a later pass has to come back to. */
  waiting: number;
  failed: number;
};

/**
 * Books the deletion of a hidden conversation, in the transaction that proved
 * who asks: the caller has checked that it is the primary owner, just now.
 */
export async function scheduleConversationDeletion(
  tx: Database,
  act: Omit<HidingAct, "viewer" | "all"> & {
    hiddenId: string;
    reason: ConversationDeleteReason;
  },
): Promise<HiddenChange> {
  const { workspaceId, hiddenId, userId, reason } = act;
  const row = await lockedHidden(tx, workspaceId, hiddenId);
  if (row === null) return { outcome: "not_found" };
  if (row.state !== "hidden") {
    return { outcome: "wrong_state", state: row.state };
  }
  const now = await dbNow(tx);
  const after = new Date(
    now.getTime() + CONVERSATION_DELETE_AFTER_DAYS * DAY_MS,
  );
  await setHiddenDeletion(tx, hiddenId, {
    state: "delete_scheduled",
    reason,
    userId,
    after,
  });
  await insertPrincipalReceipt(tx, act.principal, {
    id: act.receiptId,
    ownerId: workspaceId,
    actor: receiptActorOf(act.principal),
    operation: "schedule_conversation_deletion",
    targetRef: { session_id: row.session_id, turn_id: null, request_id: null },
    status: "succeeded",
    result: {
      hidden_id: hiddenId,
      topic_id: row.topic_id,
      reason,
      scheduled_at: now.toISOString(),
      delete_after: after.toISOString(),
    },
  });
  return { outcome: "done" };
}

/**
 * What the installation holds of the conversation outside its sessions. A
 * judgment that also covers another thread's messages stays, as it has their
 * ids alone.
 */
async function deleteContents(
  tx: Database,
  place: HidingPlace,
  hiddenId: string,
  sessionIds: readonly string[],
  now: Date,
): Promise<void> {
  const { workspaceId, thread } = place;
  const topics = topicsAt(place);
  const inputs = sql`(SELECT i.id FROM conversation_inputs i
    WHERE i.topic_id IN (${topics}))`;
  if (thread !== null) {
    const { teamId, channelId, threadTs } = thread;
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
    await tx.execute(sql`
      UPDATE slack_outbox SET body = '{"text": ""}'::jsonb
      WHERE installation_id IN (SELECT i.id FROM slack_installations i
          WHERE i.workspace_id = ${workspaceId}::uuid AND i.team_id = ${teamId})
        AND channel_id = ${channelId}
        AND (thread_ts = ${threadTs} OR slack_ts = ${threadTs})`);
    const proposals = await deleteProposalsOfHidden(tx, hiddenId);
    const cards = proposals.flatMap(({ id, run_id }) => [
      lookAroundProposalKey(id),
      lookAroundPostKey(run_id),
    ]);
    await tx.execute(sql`
      UPDATE slack_outbox SET body = '{"text": ""}'::jsonb
      WHERE dedupe_key = ANY(${`{${cards.join(",")}}`}::text[])`);
    // One that failed keeps what Slack sent for some days.
    await tx.execute(sql`
      UPDATE slack_inbound_events SET payload = NULL
      WHERE status = 'failed' AND payload IS NOT NULL
        AND workspace_id = ${workspaceId}::uuid AND team_id = ${teamId}
        AND conversation_key
          = slack_app_id::text || ${`:${channelId}:${threadTs}`}`);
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
  await deleteTopicContents(tx, topics, sessionIds);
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
  const begin = (workspaceId: string, hiddenId: string, now: Date) =>
    db.transaction(async (tx) => {
      const row = await lockedHidden(tx, workspaceId, hiddenId);
      if (row?.state === "deleting") return true;
      if (
        row?.state !== "delete_scheduled" ||
        row.delete_after === null ||
        new Date(row.delete_after) > now
      ) {
        return false;
      }
      const at = await dbNow(tx);
      await advanceHiddenDeletion(tx, hiddenId, "deleting", at);
      await recordDeletion(
        tx,
        records,
        withdrawalOf({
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

  const handOver = (sessionId: string, now: Date) =>
    transactionWithBindingRetry(db, async (tx, attempt) => {
      const session = await lockSessionForControl(tx, { sessionId, attempt });
      if (session !== null) {
        await closeToPurge(
          tx,
          session,
          now,
          "superseded by the deletion of its conversation",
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
      await deleteContents(
        tx,
        placeOfHidden(workspaceId, row),
        hiddenId,
        sessions.map((session) => session.id),
        now,
      );
      if (sessions.some((session) => session.state !== "purged")) {
        return "waiting" as const;
      }
      await advanceHiddenDeletion(tx, hiddenId, "deleted", now);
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
        },
        requestId: null,
      });
      return "finished" as const;
    });

  return {
    async run(
      now: Date,
      onFailure: (error: unknown) => void,
    ): Promise<ConversationDeletionRun> {
      // In no order, so that ones that keep waiting do not hold back the rest.
      const due = rowsOf<{ id: string; workspace_id: string }>(
        await db.execute(sql`
          SELECT id::text AS id, workspace_id::text AS workspace_id
          FROM hidden_conversations
          WHERE state IN ('delete_scheduled', 'deleting')
            AND delete_after <= ${now.toISOString()}::timestamptz
          ORDER BY random() LIMIT ${DELETIONS_PER_RUN}`),
      );
      const run = { finished: 0, waiting: 0, failed: 0 };
      for (const { id, workspace_id: workspaceId } of due) {
        try {
          if (!(await begin(workspaceId, id, now))) continue;
          for (const session of await sessionsOf(db, id)) {
            if (session.state !== "purging" && session.state !== "purged") {
              await handOver(session.id, now);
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
): Promise<boolean> {
  return transactionWithBindingRetry(db, async (tx, attempt) => {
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
