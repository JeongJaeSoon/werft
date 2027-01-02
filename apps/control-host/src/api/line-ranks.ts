import {
  CONVERSATION_RUNTIME_ROUTE_PREFIX,
  type WorkerProtocolRoute,
} from "@werft-ai/contracts";
import { type LineRank, runWithLineRank } from "@werft-ai/db/pool";
import type { ApiOperationId } from "./openapi.ts";

// What a worker's call does for the pool's line. Ending or keeping alive what
// already runs goes first: a heartbeat that waits out its lease, or a finalize
// that waits, loses work that was done. A claim cannot tell before it reads
// the turn whether a person sent it, so every claim waits with the rest.
const WORKER_ROUTE_RANKS: Record<WorkerProtocolRoute, LineRank> = {
  "/bootstrap-claim": "other",
  "/next-input": "other",
  "/heartbeat": "finishing",
  "/append-events": "finishing",
  "/checkpoint-request": "other",
  "/checkpoint-commit": "finishing",
  "/protected-commits": "other",
  "/repository-pins": "other",
  "/workspace-stamp": "finishing",
  "/memory-files": "other",
  "/memory-harvest": "other",
  "/session-file": "other",
  "/sent-files": "finishing",
  "/told-errors": "other",
  "/restore-plan": "other",
  "/history-fetch": "other",
  "/ready": "other",
  "/allow-check": "finishing",
  "/register-pending": "finishing",
  "/pending-control": "other",
  "/park-declined": "finishing",
  "/invalidate-approval-checkpoint": "other",
  "/finalize": "finishing",
  "/release": "finishing",
  "/image-packages": "other",
  "/startup": "other",
  "/attached-environment": "other",
  "/prepared-environment": "other",
  "/private-repositories": "other",
  "/allow-rules": "other",
};

const CONVERSATION_RUNTIME_ROUTE_RANKS: Record<string, LineRank> = {
  "/next-turn": "other",
  "/turn-result": "finishing",
  "/heartbeat": "finishing",
  // Enrolling starts a runtime as a claim starts a worker, and leaving ends
  // what it holds as a release does: each takes that route's rank.
  "/enroll": WORKER_ROUTE_RANKS["/bootstrap-claim"],
  "/leave": WORKER_ROUTE_RANKS["/release"],
  "/read-tool": "other",
  "/decision-tool": "other",
  "/follow-up-tool": "other",
  "/wait-tool": "other",
  "/scheduled-work-tool": "other",
  "/handoff-tool": "other",
};

/**
 * Every /internal endpoint by method and path as registered; a route missing
 * here waits with the rest, and the test beside this refuses one.
 */
export const INTERNAL_ROUTE_RANKS: ReadonlyMap<string, LineRank> = new Map([
  ...Object.entries(WORKER_ROUTE_RANKS).map(
    ([path, rank]) => [`POST /internal/worker${path}`, rank] as const,
  ),
  ["POST /internal/worker/environment-build/claim", "other"],
  ["POST /internal/worker/environment-build/fetched", "other"],
  ["POST /internal/worker/environment-build/finish", "finishing"],
  ["GET /internal/worker/attempts/:attempt_id/extensions/:digest", "other"],
  ...Object.entries(CONVERSATION_RUNTIME_ROUTE_RANKS).map(
    ([path, rank]) =>
      [
        `POST /internal${CONVERSATION_RUNTIME_ROUTE_PREFIX}${path}`,
        rank,
      ] as const,
  ),
]);

/**
 * A /v1 request is ranked by who sends it (a person, unless an agent's key
 * authenticated it). These routes name no person, so they say their own.
 */
export const V1_ROUTE_RANKS: Partial<Record<ApiOperationId, LineRank>> = {
  // Signed by Slack, sent for a person who waits on the answer.
  receiveSlackEvent: "person",
  receiveSlackInteraction: "person",
  receiveGitHubWebhook: "other",
};

/**
 * For the egress authorizer: each ask decides whether a call a running turn
 * has already made may go out, so the turn waits on it.
 */
export function asFinishing<A extends unknown[], R>(
  fetch: (...args: A) => R,
): (...args: A) => R {
  return (...args) => runWithLineRank("finishing", () => fetch(...args));
}
