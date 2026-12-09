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
      userPrincipal(crypto.randomUUID(), WORKSPACE, "admin"),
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
      calls: 2,
      failed: 2,
      totalMs: 26_000,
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
      calls: 2,
      failed: 2,
      total_ms: 26_000,
      median_ms: bucketMs(100),
      max_ms: 14_000,
    });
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
            ...top("most_time", (r) => r.totalMs),
            ...top("fails_often", (r) => r.failed / r.calls),
            ...top("slowest", (r) => r.medianMs),
          ]);
        },
      ),
      { runs: 60 },
    );
  });
});
