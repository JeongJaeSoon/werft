import { randomUUID } from "node:crypto";
import { hidingRecordPrefix } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { noteDeletionsReleased } from "../access-control/index.ts";
import { putOffHiddenDeletions } from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import { databaseSinceReplay, markRestored } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { insertSystemReceipt, startCleanupOver } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { endBooking, lockedHidden } from "./conversation-hiding.ts";
import { enqueueMemberNotice } from "./member-notices.ts";
import { settleDeletionNotices } from "./system-notices.ts";

/**
 * Lets go of the booked deletions that may have been called off since, once
 * the recorded deletions are applied and before the database is marked: each
 * conversation is as it was before its booking, and each workspace's primary
 * owner is told once. That is every one in a restored database, and with a
 * server started again those whose hiding has no record in the bucket, whose
 * calling off would have none either. `keys` are the bucket's, none where no
 * store is kept. In a restored database the cleanup of unused sessions starts
 * over as well. Answers how many it let go.
 */
export function releaseBookedDeletions(
  db: Database,
  keys: readonly string[],
): Promise<number> {
  return db.transaction(async (tx) => {
    const since = await databaseSinceReplay(tx);
    if (since === "same") return 0;
    if (since === "restored") await startCleanupOver(tx);
    const booked = rowsOf<{
      id: string;
      workspace_id: string;
      hidden_at: Date | string;
    }>(
      await tx.execute(sql`
        SELECT id::text AS id, workspace_id::text AS workspace_id, hidden_at
        FROM hidden_conversations
        WHERE state = 'delete_scheduled' ORDER BY id`),
    );
    if (booked.length === 0) return 0;
    const at = await dbNow(tx);
    const kept: string[] = [];
    const released = new Map<string, string[]>();
    for (const { id, workspace_id, hidden_at } of booked) {
      const prefix = hidingRecordPrefix(new Date(hidden_at));
      if (since !== "restored" && keys.some((key) => key.startsWith(prefix))) {
        kept.push(id);
        continue;
      }
      // Another API that starts as well may have let it go meanwhile.
      const row = await lockedHidden(tx, workspace_id, id);
      if (row?.state !== "delete_scheduled") continue;
      await settleDeletionNotices(
        tx,
        { workspaceId: workspace_id, hiddenId: id },
        { state: "cancelled", byUserId: null, returned: row.returns },
      );
      await endBooking(tx, workspace_id, row, at);
      released.set(workspace_id, [...(released.get(workspace_id) ?? []), id]);
    }
    await putOffHiddenDeletions(tx, kept, at);
    for (const [workspaceId, ids] of released) {
      const receiptId = randomUUID();
      await insertSystemReceipt(tx, {
        id: receiptId,
        ownerId: workspaceId,
        operation: "release_conversation_deletions",
        targetRef: {
          resource: { kind: "workspace", id: workspaceId },
          workspace_id: workspaceId,
        },
        status: "succeeded",
        result: {
          count: ids.length,
          hidden_ids: ids,
          released_at: at.toISOString(),
        },
        requestId: null,
      });
      const owner = await noteDeletionsReleased(
        tx,
        workspaceId,
        ids.length,
        at,
      );
      if (owner !== null) {
        await enqueueMemberNotice(tx, {
          workspaceId,
          userId: owner,
          sourceKey: `receipt:${receiptId}`,
          kind: "conversation_deletions_released",
          facts: { count: ids.length },
        });
      }
    }
    return [...released.values()].flat().length;
  });
}

/** What counts days in a database, each from a time before its backup. */
export type DaysCounted = {
  /** Unused sessions told that they will be hidden. */
  sessions_told: number;
  /** Unused sessions hidden, to be deleted once their restore days are over. */
  sessions_hidden: number;
  /** Conversations an owner booked the deletion of. */
  booked_deletions: number;
};

/** What `startDaysOver` would start over. */
export async function daysCounted(db: Database): Promise<DaysCounted> {
  const [counted] = rowsOf<DaysCounted>(
    await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM session_cleanups
          WHERE state = 'notified') AS sessions_told,
        (SELECT count(*)::int FROM session_cleanups
          WHERE state = 'deleted') AS sessions_hidden,
        (SELECT count(*)::int FROM hidden_conversations
          WHERE state = 'delete_scheduled') AS booked_deletions`),
  );
  return counted as DaysCounted;
}

/**
 * What a database loaded from a dump does by itself as the API starts, for one
 * an operator says is restored: the cleanup of unused sessions starts over and
 * every booked deletion is let go. The API then does so too with what the
 * records bring back. Answers what was started over.
 */
export function startDaysOver(db: Database): Promise<DaysCounted> {
  return db.transaction(async (tx) => {
    await markRestored(tx);
    const counted = await daysCounted(tx);
    await releaseBookedDeletions(tx, []);
    return counted;
  });
}
