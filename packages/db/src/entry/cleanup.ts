import type { DeletionRecords } from "@werft-ai/platform";
import { forgetDraftsOf } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import {
  createPostgresSessionPurge as createSessionPurgeWith,
  type SessionPurgeParticipation,
} from "../sessions/cleanup-purge.ts";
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

/** What is held of a session outside its own tables, cleared with it. */
export const sessionPurgeParticipation: SessionPurgeParticipation = {
  ...slackSessionPurgeParticipation,
  clear: async (tx, session) =>
    (await slackSessionPurgeParticipation.clear(tx, session)) +
    (await forgetDraftsOf(tx, session.sessionId)),
};

/** The purge of deleted sessions, with what is held of them elsewhere. */
export const createPostgresSessionPurge = (
  db: Database,
  records: DeletionRecords,
) =>
  createSessionPurgeWith(
    db,
    records,
    slackSessionCloseParticipation,
    sessionPurgeParticipation,
  );
