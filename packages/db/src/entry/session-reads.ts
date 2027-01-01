import {
  lastReplyAt,
  overviewReplies,
  overviewReplyCounts,
} from "../conversations/overview-replies.ts";
import { conversationSessionSourceParticipation as sessionSources } from "../conversations/session-source-participation.ts";
import {
  conversationIsDm,
  timelineReplies,
} from "../conversations/timeline-replies.ts";
import { sessionAddressesTold } from "../conversations/told-addresses.ts";
import type { Database } from "../queries.ts";
import { stoppedRoutines } from "../routines/stopped-routines.ts";
import { createPostgresConsoleChanges as createConsoleChangesWith } from "../sessions/console-changes.ts";
import { createOverviewStoreWith } from "../sessions/overview-reads.ts";
import { createPostgresSessionFleet as createSessionFleetWith } from "../sessions/session-fleet.ts";
import { sessionStatusReads as sessionStatusReadsWith } from "../sessions/status-reads.ts";
import { createTimelineStoreWith } from "../sessions/timeline-events.ts";
import { linkedOutsidePublicChannel } from "../surface/closed-slack-place.ts";

/** The overview: a day's results, and what stands now. */
export const createPostgresOverviewStore = (db: Database) =>
  createOverviewStoreWith(db, {
    sources: sessionSources,
    replyCounts: overviewReplyCounts,
    lastReplyAt,
    replies: overviewReplies,
    stoppedRoutines,
  });

/** The home timeline: no event of a session asked for outside a public channel. */
export const createPostgresTimelineStore = (db: Database) =>
  createTimelineStoreWith(db, {
    linkedOutsidePublicChannel,
    conversationIsDm,
    servedTitle: sessionSources.servedTitle,
    replies: timelineReplies,
  });

/** What `get_status` reads of a session. */
export const sessionStatusReads = (db: Database) => ({
  ...sessionStatusReadsWith(db, sessionSources),
  addressesTold: sessionAddressesTold(db),
});

/** The fleet's reads across sessions, with the same sources withheld. */
export const createPostgresSessionFleet = (db: Database) =>
  createSessionFleetWith(db, sessionSources);

/** The console stream's reads, with the same sources withheld. */
export const createPostgresConsoleChanges = (db: Database) =>
  createConsoleChangesWith(db, sessionSources);
