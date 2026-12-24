import {
  appliedRecordId,
  type DeletionRecord,
  type DeletionRecordStore,
  parseDeletionRecord,
} from "@werft-ai/platform";
import { deleteMemoryAgain } from "./memory/index.ts";
import type { Database } from "./queries.ts";
import { appliedDeletionRecords } from "./schema.ts";
import { purgeSessionAgain } from "./sessions/index.ts";
import { deleteConversationAgain } from "./surface/conversation-deletion.ts";
import {
  hideConversationAgain,
  restoreConversationAgain,
} from "./surface/conversation-hiding.ts";
import { deleteConversationRecordsAgain } from "./surface/conversation-records.ts";
import { removeSlackInstallAgain } from "./surface/slack-install-states.ts";
import { deleteSlackMessageAgain } from "./surface/slack-source-marks.ts";
import { purgeSlackInstallAgain } from "./surface/slack-uninstall-purge.ts";

/** Reads of records at once: a restore from an old backup may have many. */
const READS_AT_ONCE = 16;

/**
 * Carries out the deletions the bucket has a record of and this database does
 * not, as after a restore from an older backup. For the API's start, before
 * it takes a request. Answers how many it applied; `unread` is told each key
 * this release cannot apply, which stays unapplied.
 */
export async function applyDeletionRecords(
  db: Database,
  records: Pick<DeletionRecordStore, "read">,
  keys: readonly string[],
  unread: (key: string) => void,
): Promise<number> {
  const applied = new Set(
    (await db.select().from(appliedDeletionRecords)).map((row) => row.recordId),
  );
  const waiting = keys.filter((key) => !applied.has(appliedRecordId(key)));
  const found: DeletionRecord[] = [];
  for (let start = 0; start < waiting.length; start += READS_AT_ONCE) {
    const read = await Promise.all(
      waiting
        .slice(start, start + READS_AT_ONCE)
        .map(async (key) => ({ key, body: await records.read(key) })),
    );
    for (const { key, body } of read) {
      const record = parseDeletionRecord(key, body);
      if (record === null) unread(key);
      else found.push(record);
    }
  }
  // Each in its own transaction, so a start cut short leaves the next one the
  // rest. Two starts at once make each deletion once between them.
  let done = 0;
  for (const record of found) if (await deleteAgain(db, record)) done += 1;
  return done;
}

/** False when another start carried it out first. */
function deleteAgain(db: Database, record: DeletionRecord): Promise<boolean> {
  switch (record.kind) {
    case "file_deleted":
    case "file_purged":
    case "revision_erased":
      return deleteMemoryAgain(db, record);
    case "session_purged":
      return purgeSessionAgain(db, record);
    case "slack_message_deleted":
      return deleteSlackMessageAgain(db, record);
    case "conversation_records_deleted":
      return deleteConversationRecordsAgain(db, record);
    case "slack_install_removed":
      return removeSlackInstallAgain(db, record);
    case "slack_install_purged":
      return purgeSlackInstallAgain(db, record);
    case "conversation_hidden":
      return hideConversationAgain(db, record);
    case "conversation_deleted":
      return deleteConversationAgain(db, record);
    case "conversation_restored":
      return restoreConversationAgain(db, record);
  }
}
