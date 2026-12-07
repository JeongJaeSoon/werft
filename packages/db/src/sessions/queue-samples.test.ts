import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { queueOwnerKeySchema } from "@werft-ai/contracts/queue-keys";
import type { SessionBudget } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { executionQueueSamples, turns } from "../schema.ts";
import { launchSession } from "../testing/launches.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createPostgresUsageReader } from "../usage/usage-reader.ts";
import {
  QUEUE_SAMPLE_DELETE_BATCH,
  QUEUE_SAMPLE_KEEP_HOURS,
  queueHistory,
  recordQueueSample,
} from "./queue-samples.ts";

const ANY_SPEND: SessionBudget = {
  costUsd: Number.POSITIVE_INFINITY,
  tokens: null,
};
const KEPT_MINUTES = QUEUE_SAMPLE_KEEP_HOURS * 60;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

/** Waits out the last seconds of a minute so a test's statements share one. */
async function awayFromMinuteEdge() {
  const [row] = await db
    .execute<{ s: number }>(
      sql`SELECT extract(second FROM clock_timestamp())::float8 AS s`,
    )
    .then((result) => result.rows);
  const second = Number(row?.s ?? 0);
  if (second > 55) await Bun.sleep((60.5 - second) * 1000);
}

/** A sample `ago` minutes before the current minute, written directly. */
async function sampleAt(ago: number, sessionsInLine = 1) {
  await db.insert(executionQueueSamples).values({
    minute: sql`date_trunc('minute', now()) - make_interval(mins => ${ago})`,
    sessionsInLine,
    executionSlotsUsed: 1,
    executionSlotLimit: 4,
  });
}

async function samples() {
  return db
    .select()
    .from(executionQueueSamples)
    .orderBy(asc(executionQueueSamples.minute));
}

describe("the scheduler's queue samples", () => {
  test("a second sample in the same minute keeps the first and adds no row", async () => {
    await awayFromMinuteEdge();
    await recordQueueSample(db, ANY_SPEND, 4);
    await recordQueueSample(db, ANY_SPEND, 9);
    const rows = await samples();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.executionSlotLimit).toBe(4);
  });

  test("the line is counted as GET /v1/limits counts it, and the slots as the held launches", async () => {
    await awayFromMinuteEdge();
    for (const name of ["first", "second"]) {
      const { sessionId } = await newPartitionedSession(db, name);
      await db
        .update(turns)
        .set({ queueOwner: queueOwnerKeySchema.parse(`agent:${name}`) })
        .where(eq(turns.sessionId, sessionId));
    }
    const running = await newPartitionedSession(db, "running");
    await launchSession(db, { sessionId: running.sessionId });

    await recordQueueSample(db, ANY_SPEND, 4);

    const usage =
      await createPostgresUsageReader(db).installationUsage(ANY_SPEND);
    expect(usage.sessionsInLine).toBe(2);
    const [row] = await samples();
    expect(row).toMatchObject({
      sessionsInLine: usage.sessionsInLine,
      executionSlotsUsed: 1,
      executionSlotLimit: 4,
    });
  });

  test("deletes only samples past the keep, the oldest batch at a time", async () => {
    await awayFromMinuteEdge();
    const old = QUEUE_SAMPLE_DELETE_BATCH + 100;
    await db.execute(sql`
      INSERT INTO ${executionQueueSamples}
      SELECT date_trunc('minute', now()) - make_interval(mins => ago), 1, 1, 4
      FROM generate_series(${KEPT_MINUTES + 1}::int, ${KEPT_MINUTES + old}::int) ago`);
    for (const ago of [1, 60, KEPT_MINUTES - 1]) await sampleAt(ago);

    await recordQueueSample(db, ANY_SPEND, 4);
    // One batch went, the oldest: the 100 left are the newest of the old.
    const [left] = await db
      .select({
        count: sql<number>`count(*)::int`,
        oldestAgo: sql<number>`(extract(epoch FROM date_trunc('minute', now())
          - min(${executionQueueSamples.minute})) / 60)::int`,
      })
      .from(executionQueueSamples)
      .where(
        sql`${executionQueueSamples.minute} < date_trunc('minute', now())
          - make_interval(mins => ${KEPT_MINUTES})`,
      );
    expect(left).toEqual({ count: 100, oldestAgo: KEPT_MINUTES + 100 });

    await recordQueueSample(db, ANY_SPEND, 4);
    const rows = await samples();
    // The three kept samples and this minute's; nothing past the keep.
    expect(rows).toHaveLength(4);
  });

  test("reads every minute of the keep, a minute with no sample null", async () => {
    await awayFromMinuteEdge();
    await sampleAt(KEPT_MINUTES + 5, 99);
    await sampleAt(2, 7);
    await sampleAt(0, 3);

    const history = await queueHistory(db);

    expect(history.sessionsInLine).toHaveLength(KEPT_MINUTES);
    expect(history.sessionsInLine.slice(-3)).toEqual([7, null, 3]);
    expect(history.executionSlotsUsed.slice(-3)).toEqual([1, null, 1]);
    expect(history.executionSlotLimit.slice(-3)).toEqual([4, null, 4]);
    expect(history.sessionsInLine.filter((v) => v !== null)).toEqual([7, 3]);
    const [latest] = await samples().then((rows) => rows.slice(-1));
    expect(history.from.getTime()).toBe(
      (latest?.minute.getTime() ?? 0) - (KEPT_MINUTES - 1) * 60_000,
    );
  });
});
