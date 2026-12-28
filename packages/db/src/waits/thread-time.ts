import type { WaitId, WorkspaceId } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { threadWorkSession } from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { cancelWait, dropOpenEvent } from "./wait-store.ts";

type Thread = { agentId: string; topicId: string };

/** The open time of the session that is the thread's work, whoever's it is. */
async function openTimeIn(db: Database, { agentId, topicId }: Thread) {
  const [open] = rowsOf<{
    id: WaitId;
    workspace_id: WorkspaceId;
    due_at: Date | string;
    asked_by_kind: string;
    asked_by_id: string;
  }>(
    await db.execute(sql`
      SELECT w.id, w.workspace_id, w.due_at, w.asked_by_kind, w.asked_by_id
      FROM agent_waits w
      WHERE w.session_id = ${threadWorkSession(sql`${agentId}::uuid`, sql`${topicId}::uuid`)}
        AND w.target_kind = 'time' AND w.state <> 'ended'`),
  );
  return open ?? null;
}

export const threadTimeOpen = async (db: Database, thread: Thread) =>
  (await openTimeIn(db, thread)) !== null;

/**
 * Ends the time the session of the thread is to look again at, when `askedBy`
 * is who it is for; when it was for, null for none of theirs.
 */
export async function cancelTimeOfThread(
  tx: Database,
  thread: Thread,
  askedBy: { kind: string; id: string },
): Promise<Date | null> {
  const open = await openTimeIn(tx, thread);
  if (
    open === null ||
    open.asked_by_kind !== askedBy.kind ||
    open.asked_by_id !== askedBy.id
  ) {
    return null;
  }
  const now = await dbNow(tx);
  await cancelWait(tx, open.workspace_id, open.id, "agent", now);
  await dropOpenEvent(tx, open.workspace_id, open.id, "target_ended", now);
  return new Date(open.due_at);
}
