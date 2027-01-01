import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import {
  usageAgentCostsResponseSchema,
  usageBreakdownResponseSchema,
  usageConversationCostSchema,
  usagePeopleResponseSchema,
  usageSeriesResponseSchema,
} from "./usage.ts";
import {
  usageAgentCostsQuerySchema,
  usageBreakdownQuerySchema,
  usagePeopleQuerySchema,
  usageSeriesQuerySchema,
  usageSummaryQuerySchema,
} from "./usage-queries.ts";

// A query with `since` alone reaches to now, at most USAGE_PERIOD_MAX_DAYS on.
beforeEach(() => setSystemTime(new Date("2026-12-20T09:00:00.000Z")));
afterEach(() => setSystemTime());

describe("usageBreakdownResponseSchema", () => {
  const figures = {
    session_count: 131,
    input_tokens: 2_000,
    output_tokens: 700,
    cache_read_input_tokens: 6_400,
    cache_creation_input_tokens: 700,
    token_count: 9_800,
    cost_usd: "41.27",
  };

  // The shape the operations screens build: string keys and labels.
  test("reads the operations fixture's proposed response", () => {
    expect(
      usageBreakdownResponseSchema.parse({
        rows: [{ key: "agt_review", label: "리뷰 봇", ...figures }],
        totals: figures,
      }).rows[0]?.key,
    ).toBe("agt_review");
  });

  test("reads the row without an agent or model as null key and label", () => {
    const parsed = usageBreakdownResponseSchema.parse({
      rows: [{ key: null, label: null, ...figures }],
      totals: figures,
    });
    expect(parsed.rows[0]).toMatchObject({ key: null, label: null });
  });

  test("carries an agent's conversation cost split by class beside its sessions", () => {
    const conversation = {
      call_count: 4,
      cost_usd: "0.064000",
      cost_complete: false,
      by_class: {
        judgment_usd: "0.010000",
        turn_usd: "0.050000",
        summary_usd: "0.003000",
        other_usd: "0.001000",
      },
      by_requester: { person_usd: "0.051000", agent_usd: "0.013000" },
    };
    const parsed = usageBreakdownResponseSchema.parse({
      rows: [{ key: "agt_review", label: "리뷰 봇", ...figures, conversation }],
      totals: { ...figures, conversation },
    });
    expect(parsed.rows[0]?.conversation).toEqual(conversation);
    // A split the contract does not name is refused, not dropped.
    expect(
      usageBreakdownResponseSchema.safeParse({
        rows: [],
        totals: {
          ...figures,
          conversation: {
            ...conversation,
            by_class: { ...conversation.by_class, extra_usd: "0" },
          },
        },
      }).success,
    ).toBe(false);
  });

  test("refuses a requester side the contract does not name", () => {
    expect(
      usageConversationCostSchema.safeParse({
        call_count: 0,
        cost_usd: "0",
        cost_complete: true,
        by_class: {
          judgment_usd: "0",
          turn_usd: "0",
          summary_usd: "0",
          other_usd: "0",
        },
        by_requester: { person_usd: "0", agent_usd: "0", team_usd: "0" },
      }).success,
    ).toBe(false);
  });

  test("asks for by=model, agent, user or team", () => {
    const ok = (by?: string) =>
      usageBreakdownQuerySchema.safeParse({
        scope: "me",
        since: "2026-10-01",
        ...(by === undefined ? {} : { by }),
      }).success;
    expect([
      ok("model"),
      ok("agent"),
      ok("user"),
      ok("team"),
      ok("person"),
      ok(),
    ]).toEqual([true, true, true, true, false, false]);
  });

  test("takes limit and q only in range, both optional", () => {
    const parsed = (extra: Record<string, string>) =>
      usageBreakdownQuerySchema.safeParse({
        scope: "me",
        since: "2026-10-01",
        by: "agent",
        ...extra,
      });
    expect(parsed({}).data).not.toHaveProperty("limit");
    expect(parsed({ limit: "10", q: "  Rev " }).data).toMatchObject({
      limit: 10,
      q: "Rev",
    });
    expect(
      [
        { limit: "0" },
        { limit: "1001" },
        { limit: "2.5" },
        { limit: "" },
        { q: "   " },
        { q: "x".repeat(101) },
      ].map((extra) => parsed(extra).success),
    ).toEqual([false, false, false, false, false, false]);
    expect(
      [{ limit: "1" }, { limit: "1000" }, { q: "x".repeat(100) }].map(
        (extra) => parsed(extra).success,
      ),
    ).toEqual([true, true, true]);
  });
});

describe("usagePeopleResponseSchema", () => {
  const row = {
    user_id: "4c1d8a0e-6d55-4a8e-9d43-7a3c3f0f2a11",
    label: "Alice",
    call_count: 2,
    cost_usd: "0.050000",
    cost_complete: true,
  };
  const body = {
    period: {
      since: "2026-10-01T00:00:00.000Z",
      until: "2026-10-08T00:00:00.000Z",
    },
    refreshed_at: "2026-10-08T00:00:00.000Z",
    agent_id: null,
    people: [row, { ...row, user_id: null, label: null }],
    totals: { call_count: 4, cost_usd: "0.100000", cost_complete: true },
  };

  test("lists each person, and a key no person made as null", () => {
    expect(usagePeopleResponseSchema.parse(body).people[1]).toMatchObject({
      user_id: null,
      label: null,
    });
  });

  // Metadata only: a field carrying what anyone wrote is refused.
  test("refuses a text field on a row", () => {
    expect(
      usagePeopleResponseSchema.safeParse({
        ...body,
        people: [{ ...row, text: "hi" }],
      }).success,
    ).toBe(false);
  });

  test("takes an optional agent_id and no scope", () => {
    const ok = (query: Record<string, string>) =>
      usagePeopleQuerySchema.safeParse({ since: "2026-10-01", ...query })
        .success;
    expect([
      ok({}),
      ok({ agent_id: row.user_id }),
      ok({ agent_id: "x" }),
    ]).toEqual([true, true, false]);
  });
});

describe("usageSeriesQuerySchema", () => {
  test("buckets by day unless told otherwise, by hour, day, week or auto", () => {
    expect(
      usageSeriesQuerySchema.parse({ scope: "me", since: "2026-10-01" }).bucket,
    ).toBe("day");
    const bucket = (value: string) =>
      usageSeriesQuerySchema.safeParse({
        scope: "me",
        since: "2026-10-01",
        until: "2026-10-02",
        bucket: value,
      }).success;
    expect(["hour", "day", "week", "auto", "month", ""].map(bucket)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  test("an hour bucket spans at most 31 days; the others keep 366", () => {
    const ok = (bucket: string, until: string) =>
      usageSeriesQuerySchema.safeParse({
        scope: "me",
        since: "2026-10-01",
        until,
        bucket,
      }).success;
    expect(ok("hour", "2026-11-01")).toBe(true);
    expect(ok("hour", "2026-11-02")).toBe(false);
    expect(ok("hour", "2026-11-01T00:00:00.001Z")).toBe(false);
    expect(ok("day", "2026-11-02")).toBe(true);
    expect(ok("auto", "2027-10-01")).toBe(true);
  });

  test("spans at most 366 days, the summary's period rules included", () => {
    const ok = (since: string, until?: string) =>
      usageSeriesQuerySchema.safeParse({
        scope: "installation",
        since,
        ...(until === undefined ? {} : { until }),
      }).success;
    expect(ok("2023-10-01", "2024-10-01")).toBe(true);
    expect(ok("2023-10-01", "2024-10-02")).toBe(false);
    expect(ok("2026-10-02", "2026-10-01")).toBe(false);
    expect(ok("2000-01-01")).toBe(false);
  });
});

describe("usageSeriesResponseSchema", () => {
  // The shape the operations screens build, values as they print them.
  test("reads the operations fixture's proposed response", () => {
    const parsed = usageSeriesResponseSchema.parse({
      period: {
        since: "2026-10-22T00:00:00Z",
        until: "2026-10-24T00:00:00Z",
      },
      refreshed_at: "2026-10-24T12:40:00Z",
      unknown_price: { call_count: 2, token_count: 9000 },
      buckets: [
        {
          date: "2026-10-22",
          session_count: 13,
          cost_usd: "41.27",
          cost_complete: true,
          token_count: 1527000,
          run_seconds: 7020,
          conversation_cost_usd: "0.42",
          conversation_cost_complete: true,
        },
        {
          date: "2026-10-23",
          session_count: 2,
          cost_usd: "6.00",
          cost_complete: false,
          token_count: 222000,
          run_seconds: 1080,
          conversation_cost_usd: "0",
          conversation_cost_complete: false,
        },
      ],
    });
    expect(parsed.buckets).toHaveLength(2);
  });

  test("reads a week series' unit and each bucket's span, and no other unit", () => {
    const week = {
      period: {
        since: "2026-09-18T00:00:00Z",
        until: "2026-12-17T00:00:00Z",
      },
      refreshed_at: "2026-12-17T00:00:00Z",
      bucket: "week",
      unknown_price: { call_count: 0, token_count: 0 },
      buckets: [
        {
          date: "2026-09-18",
          since: "2026-09-18T00:00:00Z",
          until: "2026-09-24T00:00:00Z",
          days: 6,
          session_count: 0,
          cost_usd: "0",
          cost_complete: true,
          token_count: 0,
          run_seconds: 0,
          conversation_cost_usd: "0",
          conversation_cost_complete: true,
        },
      ],
    };
    expect(usageSeriesResponseSchema.parse(week).buckets[0]?.days).toBe(6);
    expect(
      usageSeriesResponseSchema.safeParse({ ...week, bucket: "auto" }).success,
    ).toBe(false);
    expect(
      usageSeriesResponseSchema.safeParse({
        ...week,
        buckets: [{ ...week.buckets[0], days: 8 }],
      }).success,
    ).toBe(false);
  });
});

describe("usageSummaryQuerySchema", () => {
  const bounds = (query: Record<string, string>) => {
    const parsed = usageSummaryQuerySchema.parse({ scope: "me", ...query });
    return [parsed.since.toISOString(), parsed.until?.toISOString()];
  };

  test("a date is that day's 00:00 UTC and an offset moves to UTC", () => {
    expect(bounds({ since: "2026-10-01", until: "2026-11-01" })).toEqual([
      "2026-10-01T00:00:00.000Z",
      "2026-11-01T00:00:00.000Z",
    ]);
    expect(
      bounds({
        since: "2026-10-01T09:00:00+09:00",
        until: "2026-10-31T19:00:00-05:00",
      }),
    ).toEqual(["2026-10-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z"]);
    expect(bounds({ since: "2026-10-01T00:00:00Z" })).toEqual([
      "2026-10-01T00:00:00.000Z",
      undefined,
    ]);
  });

  test("refuses a missing since, a local time, an impossible day and an empty period", () => {
    for (const query of [
      {},
      { since: "2026-10-01T00:00:00" },
      { since: "2026-02-30" },
      { since: "0000-01-01", until: "2000-01-01" },
      { since: "yesterday" },
      { since: "2026-10-01", until: "2026-10-01" },
      { since: "2026-10-02", until: "2026-10-01" },
      // Without until the period ends now, so a future since is empty.
      { since: "2099-01-01" },
    ]) {
      expect(
        usageSummaryQuerySchema.safeParse({ scope: "me", ...query }).success,
        JSON.stringify(query),
      ).toBe(false);
    }
    expect(
      usageSummaryQuerySchema.safeParse({ scope: "team", since: "2026-10-01" })
        .success,
    ).toBe(false);
  });
});

describe("usageAgentCostsQuerySchema", () => {
  const ids = (count: number) =>
    Array.from({ length: count }, () => crypto.randomUUID()).join(",");
  const accepts = (value: string) =>
    usageAgentCostsQuerySchema.safeParse({ ids: value }).success;

  test("takes up to a page of agent ids, 100", () => {
    expect(accepts(ids(1))).toBe(true);
    expect(accepts(ids(100))).toBe(true);
    expect(
      usageAgentCostsQuerySchema.parse({ ids: ids(100) }).ids,
    ).toHaveLength(100);
  });

  // The route answers a refused query with 400 (requireQuery).
  test("refuses more than 100 ids, none, and anything but agent ids", () => {
    expect(accepts(ids(101))).toBe(false);
    expect(accepts("")).toBe(false);
    expect(usageAgentCostsQuerySchema.safeParse({}).success).toBe(false);
    expect(accepts("review-bot")).toBe(false);
    expect(accepts(`${ids(1)},`)).toBe(false);
    expect(accepts(`${ids(1)},'; select 1`)).toBe(false);
  });
});

describe("usageAgentCostsResponseSchema", () => {
  test("holds whole, non-negative millionths of a dollar", () => {
    const item = (cost_micros: number) => ({
      since: "2026-11-18T00:00:00.000Z",
      items: [{ agent_id: crypto.randomUUID(), cost_micros }],
    });
    expect(usageAgentCostsResponseSchema.safeParse(item(0)).success).toBe(true);
    expect(
      usageAgentCostsResponseSchema.safeParse(item(96_400_000)).success,
    ).toBe(true);
    expect(usageAgentCostsResponseSchema.safeParse(item(1.5)).success).toBe(
      false,
    );
    expect(usageAgentCostsResponseSchema.safeParse(item(-1)).success).toBe(
      false,
    );
  });
});
