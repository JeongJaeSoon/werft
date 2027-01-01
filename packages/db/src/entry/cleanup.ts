import type { DeletionRecords } from "@werft-ai/platform";
import { conversationSessionSourceParticipation as sessionSources } from "../conversations/session-source-participation.ts";
import type { Database } from "../queries.ts";
import { createPostgresSessionCleanupAdmin as createSessionCleanupAdminWith } from "../sessions/cleanup-admin.ts";
import { createPostgresSessionPurge as createSessionPurgeWith } from "../sessions/cleanup-purge.ts";
import { createPostgresSessionCleanup as createSessionCleanupWith } from "../sessions/cleanup-sweep.ts";
import { slackSessionCleanupNotices } from "../surface/session-cleanup-notice.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import { slackSessionPurgeParticipation } from "../surface/session-purge-participation.ts";

export { applyDeletionRecords } from "../apply-deletion-records.ts";
export {
  deletionRecordNotWritten,
  storePendingRecords,
} from "../deletion-records.ts";
export type {
  ArchivedObjectSource,
  ArchiveObjectStore,
} from "../sessions/archive-objects.ts";
export { LOST_VERSION } from "../sessions/archive-objects.ts";
export { SESSION_DEFER_REASON_SQL } from "../sessions/cleanup-sweep.ts";
export {
  archiveSessionEvents,
  restoreSessionEvents,
} from "../sessions/session-event-archives.ts";
export { endSourceDeletedSession } from "../sessions/source-deletion.ts";
export * from "../sessions/storage-counter-check.ts";

/** The cleanup of sessions long unused, telling their Slack threads. */
export const createPostgresSessionCleanup = (db: Database) =>
  createSessionCleanupWith(
    db,
    slackSessionCloseParticipation,
    slackSessionCleanupNotices,
  );

/** The owner's list and restore of the sessions the cleanup told or hid. */
export const createPostgresSessionCleanupAdmin = (db: Database) =>
  createSessionCleanupAdminWith(db, sessionSources);

/** The purge of deleted sessions, with what Slack holds of them. */
export const createPostgresSessionPurge = (
  db: Database,
  records: DeletionRecords,
) =>
  createSessionPurgeWith(
    db,
    records,
    slackSessionCloseParticipation,
    slackSessionPurgeParticipation,
  );
