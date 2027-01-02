import { sql } from "drizzle-orm";
import {
  clearHiddenDeletion,
  deleteHiddenConversation,
  resumeClosedTalk,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { bringBack } from "../sessions/index.ts";

/** In sight again, with what was hidden for it alone. */
export async function unhide(tx: Database, hiddenId: string): Promise<void> {
  await resumeClosedTalk(
    tx,
    sql`SELECT hc.topic_id FROM hidden_conversations hc
      WHERE hc.id = ${hiddenId}::uuid`,
  );
  // Its sessions first: when it was hidden tells which of them come back.
  await bringBack(tx, { cause: "person_hid", hiddenId });
  await deleteHiddenConversation(tx, hiddenId);
}

/** Hidden before its deletion was booked: only what that took along returns. */
export async function leaveHidden(
  tx: Database,
  hiddenId: string,
): Promise<void> {
  await bringBack(tx, { cause: "person_hid", hiddenId, byDeletion: true });
  await clearHiddenDeletion(tx, hiddenId);
}
