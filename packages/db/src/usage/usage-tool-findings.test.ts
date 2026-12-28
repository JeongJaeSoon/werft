import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import {
  USAGE_TOOLS_LIMIT,
  usageToolsQuerySchema,
  usageToolsResponseSchema,
} from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
  createUsageService,
} from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate } from "../migrate.ts";
import * as schema from "../schema.ts";
import { events, sessions, users } from "../schema.ts";
import { projectToolCalls } from "../sessions/tool-calls.ts";
import { bucketMs, histMedianMs } from "../sessions/tool-calls-hist.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

const WORKSPACE = crypto.randomUUID();
const DAY = "2026-10-20";
const PERIOD = {
  period: { since: new Date(DAY), until: new Date("2026-10-21") },
};
const installation = { kind: "installation" } as const;
type Kinds = "most_time" | "fails_often" | "slowest";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeAll(async () => {
  client = new PGlite();
  db = drizzle(client, { schema });
  await migrate(db, {
    migrationsFolder: `${import.meta.dir}/../../migrations`,
  });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE tool_call_days`);
});

// A histogram with every timed call in one bucket, as tool_ms_bucket files it.
const hist = (bucket: number, count: number) => {
  const counts = Array<number>(161).fill(0);
  counts[bucket] = count;
  return `{${counts.join(",")}}`;
};

// The installation's day row of one tool, as the projection leaves it.
async function day(
  name: string,
  figures: {
    calls: number;
    failed: number;
    totalMs: number;
    maxMs: number;
    bucket: number;
  },
) {
  await db.execute(sql`
    INSERT INTO tool_call_days
      (scope_key, agent_key, day, name, calls, failed, timed, total_ms, max_ms, hist)
    VALUES ('', '', ${DAY}::date, ${name}, ${figures.calls}, ${figures.failed},
      ${figures.calls}, ${figures.totalMs}, ${figures.maxMs},
      ${hist(figures.bucket, figures.calls)}::int[])`);
}

const usageTools = (since = DAY, until = "2026-10-21") =>
  createUsageService({
    authorization: createAuthorizationPolicy(),
    reader: createPostgresUsageReader(db),
    limits: () => Promise.reject(new Error("tools read no setting")),
  }).getUsageTools(
    callerFor(
      userPrincipal(crypto.randomUUID(), WORKSPACE, "owner"),
      { kind: "web" },
      crypto.randomUUID(),
    ),
    usageToolsQuerySchema.parse({ scope: "installation", since, until }),
  );

const kinds = (body: Awaited<ReturnType<typeof usageTools>>) =>
  body.findings.map((finding) => [finding.kind, finding.name]);

describe("tool findings", () => {
  test("a tool below every listed one in calls still fails most often and is slowest", async () => {
    // Listed tools: many calls, one failure each, about 2 ms a call; the
    // first takes the most time in all.
    for (let rank = 0; rank < USAGE_TOOLS_LIMIT; rank += 1) {
      const calls = 1000 - rank;
      await day(`listed-${String(rank).padStart(3, "0")}`, {
        calls,
        failed: 1,
        totalMs: rank === 0 ? 10_000_000 : 2 * calls,
        maxMs: 3,
        bucket: 10,
      });
    }
    // The 201st by calls: every call failed, each about 13 s.
    await day("rare", {
      calls: 5,
      failed: 5,
      totalMs: 65_000,
      maxMs: 14_000,
      bucket: 100,
    });
    const body = usageToolsResponseSchema.parse(await usageTools());
    expect(body.tools).toHaveLength(USAGE_TOOLS_LIMIT);
    expect(body.tools.some((tool) => tool.name === "rare")).toBe(false);
    expect(kinds(body)).toEqual([
      ["most_time", "listed-000"],
      ["fails_often", "rare"],
      ["slowest", "rare"],
    ]);
    // The listed rows' figures, and for the unlisted one its own.
    const first = {
      calls: 1000,
      failed: 1,
      total_ms: 10_000_000,
      median_ms: bucketMs(10),
      max_ms: 3,
    };
    expect(body.tools[0]).toEqual({
      name: "listed-000",
      ...first,
      description: null,
    });
    expect(body.findings[0]?.figures).toEqual(first);
    expect(body.findings[1]?.figures).toEqual({
      calls: 5,
      failed: 5,
      total_ms: 65_000,
      median_ms: bucketMs(100),
      max_ms: 14_000,
    });
  });

  test("a rate needs five calls, and a tool that waits for a person is not one of time", async () => {
    await day("Read", {
      calls: 9,
      failed: 1,
      totalMs: 90,
      maxMs: 14,
      bucket: 25,
    });
    await day("Once", {
      calls: 4,
      failed: 4,
      totalMs: 40,
      maxMs: 14,
      bucket: 9,
    });
    await day("AskUserQuestion", {
      calls: 5,
      failed: 0,
      totalMs: 1_500_000,
      maxMs: 300_000,
      bucket: 120,
    });
    expect(kinds(await usageTools())).toEqual([
      ["most_time", "Read"],
      ["fails_often", "Read"],
      ["slowest", "Read"],
    ]);
    // Its fifth call makes the rate one to show; every tool stays listed.
    await db.execute(
      sql`UPDATE tool_call_days SET calls = 5, failed = 5 WHERE name = 'Once'`,
    );
    const body = await usageTools();
    expect(kinds(body)[1]).toEqual(["fails_often", "Once"]);
    expect(body.tools.map((tool) => tool.name).sort()).toEqual([
      "AskUserQuestion",
      "Once",
      "Read",
    ]);
  });

  test("no tool called, or none with time or a failure, finds nothing", async () => {
    expect((await usageTools()).findings).toEqual([]);
    await day("Read", { calls: 3, failed: 0, totalMs: 0, maxMs: 0, bucket: 0 });
    expect((await usageTools()).findings).toEqual([]);
  });

  test("picks as a scan of every tool's figures would: highest score above 0, ties to the first name", async () => {
    const reader = createPostgresUsageReader(db);
    const tool = fc
      .record({
        // Spelled to tell code-unit order from a locale's.
        name: fc.constantFrom(
          "AskUserQuestion",
          "Bash",
          "bash",
          "_x",
          "Read",
          "read_x",
          "Z",
          "mcp__a",
          "mcp_b",
        ),
        timed: fc.array(
          fc.record({
            bucket: fc.integer({ min: 0, max: 160 }),
            n: fc.integer({ min: 1, max: 9 }),
          }),
          { maxLength: 4 },
        ),
        untimed: fc.integer({ min: 0, max: 3 }),
        failed: fc.integer({ min: 0, max: 12 }),
        totalMs: fc.constantFrom(0, 5, 5, 900, 1_000_000),
        maxMs: fc.constantFrom(0, 1, 40, 5000, 4_000_000),
      })
      .map(({ timed, untimed, failed, ...rest }) => {
        const counts = Array<number>(161).fill(0);
        for (const { bucket, n } of timed)
          counts[bucket] = (counts[bucket] ?? 0) + n;
        const calls = counts.reduce((sum, n) => sum + n, 0) + untimed + 1;
        return { ...rest, counts, calls, failed: Math.min(failed, calls) };
      });
    await assertProperty(
      fc.asyncProperty(
        fc.uniqueArray(tool, { selector: (t) => t.name, maxLength: 6 }),
        async (tools) => {
          await db.execute(sql`TRUNCATE tool_call_days`);
          for (const t of tools) {
            await db.execute(sql`
              INSERT INTO tool_call_days
                (scope_key, agent_key, day, name, calls, failed, timed, total_ms, max_ms, hist)
              VALUES ('', '', ${DAY}::date, ${t.name}, ${t.calls}, ${t.failed},
                ${t.counts.reduce((sum, n) => sum + n, 0)}, ${t.totalMs}, ${t.maxMs},
                ${`{${t.counts.join(",")}}`}::int[])`);
          }
          const rows = tools.map((t) => ({
            name: t.name,
            calls: t.calls,
            failed: t.failed,
            totalMs: t.totalMs,
            medianMs: histMedianMs(t.counts, t.maxMs),
            maxMs: t.maxMs,
          }));
          const asks = (row: (typeof rows)[number]) =>
            row.name === "AskUserQuestion";
          const top = (
            kind: Kinds,
            score: (row: (typeof rows)[number]) => number,
          ) => {
            let best: (typeof rows)[number] | undefined;
            for (const row of rows) {
              if (score(row) <= 0) continue;
              if (
                best === undefined ||
                score(row) > score(best) ||
                (score(row) === score(best) && row.name < best.name)
              )
                best = row;
            }
            return best ? [{ kind, ...best }] : [];
          };
          expect(await reader.usageToolFindings(installation, PERIOD)).toEqual([
            ...top("most_time", (r) => (asks(r) ? 0 : r.totalMs)),
            ...top("fails_often", (r) =>
              r.calls < 5 ? 0 : r.failed / r.calls,
            ),
            ...top("slowest", (r) => (asks(r) ? 0 : r.medianMs)),
          ]);
        },
      ),
      { runs: 60 },
    );
  });

  test("one call at ~13 s beats two at ~8 s; three calls take the middle one", async () => {
    const reader = createPostgresUsageReader(db);
    const tool = async (
      name: string,
      counts: Record<number, number>,
      maxMs: number,
    ) => {
      const h = Array<number>(161).fill(0);
      let n = 0;
      for (const [bucket, c] of Object.entries(counts)) {
        h[Number(bucket)] = c;
        n += c;
      }
      await db.execute(sql`
        INSERT INTO tool_call_days
          (scope_key, agent_key, day, name, calls, failed, timed, total_ms, max_ms, hist)
        VALUES ('', '', ${DAY}::date, ${name}, ${n}, 0, ${n}, 1, ${maxMs},
          ${`{${h.join(",")}}`}::int[])`);
    };
    // Bucket 100 reads back as 13139 ms, bucket 95 as 8158 ms.
    await tool("Single", { 100: 1 }, 14_000);
    await tool("Pair", { 95: 2 }, 10_000);
    expect(
      (await reader.usageToolFindings(installation, PERIOD)).at(-1),
    ).toMatchObject({ kind: "slowest", name: "Single", medianMs: 13139 });
    await db.execute(sql`TRUNCATE tool_call_days`);
    // Buckets 10, 100, 110 (2, 13139, 34080 ms): the middle is 13139 ms,
    // above the pair's bucket 99 (11945 ms).
    await tool("Three", { 10: 1, 100: 1, 110: 1 }, 40_000);
    await tool("Pair", { 99: 2 }, 13_000);
    expect(
      (await reader.usageToolFindings(installation, PERIOD)).at(-1),
    ).toMatchObject({ kind: "slowest", name: "Three", medianMs: 13139 });
  });
});

describe("tool findings for scope=me", () => {
  const owner = "owner-a";
  const me = crypto.randomUUID();
  const other = crypto.randomUUID();
  const T0 = new Date("2026-10-20T12:00:00.000Z");
  const at = (ms: number) => new Date(T0.getTime() + ms);
  let sequence = 0;

  beforeAll(async () => {
    await db.insert(users).values([
      { id: me, email: "me@example.invalid", displayName: "me" },
      { id: other, email: "other@example.invalid", displayName: "other" },
    ]);
  });

  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE tool_call_days, tool_calls, tool_descriptions, events, sessions CASCADE`,
    );
    await db.execute(
      sql`UPDATE tool_call_progress SET applied_through = 0 WHERE id = 1`,
    );
  });

  async function session(createdBy: string): Promise<string> {
    const id = crypto.randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: owner,
      repoUrl: "https://example.invalid/app.git",
      branch: "main",
      createdByUserId: createdBy,
    });
    return id;
  }

  async function event(
    sessionId: string,
    type: string,
    occurredAt: Date,
    payload: Record<string, unknown>,
  ) {
    sequence += 1;
    await db.insert(events).values({
      sessionId,
      type,
      payload,
      attemptId: "att-1",
      sourceSequence: sequence,
      occurredAt,
      createdAt: T0,
    });
  }

  async function call(
    sessionId: string,
    id: string,
    name: string,
    ms: number,
    failed = false,
  ) {
    await event(sessionId, "tool_use", at(0), {
      type: "assistant",
      tool_call: { id, name, input: {} },
      parent_tool_use_id: null,
    });
    await event(sessionId, "tool_result", at(ms), {
      type: "tool_result",
      tool_result: { tool_call_id: id, is_error: failed, text: "done" },
    });
  }

  for (const [label, since, until] of [
    ["whole day (tool_call_days)", DAY, "2026-10-21"],
    // No whole day: read from tool_calls.
    [
      "part of a day (tool_calls)",
      "2026-10-20T06:00:00.000Z",
      "2026-10-20T23:00:00.000Z",
    ],
  ] as const) {
    test(`findings for me count only my sessions: ${label}`, async () => {
      const mine = await session(me);
      const theirs = await session(other);
      await call(mine, "m1", "Bash", 100);
      await call(mine, "m2", "Read", 10);
      // Another person's calls: a tool failing every time, slow, and Bash
      // calls that would add time and a failure to my Bash.
      for (let n = 0; n < 5; n += 1)
        await call(theirs, `c${n}`, "Crawl", 10_000, true);
      await call(theirs, "t1", "Bash", 90_000, true);
      await call(theirs, "t2", "Bash", 100);
      await projectToolCalls(db, {
        batchSize: 1000,
        budgetMs: 60_000,
        marginSeconds: 0,
      });
      const reader = createPostgresUsageReader(db);
      const period = {
        period: { since: new Date(since), until: new Date(until) },
      };
      const read = async (filter: Parameters<typeof reader.usageTools>[0]) => ({
        tools: await reader.usageTools(filter, period, 200),
        findings: await reader.usageToolFindings(filter, period),
      });

      const mineRead = await read({ kind: "user", ownerId: owner, userId: me });
      expect(mineRead.findings).toEqual([
        expect.objectContaining({
          kind: "most_time",
          name: "Bash",
          calls: 1,
          failed: 0,
          totalMs: 100,
        }),
        expect.objectContaining({
          kind: "slowest",
          name: "Bash",
          calls: 1,
          failed: 0,
          totalMs: 100,
        }),
      ]);
      const all = await read(installation);
      expect(all.findings).toEqual([
        expect.objectContaining({
          kind: "most_time",
          name: "Bash",
          calls: 3,
          failed: 1,
          totalMs: 90_200,
        }),
        expect.objectContaining({
          kind: "fails_often",
          name: "Crawl",
          calls: 5,
          failed: 5,
          totalMs: 50_000,
        }),
        expect.objectContaining({
          kind: "slowest",
          name: "Crawl",
          calls: 5,
          failed: 5,
          totalMs: 50_000,
        }),
      ]);
      // Same scope as the table: a finding naming a listed tool carries
      // exactly that row's figures.
      for (const r of [mineRead, all]) {
        for (const { kind: _kind, ...figures } of r.findings) {
          const row = r.tools.find((t) => t.name === figures.name);
          if (row === undefined) throw new Error(`${figures.name} not listed`);
          const { description: _description, ...rowFigures } = row;
          expect(figures).toEqual(rowFigures);
        }
      }
    });
  }
});
