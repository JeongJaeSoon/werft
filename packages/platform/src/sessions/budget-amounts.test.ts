import { expect, test } from "bun:test";
import {
  BUDGET_HELD_EVENT_MESSAGE,
  BUDGET_SHORT_EVENT_MESSAGE,
  type SseEvent,
} from "@werft-ai/contracts";
import type { AuthorizationPolicy, Caller } from "../access-control/index.ts";
import { budgetAccountAttention } from "./budget-account-attention.ts";
import { seesBudgetAmounts, withoutBudgetAmounts } from "./budget-amounts.ts";

test("a refusal an older image kept tells its cost with nothing said of what was left", () => {
  expect(
    budgetAccountAttention({ owner: "agent", reserveCostUsd: 2.8672 }, true),
  ).toEqual({
    code: "BUDGET_EXCEEDED",
    reason: expect.any(String),
    budget_owner: "agent",
    budget_short: true,
    budget_reserve_cost_usd: "2.867200",
  });
});

test("who may read the agent's budget is asked for its amounts; with no agent, who may read the workspace's", async () => {
  const asked: unknown[] = [];
  const policy = {
    authorize: async (request: { action: string; resource: object }) => {
      asked.push([request.action, request.resource]);
      return { outcome: "allow" };
    },
  } as unknown as AuthorizationPolicy;
  const ownerId = crypto.randomUUID();
  const actor = { ownerId, subject: {} } as unknown as Caller;
  const agentId = crypto.randomUUID();
  for (const id of [agentId, null, undefined]) {
    expect(await seesBudgetAmounts(policy, actor, id)).toBe(true);
  }
  const workspace = [
    "agent.budget_read",
    expect.objectContaining({ kind: "workspace", id: ownerId }),
  ];
  expect(asked).toEqual([
    [
      "agent.budget_read",
      expect.objectContaining({ kind: "agent", id: agentId }),
    ],
    workspace,
    workspace,
  ]);
});

const event = (type: string, data: unknown) =>
  ({ event: type, data: { event_id: 1, data } }) as unknown as SseEvent;

test("an error event that says any one thing of the budget loses it and its words, and keeps the rest", () => {
  for (const amount of [
    "reserve_cost_usd",
    "budget_left_usd",
    "budget_line_percent",
  ]) {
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

test("the words name the day and the zone the event keeps", () => {
  expect(
    withoutBudgetAmounts(
      event("error", {
        reserve_cost_usd: "2.870000",
        budget_time_zone: "Asia/Seoul",
        budget_lifts_on: "2027-02-01",
      }),
    ).data.data,
  ).toMatchObject({
    message: expect.stringContaining("It lifts on 2027-02-01 (Asia/Seoul)"),
  });
});

test("one held by other work keeps that it was, and the words that say so", () => {
  expect(
    withoutBudgetAmounts(
      event("error", {
        code: "BUDGET_EXCEEDED",
        message: "$2.87",
        reserve_cost_usd: "2.870000",
        budget_left_usd: "0.990000",
        budget_short: "true",
        budget_held: "true",
      }),
    ),
  ).toEqual(
    event("error", {
      code: "BUDGET_EXCEEDED",
      message: BUDGET_HELD_EVENT_MESSAGE,
      budget_short: "true",
      budget_held: "true",
    }),
  );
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
