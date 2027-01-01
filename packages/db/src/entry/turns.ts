import { conversationSessionSourceParticipation as sessionSources } from "../conversations/session-source-participation.ts";
import { tellSilentHandoffs } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import { createPostgresEndingNoticeStore as createEndingNoticeStoreWith } from "../sessions/ending-rows.ts";
import { settleSessionEndings as settleSessionEndingsWith } from "../sessions/session-endings.ts";
import { slackEndingNotices } from "../surface/ending-notices.ts";
import { sessionEndingParts } from "./parts.ts";

export { markCutTurnRetrySince } from "../sessions/cut-turn-retry-since.ts";
export { createPostgresSessionEndingReadStore } from "../sessions/ending-rows.ts";
export { createPostgresEgressForwardMark } from "../sessions/forward-allowed-turn.ts";
export { createPostgresMessageFiles } from "../sessions/message-files.ts";
export { openTurnsSince } from "../sessions/open-turns-since.ts";
export {
  createPostgresProgressNoteStore,
  progressNoteOf,
  type StoredProgressNote,
} from "../sessions/progress-notes.ts";

/**
 * The reconciler's pass over the sessions people ended while they worked, and
 * over the work handed on whose worker is silent.
 */
export const settleSessionEndings = async (
  db: Database,
  options: Parameters<typeof settleSessionEndingsWith>[2],
) =>
  (await settleSessionEndingsWith(db, sessionEndingParts, options)) +
  (await tellSilentHandoffs(db, sessionEndingParts, options));

/** What the inbox lists of the ended sessions no message told a person of. */
export const createPostgresEndingNoticeStore = (db: Database) =>
  createEndingNoticeStoreWith(db, { ...sessionSources, ...slackEndingNotices });
