import { describe, expect, test } from "bun:test";
import { testCaller } from "@werft-ai/testkit/callers";
import type { AuthorizationPolicy } from "../access-control/policy.ts";
import { SessionServiceError } from "../access-control/service-errors.ts";
import type { ResumeSessionInput } from "./ports/session-control.ts";
import { createSessionService } from "./session-service.ts";

// Any other store call is a mistake of the test.
const unreachable = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error("the store must not be reached");
    },
  },
) as never;

const allowAll: AuthorizationPolicy = {
  authorize: async () => ({
    outcome: "allow",
    reason_code: "ok",
    effective_scopes: [],
    policy_version: "test",
    decision_id: crypto.randomUUID(),
  }),
};

function serviceAnswering(answer: "budget_exceeded") {
  const asked: ResumeSessionInput[] = [];
  const sessions = createSessionService({
    place: { observe: async () => {} },
    authorization: allowAll,
    inputs: unreachable,
    controls: {
      ...(unreachable as object),
      resumeAtomic: async (input: ResumeSessionInput) => {
        asked.push(input);
        return { outcome: answer };
      },
    } as never,
    reader: unreachable,
    catalog: unreachable,
    releases: unreachable,
    limits: {
      queuedInputLimitPerSession: 10,
      storageLimitBytes: 1e15,
      sessionCostLimitUsd: 25,
      sessionTokenLimit: 5_000_000,
    },
  });
  return { sessions, asked };
}

describe("resuming a session paused for heavy token use", () => {
  test("past its limits it is 403 BUDGET_EXCEEDED, saying an admin raising the limit lets it go on; the store is handed the installation's limits", async () => {
    const { sessions, asked } = serviceAnswering("budget_exceeded");

    const refused = await sessions
      .resumeSession(testCaller(crypto.randomUUID()), crypto.randomUUID(), {
        idempotencyKey: crypto.randomUUID(),
        body: { expected_revision: 3 },
      })
      .catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(SessionServiceError);
    expect(refused).toMatchObject({
      code: "BUDGET_EXCEEDED",
      message:
        "The session reached its token limit, so it cannot carry on; it can once an admin raises the limit",
    });
    expect(asked[0]?.limits?.().budget).toEqual({
      costUsd: 25,
      tokens: 5_000_000,
    });
  });
});
