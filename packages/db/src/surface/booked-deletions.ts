import { randomUUID } from "node:crypto";
import { hidingRecordPrefix } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { releaseHiddenDeletions } from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import { databaseSinceReplay } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { insertSystemReceipt } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { enqueueMemberNotice } from "./member-notices.ts";
import { settleDeletionNotices } from "./system-notices.ts";

/**
 * Lets go of the booked deletions that may have been called off since, once
 * the recorded deletions are applied and before the database is marked: the
 * conversations stay hidden, and each workspace's primary owner is told once.
 * That is every one in a restored database, and with a server started again
 * those whose hiding has no record in the bucket, whose calling off would have
 * none either. `keys` are the bucket's, none where no store is kept. Answers
 * how many it let go.
 */
export function releaseBookedDeletions(
  db: Database,
  keys: readonly string[],
): Promise<number> {
  return db.transaction(async (tx) => {
    const since = await databaseSinceReplay(tx);
    if (since === "same") return 0;
    const booked = rowsOf<{ id: string; hidden_at: Date | string }>(
      await tx.execute(sql`
        SELECT id::text AS id, hidden_at FROM hidden_conversations
        WHERE state = 'delete_scheduled' ORDER BY id FOR UPDATE`),
    );
    if (booked.length === 0) return 0;
    const kept =
      since === "restored"
        ? []
        : booked.filter(({ hidden_at }) => {
            const prefix = hidingRecordPrefix(new Date(hidden_at));
            return keys.some((key) => key.startsWith(prefix));
          });
    const at = await dbNow(tx);
    const released = await releaseHiddenDeletions(
      tx,
      kept.map(({ id }) => id),
      at,
    );
    for (const { workspaceId, ids } of released) {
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
      for (const hiddenId of ids) {
        await settleDeletionNotices(
          tx,
          { workspaceId, hiddenId },
          { state: "cancelled", byUserId: null, returned: false },
        );
      }
      const [owner] = rowsOf<{ id: string | null }>(
        await tx.execute(sql`
          SELECT primary_owner_user_id::text AS id FROM workspaces
          WHERE id = ${workspaceId}::uuid`),
      );
      if (owner?.id) {
        await enqueueMemberNotice(tx, {
          workspaceId,
          userId: owner.id,
          sourceKey: `receipt:${receiptId}`,
          kind: "conversation_deletions_released",
          facts: { count: ids.length },
        });
      }
    }
    return released.reduce((sum, { ids }) => sum + ids.length, 0);
  });
}
