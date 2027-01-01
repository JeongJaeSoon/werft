import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  admitsBudgetReserve,
  agentWorkBudget,
  assertBudgetAmount,
  type BudgetChoice,
  type BudgetRoot,
  budgetLeftUsd,
  budgetRefusalReason,
  budgetRootOfTurn,
  budgetTakesAgentWork,
  chooseBudgetAccount,
} from "./budget-accounts.ts";

const PERSON = "11111111-1111-4111-8111-111111111111";
const MAKER = "22222222-2222-4222-8222-222222222222";
const TEAM = "33333333-3333-4333-8333-333333333333";
const AGENT = "44444444-4444-4444-8444-444444444444";

describe("chooseBudgetAccount", () => {
  // Root, the agent, and the account and root kind it gives: the account is
  // the agent's whoever started the call, and the root is kept beside it.
  // Who queued the turn is not an input: a continuation or a push follow-up
  // passes its root's person.
  const AGENT_ACCOUNT = { kind: "agent", agentId: AGENT } as const;
  const cases: [string, BudgetRoot, string | null, BudgetChoice][] = [
    [
      "a person's turn, and every turn that follows from it: the agent, not the person",
      { kind: "user", userId: PERSON },
      AGENT,
      { rootKind: "user", owner: AGENT_ACCOUNT },
    ],
    [
      "a personal key: the agent, not the person who made it",
      { kind: "key", keyKind: "personal", createdByUserId: MAKER },
      AGENT,
      { rootKind: "key", owner: AGENT_ACCOUNT },
    ],
    [
      "an agent key, though a person made it: the agent",
      { kind: "key", keyKind: "agent", createdByUserId: MAKER },
      AGENT,
      { rootKind: "key", owner: AGENT_ACCOUNT },
    ],
    [
      "an operator key: the agent",
      { kind: "key", keyKind: "operator", createdByUserId: null },
      AGENT,
      { rootKind: "key", owner: AGENT_ACCOUNT },
    ],
    [
      "an old key nobody made: the agent",
      { kind: "key", keyKind: "personal", createdByUserId: null },
      AGENT,
      { rootKind: "key", owner: AGENT_ACCOUNT },
    ],
    [
      "an allowed Slack bot: the agent, kept as slack_bot",
      { kind: "slack_bot" },
      AGENT,
      { rootKind: "slack_bot", owner: AGENT_ACCOUNT },
    ],
    [
      "no person and no key: the agent",
      { kind: "none" },
      AGENT,
      { rootKind: "none", owner: AGENT_ACCOUNT },
    ],
    [
      "a person's call with no agent: no account, never the person's",
      { kind: "user", userId: PERSON },
      null,
      { rootKind: "user", owner: null },
    ],
    [
      "a key with no agent: no account, still a key",
      { kind: "key", keyKind: "agent", createdByUserId: null },
      null,
      { rootKind: "key", owner: null },
    ],
    [
      "a Slack bot with no agent: no account",
      { kind: "slack_bot" },
      null,
      { rootKind: "slack_bot", owner: null },
    ],
    [
      "no person, no key, no agent",
      { kind: "none" },
      null,
      { rootKind: "none", owner: null },
    ],
  ];
  for (const [name, root, agent, expected] of cases) {
    test(name, () => {
      expect(chooseBudgetAccount(root, agent)).toEqual(expected);
    });
  }
});

describe("budgetRootOfTurn", () => {
  const WEB = { method: "web_session", web_session_id: PERSON };
  const ROUTINE = randomUUID();
  // The stored requester columns and credential, and the root they give.
  const cases: [
    string,
    {
      requesterKind: string | null;
      requesterId: string | null;
      requesterAuth: unknown;
    },
    BudgetRoot | null,
  ][] = [
    [
      "a person in the console",
      { requesterKind: "user", requesterId: PERSON, requesterAuth: WEB },
      { kind: "user", userId: PERSON },
    ],
    [
      "a linked Slack account is the person",
      {
        requesterKind: "user",
        requesterId: PERSON,
        requesterAuth: { method: "slack_link" },
      },
      { kind: "user", userId: PERSON },
    ],
    [
      "a continuation carries the person in its own columns",
      {
        requesterKind: "user",
        requesterId: PERSON,
        requesterAuth: {
          ...WEB,
          carried_from: { turn: "2", reason: "continuation" },
        },
      },
      { kind: "user", userId: PERSON },
    ],
    [
      "an old turn with no credential recorded is still the person's",
      { requesterKind: "user", requesterId: PERSON, requesterAuth: null },
      { kind: "user", userId: PERSON },
    ],
    [
      "a personal key: a key, made by the person it names",
      {
        requesterKind: "user",
        requesterId: MAKER,
        requesterAuth: { method: "personal_key", api_key_id: TEAM },
      },
      { kind: "key", keyKind: "personal", createdByUserId: MAKER },
    ],
    [
      "an agent key",
      {
        requesterKind: "api_key",
        requesterId: TEAM,
        requesterAuth: { method: "agent_key", agent_id: "agent-1" },
      },
      { kind: "key", keyKind: "agent", createdByUserId: null },
    ],
    [
      "a key no person and no agent holds",
      {
        requesterKind: "api_key",
        requesterId: TEAM,
        requesterAuth: { method: "service_key" },
      },
      { kind: "key", keyKind: "operator", createdByUserId: null },
    ],
    [
      "an allowed Slack bot",
      {
        requesterKind: "slack_bot",
        requesterId: "U0BOT",
        requesterAuth: { method: "slack_bot" },
      },
      { kind: "slack_bot" },
    ],
    [
      "a push follow-up: the root of the push request, not the agent",
      {
        requesterKind: "agent",
        requesterId: "agent-1",
        requesterAuth: {
          method: "push_decision",
          root: {
            requester_kind: "user",
            requester_id: PERSON,
            requester_auth: WEB,
            via: [],
          },
        },
      },
      { kind: "user", userId: PERSON },
    ],
    [
      "a push follow-up of a personal key's push",
      {
        requesterKind: "agent",
        requesterId: "agent-1",
        requesterAuth: {
          method: "push_decision",
          root: {
            requester_kind: "user",
            requester_id: MAKER,
            requester_auth: { method: "personal_key" },
            via: [],
          },
        },
      },
      { kind: "key", keyKind: "personal", createdByUserId: MAKER },
    ],
    [
      "the agent's own turn with no push behind it",
      { requesterKind: "agent", requesterId: "agent-1", requesterAuth: null },
      { kind: "none" },
    ],
    [
      "a routine's run: no person and no key, whoever turned it on",
      { requesterKind: "routine", requesterId: ROUTINE, requesterAuth: null },
      { kind: "none" },
    ],
    [
      "a routine's run with a credential this build does not know",
      {
        requesterKind: "routine",
        requesterId: ROUTINE,
        requesterAuth: { method: "routine" },
      },
      { kind: "none" },
    ],
    [
      "a push follow-up of a routine's run",
      {
        requesterKind: "agent",
        requesterId: "agent-1",
        requesterAuth: {
          method: "push_decision",
          root: {
            requester_kind: "routine",
            requester_id: ROUTINE,
            requester_auth: null,
            via: [],
          },
        },
      },
      { kind: "none" },
    ],
    [
      "a push follow-up whose push turn was not found: unreadable",
      {
        requesterKind: "agent",
        requesterId: "agent-1",
        requesterAuth: { method: "push_decision" },
      },
      null,
    ],
    [
      "a root that is itself a push decision: unreadable",
      {
        requesterKind: "agent",
        requesterId: "agent-1",
        requesterAuth: {
          method: "push_decision",
          root: {
            requester_kind: "agent",
            requester_id: "agent-1",
            requester_auth: { method: "push_decision" },
            via: [],
          },
        },
      },
      null,
    ],
    [
      "a turn a wait woke is the agent's own work, not its root person's: held to the agent's share",
      {
        requesterKind: "agent",
        requesterId: "agent-1",
        requesterAuth: {
          method: "wait",
          wait_id: randomUUID(),
          root: {
            requester_kind: "user",
            requester_id: PERSON,
            requester_auth: WEB,
            via: [],
          },
        },
      },
      { kind: "none" },
    ],
    [
      "a comment on GitHub, for the person its turn runs for",
      {
        requesterKind: "agent",
        requesterId: AGENT,
        requesterAuth: {
          method: "github_mention",
          mention_id: randomUUID(),
          root: {
            requester_kind: "user",
            requester_id: PERSON,
            requester_auth: WEB,
          },
        },
      },
      { kind: "user", userId: PERSON },
    ],
    [
      "a comment on GitHub whose turn names nobody",
      {
        requesterKind: "agent",
        requesterId: AGENT,
        requesterAuth: {
          method: "github_mention",
          mention_id: randomUUID(),
        },
      },
      null,
    ],
    [
      "no requester recorded",
      { requesterKind: null, requesterId: null, requesterAuth: null },
      null,
    ],
    [
      "a kind this build does not know",
      { requesterKind: "robot", requesterId: "r-1", requesterAuth: null },
      null,
    ],
    [
      "a person whose id is not a user id",
      { requesterKind: "user", requesterId: "not-a-uuid", requesterAuth: WEB },
      null,
    ],
  ];
  for (const [name, turn, expected] of cases) {
    test(name, () => {
      expect(budgetRootOfTurn(turn)).toEqual(expected);
    });
  }
});

describe("assertBudgetAmount", () => {
  test("refuses what would turn a limit off or lose precision", () => {
    for (const amount of [
      { costUsd: Number.NaN, tokens: 0 },
      { costUsd: Number.POSITIVE_INFINITY, tokens: 0 },
      { costUsd: -1, tokens: 0 },
      { costUsd: 0, tokens: 1.5 },
      { costUsd: 0, tokens: -1 },
      { costUsd: 0, tokens: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      expect(() => assertBudgetAmount(amount)).toThrow(RangeError);
    }
    expect(() =>
      assertBudgetAmount({ costUsd: 0.5, tokens: 10 }),
    ).not.toThrow();
  });
});

describe("budgetLeftUsd", () => {
  const limit = { costUsd: 1 };
  const held = {
    spent: { costUsd: 0.1, tokens: 0 },
    reserved: { costUsd: 0.2, tokens: 0 },
  };
  test.each([
    ["a person's call: under the whole budget", "user", held, 0.7],
    ["the agent's own: under its 80% line", "none", held, 0.5],
    ["nothing spent yet", "user", null, 1],
    [
      "past the line: nothing, not less",
      "none",
      { ...held, spent: { costUsd: 0.9, tokens: 0 } },
      0,
    ],
  ] as const)("%s", (_what, rootKind, used, left) => {
    expect(budgetLeftUsd({ rootKind, limit, held: used })).toBe(left);
  });
  test("no dollar budget has no amount left", () => {
    expect(budgetLeftUsd({ rootKind: "user", limit: null, held })).toBeNull();
  });
});

describe("budgetRefusalReason", () => {
  const held = (spent: number, reserved: number) => ({
    spent: { costUsd: spent, tokens: 0 },
    reserved: { costUsd: reserved, tokens: 0 },
  });
  const reserve = { costUsd: 2.87, tokens: 102_400 };
  const unknownHeld = { costUsd: 0, tokens: 0 };
  test("spent and held a micro-dollar under the line: the reserve took it over", () => {
    const limit = { costUsd: 1 };
    const under = held(0.5, 0.499999);
    expect(
      admitsBudgetReserve({ rootKind: "user", limit, held: under, reserve }),
    ).toBe(false);
    const why = (
      rootKind: "user" | "none",
      account: ReturnType<typeof held>,
      cost = reserve,
    ) =>
      budgetRefusalReason({
        rootKind,
        limit,
        held: account,
        unknownHeld,
        reserve: cost,
      });
    expect(why("user", under)).toBe("reserve");
    // Larger than the whole budget: no other call ending makes it fit.
    expect(why("user", held(0.5, 0.5))).toBe("reserve");
    expect(why("user", held(1, 0.5))).toBe("spent");
  });
  test("held is only a call that fits once the other calls end", () => {
    const limit = { costUsd: 10 };
    const why = (rootKind: "user" | "none", spent: number, reserved: number) =>
      budgetRefusalReason({
        rootKind,
        limit,
        held: held(spent, reserved),
        unknownHeld,
        reserve,
      });
    // What the demo of 12-25 saw: most of the budget unspent, all of it held.
    expect(why("user", 0.4, 8.6)).toBe("held");
    // To the micro-dollar: 7.13 + 2.87 reaches the budget, which refuses.
    expect(why("user", 7.129999, 0.000001)).toBe("held");
    expect(why("user", 7.13, 1)).toBe("reserve");
    // The agent's own work fits only under its own line of 8.
    expect(why("none", 5.129999, 1)).toBe("held");
    expect(why("none", 5.13, 1)).toBe("reserve");
    expect(why("none", 8, 1)).toBe("spent");
  });
  test("the agent's own work is judged at its own line", () => {
    const limit = { costUsd: 1 };
    const why = (rootKind: "user" | "none", spent: number) =>
      budgetRefusalReason({
        rootKind,
        limit,
        held: held(spent, 0),
        unknownHeld,
        reserve,
      });
    // What the 12-14 thread saw: $0.033 spent of $1, a $2.87 reserve.
    expect(why("none", 0.033)).toBe("reserve");
    expect(why("none", 0.799999)).toBe("reserve");
    expect(why("none", 0.8)).toBe("spent");
    // A person's call at the same spend is under its whole line.
    expect(why("user", 0.8)).toBe("reserve");
  });
  test("the agent's own work with no limit to hold it was never the reserve's", () => {
    expect(
      budgetRefusalReason({
        rootKind: "none",
        limit: null,
        held: null,
        unknownHeld,
        reserve,
      }),
    ).toBe("spent");
  });
  test("what reservations of unknown end hold stands with what was spent", () => {
    const why = (spent: number, reserved: number, unknown: number) =>
      budgetRefusalReason({
        rootKind: "user",
        limit: { costUsd: 10 },
        held: held(spent, reserved),
        unknownHeld: { costUsd: unknown, tokens: 0 },
        reserve,
      });
    expect(why(0, 8, 8)).toBe("reserve");
    // To the micro-dollar, beside running calls: 7.13 + 2.87 reaches it.
    expect(why(1, 7, 6.129999)).toBe("held");
    expect(why(1, 7, 6.13)).toBe("reserve");
    expect(why(4, 6, 6)).toBe("spent");
  });
});

describe("admitsBudgetReserve", () => {
  const reserve = { costUsd: 6, tokens: 100 };
  const empty = {
    spent: { costUsd: 0, tokens: 0 },
    reserved: { costUsd: 0, tokens: 0 },
  };
  test("without a limit only the agent's own work is refused", () => {
    const held = { ...empty, spent: { costUsd: 1_000_000, tokens: 1 } };
    expect(
      (["user", "key", "slack_bot", "none"] as const).map((rootKind) =>
        admitsBudgetReserve({ rootKind, limit: null, held, reserve }),
      ),
    ).toEqual([true, true, true, false]);
  });
  test("tokens hold no call back, however many", () => {
    const tokens = Number.MAX_SAFE_INTEGER;
    expect(
      admitsBudgetReserve({
        rootKind: "none",
        limit: { costUsd: 1 },
        held: {
          spent: { costUsd: 0, tokens },
          reserved: { costUsd: 0, tokens },
        },
        reserve: { costUsd: 0.1, tokens },
      }),
    ).toBe(true);
  });
  test("with a limit every root kind is held to it", () => {
    const limit = { costUsd: 10 };
    const held = { ...empty, reserved: { costUsd: 6, tokens: 100 } };
    for (const rootKind of ["user", "key", "slack_bot", "none"] as const) {
      expect(
        admitsBudgetReserve({ rootKind, limit, held: empty, reserve }),
      ).toBe(true);
      expect(admitsBudgetReserve({ rootKind, limit, held, reserve })).toBe(
        false,
      );
    }
  });
  describe("the 80% and 100% marks", () => {
    const roots = ["user", "key", "slack_bot", "none"] as const;

    // Spent, held and the reserve are summed exactly, in micro-USD, so a sum
    // on a mark is on it however its parts add up in floats
    // (0.7 + 0.1 + 0.1 < 0.9).
    test("a reserve is refused once spent, held and it reach the root kind's mark, and admitted below it, however the amounts split", () => {
      type Used = { limit: number; parts: [number, number, number] };
      // Micro-USD to $1,000: a total near a mark, or anywhere to 120%, as
      // three parts of it.
      const used = fc
        .oneof(
          fc.integer({ min: 1, max: 1_000_000_000 }),
          fc.constantFrom(900_000, 200_000_000),
        )
        .chain((limit) =>
          fc
            .oneof(
              fc
                .tuple(fc.constantFrom(80, 100), fc.constantFrom(-1, 0, 1))
                .map(([mark, off]) =>
                  // The least total that reaches the mark, and one either side.
                  Math.max(0, Math.ceil((limit * mark) / 100) + off),
                ),
              fc
                .integer({ min: 0, max: 120 })
                .map((percent) => Math.floor((limit * percent) / 100)),
            )
            .chain((total) =>
              fc
                .tuple(
                  fc.integer({ min: 0, max: total }),
                  fc.integer({ min: 0, max: total }),
                )
                .map(([p, q]): Used => {
                  const [low, high] = p < q ? [p, q] : [q, p];
                  return { limit, parts: [low, high - low, total - high] };
                }),
            ),
        );

      assertProperty(
        fc.property(used, ({ limit, parts }: Used) => {
          const amount = (micros: number) => ({
            costUsd: micros / 1_000_000,
            tokens: 0,
          });
          const total = parts[0] + parts[1] + parts[2];
          for (const rootKind of roots) {
            expect([
              rootKind,
              admitsBudgetReserve({
                rootKind,
                limit: { costUsd: limit / 1_000_000 },
                held: { spent: amount(parts[0]), reserved: amount(parts[1]) },
                reserve: amount(parts[2]),
              }),
            ]).toEqual([
              rootKind,
              total * 100 < limit * (rootKind === "none" ? 80 : 100),
            ]);
          }
        }),
        {
          runs: 500,
          // A use of 79, 80, 99 and 100% of a $200 limit, the reserve 0.5% of
          // it; and a float sum just under its limit.
          examples: [
            ...[79, 80, 99, 100].map((use): [Used] => [
              {
                limit: 200_000_000,
                parts: [(use - 10) * 2_000_000, 20_000_000, 1_000_000],
              },
            ]),
            [{ limit: 900_000, parts: [700_000, 100_000, 100_000] }],
          ],
        },
      );
    });
  });
  test("a cost sum that reaches the limit exactly is reached, whatever floats say", () => {
    // 0.7 + 0.1 + 0.1 is 0.8999999999999999 in floating point.
    expect(
      admitsBudgetReserve({
        rootKind: "user",
        limit: { costUsd: 0.9 },
        held: {
          spent: { costUsd: 0.7, tokens: 0 },
          reserved: { costUsd: 0.1, tokens: 0 },
        },
        reserve: { costUsd: 0.1, tokens: 0 },
      }),
    ).toBe(false);
  });
});

describe("agentWorkBudget", () => {
  const read = (costUsd: number, agentStopped: boolean) => ({
    limit: { costUsd },
    usage: { costUsd: { agentStopped } },
  });

  test.each([
    ["no agent to read is none", null, "none"],
    ["a budget of 0 is none, though it stops the work", read(0, true), "none"],
    ["a budget that takes the work is takes", read(100, false), "takes"],
    ["a budget that stopped the work is short", read(100, true), "short"],
  ] as const)("%s", (_name, budget, expected) => {
    expect(agentWorkBudget(budget)).toBe(expected);
    expect(budgetTakesAgentWork(budget)).toBe(expected === "takes");
  });
});
