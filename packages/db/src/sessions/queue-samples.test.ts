import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { queueOwnerKeySchema } from "@werft-ai/contracts/queue-keys";
import type { SessionBudget } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import {
  executionQueueSamples,
  sessions,
  turns,
  workspaces,
} from "../schema.ts";
import { launchSession } from "../testing/launches.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { sessionPinColumns } from "../testing/spec-pins.ts";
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
const OWNER = crypto.randomUUID();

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

/** `n` sessions stored as `status`, of `ownerId`; their ids. */
async function seedSessions(
  n: number,
  status: "queued" | "running" | "idle" | "failed" | "stopped",
  ownerId = OWNER,
) {
  const rows = Array.from({ length: n }, () => ({
    id: crypto.randomUUID(),
    ownerId,
    repoUrl: "https://example.invalid/repo.git",
    branch: "main",
    ...sessionPinColumns(),
    status,
  }));
  await db.insert(sessions).values(rows);
  return rows.map((row) => row.id);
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

  test("a minute's sample counts every owner's idle, failed, stopped and all sessions to the end, none cleaned up", async () => {
    await awayFromMinuteEdge();
    await seedSessions(3, "idle");
    await seedSessions(2, "failed", crypto.randomUUID());
    await seedSessions(1, "stopped");
    await seedSessions(1, "queued");
    const [cleaned] = await seedSessions(1, "idle");
    if (cleaned === undefined) throw new Error("session missing");
    const workspaceId = crypto.randomUUID();
    await db.insert(workspaces).values({
      id: workspaceId,
      slug: `ws-${workspaceId.slice(0, 8)}`,
      name: "ws",
    });
    await db
      .update(sessions)
      .set({ workspaceId })
      .where(eq(sessions.id, cleaned));
    await seedSessionCleanup(db, {
      sessionId: cleaned,
      workspaceId,
      state: "deleted",
    });

    await recordQueueSample(db, ANY_SPEND, 4);

    const [row] = await samples();
    expect(row).toMatchObject({
      sessionsIdle: 3,
      sessionsFailed: 2,
      sessionsStopped: 1,
      sessionsTotal: 7,
    });
  });

  test("the installation figures count piled-up sessions to one past 1,000, beside the last minute's count", async () => {
    await awayFromMinuteEdge();
    await seedSessions(1_004, "idle");
    await seedSessions(2, "running");
    await db.insert(executionQueueSamples).values({
      minute: sql`date_trunc('minute', now()) - interval '1 minute'`,
      sessionsInLine: 0,
      executionSlotsUsed: 0,
      executionSlotLimit: 4,
      sessionsIdle: 1_004,
      sessionsFailed: 0,
      sessionsStopped: 0,
      sessionsTotal: 1_006,
    });
    // This minute's, from an image older than the columns: never read.
    await sampleAt(0);

    const { sessions: figures } =
      await createPostgresUsageReader(db).installationUsage(ANY_SPEND);

    expect(figures).toEqual({
      queued: 0,
      running: 2,
      needsInput: 0,
      counted: { idle: 1_001, failed: 0, stopped: 0, total: 1_001 },
      sampled: { idle: 1_004, failed: 0, stopped: 0, total: 1_006 },
    });
  });

  describe("the installation figures read a sample only while it is recent", () => {
    async function sampledFigures(ago: number) {
      await awayFromMinuteEdge();
      await seedSessions(1_001, "idle");
      await db.insert(executionQueueSamples).values({
        minute: sql`date_trunc('minute', now()) - make_interval(mins => ${ago})`,
        sessionsInLine: 0,
        executionSlotsUsed: 0,
        executionSlotLimit: 4,
        sessionsIdle: 1_010,
        sessionsFailed: 0,
        sessionsStopped: 0,
        sessionsTotal: 1_010,
      });
      const { sessions: figures } =
        await createPostgresUsageReader(db).installationUsage(ANY_SPEND);
      return figures.sampled;
    }

    test("a sample 4 minutes old is the figure", async () => {
      expect(await sampledFigures(4)).toEqual({
        idle: 1_010,
        failed: 0,
        stopped: 0,
        total: 1_010,
      });
    });

    test("a sample 6 minutes old reads null, shown as more than 1,000", async () => {
      expect(await sampledFigures(6)).toEqual({
        idle: null,
        failed: null,
        stopped: null,
        total: null,
      });
    });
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
