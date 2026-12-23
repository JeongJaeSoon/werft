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
    expect(() =>
      assertBudgetAmount({ costUsd: null, tokens: null }),
    ).not.toThrow();
  });
});

describe("budgetLeftUsd", () => {
  const limit = { costUsd: 1, tokens: null };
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
  const held = (spent: number, reserved: number, tokens = 0) => ({
    spent: { costUsd: spent, tokens },
    reserved: { costUsd: reserved, tokens: 0 },
  });
  const reserve = { costUsd: 2.87, tokens: 102_400 };
  test("spent and held a micro-dollar under the line: the reserve took it over", () => {
    const limit = { costUsd: 1, tokens: null };
    const under = held(0.5, 0.499999);
    expect(
      admitsBudgetReserve({ rootKind: "user", limit, held: under, reserve }),
    ).toBe(false);
    expect(budgetRefusalReason({ rootKind: "user", limit, held: under })).toBe(
      "reserve",
    );
    // Spent and held reach the line with no reserve at all.
    expect(
      budgetRefusalReason({ rootKind: "user", limit, held: held(0.5, 0.5) }),
    ).toBe("spent");
  });
  test("the agent's own work is judged at its own line", () => {
    const limit = { costUsd: 1, tokens: null };
    // What the 12-14 thread saw: $0.033 spent of $1, a $2.87 reserve.
    expect(
      budgetRefusalReason({ rootKind: "none", limit, held: held(0.033, 0) }),
    ).toBe("reserve");
    expect(
      budgetRefusalReason({ rootKind: "none", limit, held: held(0.799999, 0) }),
    ).toBe("reserve");
    expect(
      budgetRefusalReason({ rootKind: "none", limit, held: held(0.8, 0) }),
    ).toBe("spent");
    // A person's call at the same spend is under its whole line.
    expect(
      budgetRefusalReason({ rootKind: "user", limit, held: held(0.8, 0) }),
    ).toBe("reserve");
  });
  test("the token line is judged as the cost line is", () => {
    const limit = { costUsd: null, tokens: 1_000 };
    expect(
      budgetRefusalReason({ rootKind: "user", limit, held: held(0, 0, 999) }),
    ).toBe("reserve");
    expect(
      budgetRefusalReason({ rootKind: "user", limit, held: held(0, 0, 1_000) }),
    ).toBe("spent");
  });
  test("the agent's own work with no limit to hold it was never the reserve's", () => {
    expect(
      budgetRefusalReason({ rootKind: "none", limit: null, held: null }),
    ).toBe("spent");
  });
});

describe("admitsBudgetReserve", () => {
  const reserve = { costUsd: 6, tokens: 100 };
  const empty = {
    spent: { costUsd: 0, tokens: 0 },
    reserved: { costUsd: 0, tokens: 0 },
  };
  test("without a limit only the agent's own work is refused", () => {
    for (const limit of [null, { costUsd: null, tokens: null }]) {
      expect(
        (["user", "key", "slack_bot", "none"] as const).map((rootKind) =>
          admitsBudgetReserve({ rootKind, limit, held: null, reserve }),
        ),
      ).toEqual([true, true, true, false]);
    }
  });
  test("with a limit every root kind is held to it", () => {
    const limit = { costUsd: 10, tokens: null };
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
  // Decision 31 at 80% and 100%. Before, every root kind ran to 100%; now
  // root kind none stops at 80%, and slack_bot runs to 100% as a key does.
  describe("the 80% and 100% marks", () => {
    const roots = ["user", "key", "slack_bot", "none"] as const;

    // Spent, held and the reserve are summed exactly, in micro-USD and
    // tokens, so a sum on a mark is on it however its parts add up in floats
    // (0.7 + 0.1 + 0.1 < 0.9) and past 2^53 tokens.
    test("a reserve is refused once spent, held and it reach the root kind's mark, and admitted below it, however the amounts split", () => {
      const MAX = BigInt(Number.MAX_SAFE_INTEGER);
      const clamp = (value: bigint, low: bigint, high: bigint) =>
        value < low ? low : value > high ? high : value;
      const atLeast0 = (value: bigint) => (value < 0n ? 0n : value);
      /** A total near a mark, or anywhere to 120%, as three parts of it. */
      const used = (limits: fc.Arbitrary<number>) =>
        limits.chain((limit) =>
          fc.record({
            limit: fc.constant(limit),
            parts: fc
              .tuple(
                fc.oneof(
                  fc
                    .tuple(
                      fc.constantFrom(80n, 100n),
                      fc.constantFrom(-1n, 0n, 1n),
                    )
                    .map(([mark, off]) =>
                      // The least total that reaches the mark, and one either side.
                      atLeast0((BigInt(limit) * mark + 99n) / 100n + off),
                    ),
                  fc
                    .integer({ min: 0, max: 120 })
                    .map((percent) => (BigInt(limit) * BigInt(percent)) / 100n),
                ),
                fc.integer({ min: 0, max: 1_000_000 }),
                fc.integer({ min: 0, max: 1_000_000 }),
              )
              .map(([total, p, q]): [bigint, bigint, bigint] => {
                // Each part a safe integer, however large the total.
                // A share in millionths.
                const part = (of: bigint, share: number) =>
                  (of * BigInt(share)) / 1_000_000n;
                const a = clamp(
                  part(total, p),
                  atLeast0(total - 2n * MAX),
                  MAX,
                );
                const b = clamp(
                  part(total - a, q),
                  atLeast0(total - a - MAX),
                  MAX,
                );
                return [a, b, total - a - b];
              }),
          }),
        );
      type Used = { limit: number; parts: [bigint, bigint, bigint] };
      const none: Used | null = null;
      // Micro-USD to $1,000, and tokens to the largest safe integer.
      const cost = fc.oneof(
        fc.integer({ min: 1, max: 1_000_000_000 }),
        fc.constantFrom(900_000, 200_000_000),
      );
      const tokens = fc.oneof(
        fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
        fc.constantFrom(200_000, Number.MAX_SAFE_INTEGER),
      );

      assertProperty(
        fc.property(
          fc.option(used(cost), { nil: null }),
          fc.option(used(tokens), { nil: null }),
          (micros: Used | null, counted: Used | null) => {
            if (micros === null && counted === null) return;
            const amount = (index: number) => ({
              costUsd: Number(micros?.parts[index] ?? 0n) / 1_000_000,
              tokens: Number(counted?.parts[index] ?? 0n),
            });
            const limit = {
              costUsd: micros === null ? null : micros.limit / 1_000_000,
              tokens: counted?.limit ?? null,
            };
            const reached = (by: Used | null, mark: bigint) =>
              by !== null &&
              (by.parts[0] + by.parts[1] + by.parts[2]) * 100n >=
                BigInt(by.limit) * mark;
            for (const rootKind of roots) {
              const mark = rootKind === "none" ? 80n : 100n;
              expect([
                rootKind,
                admitsBudgetReserve({
                  rootKind,
                  limit,
                  held: { spent: amount(0), reserved: amount(1) },
                  reserve: amount(2),
                }),
              ]).toEqual([
                rootKind,
                !(reached(micros, mark) || reached(counted, mark)),
              ]);
            }
          },
        ),
        {
          runs: 500,
          // A use of 79, 80, 99 and 100% of a $200 or 200,000-token limit,
          // the reserve 0.5% of it; a float sum just under its limit; and
          // a token sum past 2^53.
          examples: [
            ...[79n, 80n, 99n, 100n].flatMap(
              (use): [Used | null, Used | null][] => {
                const at = (limit: number): Used => ({
                  limit,
                  parts: [
                    (BigInt(limit) * (use - 10n)) / 100n,
                    BigInt(limit) / 10n,
                    BigInt(limit) / 200n,
                  ],
                });
                return [
                  [at(200_000_000), none],
                  [none, at(200_000)],
                ];
              },
            ),
            [{ limit: 900_000, parts: [700_000n, 100_000n, 100_000n] }, none],
            [
              none,
              { limit: Number.MAX_SAFE_INTEGER, parts: [MAX - 1n, 0n, 1n] },
            ],
            [none, { limit: Number.MAX_SAFE_INTEGER, parts: [MAX, MAX, 0n] }],
          ],
        },
      );
    });
    test("without a limit there is no 80% mark", () => {
      const held = {
        spent: { costUsd: 1_000_000, tokens: 1_000_000 },
        reserved: { costUsd: 0, tokens: 0 },
      };
      for (const limit of [null, { costUsd: null, tokens: null }]) {
        expect(
          roots.map((rootKind) =>
            admitsBudgetReserve({
              rootKind,
              limit,
              held,
              reserve: { costUsd: 1, tokens: 1 },
            }),
          ),
        ).toEqual([true, true, true, false]);
      }
    });
  });
  test("a cost sum that reaches the limit exactly is reached, whatever floats say", () => {
    // 0.7 + 0.1 + 0.1 is 0.8999999999999999 in floating point.
    expect(
      admitsBudgetReserve({
        rootKind: "user",
        limit: { costUsd: 0.9, tokens: null },
        held: {
          spent: { costUsd: 0.7, tokens: 0 },
          reserved: { costUsd: 0.1, tokens: 0 },
        },
        reserve: { costUsd: 0.1, tokens: 0 },
      }),
    ).toBe(false);
  });
  test("token sums past 2^53 are exact", () => {
    const limit = { costUsd: null, tokens: Number.MAX_SAFE_INTEGER };
    const held = {
      spent: { costUsd: 0, tokens: Number.MAX_SAFE_INTEGER - 1 },
      reserved: { costUsd: 0, tokens: 0 },
    };
    expect(
      admitsBudgetReserve({
        rootKind: "user",
        limit,
        held,
        reserve: { costUsd: 0, tokens: 1 },
      }),
    ).toBe(false);
  });
  test("spent counts with held, and the token limit alone stops it", () => {
    const held = {
      spent: { costUsd: 0, tokens: 900 },
      reserved: { costUsd: 0, tokens: 0 },
    };
    expect(
      admitsBudgetReserve({
        rootKind: "user",
        limit: { costUsd: null, tokens: 1_000 },
        held,
        reserve,
      }),
    ).toBe(false);
    expect(
      admitsBudgetReserve({
        rootKind: "user",
        limit: { costUsd: null, tokens: 1_001 },
        held,
        reserve,
      }),
    ).toBe(true);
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
