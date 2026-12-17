import {
  BUDGET_EXCEEDED,
  PACKAGES_OFF_REASONS,
} from "./credential-constants.ts";
import { RECEIPT_ID } from "./provider-line-hold.ts";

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

export function isBudgetRefusal(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { code?: unknown }).code === BUDGET_EXCEEDED
  );
}
