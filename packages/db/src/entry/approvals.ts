import type { SecretBox } from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import {
  remindParkedGroups as remindParkedGroupsWith,
  tellParkExpired,
} from "../sessions/approval-reminders.ts";
import { expireParkedGroups as expireParkedGroupsWith } from "../sessions/parked-group.ts";
import { createPostgresWorkerPendingStore as createWorkerPendingStoreWith } from "../sessions/pending-control.ts";
import { createPostgresPendingRequests as createPendingRequestsWith } from "../sessions/pending-requests.ts";
import type { SignalTelling } from "../sessions/signal-windows.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { stopsWork } from "../surface/stopped-work.ts";
import { withdrawLostPosts as withdrawLostPostsWith } from "../surface/withdrawn-posts.ts";
import { judgedTurnsOf } from "../surface/withheld-files.ts";
import { approvalWaitDeps, continuationSources } from "./parts.ts";

export * from "../sessions/pending-control.ts";
export {
  parkDueRequests,
  timedParkDecision,
  timedParkTerms,
} from "../sessions/timed-park.ts";

/** Withdraws the posts waiting for a person's word that may go nowhere now. */
export const withdrawLostPosts = (
  db: Database,
  by: Parameters<typeof withdrawLostPostsWith>[1],
) => withdrawLostPostsWith(db, by, continuationSources);

/** The approval wait reminders. */
export const remindParkedGroups = (
  db: Database,
  options: Parameters<typeof remindParkedGroupsWith>[2],
) => remindParkedGroupsWith(db, approvalWaitDeps(db), options);

/** The pending store: an approval no one can give tells the thread. */
export const createPostgresWorkerPendingStore = (
  db: Database,
  logger?: SignalTelling["logger"],
) => createWorkerPendingStoreWith(db, slackSessionThreadNotices, logger);

/** The pending requests: a deleted source hides its request and title. */
export const createPostgresPendingRequests = (db: Database, box?: SecretBox) =>
  createPendingRequestsWith(
    db,
    { ...continuationSources, ...stopsWork, withheldTurns: judgedTurnsOf },
    box,
  );

/** The reconciler's pass over lapsed parks: a turn carried on keeps its sources. */
export const expireParkedGroups = (
  db: Database,
  options: Parameters<typeof expireParkedGroupsWith>[2],
) =>
  expireParkedGroupsWith(db, continuationSources, options, (tx, input) =>
    tellParkExpired(tx, approvalWaitDeps(tx), input, "expired"),
  );
