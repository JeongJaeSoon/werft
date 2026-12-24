// Test fixtures only: a delete of a conversation's records.
import type { DeletionRecords } from "@werft-ai/platform";
import { recordDeletion } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { removeConversationRecords } from "../surface/conversation-records.ts";

export {
  deleteRecordsAsV0616,
  deleteRecordsAsV0617,
} from "./earlier-record-deletes.ts";

/** Of every record there is: up to a time none was made after. */
export const removeAllRecords = (db: Database, conversationId: string) =>
  removeConversationRecords(db, {
    conversationId,
    upTo: new Date(Date.now() + 60_000).toISOString(),
  });

/** With its record, as a database restored later finds it. */
export async function removeAllRecordsRecorded(
  db: Database,
  records: DeletionRecords,
  conversation: { id: string; workspaceId: string },
) {
  const removed = await removeAllRecords(db, conversation.id);
  await recordDeletion(db, records, {
    workspace_id: conversation.workspaceId,
    kind: "conversation_records_deleted",
    at: new Date(),
    conversation_id: conversation.id,
  });
  return removed;
}
