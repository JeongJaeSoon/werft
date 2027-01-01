import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  BudgetRootKind,
  ConversationCallClass,
  ConversationCallState,
} from "@werft-ai/contracts";
import type {
  UsageBreakdownRecord,
  UsageConversationCostRecord,
  UsageSummaryFilter,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  channelContexts,
  conversations,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

// The conversation calls beside the sessions on the usage reads:
// settled cost alone, split by class, and the open ones keeping it
// incomplete as an open turn keeps a session's.
describe("conversation call cost on the usage reads", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const elsewhere = randomUUID();
  const me = randomUUID();
  const other = randomUUID();
  const agentA = randomUUID();
  const agentB = randomUUID();
  const agentC = randomUUID();
  // Its one call was released: it never ran, so the agent has no row.
  const agentD = randomUUID();
  const conversationOf = new Map<string, string>();
  const period = {
    since: new Date("2026-10-20T00:00:00.000Z"),
    until: new Date("2026-10-22T00:00:00.000Z"),
  };
  const micro = (usd: string) => Math.round(Number(usd) * 1e6);

  async function call(c: {
    agent: string;
    workspace?: string;
    at: string;
    state: ConversationCallState;
    cls: ConversationCallClass | null;
    cost?: number;
    by?: string | null;
    // A person asked by default, nobody without one.
    root?: BudgetRootKind;
    unknown?: boolean;
    // On a model nothing prices.
    unpriced?: boolean;
  }) {
    const bound = ["in_flight", "settled", "resolved"].includes(c.state);
    const ended = ["settled", "resolved", "released"].includes(c.state);
    const settled = c.state === "settled";
    const at = new Date(c.at).toISOString();
    await db.execute(sql`
      INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
        root_kind, requester_user_id, connection_id, path, model, max_tokens,
        max_request_bytes, state, exchange_id, expires_at, usage, cost_usd,
        tokens, created_at, started_at, ended_at, unknown_at, conversation_id,
        call_class, call_key, attempt, reserve_priced_by)
      VALUES (${randomUUID()}, ${c.workspace ?? ws}, ${c.agent},
        convert_to(${randomUUID()}, 'UTF8'), ${c.root ?? (c.by ? "user" : "none")},
        ${c.by ?? null}, 'conn', '/v1/messages', 'model', 100, 1000,
        ${c.state}, ${bound ? randomUUID() : null},
        ${at}::timestamptz + interval '1 minute',
        ${settled ? sql`'{}'::jsonb` : null}, ${settled ? (c.cost ?? 0) : null},
        ${settled ? 10 : null}, ${at}::timestamptz,
        ${bound ? at : null}::timestamptz, ${ended ? at : null}::timestamptz,
        ${c.unknown ? at : null}::timestamptz,
        ${c.cls ? (conversationOf.get(c.agent) as string) : null}::uuid,
        ${c.cls}, ${c.cls ? `${randomUUID()}:${c.cls}` : null},
        ${c.cls ? 1 : null}, ${c.unpriced ? "unknown" : null})`);
  }

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    await db.insert(users).values([
      { id: me, email: `me-${me}@example.test`, displayName: "Me" },
      { id: other, email: `o-${other}@example.test`, displayName: "Other" },
    ]);
    for (const [id, agentIds] of [
      [ws, [agentA, agentB, agentD]],
      [elsewhere, [agentC]],
    ] as const) {
      await db
        .insert(workspaces)
        .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "ws" });
      for (const agentId of agentIds) {
        await fixtureAgent(db, {
          id: agentId,
          workspaceId: id,
          managingTeamId: await fixtureTeam(db, id),
          slug: `a-${agentId.slice(0, 8)}`,
          name: `agent ${agentId === agentA ? "A" : agentId === agentB ? "B" : "C"}`,
        });
        const conversationId = randomUUID();
        await db.insert(channelContexts).values({
          id: randomUUID(),
          workspaceId: id,
          teamId: "T0ACME",
          channelId: `C${agentId.slice(0, 8)}`,
        });
        await db.insert(conversations).values({
          id: conversationId,
          workspaceId: id,
          agentId,
          kind: "channel",
          teamId: "T0ACME",
          channelId: `C${agentId.slice(0, 8)}`,
        });
        conversationOf.set(agentId, conversationId);
      }
    }
    const day1 = "2026-10-20T09:00:00Z";
    await call({
      agent: agentA,
      at: day1,
      state: "settled",
      cls: "m1",
      cost: 0.01,
      by: me,
    });
    await call({
      agent: agentA,
      at: day1,
      state: "settled",
      cls: "m2",
      cost: 0.05,
      by: me,
    });
    await call({
      agent: agentA,
      at: day1,
      state: "settled",
      cls: "m2",
      cost: 0.02,
      by: other,
    });
    // An allowed Slack bot asked: no person, the agent's side.
    await call({
      agent: agentA,
      at: day1,
      state: "settled",
      cls: "summary",
      cost: 0.003,
      root: "slack_bot",
    });
    // From an image before the class was recorded, on the person's key.
    await call({
      agent: agentA,
      at: day1,
      state: "settled",
      cls: null,
      cost: 0.001,
      by: me,
      root: "key",
    });
    // A key nobody made: a person's side, under no person.
    await call({
      agent: agentA,
      at: day1,
      state: "settled",
      cls: "m2",
      cost: 0.004,
      root: "key",
    });
    await call({
      agent: agentA,
      at: day1,
      state: "reserved",
      cls: "m1",
      by: me,
    });
    await call({
      agent: agentA,
      at: day1,
      state: "released",
      cls: "m1",
      by: me,
    });
    await call({
      agent: agentB,
      at: day1,
      state: "in_flight",
      cls: "m2",
      by: other,
      unknown: true,
    });
    await call({
      agent: agentB,
      at: day1,
      state: "resolved",
      cls: "m2",
      by: other,
    });
    await call({
      agent: agentB,
      at: "2026-10-21T09:00:00Z",
      state: "settled",
      cls: "m1",
      cost: 0.2,
      by: other,
    });
    await call({
      agent: agentC,
      workspace: elsewhere,
      at: day1,
      state: "settled",
      cls: "m1",
      cost: 5,
      by: me,
    });
    await call({
      agent: agentD,
      at: day1,
      state: "released",
      cls: "m1",
      by: me,
    });
    // Outside the period.
    await call({
      agent: agentA,
      at: "2026-10-25T09:00:00Z",
      state: "settled",
      cls: "m1",
      cost: 9,
      by: me,
    });
  });

  afterAll(async () => {
    await client.close();
  });

  const read = (filter: UsageSummaryFilter) =>
    createPostgresUsageReader(db).usageBreakdown(filter, period, "agent");

  function compact(record: UsageConversationCostRecord | undefined) {
    if (!record) throw new Error("no conversation figures");
    return {
      calls: record.callCount,
      cost: micro(record.costUsd),
      incomplete: record.incompleteCallCount,
      judgment: micro(record.byClass.judgmentUsd),
      turn: micro(record.byClass.turnUsd),
      summary: micro(record.byClass.summaryUsd),
      other: micro(record.byClass.otherUsd),
      person: micro(record.byRequester.personUsd),
      agent: micro(record.byRequester.agentUsd),
    };
  }

  function byKey(record: UsageBreakdownRecord) {
    return record.rows.map((row) => [
      row.key,
      row.sessionCount,
      compact(row.conversation),
    ]);
  }

  test("installation: every agent with calls is a row, largest cost first, settled cost by class", async () => {
    const record = await read({ kind: "installation" });
    expect(byKey(record)).toEqual([
      [
        agentC,
        0,
        {
          calls: 1,
          cost: 5_000_000,
          incomplete: 0,
          judgment: 5_000_000,
          turn: 0,
          summary: 0,
          other: 0,
          person: 5_000_000,
          agent: 0,
        },
      ],
      // In flight with its end unknown, and resolved: no cost, incomplete.
      [
        agentB,
        0,
        {
          calls: 3,
          cost: 200_000,
          incomplete: 2,
          judgment: 200_000,
          turn: 0,
          summary: 0,
          other: 0,
          person: 200_000,
          agent: 0,
        },
      ],
      // Reserved: incomplete; released: never ran, not a call.
      [
        agentA,
        0,
        {
          calls: 7,
          cost: 88_000,
          incomplete: 1,
          judgment: 10_000,
          turn: 74_000,
          summary: 3_000,
          other: 1_000,
          person: 85_000,
          agent: 3_000,
        },
      ],
    ]);
    expect(compact(record.totals.conversation)).toEqual({
      calls: 11,
      cost: 5_288_000,
      incomplete: 3,
      judgment: 5_210_000,
      turn: 74_000,
      summary: 3_000,
      other: 1_000,
      person: 5_285_000,
      agent: 3_000,
    });
    // The sessions' own figures are untouched by the calls.
    expect(record.totals.sessionCount).toBe(0);
    expect(Number(record.totals.costUsd)).toBe(0);
  });

  test("the four classes, and the two requester sides, always add up to the conversation cost", async () => {
    for (const filter of [
      { kind: "installation" },
      { kind: "user", ownerId: ws, userId: me },
      { kind: "user", ownerId: ws, userId: other },
    ] satisfies UsageSummaryFilter[]) {
      const record = await read(filter);
      for (const row of [...record.rows, record.totals]) {
        const figures = compact(row.conversation);
        expect(
          figures.judgment + figures.turn + figures.summary + figures.other,
        ).toBe(figures.cost);
        expect(figures.person + figures.agent).toBe(figures.cost);
      }
    }
  });

  test("scope=me counts the calls asked for by the caller in their workspace", async () => {
    const mine = await read({ kind: "user", ownerId: ws, userId: me });
    expect(byKey(mine)).toEqual([
      [
        agentA,
        0,
        {
          calls: 4,
          cost: 61_000,
          incomplete: 1,
          judgment: 10_000,
          turn: 50_000,
          summary: 0,
          other: 1_000,
          person: 61_000,
          agent: 0,
        },
      ],
    ]);
  });

  test("the model breakdown carries no conversation figures", async () => {
    const record = await createPostgresUsageReader(db).usageBreakdown(
      { kind: "installation" },
      period,
      "model",
    );
    expect(record.totals.conversation).toBeUndefined();
  });

  test("the series puts each call's cost on the day it was made, apart from the sessions'", async () => {
    const series = await createPostgresUsageReader(db).usageSeries(
      { kind: "installation" },
      period,
      "day",
    );
    expect(
      series.buckets.map((b) => [
        b.date,
        micro(b.costUsd),
        micro(b.conversationCostUsd),
        b.conversationIncompleteCallCount,
      ]),
    ).toEqual([
      ["2026-10-20", 0, 5_088_000, 3],
      ["2026-10-21", 0, 200_000, 0],
    ]);
    const breakdown = await read({ kind: "installation" });
    expect(
      series.buckets.reduce((sum, b) => sum + micro(b.conversationCostUsd), 0),
    ).toBe(micro(breakdown.totals.conversation?.costUsd ?? "0"));
  });

  test("hour and week buckets put each call's cost in the bucket it was made in", async () => {
    const reader = createPostgresUsageReader(db);
    const filter = { kind: "installation" } as const;
    const hours = await reader.usageSeries(filter, period, "hour");
    expect(hours.buckets).toHaveLength(48);
    expect(
      hours.buckets
        .filter((b) => micro(b.conversationCostUsd) > 0)
        .map((b) => [b.since.toISOString(), micro(b.conversationCostUsd)]),
    ).toEqual([
      ["2026-10-20T09:00:00.000Z", 5_088_000],
      ["2026-10-21T09:00:00.000Z", 200_000],
    ]);
    const weeks = await reader.usageSeries(filter, period, "week");
    expect(
      weeks.buckets.map((b) => [
        b.date,
        b.days,
        micro(b.conversationCostUsd),
        b.conversationIncompleteCallCount,
      ]),
    ).toEqual([["2026-10-20", 2, 5_288_000, 3]]);
  });

  test("people split the person side of the same reach: the workspace's, or one agent's", async () => {
    const reader = createPostgresUsageReader(db);
    const breakdown = await read({ kind: "installation" });
    const row = (agent: string) =>
      breakdown.rows.find((r) => r.key === agent)?.conversation;
    const whole = await reader.usagePeople({ ownerId: ws }, period);
    // Largest first; the key nobody made is the null row.
    expect(
      whole.people.map((p) => [
        p.label,
        p.callCount,
        micro(p.costUsd),
        p.incompleteCallCount,
      ]),
    ).toEqual([
      ["Other", 4, 220_000, 2],
      ["Me", 4, 61_000, 1],
      [null, 1, 4_000, 0],
    ]);
    expect(whole.people[0]?.userId).toBe(other);
    const sideOf = (agents: string[]) =>
      agents.reduce(
        (sum, agent) => sum + micro(row(agent)?.byRequester.personUsd ?? "0"),
        0,
      );
    // agentC is another workspace's: not in this one's people.
    expect(micro(whole.totals.costUsd)).toBe(sideOf([agentA, agentB]));
    expect(whole.people.reduce((sum, p) => sum + micro(p.costUsd), 0)).toBe(
      micro(whole.totals.costUsd),
    );
    expect(whole.totals.callCount).toBe(9);

    const onlyB = await reader.usagePeople(
      { ownerId: ws, agentId: agentB },
      period,
    );
    expect(onlyB.people.map((p) => [p.userId, micro(p.costUsd)])).toEqual([
      [other, 200_000],
    ]);
    expect(micro(onlyB.totals.costUsd)).toBe(sideOf([agentB]));
  });

  test("a period with no person-started call has empty people and zero totals", async () => {
    const empty = await createPostgresUsageReader(db).usagePeople(
      { ownerId: ws },
      {
        since: new Date("2026-09-01T00:00:00.000Z"),
        until: new Date("2026-09-02T00:00:00.000Z"),
      },
    );
    expect(empty.people).toEqual([]);
    expect(empty.totals).toEqual({
      callCount: 0,
      costUsd: "0",
      incompleteCallCount: 0,
      unknownPriceCallCount: 0,
    });
  });

  test("the series counts the calls of unknown price of the very calls whose cost its reader sees", async () => {
    const days = {
      since: new Date("2026-07-10T00:00:00.000Z"),
      until: new Date("2026-07-12T00:00:00.000Z"),
    };
    const at = "2026-07-10T09:00:00Z";
    const calls = [
      { agent: agentA, at, by: me },
      { agent: agentA, at, by: other },
      { agent: agentB, at, by: other },
      { agent: agentB, at: "2026-07-11T09:00:00Z", by: other },
      // Its cost is in no reader's figure: another day, or never ran.
      { agent: agentA, at: "2026-07-12T00:00:00Z", by: me },
      { agent: agentA, at, by: me, state: "released" as const },
    ];
    for (const c of calls)
      await call({ state: "settled", cls: "m2", unpriced: true, ...c });
    // Priced: beside them, not one of them.
    await call({
      agent: agentA,
      at,
      state: "settled",
      cls: "m2",
      cost: 0.03,
      by: me,
    });
    const reader = createPostgresUsageReader(db);
    const of = (callCount: number) => ({ callCount, tokens: callCount * 10 });
    const read = async (
      filter: UsageSummaryFilter,
      by?: "agent" | "user" | "model" | "team",
    ) =>
      (
        await reader.usageSeries(
          filter,
          days,
          "day",
          by && { by, top: by === "team" ? 5 : 1 },
        )
      ).buckets;
    const all = { kind: "installation" } as const;
    const whole = await read(all);
    expect(whole.map((b) => b.conversationUnknownPrice)).toEqual([
      of(3),
      of(1),
    ]);
    // The sessions' own stay apart.
    expect(whole.map((b) => b.unknownPrice)).toEqual([of(0), of(0)]);
    for (const [userId, counts] of [
      [me, [1, 0]],
      [other, [2, 1]],
    ] as const)
      expect(
        (await read({ kind: "user", ownerId: ws, userId })).map(
          (b) => b.conversationUnknownPrice,
        ),
      ).toEqual(counts.map(of));
    const top = async (by: "agent" | "user" | "model" | "team") =>
      (await read(all, by)).map((b) =>
        b.top?.map((key) => [key.key, key.conversationUnknownPrice]),
      );
    // The one with a cost is the largest; the others' calls are the rest's.
    expect(await top("agent")).toEqual([[[agentA, of(2)]], [[agentA, of(0)]]]);
    expect(await top("user")).toEqual([[[me, of(1)]], [[me, of(0)]]]);
    expect(await top("model")).toEqual([
      [["model", of(3)]],
      [["model", of(1)]],
    ]);
    const teams = await read(all, "team");
    expect(
      teams.map((b) =>
        (b.top ?? []).reduce(
          (sum, key) => sum + key.conversationUnknownPrice.callCount,
          0,
        ),
      ),
    ).toEqual([3, 1]);
  });

  test("the breakdown counts the calls of unknown price by class and by side, for the calls its reader sees", async () => {
    const day = {
      since: new Date("2026-06-10T00:00:00.000Z"),
      until: new Date("2026-06-11T00:00:00.000Z"),
    };
    const at = "2026-06-10T09:00:00Z";
    for (const c of [
      { agent: agentA, cls: "m2" as const, by: me },
      { agent: agentA, cls: "m1" as const, by: other },
      { agent: agentA, cls: "summary" as const },
      { agent: agentB, cls: null, root: "slack_bot" as const },
      // Priced, and one that never ran: neither is counted.
      { agent: agentA, cls: "m2" as const, by: me, unpriced: false, cost: 1 },
      { agent: agentB, cls: "m2" as const, state: "released" as const },
    ])
      await call({ at, state: "settled", unpriced: true, ...c });
    const counts = async (filter: UsageSummaryFilter) => {
      const { rows, totals } = await createPostgresUsageReader(
        db,
      ).usageBreakdown(filter, day, "agent");
      return [...rows, { key: "all", ...totals }].map((row) => [
        row.key,
        row.conversation?.unknownPriceCalls,
      ]);
    };
    const none = { judgment: 0, turn: 0, summary: 0, other: 0 };
    expect(await counts({ kind: "installation" })).toEqual([
      [
        agentA,
        {
          callCount: 3,
          byClass: { judgment: 1, turn: 1, summary: 1, other: 0 },
          byRequester: { person: 2, agent: 1 },
        },
      ],
      [
        agentB,
        {
          callCount: 1,
          byClass: { ...none, other: 1 },
          byRequester: { person: 0, agent: 1 },
        },
      ],
      [
        "all",
        {
          callCount: 4,
          byClass: { judgment: 1, turn: 1, summary: 1, other: 1 },
          byRequester: { person: 2, agent: 2 },
        },
      ],
    ]);
    const mine = {
      callCount: 1,
      byClass: { ...none, turn: 1 },
      byRequester: { person: 1, agent: 0 },
    };
    expect(await counts({ kind: "user", ownerId: ws, userId: me })).toEqual([
      [agentA, mine],
      ["all", mine],
    ]);
  });

  test("a period takes a call made at its since and none made at its until or released", async () => {
    const bounds = {
      since: new Date("2026-08-10T00:00:00.000Z"),
      // Not a midnight: a call at until would fall in the series' own day.
      until: new Date("2026-08-10T12:00:00.000Z"),
    };
    for (const [at, state, cost] of [
      ["2026-08-09T23:59:59.999Z", "settled", 0.001],
      ["2026-08-10T00:00:00.000Z", "settled", 0.002],
      ["2026-08-10T06:00:00.000Z", "released", 0],
      ["2026-08-10T11:59:59.999Z", "settled", 0.004],
      ["2026-08-10T12:00:00.000Z", "settled", 0.008],
    ] as const) {
      await call({
        agent: agentA,
        at,
        state,
        cls: "m1",
        cost,
        by: me,
      });
    }
    const reader = createPostgresUsageReader(db);
    const people = await reader.usagePeople({ ownerId: ws }, bounds);
    expect([people.totals.callCount, micro(people.totals.costUsd)]).toEqual([
      2, 6_000,
    ]);
    const series = await reader.usageSeries(
      { kind: "installation" },
      bounds,
      "day",
    );
    expect(
      series.buckets.map((b) => [b.date, micro(b.conversationCostUsd)]),
    ).toEqual([["2026-08-10", 6_000]]);
  });
});
