import { describe, expect, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  type CallerLimit,
  callerLimitDigest,
  callerLimitRefusal,
  mergeCallerLimit,
  narrowReach,
  type SessionReach,
  withLiveRepositories,
} from "./caller-limit.ts";
import type { CallerLimitRuleFacts } from "./ports/agent-caller-limits-store.ts";

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
// Has letters, so its upper case is another string.
const TA = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

const rule = (
  target: CallerLimitRuleFacts["target"],
  patch: Partial<Omit<CallerLimitRuleFacts, "target">> = {},
): CallerLimitRuleFacts => ({
  target,
  tools_deny: [],
  repositories: null,
  mcp_servers: null,
  credentials_deny: [],
  ...patch,
});

const nobody = { teamIds: [], channelId: null };

describe("mergeCallerLimit", () => {
  type Rule = CallerLimitRuleFacts;
  type Subject = { teamIds: string[]; channelId: string | null };

  // The model, written out: the rules that reach the subject (the workspace's,
  // its teams', its channel's, compared lowercase; never a user's) unite their
  // denials and intersect their allowances, where null takes no part.
  const reaches = (r: Rule, s: Subject) => {
    const { target } = r;
    switch (target.kind) {
      case "workspace":
        return true;
      case "team":
        return s.teamIds.some(
          (id) => id.toLowerCase() === target.id.toLowerCase(),
        );
      case "channel":
        return (
          s.channelId !== null &&
          s.channelId.toLowerCase() === target.id.toLowerCase()
        );
      default:
        return false;
    }
  };
  const union = (lists: readonly (readonly string[])[]) =>
    [...new Set(lists.flat())].sort();
  const meet = (lists: readonly (readonly string[] | null)[]) => {
    const set = lists.filter((list) => list !== null);
    if (set.length === 0) return null;
    return union(set).filter((item) =>
      set.every((list) => list.includes(item)),
    );
  };
  const model = (
    rules: readonly Rule[],
    s: Subject,
    revision: number,
  ): CallerLimit | null => {
    const hit = rules.filter((r) => reaches(r, s));
    if (hit.length === 0) return null;
    return {
      v: 1,
      tools_deny: union(hit.map((r) => r.tools_deny)),
      repositories: meet(hit.map((r) => r.repositories)),
      mcp_servers: meet(hit.map((r) => r.mcp_servers)),
      credentials_deny: union(hit.map((r) => r.credentials_deny)),
      revision,
    };
  };
  // Two merged halves put together the way the whole is merged.
  const joined = (a: CallerLimit | null, b: CallerLimit | null) =>
    a === null || b === null
      ? (a ?? b)
      : {
          ...a,
          tools_deny: union([a.tools_deny, b.tools_deny]),
          repositories: meet([a.repositories, b.repositories]),
          mcp_servers: meet([a.mcp_servers, b.mcp_servers]),
          credentials_deny: union([a.credentials_deny, b.credentials_deny]),
        };
  const within = (
    inner: readonly string[] | null,
    outer: readonly string[] | null,
  ) => outer === null || inner?.every((item) => outer.includes(item)) === true;
  const covers = (more: readonly string[], less: readonly string[]) =>
    less.every((item) => more.includes(item));

  const pick = (...pool: string[]) =>
    fc.array(fc.constantFrom(...pool), { maxLength: 4 });
  const allowance = (...pool: string[]) =>
    fc.option(pick(...pool), { nil: null });
  const ruleArb: fc.Arbitrary<Rule> = fc.record({
    target: fc.oneof(
      fc.constant({ kind: "workspace" as const }),
      fc.record({
        kind: fc.constant("team" as const),
        id: fc.constantFrom(T1, T2, TA, TA.toUpperCase()),
      }),
      fc.record({
        kind: fc.constant("channel" as const),
        id: fc.constantFrom("C1", "c1", "C2"),
      }),
      fc.record({ kind: fc.constant("user" as const), id: fc.constant(T1) }),
    ),
    tools_deny: pick("Bash", "Edit", "Read", "Write"),
    repositories: allowance("a", "b", "c", "d"),
    mcp_servers: allowance("github", "jira"),
    credentials_deny: pick("slack", "x", "y"),
  });
  const ALL_REACH: SessionReach = {
    tools: ["Bash", "Edit", "Read", "Write"],
    repositories: ["a", "b", "c", "d"],
    mcp_servers: ["github", "jira"],
    credentials: ["slack", "x", "y"],
  };

  type Input = [
    rules: Rule[],
    subject: Subject,
    revision: number,
    order: number[],
    cut: number,
    extra: Rule,
    reach: SessionReach,
    // Written out for an example; random runs check against the model alone.
    expected: CallerLimit | null | undefined,
  ];
  const example = (
    rules: Rule[],
    subject: Subject,
    revision: number,
    expected: CallerLimit | null,
  ): Input => [
    rules,
    subject,
    revision,
    [5, 4, 3, 2, 1, 0],
    1,
    rule({ kind: "workspace" }, { repositories: ["a"] }),
    ALL_REACH,
    expected,
  ];

  test("merges to the model in any order and any grouping, and a rule more never widens the limit", () => {
    assertProperty(
      fc.property(
        fc.array(ruleArb, { maxLength: 6 }),
        fc.record({
          teamIds: fc.subarray([T1, T2, TA, TA.toUpperCase()]),
          channelId: fc.constantFrom(null, "C1", "c1", "C2"),
        }),
        fc.integer({ min: 1, max: 1_000 }),
        fc.array(fc.nat({ max: 99 }), { minLength: 6, maxLength: 6 }),
        fc.nat({ max: 6 }),
        ruleArb,
        fc.record({
          tools: pick("Bash", "Edit", "Read", "Write"),
          repositories: pick("a", "b", "c", "d"),
          mcp_servers: pick("github", "jira"),
          credentials: pick("slack", "x", "y"),
        }),
        fc.constant<CallerLimit | null | undefined>(undefined),
        (rules, subject, revision, order, cut, extra, reach, expected) => {
          const merged = mergeCallerLimit(rules, subject, revision);
          if (expected !== undefined) {
            expect(merged).toEqual(expected);
            expect(model(rules, subject, revision)).toEqual(expected);
          }
          expect(merged).toEqual(model(rules, subject, revision));

          const shuffled = rules
            .map((r, i) => ({ r, key: order[i] ?? 0 }))
            .sort((a, b) => a.key - b.key)
            .map(({ r }) => r);
          expect(mergeCallerLimit(shuffled, subject, revision)).toEqual(merged);
          const halves = joined(
            mergeCallerLimit(rules.slice(0, cut), subject, revision),
            mergeCallerLimit(rules.slice(cut), subject, revision),
          );
          expect(halves).toEqual(merged);

          const more = mergeCallerLimit([...rules, extra], subject, revision);
          if (merged !== null) {
            expect(more).not.toBeNull();
            if (more === null) return;
            expect(covers(more.tools_deny, merged.tools_deny)).toBe(true);
            expect(covers(more.credentials_deny, merged.credentials_deny)).toBe(
              true,
            );
            expect(within(more.repositories, merged.repositories)).toBe(true);
            expect(within(more.mcp_servers, merged.mcp_servers)).toBe(true);
          }
          if (callerLimitRefusal(merged, reach) !== null) {
            expect(callerLimitRefusal(more, reach)).not.toBeNull();
          }
        },
      ),
      {
        examples: [
          // No rule reaching the subject is no limit.
          example([rule({ kind: "team", id: T1 })], nobody, 3, null),
          example([], nobody, 3, null),
          // Denials unite, allowances intersect, null takes no part.
          example(
            [
              rule(
                { kind: "workspace" },
                {
                  tools_deny: ["Bash", "Write"],
                  repositories: ["a", "b", "c"],
                  credentials_deny: ["x"],
                },
              ),
              rule(
                { kind: "team", id: T1 },
                {
                  tools_deny: ["Write", "Edit"],
                  repositories: ["b", "c", "d"],
                  mcp_servers: ["github"],
                  credentials_deny: ["y"],
                },
              ),
              rule({ kind: "channel", id: "C1" }, { repositories: null }),
            ],
            { teamIds: [T1], channelId: "c1" },
            4,
            {
              v: 1,
              tools_deny: ["Bash", "Edit", "Write"],
              repositories: ["b", "c"],
              mcp_servers: ["github"],
              credentials_deny: ["x", "y"],
              revision: 4,
            },
          ),
          // An empty allowance stays empty, a disjoint pair becomes empty.
          example(
            [
              rule(
                { kind: "workspace" },
                { repositories: ["a"], mcp_servers: [] },
              ),
              rule({ kind: "team", id: T1 }, { repositories: ["b"] }),
            ],
            { teamIds: [T1], channelId: null },
            1,
            {
              v: 1,
              tools_deny: [],
              repositories: [],
              mcp_servers: [],
              credentials_deny: [],
              revision: 1,
            },
          ),
          // A team the subject is not in, another channel and a user rule
          // are skipped.
          example(
            [
              rule({ kind: "workspace" }, { tools_deny: ["a"] }),
              rule({ kind: "team", id: T2 }, { tools_deny: ["b"] }),
              rule({ kind: "channel", id: "C2" }, { tools_deny: ["c"] }),
              rule({ kind: "user", id: T1 }, { tools_deny: ["d"] }),
            ],
            { teamIds: [T1], channelId: "C1" },
            1,
            {
              v: 1,
              tools_deny: ["a"],
              repositories: null,
              mcp_servers: null,
              credentials_deny: [],
              revision: 1,
            },
          ),
          // Team ids and channel ids compare lowercase.
          example(
            [
              rule(
                { kind: "team", id: TA.toUpperCase() },
                { tools_deny: ["t"] },
              ),
              rule({ kind: "channel", id: "C0ABC" }, { tools_deny: ["c"] }),
            ],
            { teamIds: [TA], channelId: "c0abc" },
            1,
            {
              v: 1,
              tools_deny: ["c", "t"],
              repositories: null,
              mcp_servers: null,
              credentials_deny: [],
              revision: 1,
            },
          ),
          // A channel rule needs a channel.
          example([rule({ kind: "channel", id: "C1" })], nobody, 1, null),
        ],
      },
    );
  });
});

describe("withLiveRepositories", () => {
  test("drops ids the catalog lost, keeps null", () => {
    const rules = withLiveRepositories(
      [
        rule({ kind: "workspace" }, { repositories: ["a", "gone"] }),
        rule({ kind: "team", id: T1 }, { repositories: ["gone"] }),
        rule({ kind: "channel", id: "C1" }),
      ],
      (id) => id === "a",
    );
    expect(rules.map((r) => r.repositories)).toEqual([["a"], [], null]);
  });
});

describe("callerLimitDigest", () => {
  const limit: CallerLimit = {
    v: 1,
    tools_deny: ["Bash"],
    repositories: ["a"],
    mcp_servers: null,
    credentials_deny: [],
    revision: 1,
  };

  test("is stable and ignores the revision", () => {
    expect(callerLimitDigest(limit)).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(callerLimitDigest({ ...limit, revision: 9 })).toBe(
      callerLimitDigest(limit),
    );
  });

  test("changes with any limit field, and tells null from empty", () => {
    const base = callerLimitDigest(limit);
    for (const changed of [
      { tools_deny: [] },
      { repositories: [] },
      { repositories: null },
      { mcp_servers: [] },
      { credentials_deny: ["k"] },
    ]) {
      expect(callerLimitDigest({ ...limit, ...changed })).not.toBe(base);
    }
  });
});

describe("callerLimitRefusal", () => {
  const reach: SessionReach = {
    tools: ["Bash", "Read"],
    repositories: ["a"],
    mcp_servers: ["github"],
    credentials: ["slack"],
  };
  const limit = (patch: Partial<CallerLimit>): CallerLimit => ({
    v: 1,
    tools_deny: [],
    repositories: null,
    mcp_servers: null,
    credentials_deny: [],
    revision: 1,
    ...patch,
  });

  test.each([
    ["no limit", null, null],
    ["an open limit", limit({}), null],
    ["a tool the session loads", limit({ tools_deny: ["Bash"] }), "tool"],
    ["a tool the session does not load", limit({ tools_deny: ["Edit"] }), null],
    ["a repository outside", limit({ repositories: ["b"] }), "repository"],
    ["no repository allowed", limit({ repositories: [] }), "repository"],
    ["the repository allowed", limit({ repositories: ["a", "b"] }), null],
    ["an mcp server outside", limit({ mcp_servers: [] }), "mcp_server"],
    ["the mcp server allowed", limit({ mcp_servers: ["github"] }), null],
    [
      "a credential denied",
      limit({ credentials_deny: ["slack"] }),
      "credential",
    ],
    ["another credential denied", limit({ credentials_deny: ["x"] }), null],
  ] as const)("%s", (_name, given, dimension) => {
    expect(callerLimitRefusal(given, reach)).toBe(dimension);
  });

  test("a session with nothing of a kind is covered whatever the limit says", () => {
    const bare = {
      tools: [],
      repositories: [],
      mcp_servers: [],
      credentials: [],
    };
    expect(
      callerLimitRefusal(
        limit({ repositories: [], mcp_servers: [], tools_deny: ["Bash"] }),
        bare,
      ),
    ).toBeNull();
  });
});

describe("narrowReach", () => {
  const reach: SessionReach = {
    tools: ["Bash", "Read"],
    repositories: ["a", "b"],
    mcp_servers: ["github"],
    credentials: ["slack", "jira"],
  };

  test("a session without a pinned limit keeps all it loads", () => {
    expect(narrowReach(reach, null)).toBe(reach);
  });

  test("what the pinned limit took away is not asked of a later sender", () => {
    const pinned: CallerLimit = {
      v: 1,
      tools_deny: ["Bash"],
      repositories: ["a"],
      mcp_servers: [],
      credentials_deny: ["slack"],
      revision: 1,
    };
    expect(narrowReach(reach, pinned)).toEqual({
      tools: ["Read"],
      repositories: ["a"],
      mcp_servers: [],
      credentials: ["jira"],
    });
  });
});
