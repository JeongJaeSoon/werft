import {
  createPostgresAccountNoticeStore,
  createPostgresEndingNoticeStore,
  createPostgresMcpAccountAskStore,
  createPostgresPendingRequests,
  createPostgresSessionEndingReadStore,
  createPostgresSessionOutcomes,
  createPostgresStoppedWaitStore,
  createPostgresWaitReadStore,
  type Database,
  shortWaitUntil,
} from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  createAccountNoticeService,
  createEndingNoticeService,
  createPendingRequestService,
  createSessionEndingReads,
  createStoppedWaitService,
  createWaitGitHubReader,
  createWaitReadPass,
  type SecretBox,
  type SessionToolsGate,
  WAITS,
} from "@werft-ai/platform";

type ReadPassDeps = Parameters<typeof createWaitReadPass>[0];
type WaitGate = Parameters<typeof createWaitGitHubReader>[0]["gate"];
type EndingReadDeps = Parameters<typeof createSessionEndingReads>[0];

/** What a person finds in their inbox: requests to answer, and waits that stopped. */
export function wireInbox(
  { db, secretKey }: { db: Database; secretKey: SecretBox },
  authorization: AuthorizationPolicy,
) {
  const stoppedWaits = createStoppedWaitService({
    authorization,
    stopped: createPostgresStoppedWaitStore(db),
  });
  const endingNotices = createEndingNoticeService({
    authorization,
    notices: createPostgresEndingNoticeStore(db),
  });
  const accountNotices = wireAccountNotices(db, authorization);
  const pendingRequests = createPendingRequestService({
    authorization,
    store: createPostgresPendingRequests(db, secretKey),
    stoppedWaits,
    endingNotices,
    accountNotices,
  });
  return { pendingRequests, stoppedWaits, endingNotices, accountNotices };
}

/** What Slack asked a person about an account, for the inbox and the Home tab. */
export const wireAccountNotices = (
  db: Database,
  authorization: AuthorizationPolicy,
) =>
  createAccountNoticeService({
    authorization,
    notices: createPostgresAccountNoticeStore(db),
    asks: createPostgresMcpAccountAskStore(db),
  });

/** Reads GitHub for waits, on the rate-limit budget the outcome reads share. */
export const waitReaderOf = (
  db: Database,
  gate: WaitGate,
  tools: SessionToolsGate,
) =>
  createWaitGitHubReader({
    gate,
    tools,
    quota: createPostgresSessionOutcomes(db),
  });

/**
 * Has this replica read, of GitHub, the waits that are due and what ended
 * sessions left unconfirmed there. Each pass is named for the shutdown.
 */
export function startDueReads(
  db: Database,
  gate: WaitGate & EndingReadDeps["gate"],
  tools: SessionToolsGate,
  members: ReadPassDeps["members"],
  logger: ReadPassDeps["logger"] & EndingReadDeps["logger"],
) {
  const waits = createWaitReadPass({
    store: createPostgresWaitReadStore(db, (waitId, error) =>
      logger.warn("Wait read failed", {
        wait_id: waitId,
        error: String(error),
      }),
    ),
    reader: waitReaderOf(db, gate, tools),
    members,
    logger,
  }).start();
  const endings = createSessionEndingReads({
    store: createPostgresSessionEndingReadStore(db),
    gate,
    quota: createPostgresSessionOutcomes(db),
    logger,
  }).start();
  return [
    { name: "wait-reads", close: () => waits.stop() },
    { name: "session-ending-reads", close: () => endings.stop() },
  ];
}

/**
 * Keeps a session's idle worker beside a wait that ends soon. With waits
 * off, one armed before they were holds nothing.
 */
export const waitWorkerHold = (db: Database, waits: typeof WAITS = WAITS) =>
  waits === "off"
    ? undefined
    : (sessionId: string) => shortWaitUntil(db, sessionId);
