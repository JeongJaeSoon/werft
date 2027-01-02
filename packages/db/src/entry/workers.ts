import { conversationSessionSourceParticipation as sessionSources } from "../conversations/session-source-participation.ts";
import { stoppedHandoffsLine } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import { routineCutTurnRequester } from "../routines/cut-turn-requester.ts";
import { routineRunTokens } from "../routines/run-token-pause.ts";
import { createPostgresSchedulerStore as createSchedulerStoreWith } from "../scheduler/scheduler-store.ts";
import { tellWaitEnded } from "../sessions/session-endings.ts";
import { createPostgresWorkerUnitOfWork as createWorkerUnitOfWorkWith } from "../sessions/worker-unit-of-work.ts";
import { absentConnectionsLine } from "../surface/account-needs.ts";
import { askedLanguageLine } from "../surface/asked-language.ts";
import { slackAskerKind } from "../surface/asker-kind.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { slackOutsideStopNotices } from "../surface/outside-stop-notices.ts";
import { slackSessionPlaceParticipation } from "../surface/session-slack-place.ts";
import { threadPostsParticipation } from "../surface/thread-post-words.ts";
import { approvalWaitDeps, sessionEndingParts } from "./parts.ts";

export * from "../scheduler/isolation-checks.ts";
export * from "../scheduler/pass-lock.ts";
export * from "../scheduler/scheduler-store.ts";
export * from "../sessions/ended-attempt-exchanges.ts";
export * from "../sessions/execution-seats.ts";
export { heartbeatLane } from "../sessions/heartbeat-batch.ts";
export { recordHistoryFetch } from "../sessions/history-fetch.ts";
export { launchNonceHashOf } from "../sessions/launch-identity.ts";
export { createPostgresLaunchRecordRead } from "../sessions/launch-record-reads.ts";
export * from "../sessions/lease-reconcile.ts";
export { lockedNotRunnable } from "../sessions/runnable-gates.ts";
export * from "../sessions/scheduler-wake.ts";
export * from "../sessions/worker-startup-totals.ts";

/**
 * What the worker's side reads of a session's sources and Slack place,
 * whether a cut-off turn's routine still runs, and the Slack thread its
 * notices go to.
 */
const workerSources = {
  ...sessionSources,
  ...slackSessionPlaceParticipation,
  ...threadPostsParticipation,
  stoppedHandoffs: stoppedHandoffsLine,
  absentConnections: absentConnectionsLine,
  askedLanguage: askedLanguageLine,
  ...routineCutTurnRequester,
  ...slackAskerKind,
  notices: slackSessionThreadNotices,
  ...slackOutsideStopNotices,
  ...routineRunTokens,
  tellWaitEnded: (tx: Database, turn: Parameters<typeof tellWaitEnded>[2]) =>
    tellWaitEnded(
      tx,
      { ...sessionEndingParts, approvals: approvalWaitDeps(tx) },
      turn,
    ),
};

/**
 * The worker's side: a delivered input leaves out a deleted source's, and a
 * parked turn carried on keeps its sources.
 */
export const createPostgresWorkerUnitOfWork = (
  db: Database,
  options?: Parameters<typeof createWorkerUnitOfWorkWith>[2],
) => createWorkerUnitOfWorkWith(db, workerSources, options);

/** The scheduler, whose worker side reads sources as createPostgresWorkerUnitOfWork does. */
export const createPostgresSchedulerStore = (
  db: Database,
  options: Parameters<typeof createSchedulerStoreWith>[2],
) => createSchedulerStoreWith(db, workerSources, options);
