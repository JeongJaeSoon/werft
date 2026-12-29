import { describe, expect, test } from "bun:test";
import { agentError } from "@werft-ai/contracts/agent-error";
import { EXCHANGE_REFUSED_BY } from "@werft-ai/platform";
import {
  budgetRefusalLog,
  budgetRefuserOf,
  refusedOf,
} from "./authorizer-refusals.ts";
import { createProxyLogger } from "./logger.ts";
import { refusalOf } from "./provider-line-hold.ts";

// The ledger open's 403 as the API's problem body carries it.
const refusal = (details: Record<string, unknown> | null) =>
  refusalOf({
    error: {
      code: "BUDGET_EXCEEDED",
      message: "refused",
      retryable: false,
      request_id: crypto.randomUUID(),
      details,
    },
  });

describe("budgetRefuserOf", () => {
  test("names the session's own limit, with no owner", () => {
    expect(
      budgetRefuserOf(refusal({ reason_code: EXCHANGE_REFUSED_BY.session })),
    ).toEqual({ refusedBy: "session", budgetOwner: null });
  });

  test("names a budget account and its owner", () => {
    expect(
      budgetRefuserOf(
        refusal({
          reason_code: EXCHANGE_REFUSED_BY.account,
          budget_owner: "team",
        }),
      ),
    ).toEqual({ refusedBy: "account", budgetOwner: "team" });
  });

  test("an API older than the reason code, or words it does not know, read as unknown and reach no log", () => {
    expect(budgetRefuserOf(refusal(null))).toEqual({
      refusedBy: "unknown",
      budgetOwner: null,
    });
    expect(
      budgetRefuserOf(
        refusal({ reason_code: "something_else", budget_owner: "team" }),
      ),
    ).toEqual({ refusedBy: "unknown", budgetOwner: null });
    expect(
      budgetRefuserOf(
        refusal({
          reason_code: EXCHANGE_REFUSED_BY.account,
          budget_owner: "nobody",
        }),
      ),
    ).toEqual({ refusedBy: "account", budgetOwner: null });
  });
});

test("a refusal of a code and fields this proxy does not know is a refusal with no cause named", () => {
  const body = refusalOf({
    error: {
      code: "sign_in_expired",
      message: "The sign-in to the tracker server has expired.",
      who: "an agent manager",
      next: "ask_person",
      id: "e_3f0c1b7e",
    },
  });
  expect(
    refusedOf(
      new Response(null, { status: 403 }),
      body,
      createProxyLogger("error", () => {}),
    ),
  ).toEqual({ kind: "refused", status: 403, said: agentError("FORBIDDEN") });
});

describe("budgetRefusalLog", () => {
  test("words the line by its refuser and carries the session, the call and the owner", () => {
    const sessionId = crypto.randomUUID();
    const exchangeId = crypto.randomUUID();
    expect(
      budgetRefusalLog(
        refusal({
          reason_code: EXCHANGE_REFUSED_BY.account,
          budget_owner: "team",
        }),
        sessionId,
        exchangeId,
      ),
    ).toEqual([
      "Provider call refused: account budget",
      {
        session_id: sessionId,
        exchange_id: exchangeId,
        refused_by: "account",
        budget_owner: "team",
      },
    ]);
    expect(budgetRefusalLog(refusal(null), null, exchangeId)[0]).toBe(
      "Provider call refused: unknown budget",
    );
  });
});
