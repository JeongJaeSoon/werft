import { BUDGET_SHORT_EVENT_MESSAGE, type SseEvent } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  wouldAllow,
} from "../access-control/index.ts";

/**
 * Whether `actor` is shown what a call would have cost and what was left of
 * the agent's budget: who may read that budget. A session with no agent has
 * the workspace's admins alone.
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

/** The payload of an event that keeps such amounts, else null. */
function payloadWithAmounts(event: SseEvent): Record<string, unknown> | null {
  if (event.event !== "error") return null;
  const payload = event.data.data as Record<string, unknown> | null;
  return payload !== null &&
    (payload.reserve_cost_usd !== undefined ||
      payload.budget_left_usd !== undefined)
    ? payload
    : null;
}

export const keepsBudgetAmounts = (event: SseEvent): boolean =>
  payloadWithAmounts(event) !== null;

/**
 * The event without the amounts of a call its budget refused. An older image
 * wrote the cost into `message` too, so the words are replaced whole.
 */
export function withoutBudgetAmounts(event: SseEvent): SseEvent {
  const payload = payloadWithAmounts(event);
  if (payload === null) return event;
  const { reserve_cost_usd: _cost, budget_left_usd: _left, ...rest } = payload;
  return {
    ...event,
    data: {
      ...event.data,
      data: {
        ...rest,
        message: BUDGET_SHORT_EVENT_MESSAGE,
        budget_short: "true",
      },
    },
  } as SseEvent;
}
