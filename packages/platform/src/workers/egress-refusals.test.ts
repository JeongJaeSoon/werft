import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { BudgetAccountId } from "@werft-ai/contracts";
import {
  exchangeBudgetRefusal,
  meteredCallRefusal,
} from "./egress-refusals.ts";
import type { WorkerGatewayError } from "./worker-gateway.ts";

const said = (error: WorkerGatewayError) => ({
  status: error.status,
  code: error.code,
  message: error.message,
  retryable: error.retryable,
  reasonCode: error.reasonCode,
});

describe("meteredCallRefusal", () => {
  test("a turn past its own count of calls is a warning, refused by the turn's limit", () => {
    const permitId = randomUUID();
    const refusal = meteredCallRefusal({ outcome: "count_limited", permitId });
    expect(refusal.level).toBe("warn");
    expect(refusal.fields).toEqual({
      turn_id: permitId,
      refused_by: "turn_limit",
    });
    expect(said(refusal.error)).toEqual({
      status: 403,
      code: "FORBIDDEN",
      message:
        "The conversation turn has made as many provider calls as a turn may",
      retryable: false,
      reasonCode: "conversation_turn_call_limit",
    });
  });

  test("calls in progress past a key's limit are refused by concurrency, with the limit and its counts", () => {
    const permitId = randomUUID();
    const refusal = meteredCallRefusal({
      outcome: "concurrency_limited",
      permitId,
      limit: "topic",
      inProgress: 1,
      unknown: 0,
    });
    expect(refusal.level).toBe("info");
    expect(refusal.fields).toEqual({
      turn_id: permitId,
      refused_by: "concurrency",
      limit: "topic",
      in_progress: 1,
      unknown: 0,
    });
    expect(said(refusal.error)).toEqual({
      status: 403,
      code: "FORBIDDEN",
      message: "Too many conversation calls are in progress",
      retryable: false,
      reasonCode: "conversation_call_limit_topic",
    });
  });

  test("a call the turn's account cannot hold is refused by the budget, naming the account", () => {
    const permitId = randomUUID();
    const accountId = randomUUID() as BudgetAccountId;
    const refusal = meteredCallRefusal({
      outcome: "refused",
      permitId,
      rootKind: "user",
      accountId,
      by: "budget",
    });
    expect(refusal.level).toBe("info");
    expect(refusal.fields).toEqual({
      turn_id: permitId,
      refused_by: "budget",
      budget_root_kind: "user",
      budget_account_id: accountId,
    });
    expect(said(refusal.error)).toEqual({
      status: 403,
      code: "BUDGET_EXCEEDED",
      message: "The turn's budget account cannot hold this call's reserve",
      retryable: false,
      reasonCode: undefined,
    });
  });

  test("a call refused for the budget logs what it needed, what was spent and what other calls held", () => {
    const refusal = meteredCallRefusal({
      outcome: "refused",
      permitId: randomUUID(),
      rootKind: "user",
      accountId: randomUUID() as BudgetAccountId,
      by: "budget",
      held: true,
      amounts: { reserveUsd: 6, spentUsd: 1, heldUsd: 6, limitUsd: 10 },
    });
    expect(refusal.fields).toMatchObject({
      budget_reason: "held",
      reserve_usd: 6,
      budget_spent_usd: 1,
      budget_held_usd: 6,
      budget_limit_usd: 10,
    });
  });

  test("a model of unknown price is refused for its price, with no account when there is none", () => {
    const permitId = randomUUID();
    const refusal = meteredCallRefusal({
      outcome: "refused",
      permitId,
      rootKind: "slack_bot",
      accountId: null,
      by: "unknown_price_tokens",
    });
    expect(refusal.level).toBe("info");
    expect(refusal.fields).toEqual({
      turn_id: permitId,
      refused_by: "unknown_price_tokens",
      budget_root_kind: "slack_bot",
      budget_account_id: undefined,
    });
    expect(said(refusal.error)).toEqual({
      status: 403,
      code: "BUDGET_EXCEEDED",
      message:
        "The call's model has no known price, which a connection that bills never calls; or a call of the turn's budget account (its agent's, with no account) this month had a cost that could not be counted, which refuses its calls on such a connection until the 1st of next month (UTC)",
      retryable: false,
      reasonCode: undefined,
    });
  });
});

describe("exchangeBudgetRefusal", () => {
  test("a session's refusal is kept on the session, its limit spend when unnamed", () => {
    const refusal = exchangeBudgetRefusal({
      outcome: "budget_exceeded",
      by: "session",
      accountId: null,
      owner: null,
    });
    expect(refusal.keep).toBe("session");
    expect(refusal.keep === "session" && refusal.limit).toBe("spend");
    expect(said(refusal.error)).toEqual({
      status: 403,
      code: "BUDGET_EXCEEDED",
      message:
        "The session's spend with this call's reserve reaches its cost or token limit",
      retryable: false,
      // The proxy's log names the refuser by it.
      reasonCode: "session_limit",
    });
    expect(refusal.error.details).toBeUndefined();
  });

  test("a session's refusal for a model of unknown price keeps that limit and says so", () => {
    const refusal = exchangeBudgetRefusal({
      outcome: "budget_exceeded",
      by: "session",
      limit: "unknown_price_tokens",
      accountId: null,
      owner: null,
    });
    expect(refusal.keep === "session" && refusal.limit).toBe(
      "unknown_price_tokens",
    );
    expect(said(refusal.error)).toEqual({
      status: 403,
      code: "BUDGET_EXCEEDED",
      message:
        "The call's model has no known price, or an earlier call of this session had a cost that could not be counted: a session on a connection that bills calls no model then",
      retryable: false,
      reasonCode: "session_limit",
    });
  });

  test("an account's refusal is kept as the account's, with its owner", () => {
    const refusal = exchangeBudgetRefusal({
      outcome: "budget_exceeded",
      by: "account",
      accountId: randomUUID() as BudgetAccountId,
      owner: "team",
    });
    expect(refusal.keep).toBe("account");
    expect(refusal.keep === "account" && refusal.owner).toBe("team");
    expect(said(refusal.error)).toEqual({
      status: 403,
      code: "BUDGET_EXCEEDED",
      message:
        "The budget account this call is charged to cannot hold its reserve",
      retryable: false,
      reasonCode: "budget_account",
    });
    expect(refusal.error.details).toEqual({ budget_owner: "team" });
  });

  test("an account's refusal carries the reserve cost that alone took it over its line, and what was left", () => {
    const refusal = exchangeBudgetRefusal({
      outcome: "budget_exceeded",
      by: "account",
      accountId: randomUUID() as BudgetAccountId,
      owner: "team",
      reserveCostUsd: 0.056832,
      budgetLeftUsd: 0.01,
    });
    expect(refusal.keep === "account" && refusal.reserveCostUsd).toBe(0.056832);
    expect(refusal.keep === "account" && refusal.budgetLeftUsd).toBe(0.01);
  });

  test("an account's refusal with no reserve cost has no such key at all", () => {
    const refusal = exchangeBudgetRefusal({
      outcome: "budget_exceeded",
      by: "account",
      accountId: randomUUID() as BudgetAccountId,
      owner: "team",
    });
    expect(Object.keys(refusal).sort()).toEqual(["error", "keep", "owner"]);
  });
});
