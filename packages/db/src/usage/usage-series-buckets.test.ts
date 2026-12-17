import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { UsageSeriesRecord, UsageSummaryFilter } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions, turns } from "../schema.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

const micro = (usd: string) => Math.round(Number(usd) * 1e6);
const iso = (at: Date) => at.toISOString();

function sums(series: UsageSeriesRecord) {
  return series.buckets.reduce(
    (sum, b) => ({
      sessionCount: sum.sessionCount + b.sessionCount,
      costMicroUsd: sum.costMicroUsd + micro(b.costUsd),
      providerTokens: sum.providerTokens + b.providerTokens,
      runSeconds: sum.runSeconds + b.runSeconds,
    }),
    { sessionCount: 0, costMicroUsd: 0, providerTokens: 0, runSeconds: 0 },
  );
}

// The series' hour, day and week buckets over one fixture: a person's
// sessions in a workspace, another person's beside them, and the same
// person's id in another workspace, which no read of the first may count.
describe("usage series buckets by hour, day and week", () => {
  let client: PGlite;
  let db: Database;
  const workspace = randomUUID();
  const elsewhere = randomUUID();
  const alice = randomUUID();
  const bob = randomUUID();
  // 90 UTC days, as the console's 90-day period reads them.
  const days90 = {
    since: new Date("2026-09-18T00:00:00.000Z"),
    until: new Date("2026-12-17T00:00:00.000Z"),
  };
  const reader = () => createPostgresUsageReader(db);
  const installation = { kind: "installation" } as const;

  // A session `who` started at `at` in `ownerId`, its one turn running
  // 0.6 s, so whole seconds appear only on a running total.
  async function session(
    at: string,
    costUsd: number,
    tokens: number,
    who = alice,
    ownerId = workspace,
  ) {
    const id = randomUUID();
    const createdAt = new Date(at);
    await db.insert(sessions).values({
      id,
      ownerId,
      createdByUserId: who,
      repoUrl: "https://github.com/acme/app.git",
      branch: "main",
      repositoryId: "app",
      checkpointRevision: 1,
      agentReleaseId: `rel-${randomUUID()}`,
      costUsd,
      providerTokens: tokens,
      createdAt,
    });
    await db.insert(turns).values({
      sessionId: id,
      sequence: 1,
      message: "count me",
      status: "completed",
      startedAt: createdAt,
      endedAt: new Date(createdAt.getTime() + 600),
      resultJson: { cost_usd: costUsd },
    });
  }

  beforeAll(async () => {
    client = await migratedPGlite();
    // Users, workspaces and releases stand apart here: no foreign keys.
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    // The period's first and last moments, the first week's last day and
    // the second's first, two sessions in one hour, and one on each side.
    await session("2026-09-18T00:00:00.000Z", 1, 10);
    await session("2026-09-23T23:59:59.999Z", 2, 20);
    await session("2026-09-24T00:00:00.000Z", 4, 40, bob);
    await session("2026-10-31T07:10:00.000Z", 8, 80);
    await session("2026-10-31T07:50:00.000Z", 16, 160, bob);
    await session("2026-12-16T23:59:59.999Z", 32, 320);
    await session("2026-09-17T23:59:59.999Z", 64, 640);
    await session("2026-12-17T00:00:00.000Z", 128, 1280);
    // Alice's id in another workspace.
    await session("2026-10-01T12:00:00.000Z", 256, 2560, alice, elsewhere);
  }, 30_000);

  afterAll(async () => {
    await client.close();
  });

  test("90 days read as 13 weeks: the last ends at until, the first is the 6 days left over", async () => {
    const weeks = await reader().usageSeries(installation, days90, "week");
    expect(weeks.buckets).toHaveLength(13);
    const [first] = weeks.buckets;
    const last = weeks.buckets.at(-1);
    expect(first).toMatchObject({ date: "2026-09-18", days: 6 });
    expect([
      iso(first?.since ?? days90.until),
      iso(first?.until ?? days90.since),
    ]).toEqual(["2026-09-18T00:00:00.000Z", "2026-09-24T00:00:00.000Z"]);
    expect(last).toMatchObject({ date: "2026-12-10", days: 7 });
    expect([
      iso(last?.since ?? days90.since),
      iso(last?.until ?? days90.since),
    ]).toEqual(["2026-12-10T00:00:00.000Z", iso(days90.until)]);
    // Back to back, every week but the first seven days long.
    for (const [i, bucket] of weeks.buckets.entries()) {
      if (i > 0) expect(bucket.days, bucket.date).toBe(7);
      const next = weeks.buckets[i + 1];
      if (next) expect(iso(bucket.until)).toBe(iso(next.since));
    }
    expect(
      weeks.buckets.slice(0, 2).map((b) => [b.date, b.sessionCount]),
    ).toEqual([
      ["2026-09-18", 2],
      ["2026-09-24", 1],
    ]);
  });

  test("weeks and days add up to the summary, run seconds included", async () => {
    const summary = await reader().usageSummary(installation, days90);
    const weeks = await reader().usageSeries(installation, days90, "week");
    const days = await reader().usageSeries(installation, days90, "day");
    expect(days.buckets).toHaveLength(90);
    const whole = {
      sessionCount: summary.sessionCount,
      costMicroUsd: micro(summary.costUsd),
      providerTokens: summary.providerTokens,
      runSeconds: summary.runSeconds,
    };
    // Seven sessions of 0.6 s, both workspaces': 4 whole seconds, never 0
    // from flooring each bucket.
    expect(whole).toEqual({
      sessionCount: 7,
      costMicroUsd: 319_000_000,
      providerTokens: 3_190,
      runSeconds: 4,
    });
    expect(sums(weeks)).toEqual(whole);
    expect(sums(days)).toEqual(whole);
    // Each week is the days it spans.
    for (const week of weeks.buckets) {
      const inWeek = days.buckets.filter(
        (d) => d.since >= week.since && d.until <= week.until,
      );
      expect(inWeek.length, week.date).toBe(week.days);
      expect(
        inWeek.reduce((sum, d) => sum + d.sessionCount, 0),
        week.date,
      ).toBe(week.sessionCount);
    }
  });

  test("a day reads as 24 UTC hours whatever the database session's time zone", async () => {
    const day = {
      since: new Date("2026-10-31T00:00:00.000Z"),
      until: new Date("2026-11-01T00:00:00.000Z"),
    };
    // Santiago and New York both leave summer time around here; Kolkata is
    // half an hour off the UTC hour.
    for (const zone of [
      "America/Santiago",
      "America/New_York",
      "Asia/Kolkata",
    ]) {
      await client.exec(`SET TIME ZONE '${zone}'`);
      const hours = await reader().usageSeries(installation, day, "hour");
      expect(hours.buckets, zone).toHaveLength(24);
      expect(
        hours.buckets.map((b) => [iso(b.since), b.days, b.date]),
        zone,
      ).toEqual(
        Array.from({ length: 24 }, (_, h) => [
          new Date(day.since.getTime() + h * 3_600_000).toISOString(),
          1,
          "2026-10-31",
        ]),
      );
      expect(
        hours.buckets
          .filter((b) => b.sessionCount > 0)
          .map((b) => [iso(b.since), b.sessionCount]),
        zone,
      ).toEqual([["2026-10-31T07:00:00.000Z", 2]]);
    }
    await client.exec("SET TIME ZONE 'UTC'");
  });

  test("an hour period cut inside an hour starts its first bucket at since", async () => {
    const hours = await reader().usageSeries(
      installation,
      {
        since: new Date("2026-10-31T07:30:00.000Z"),
        until: new Date("2026-10-31T09:00:00.000Z"),
      },
      "hour",
    );
    expect(
      hours.buckets.map((b) => [iso(b.since), iso(b.until), b.sessionCount]),
    ).toEqual([
      ["2026-10-31T07:30:00.000Z", "2026-10-31T08:00:00.000Z", 1],
      ["2026-10-31T08:00:00.000Z", "2026-10-31T09:00:00.000Z", 0],
    ]);
  });

  test("a person's weeks count their own sessions in their own workspace only", async () => {
    const mine: UsageSummaryFilter = {
      kind: "user",
      ownerId: workspace,
      userId: alice,
    };
    const weeks = await reader().usageSeries(mine, days90, "week");
    // 1 + 2 + 8 + 32: not Bob's 4 and 16, not the other workspace's 256.
    expect(sums(weeks)).toMatchObject({
      sessionCount: 4,
      costMicroUsd: 43_000_000,
    });
    const summary = await reader().usageSummary(mine, days90);
    expect(sums(weeks).costMicroUsd).toBe(micro(summary.costUsd));
    const theirs = await reader().usageSeries(
      { kind: "user", ownerId: elsewhere, userId: alice },
      days90,
      "week",
    );
    expect(sums(theirs)).toMatchObject({
      sessionCount: 1,
      costMicroUsd: 256_000_000,
    });
  });
});
