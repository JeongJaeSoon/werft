import type { DeletionRecords } from "@werft-ai/platform";
import type { Database } from "../queries.ts";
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
export { purgeEndedWorkerCredentials } from "../sessions/ended-worker-credentials.ts";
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
