import {
  branchPushesOf,
  createPostgresEndingNoticeStore,
  createPostgresPendingRequests,
  createPostgresSessionOutcomes,
  createPostgresStoppedWaitStore,
  createPostgresWaitReadStore,
  type Database,
  shortWaitUntil,
} from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  createEndingNoticeService,
  createPendingRequestService,
  createStoppedWaitService,
  createWaitGitHubReader,
  createWaitReadPass,
  WAITS,
} from "@werft-ai/platform";

type ReadPassDeps = Parameters<typeof createWaitReadPass>[0];
type WaitGate = Parameters<typeof createWaitGitHubReader>[0]["gate"];

/** What a person finds in their inbox: requests to answer, and waits that stopped. */
export function wireInbox(db: Database, authorization: AuthorizationPolicy) {
  const stoppedWaits = createStoppedWaitService({
    authorization,
    stopped: createPostgresStoppedWaitStore(db),
  });
  const endingNotices = createEndingNoticeService({
    authorization,
    notices: createPostgresEndingNoticeStore(db),
  });
  const pendingRequests = createPendingRequestService({
    authorization,
    store: createPostgresPendingRequests(db),
    stoppedWaits,
    endingNotices,
  });
  return { pendingRequests, stoppedWaits, endingNotices };
}

/** Reads GitHub for waits, on the rate-limit budget the outcome reads share. */
export const waitReaderOf = (db: Database, gate: WaitGate) =>
  createWaitGitHubReader({
    gate,
    quota: createPostgresSessionOutcomes(db),
    branchPushes: (target) => branchPushesOf(db, target),
  });

/** Has this replica read the waits that are due. */
export const startWaitReads = (
  db: Database,
  gate: WaitGate,
  members: ReadPassDeps["members"],
  logger: ReadPassDeps["logger"],
) =>
  createWaitReadPass({
    store: createPostgresWaitReadStore(db, (waitId, error) =>
      logger.warn("Wait read failed", {
        wait_id: waitId,
        error: String(error),
      }),
    ),
    reader: waitReaderOf(db, gate),
    members,
    logger,
  }).start();

/**
 * Keeps a session's idle worker beside a wait that ends soon. With waits
 * off, one armed before they were holds nothing.
 */
export const waitWorkerHold = (db: Database, waits: typeof WAITS = WAITS) =>
  waits === "off"
    ? undefined
    : (sessionId: string) => shortWaitUntil(db, sessionId);
