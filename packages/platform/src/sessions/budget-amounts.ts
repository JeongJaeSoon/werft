import {
  BUDGET_HELD_EVENT_MESSAGE,
  BUDGET_SHORT_EVENT_MESSAGE,
  inBudgetTimeZone,
  type ReceiptOperation,
  type ReceiptRead,
  type SseEvent,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  wouldAllow,
} from "../access-control/index.ts";

/**
 * Whether `actor` is shown what a call would have cost and what was left of
 * the agent's budget: who may read that budget. A session with no agent has
 * the workspace's owners alone.
 */
export const seesBudgetAmounts = (
  authorization: AuthorizationPolicy,
  actor: Caller,
  agentId: string | null | undefined,
): Promise<boolean> =>
  wouldAllow(
    authorization,
    actor,
    "agent.budget_read",
    agentId == null
      ? { kind: "workspace", id: actor.ownerId }
      : { kind: "agent", id: agentId },
  );

// The `result` fields that hold an agent's budget, by the receipt's operation.
const RECEIPT_AMOUNTS: Partial<Record<ReceiptOperation, readonly string[]>> = {
  create_agent: ["monthly_budget_usd"],
  set_agent_budget_limit: ["from", "to"],
};

export const receiptKeepsBudget = (receipt: ReceiptRead): boolean =>
  RECEIPT_AMOUNTS[receipt.operation as ReceiptOperation] !== undefined;

/** The receipt without the agent's budget it holds. */
export function withoutReceiptBudget(receipt: ReceiptRead): ReceiptRead {
  const fields = RECEIPT_AMOUNTS[receipt.operation as ReceiptOperation];
  if (fields === undefined || receipt.result === null) return receipt;
  return {
    ...receipt,
    result: Object.fromEntries(
      Object.entries(receipt.result as Record<string, unknown>).filter(
        ([field]) => !fields.includes(field),
      ),
    ),
  };
}

// What a refusal says of an agent's budget: the cost, what was left, and of
// which share of it.
const EVENT_AMOUNTS: readonly string[] = [
  "reserve_cost_usd",
  "budget_left_usd",
  "budget_line_percent",
];

/** The payload of an event that says any of it, else null. */
function payloadWithAmounts(event: SseEvent): Record<string, unknown> | null {
  if (event.event !== "error") return null;
  const payload = event.data.data as Record<string, unknown> | null;
  return payload !== null &&
    EVENT_AMOUNTS.some((field) => payload[field] !== undefined)
    ? payload
    : null;
}

export const keepsBudgetAmounts = (event: SseEvent): boolean =>
  payloadWithAmounts(event) !== null;

const stringOrNull = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

/**
 * The event without the amounts of a call its budget refused. An older image
 * wrote the cost into `message` too, so the words are replaced whole.
 */
export function withoutBudgetAmounts(event: SseEvent): SseEvent {
  const payload = payloadWithAmounts(event);
  if (payload === null) return event;
  const rest = Object.fromEntries(
    Object.entries(payload).filter(([field]) => !EVENT_AMOUNTS.includes(field)),
  );
  return {
    ...event,
    data: {
      ...event.data,
      data: {
        ...rest,
        message: inBudgetTimeZone(
          payload.budget_held === "true"
            ? BUDGET_HELD_EVENT_MESSAGE
            : BUDGET_SHORT_EVENT_MESSAGE,
          stringOrNull(payload.budget_time_zone),
          stringOrNull(payload.budget_lifts_on),
        ),
        budget_short: "true",
      },
    },
  } as SseEvent;
}
