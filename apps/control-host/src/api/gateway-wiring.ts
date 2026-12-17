import type { Database } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type { createWorkerGateway } from "@werft-ai/platform";
import { egressCaStoreOf } from "./egress/egress-ca.ts";

type GatewayDeps = Parameters<typeof createWorkerGateway>[0];

/** What the worker gateway hands a worker to trust for inspected HTTPS. */
export function egressTrustSource(
  db: Database,
  logger: StructuredLogger,
): NonNullable<GatewayDeps["egressTrust"]> {
  return {
    trusted: () => egressCaStoreOf(db).trusted(),
    onUnread: (failure) =>
      logger.warn("Inspected-HTTPS authorities not handed at claim", {
        attempt_id: failure.attemptId,
        reason: failure.reason,
      }),
  };
}

/** Counts only: what the worker sent is never put in a log. */
export function toolAuditLogger(logger: StructuredLogger) {
  return ({
    dropped,
    conflicts,
    unverified,
    sessionId,
    attemptId,
  }: {
    dropped: number;
    conflicts: number;
    unverified: number;
    sessionId: string;
    attemptId: string;
  }): void => {
    const fields = { session_id: sessionId, attempt_id: attemptId };
    if (dropped > 0) logger.warn("tool_audit.dropped", { ...fields, dropped });
    if (conflicts > 0) {
      logger.warn("tool_audit.conflict", { ...fields, conflicts });
    }
    if (unverified > 0) {
      logger.warn("tool_audit.unverified", { ...fields, unverified });
    }
  };
}
