import {
  appliedRecordId,
  type DeletionRecord,
  type DeletionRecordStore,
  parseDeletionRecord,
} from "@werft-ai/platform";
import {
  deleteMemoryAgain,
  purgeAgentMemoryAgain,
  purgeMemoryFolderAgain,
} from "./memory/index.ts";
import type { Database } from "./queries.ts";
import { appliedDeletionRecords } from "./schema.ts";
import { purgeSessionAgain } from "./sessions/index.ts";
import { deleteConversationAgain } from "./surface/conversation-deletion.ts";
import {
  hideConversationAgain,
  restoreConversationAgain,
  type WithdrawalUnkept,
} from "./surface/conversation-hiding.ts";
import { deleteConversationRecordsAgain } from "./surface/conversation-records.ts";
import { removeSlackInstallAgain } from "./surface/slack-install-states.ts";
import { deleteSlackMessageAgain } from "./surface/slack-source-marks.ts";
import { purgeSlackInstallAgain } from "./surface/slack-uninstall-purge.ts";

/** Why a record stays unapplied. */
type Unapplied = "unreadable" | WithdrawalUnkept;

/** Reads of records at once: a restore from an old backup may have many. */
const READS_AT_ONCE = 16;

/**
 * Carries out the deletions the bucket has a record of and this database does
 * not, as after a restore from an older backup. For the API's start, before
 * it takes a request. Answers how many it applied; `skipped` is told each key
 * that stays unapplied: one this release cannot read, or one whose deletion
 * would be of data the record is not about.
 */
export async function applyDeletionRecords(
  db: Database,
  records: Pick<DeletionRecordStore, "read">,
  keys: readonly string[],
  skipped: (key: string, why: Unapplied) => void,
): Promise<number> {
  const applied = new Set(
    (await db.select().from(appliedDeletionRecords)).map((row) => row.recordId),
  );
  const waiting = keys.filter((key) => !applied.has(appliedRecordId(key)));
  const found: { key: string; record: DeletionRecord }[] = [];
  for (let start = 0; start < waiting.length; start += READS_AT_ONCE) {
    const read = await Promise.all(
      waiting
        .slice(start, start + READS_AT_ONCE)
        .map(async (key) => ({ key, body: await records.read(key) })),
    );
    for (const { key, body } of read) {
      const record = parseDeletionRecord(key, body);
      if (record === null) skipped(key, "unreadable");
      else found.push({ key, record });
    }
  }
  // Each in its own transaction, so a start cut short leaves the next one the
  // rest. Two starts at once make each deletion once between them.
  let done = 0;
  for (const { key, record } of found) {
    const again = await deleteAgain(db, record);
    if (typeof again === "string") skipped(key, again);
    else if (again) done += 1;
  }
  return done;
}

/** False when another start carried it out first. */
function deleteAgain(
  db: Database,
  record: DeletionRecord,
): Promise<boolean | WithdrawalUnkept> {
  switch (record.kind) {
    case "file_deleted":
    case "file_purged":
    case "revision_erased":
      return deleteMemoryAgain(db, record);
    case "agent_memory_purged":
      return purgeAgentMemoryAgain(db, record);
    case "memory_folder_purged":
      return purgeMemoryFolderAgain(db, record);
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
    case "conversation_deletion_cancelled":
      return restoreConversationAgain(db, record);
  }
}
