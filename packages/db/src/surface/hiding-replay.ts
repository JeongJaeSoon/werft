import type { HiddenConversationState } from "@werft-ai/contracts";
import type {
  ConversationReturnRecord,
  ConversationWithdrawalRecord,
  SessionViewer,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { setHiddenDeletion } from "../conversations/index.ts";
import { claimDeletionRecord } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  begun,
  deletedAfter,
  type HiddenRow,
  hiddenById,
  hideAlso,
  lockedHidden,
  lockPlace,
  ofPlace,
  partiesOf,
  readHidden,
  sameKind,
  splitCopies,
  withdraw,
} from "./conversation-hiding.ts";
import { leaveHidden, unhide } from "./hidden-back.ts";
import type { HidingPlace } from "./hiding-places.ts";

// What the records of hidden conversations do again in a restored database.

/** Why a record of a hiding is not carried out again. */
export type WithdrawalUnkept =
  | "other_workspace"
  | "place_deleted"
  | "hidden_since";

/**
 * Hides again, in a restored database, what an owner had hidden: by no one,
 * as its record names no one. A booked deletion is booked again, and what
 * follows counts its days anew. False when it was already.
 */
export function hideConversationAgain(
  db: Database,
  record: ConversationWithdrawalRecord,
): Promise<boolean | WithdrawalUnkept> {
  return transactionWithBindingRetry(db, async (tx, attempt) => {
    const unkept = await withdrawalUnkept(tx, record);
    if (unkept !== null) return unkept;
    if (!(await claimDeletionRecord(tx, record))) return false;
    const before = await withdrawAgain(tx, record, attempt);
    if (record.delete_reason !== null && (before ?? "hidden") === "hidden") {
      await setHiddenDeletion(tx, record.hidden_id, {
        state: "delete_scheduled",
        reason: record.delete_reason,
        userId: null,
        after: deletedAfter(new Date(record.at)),
        hid: before === null,
      });
    }
    return true;
  });
}

const placeOfRecord = (record: ConversationWithdrawalRecord): HidingPlace => ({
  workspaceId: record.workspace_id,
  thread: record.thread && {
    teamId: record.thread.team_id,
    channelId: record.thread.channel_id,
    threadTs: record.thread.thread_ts,
  },
  topicId: record.topic_id,
  sessionId: record.session_id,
});

/** What else is hidden at the place the record names. */
const hiddenBefore = async (
  tx: Database,
  record: ConversationWithdrawalRecord,
) =>
  rowsOf<HiddenRow & { begun: boolean }>(
    await tx.execute(sql`
      SELECT hc.*, hc.state IN ('deleting', 'deleted') AS begun
      FROM hidden_conversations hc
      WHERE ${ofPlace(placeOfRecord(record))}
        AND hc.id <> ${record.hidden_id}::uuid`),
  );

/**
 * Null for a record that can be carried out. Not when a session or the topic
 * it names is another workspace's, nor when a conversation is being deleted at
 * its place that the record does not say was deleted before, or one was hidden
 * there after the record was made: that one stays, and nothing of the record's
 * joins it.
 */
export async function withdrawalUnkept(
  tx: Database,
  record: ConversationWithdrawalRecord,
): Promise<WithdrawalUnkept | null> {
  if (await ofOtherWorkspace(tx, record)) return "other_workspace";
  const others = (await hiddenBefore(tx, record)).filter(
    ({ id }) => !record.deleted_before.includes(id),
  );
  if (others.some(({ begun }) => begun)) return "place_deleted";
  return others.some(
    ({ hidden_at }) => new Date(hidden_at) > new Date(record.at),
  )
    ? "hidden_since"
    : null;
}

async function ofOtherWorkspace(
  tx: Database,
  record: ConversationWithdrawalRecord,
): Promise<boolean> {
  const ids = record.sessions.map((session) => session.session_id);
  const found = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM sessions WHERE id = ANY(${`{${ids.join(",")}}`}::uuid[])
        AND workspace_id <> ${record.workspace_id}::uuid
      UNION ALL
      SELECT 1 FROM conversation_topics WHERE id = ${record.topic_id}::uuid
        AND workspace_id <> ${record.workspace_id}::uuid
      LIMIT 1`),
  );
  return found.length > 0;
}

/**
 * Leaves the conversation of the record hidden, if it is not by now, with
 * every session the record names: a later one may name more. An
 * earlier hiding of its place had ended by then, so it ends here too, also
 * where no other record says that it did: it was deleted if this one says so,
 * else brought back. Answers what it was before, null for one not hidden.
 */
export async function withdrawAgain(
  tx: Database,
  record: ConversationWithdrawalRecord,
  attempt: number,
): Promise<HiddenConversationState | null> {
  const relations = new Map(
    record.sessions.map((session) => [session.session_id, session.relation]),
  );
  // Those of them the backup has.
  const there = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT ${sessions.id}::text AS id FROM ${sessions}
      WHERE ${sessions.id} = ANY(${`{${[...relations.keys()].join(",")}}`}::uuid[])`),
  ).map(({ id }) => ({ id, relation: relations.get(id) ?? "own" }));
  const place = placeOfRecord(record);
  await lockPlace(tx, place);
  const now = new Date(record.at);
  const hiding = { id: record.hidden_id, place, now, attempt };
  const already = await hiddenById(tx, record.workspace_id, record.hidden_id);
  if (already !== null) {
    if (!begun(already)) {
      const byDeletion = record.delete_reason !== null;
      await hideAlso(tx, { ...hiding, byDeletion }, async () => there);
    }
    return already.state;
  }
  for (const before of await hiddenBefore(tx, record)) {
    if (before.begun) continue;
    if (record.deleted_before.includes(before.id)) {
      await setHiddenDeletion(tx, before.id, {
        state: "deleting",
        reason: before.delete_reason ?? "other",
        userId: before.delete_by_user_id,
        after: now,
      });
    } else {
      await unhide(tx, before.id);
    }
  }
  await withdraw(
    tx,
    hiding,
    {
      reason: record.reason,
      userId: null,
      saw: false,
      sessionId: record.session_id,
      topicId: record.topic_id,
    },
    async () => there,
  );
  return null;
}

/** Of a restored database's records: no one reads what they were shown. */
const NOBODY: SessionViewer = {
  userId: null,
  apiKeyId: null,
  keyAgentId: null,
  agentIds: [],
  privateChannels: [],
};

/**
 * Brings back, in a restored database, what a person had, or calls off the
 * deletion an owner had of what was hidden before. Where an earlier release
 * booked it, the copies are split off as they were then.
 */
export function restoreConversationAgain(
  db: Database,
  record: ConversationReturnRecord,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await claimDeletionRecord(tx, record))) return false;
    if (record.kind === "conversation_restored") {
      await unhide(tx, record.hidden_id);
    } else {
      const reader = { workspaceId: record.workspace_id, viewer: NOBODY };
      const row = await lockedHidden(tx, reader.workspaceId, record.hidden_id);
      if (row === null || begun(row)) return true;
      if (row.state === "delete_scheduled") {
        await leaveHidden(tx, record.hidden_id);
      }
      const found = await readHidden(tx, reader, row);
      if (found !== null && row.deletion_hid === null) {
        const at = new Date(record.at);
        await splitCopies(tx, reader, row, sameKind(partiesOf(found)), at);
      }
    }
    return true;
  });
}
