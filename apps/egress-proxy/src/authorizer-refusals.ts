import {
  BUDGET_EXCEEDED,
  CREDENTIAL_REFUSAL_REASONS,
  PACKAGES_OFF_REASONS,
} from "./credential-constants.ts";
import { hasReasonCode, RECEIPT_ID, receiptOf } from "./provider-line-hold.ts";

/** What a worker is told of a refused credential: its receipt, and why when there are words for it. */
export function credentialRefused(body: unknown): string {
  const receiptId = receiptOf(body);
  const said =
    receiptId === null
      ? "egress token refused"
      : `egress denied: credential_unbound (receipt ${receiptId})`;
  for (const [code, why] of CREDENTIAL_REFUSAL_REASONS) {
    if (hasReasonCode(body, code)) return `${said}: ${why}`;
  }
  return said;
}

export type PackagesOff = { agentId: string | null; cause: string | null };

/** The agent and cause a packages_off refusal names, each null when absent. */
export function packagesOffOf(body: unknown): PackagesOff {
  const { agent_id, cause } = ((body as { details?: unknown }).details ??
    {}) as { agent_id?: unknown; cause?: unknown };
  return {
    // A uuid, as a receipt id is: only that goes to the log.
    agentId:
      typeof agent_id === "string" && RECEIPT_ID.test(agent_id)
        ? agent_id
        : null,
    cause:
      typeof cause === "string" && PACKAGES_OFF_REASONS.has(cause)
        ? cause
        : null,
  };
}

// The authorizer's reason_code for a budget refusal, by its refuser.
const BUDGET_REFUSERS = new Map([
  ["session_limit", "session"],
  ["budget_account", "account"],
] as const);
const BUDGET_OWNERS = new Set(["user", "team", "agent"]);

/**
 * Who refused a call for its budget: the session's own limit or a budget
 * account, with the account's owner. Only known words go to the log; an API
 * older than the reason code is "unknown".
 */
export function budgetRefuserOf(body: unknown): {
  refusedBy: "session" | "account" | "unknown";
  budgetOwner: string | null;
} {
  const { reason_code, budget_owner } = ((body as { details?: unknown })
    .details ?? {}) as { reason_code?: unknown; budget_owner?: unknown };
  const refusedBy =
    BUDGET_REFUSERS.get(reason_code as "session_limit") ?? "unknown";
  return {
    refusedBy,
    budgetOwner:
      refusedBy === "account" &&
      typeof budget_owner === "string" &&
      BUDGET_OWNERS.has(budget_owner)
        ? budget_owner
        : null,
  };
}

/** The proxy's log line for a budget refusal: its message and fields. */
export function budgetRefusalLog(
  body: unknown,
  sessionId: string | null,
): [string, Record<string, unknown>] {
  const { refusedBy, budgetOwner } = budgetRefuserOf(body);
  return [
    `Provider call refused: ${refusedBy} budget`,
    { session_id: sessionId, refused_by: refusedBy, budget_owner: budgetOwner },
  ];
}

export function isBudgetRefusal(body: unknown): body is object {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { code?: unknown }).code === BUDGET_EXCEEDED
  );
}
