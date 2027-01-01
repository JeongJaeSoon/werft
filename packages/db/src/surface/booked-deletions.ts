import { randomUUID } from "node:crypto";
import { hidingRecordPrefix } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import {
  putOffHiddenDeletions,
  restartHiddenDeletion,
} from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import { databaseSinceReplay, markRestored } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { workspaces } from "../schema.ts";
import { insertSystemReceipt, startCleanupOver } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { deletedAfter } from "./conversation-hiding.ts";
import { enqueueMemberNotice } from "./member-notices.ts";
import { retimeDeletionNotices } from "./system-notices.ts";

/**
 * Counts the days of booked deletions anew, as one may have been called off
 * since: once the recorded deletions are applied and before the database is
 * marked. In a restored database that is every one, of a conversation and of
 * an unused session, and with a server started again those whose hiding has
 * no record in the bucket, whose calling off would have none either. Each
 * workspace's primary owner is told once. `keys` are the bucket's, none where
 * no store is kept. Answers how many it counts anew.
 */
export function restartBookedDeletions(
  db: Database,
  keys: readonly string[],
): Promise<number> {
  return db.transaction(async (tx) => {
    const since = await databaseSinceReplay(tx);
    if (since === "same") return 0;
    const restored = since === "restored";
    if (restored) await startCleanupOver(tx);
    const booked = rowsOf<{
      id: string;
      workspace_id: string;
      hidden_at: Date | string;
      unused: boolean;
    }>(
      await tx.execute(sql`
        SELECT id::text AS id, workspace_id::text AS workspace_id, hidden_at,
          only_session_id IS NOT NULL AS unused
        FROM hidden_conversations hc
        WHERE state = 'delete_scheduled'
          -- One being purged is not put off any more.
          AND NOT EXISTS (SELECT 1 FROM session_cleanups c
            WHERE c.session_id = hc.only_session_id AND c.state <> 'deleted')
        ORDER BY id`),
    );
    if (booked.length === 0) return 0;
    const at = await dbNow(tx);
    const kept: string[] = [];
    const restarted = new Map<string, string[]>();
    for (const { id, workspace_id, hidden_at, unused } of booked) {
      const prefix = hidingRecordPrefix(new Date(hidden_at));
      if (!restored && unused) continue;
      if (!restored && keys.some((key) => key.startsWith(prefix))) {
        kept.push(id);
        continue;
      }
      // That of a session stands with its cleanup, started over above.
      if (!unused) await restartHiddenDeletion(tx, id, deletedAfter(at));
      restarted.set(workspace_id, [...(restarted.get(workspace_id) ?? []), id]);
    }
    await putOffHiddenDeletions(tx, kept, at);
    await retimeDeletionNotices(tx, [...restarted.values()].flat());
    for (const [workspaceId, ids] of restarted) {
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
      const [workspace] = await tx
        .select({ owner: workspaces.primaryOwnerUserId })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId));
      const owner = workspace?.owner ?? null;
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
    return [...restarted.values()].flat().length;
  });
}

/** What counts days in a database, each from a time before its backup. */
export type DaysCounted = {
  /** Sessions whose deletion is booked as nobody used them. */
  unused_sessions: number;
  /** Conversations whose deletion an owner booked. */
  booked_deletions: number;
};

/** What `startDaysOver` would start over. */
export async function daysCounted(db: Database): Promise<DaysCounted> {
  const [counted] = rowsOf<DaysCounted>(
    await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM session_cleanups
          WHERE state = 'deleted') AS unused_sessions,
        (SELECT count(*)::int FROM hidden_conversations
          WHERE state = 'delete_scheduled'
            AND only_session_id IS NULL) AS booked_deletions`),
  );
  return counted as DaysCounted;
}

/**
 * What a database loaded from a dump does by itself as the API starts, for one
 * an operator says is restored: the days of every booked deletion are counted
 * anew. The API then does so too with what the records bring back. Answers
 * what was started over.
 */
export function startDaysOver(db: Database): Promise<DaysCounted> {
  return db.transaction(async (tx) => {
    await markRestored(tx);
    const counted = await daysCounted(tx);
    await restartBookedDeletions(tx, []);
    return counted;
  });
}
