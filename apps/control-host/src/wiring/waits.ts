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
  createPostgresCiStopStore,
  createPostgresMentionStore,
  signalWork,
} from "@werft-ai/db/github-work";
import {
  type AuthorizationPolicy,
  createAccountNoticeService,
  createAgentLineOf,
  createCallsOfReview,
  createCiStopNotes,
  createEndingNoticeService,
  createPendingRequestService,
  createSessionEndingReads,
  createStoppedWaitService,
  createWaitGitHubReader,
  createWaitReadPass,
  type GitHubMentionGate,
  type SecretBox,
  type SessionToolsGate,
  WAITS,
} from "@werft-ai/platform";
import { installationConfigOf } from "./installation-config.ts";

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
  callsOfReview?: ReturnType<typeof createCallsOfReview>,
) =>
  createWaitGitHubReader({
    gate,
    tools,
    quota: createPostgresSessionOutcomes(db),
    ...(callsOfReview === undefined ? {} : { callsOfReview }),
  });

/**
 * Has this replica read, of GitHub, the waits that are due and what ended
 * sessions left unconfirmed there. Each pass is named for the shutdown.
 * `signalled` has what a webhook told of read now, and its turn queued.
 */
export function startDueReads(
  db: Database,
  gate: WaitGate & EndingReadDeps["gate"] & GitHubMentionGate,
  tools: SessionToolsGate,
  members: ReadPassDeps["members"],
  logger: ReadPassDeps["logger"] & EndingReadDeps["logger"],
  /** Who the App writes as where it tells that fixes stopped. */
  writer: Parameters<typeof createAgentLineOf>[0],
) {
  const waits = createWaitReadPass({
    store: createPostgresWaitReadStore(
      db,
      (id, error) =>
        logger.warn("Wait read failed", { wait_id: id, error: String(error) }),
      () => installationConfigOf(db, logger).sessionBudget(),
    ),
    reader: waitReaderOf(
      db,
      gate,
      tools,
      createCallsOfReview({ store: createPostgresMentionStore(db), gate }),
    ),
    members,
    logger,
  }).start();
  const endings = createSessionEndingReads({
    store: createPostgresSessionEndingReadStore(db),
    gate,
    quota: createPostgresSessionOutcomes(db),
    logger,
  }).start();
  const stops = createCiStopNotes({
    store: createPostgresCiStopStore(db),
    gate,
    lineOf: createAgentLineOf(writer),
    logger,
  }).start();
  return {
    signalled: async (signal: Parameters<typeof signalWork>[1]) => {
      if ((await signalWork(db, signal)) > 0) waits.wake();
    },
    closing: [
      { name: "wait-reads", close: () => waits.stop() },
      { name: "session-ending-reads", close: () => endings.stop() },
      { name: "ci-stop-notes", close: () => stops.stop() },
    ],
  };
}

/**
 * Keeps a session's idle worker beside a wait that ends soon. With waits
 * off, one armed before they were holds nothing.
 */
export const waitWorkerHold = (db: Database, waits: typeof WAITS = WAITS) =>
  waits === "off"
    ? undefined
    : (sessionId: string) => shortWaitUntil(db, sessionId);
