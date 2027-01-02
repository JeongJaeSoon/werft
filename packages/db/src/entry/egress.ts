import type { Database } from "../queries.ts";
import { createEgressAllowRequestStoreWith } from "../sessions/egress-allow-requests.ts";
import {
  type EgressDenialReport,
  recordEgressDenial as recordEgressDenialWith,
} from "../sessions/egress-denials.ts";
import type { SignalTelling } from "../sessions/signal-windows.ts";
import { enqueueAddressRequestsDecidedDms } from "../surface/address-requests-cancelled-notices.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";

export * from "../sessions/database-server-addresses.ts";
export { createPostgresEgressAccessRead } from "../sessions/egress-access-reads.ts";
export {
  addEgressAccessBatch,
  type EgressAccessAddress,
  type EgressAccessBatch,
  type EgressAccessBatchOutcome,
  type EgressAccessTally,
  recordEgressAccess,
} from "../sessions/egress-accesses.ts";
export { createPostgresEgressCaStore } from "../sessions/egress-ca.ts";
export {
  createPostgresEgressDenialRead,
  type EgressDenialOutcome,
  type EgressDenialReport,
} from "../sessions/egress-denials.ts";
export {
  allowedEgressAddressesByWorkspace,
  createPostgresEgressDestinationStore,
  savedRedirectHosts,
} from "../sessions/egress-destinations.ts";
export {
  createPostgresEgressForwardRead,
  findForWorkspace,
} from "../sessions/egress-forward.ts";
export { createPostgresEgressLogRead } from "../sessions/egress-log-reads.ts";
export { createPostgresEgressForwardBinding } from "../sessions/egress-token-address.ts";

export const createPostgresEgressAllowRequestStore = (db: Database) =>
  createEgressAllowRequestStoreWith(db, enqueueAddressRequestsDecidedDms);

/** Keeps a refusal the forward proxy reported, and tells the agent's managers when they come often. */
export const recordEgressDenial = (
  db: Database,
  report: EgressDenialReport,
  logger?: SignalTelling["logger"],
) =>
  recordEgressDenialWith(db, report, {
    notices: slackSessionThreadNotices,
    logger,
  });
