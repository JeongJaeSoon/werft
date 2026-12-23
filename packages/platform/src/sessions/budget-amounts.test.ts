import { expect, test } from "bun:test";
import { BUDGET_SHORT_EVENT_MESSAGE, type SseEvent } from "@werft-ai/contracts";
import { withoutBudgetAmounts } from "./budget-amounts.ts";

const event = (type: string, data: unknown) =>
  ({ event: type, data: { event_id: 1, data } }) as unknown as SseEvent;

test("an error event that keeps either amount loses it and its words, and keeps the rest", () => {
  for (const amount of ["reserve_cost_usd", "budget_left_usd"]) {
    const kept = { code: "BUDGET_EXCEEDED", budget_owner: "agent" };
    expect(
      withoutBudgetAmounts(
        event("error", { ...kept, message: "$2.87", [amount]: "2.870000" }),
      ),
    ).toEqual(
      event("error", {
        ...kept,
        message: BUDGET_SHORT_EVENT_MESSAGE,
        budget_short: "true",
      }),
    );
  }
});

test("an event with no amount, with no payload or of another kind is left as it is", () => {
  for (const given of [
    event("error", { code: "BUDGET_EXCEEDED", message: "limit reached" }),
    event("error", null),
    event("tool_result", { reserve_cost_usd: "2.870000", message: "said" }),
  ]) {
    expect(withoutBudgetAmounts(given)).toBe(given);
  }
});
