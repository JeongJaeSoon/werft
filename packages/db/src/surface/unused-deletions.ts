import { randomUUID } from "node:crypto";
import { type Caller, receiptActorOf } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { transactionWithBindingRetry } from "../control-shared.ts";
import {
  advanceUnusedDeletion,
  dropUnusedDeletions,
  insertUnusedDeletion,
} from "../conversations/index.ts";
import { hastenLinesOfSession } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import {
  bringBack,
  insertPrincipalReceipt,
  insertSystemReceipt,
  lockSessionForControl,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { placeOfRef, sessionsWhereItBegan } from "./hiding-places.ts";

// The booked deletion of a session long unused: its row among the hidden
// conversations goes with the one of its cleanup, in the same transaction.

/** The receipt of such a deletion called off by a person. */
export const RESTORE_INACTIVE_SESSION = "restore_inactive_session";

/** What the cleanup and the purge of a session do to its row. */
export const unusedDeletions = {
  async booked(tx: Database, sessionId: string): Promise<void> {
    await insertUnusedDeletion(tx, sessionId);
    await hastenLinesOfSession(tx, sessionId);
  },
  letGo: (tx: Database, sessionId: string): Promise<void> =>
    dropUnusedDeletions(tx, [sessionId]),
  async begun(tx: Database, sessionId: string): Promise<void> {
    await advanceUnusedDeletion(tx, sessionId, "deleting");
  },
  async purged(tx: Database, sessionId: string): Promise<void> {
    await advanceUnusedDeletion(tx, sessionId, "deleted");
  },
};

/** Who calls it off: on the console, or by a post in the thread. */
export type UnusedReleaser =
  | { principal: Caller; userId: string; receiptId: string }
  /** `userId` is null for one Werft has no account of. */
  | { receiptId: string; userId: string | null };

/**
 * Calls off the booked deletion of an unused session: it is in sight again,
 * and its unused days run from now. False for one that is not booked, or whose
 * days are over. The caller judged who may.
 */
export async function releaseUnused(
  tx: Database,
  sessionId: string,
  by: UnusedReleaser,
  attempt: number,
): Promise<boolean> {
  const session = await lockSessionForControl(tx, { sessionId, attempt });
  if (session === null) return false;
  const row = await bringBack(tx, {
    cause: "unused",
    sessionId,
    userId: by.userId,
  });
  if (row === null) return false;
  await dropUnusedDeletions(tx, [sessionId]);
  const receipt = {
    id: by.receiptId,
    ownerId: session.ownerId,
    operation: RESTORE_INACTIVE_SESSION,
    targetRef: { session_id: sessionId, turn_id: null, request_id: null },
    status: "succeeded" as const,
    // Ids and times only: no title, text or name.
    result: {
      deleted_at: new Date(row.deleted_at).toISOString(),
      restored_at: new Date(row.restored_at).toISOString(),
    },
  };
  if ("principal" in by) {
    await insertPrincipalReceipt(tx, by.principal, {
      ...receipt,
      actor: receiptActorOf(by.principal),
    });
  } else {
    await insertSystemReceipt(tx, {
      ...receipt,
      result: { ...receipt.result, by: "thread_post", user_id: by.userId },
      requestId: null,
    });
  }
  return true;
}

export const releaseUnusedSession = (
  db: Database,
  sessionId: string,
  by: UnusedReleaser,
): Promise<boolean> =>
  transactionWithBindingRetry(db, (tx, attempt) =>
    releaseUnused(tx, sessionId, by, attempt),
  );

/**
 * Calls off those of the sessions opened in the topic, which a person wrote in
 * again. None for the talk itself, which is no thread, and for a topic that is
 * not of the conversation.
 */
export async function releaseUnusedOfTopic(
  db: Database,
  {
    workspaceId,
    conversationId,
    topicId,
    userId,
  }: {
    workspaceId: string;
    conversationId: string;
    topicId: string;
    userId: string;
  },
): Promise<void> {
  const [thread] = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM conversation_topics
      WHERE id = ${topicId}::uuid AND NOT floor
        AND conversation_id = ${conversationId}::uuid`),
  );
  const place = thread
    ? await placeOfRef(db, workspaceId, { by: "id", id: topicId })
    : null;
  if (!place) return;
  const booked = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT c.session_id::text AS id FROM session_cleanups c
      WHERE c.state = 'deleted' AND c.workspace_id = ${workspaceId}::uuid
        AND c.session_id IN (${sessionsWhereItBegan(place)})
        AND NOT EXISTS (SELECT 1 FROM hidden_sessions hs
          WHERE hs.session_id = c.session_id)
      ORDER BY c.session_id`),
  );
  for (const { id } of booked) {
    await releaseUnusedSession(db, id, { receiptId: randomUUID(), userId });
  }
}
