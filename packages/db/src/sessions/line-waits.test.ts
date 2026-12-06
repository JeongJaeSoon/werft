import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { queueOwnerKeySchema } from "@werft-ai/contracts/queue-keys";
import type { SessionBudget } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresSessionReader } from "../index.ts";
import * as schema from "../schema.ts";
import { turns, workerLaunches } from "../schema.ts";
import { confirmExecutionGone, launchSession } from "../testing/launches.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createPostgresUsageReader } from "../usage/usage-reader.ts";
import { linePlace, lineWaits } from "./line-waits.ts";

const ANY_SPEND: SessionBudget = {
  costUsd: Number.POSITIVE_INFINITY,
  tokens: null,
};

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

/**
 * A session whose first input waits in line for `owner`, sent `ago`
 * seconds back.
 */
async function waiting(owner: string, ago: number) {
  const session = await newPartitionedSession(db, "line");
  await db
    .update(turns)
    .set({
      queueOwner: queueOwnerKeySchema.parse(owner),
      queueSince: sql`clock_timestamp() - make_interval(secs => ${ago})`,
    })
    .where(eq(turns.sessionId, session.sessionId));
  return session;
}

/** Its worker went away with its input still queued: the slot is back. */
async function gaveSlotBack(sessionId: string) {
  const launch = await launchSession(db, { sessionId });
  await confirmExecutionGone(db, launch.executionId);
  return launch;
}

/** Its input came a second after its worker went, as after an idle stop. */
async function inputCameAfter(sessionId: string, executionId: string) {
  await db.execute(sql`
    UPDATE turns SET queue_since = (
      SELECT slot_released_at + interval '1 second' FROM worker_launches
      WHERE execution_id = ${executionId})
    WHERE session_id = ${sessionId}`);
}

describe("why a session waits in the scheduler's line", () => {
  test("a session that gave its slot back at a turn's end says it waits again", async () => {
    const { sessionId } = await waiting("agent:a", 60);
    const launch = await gaveSlotBack(sessionId);
    const [released] = await db
      .select({ at: workerLaunches.slotReleasedAt })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, launch.executionId));

    const waits = await lineWaits(db, [sessionId], ANY_SPEND);

    expect(waits.get(sessionId)).toEqual({
      reason: "waiting_after_slot_return",
      since: released?.at as Date,
    });
  });

  test("a session waiting only for a slot says so", async () => {
    const { sessionId } = await waiting("agent:a", 60);
    const [turn] = await db
      .select({ since: turns.queueSince })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));

    const waits = await lineWaits(db, [sessionId], ANY_SPEND);

    expect(waits.get(sessionId)).toEqual({
      reason: "waiting_for_slot",
      since: turn?.since as Date,
    });
  });

  test("a session its idle worker left before the input came is not shown as giving a slot back", async () => {
    const { sessionId } = await waiting("agent:a", 60);
    const launch = await gaveSlotBack(sessionId);
    await inputCameAfter(sessionId, launch.executionId);

    const waits = await lineWaits(db, [sessionId], ANY_SPEND);

    expect(waits.get(sessionId)?.reason).toBe("waiting_for_slot");
  });

  test("a session the line cannot launch has no wait reason", async () => {
    const spent = await waiting("agent:a", 60);
    const launched = await waiting("agent:b", 60);
    await launchSession(db, { sessionId: launched.sessionId });

    const waits = await lineWaits(db, [spent.sessionId, launched.sessionId], {
      costUsd: 0,
      tokens: null,
    });

    expect(waits.size).toBe(0);
    expect((await lineWaits(db, [launched.sessionId], ANY_SPEND)).size).toBe(0);
  });
});

describe("a session's place in line", () => {
  test("the detail counts its place in line in the order slots are handed out", async () => {
    // Owner a runs one session and has two more waiting longest; owner b,
    // running none, sent its input last and still goes first.
    const running = await waiting("agent:a", 120);
    await launchSession(db, { sessionId: running.sessionId });
    const a1 = await waiting("agent:a", 90);
    const a2 = await waiting("agent:a", 80);
    const b1 = await waiting("agent:b", 10);

    const places = await Promise.all(
      [b1, a1, a2].map((s) => linePlace(db, s.sessionId, ANY_SPEND)),
    );

    expect(places).toEqual([
      { place: 1, counted: 50 },
      { place: 2, counted: 50 },
      { place: 3, counted: 50 },
    ]);
  });

  test("a place past the counted line shows no number", async () => {
    const line: Awaited<ReturnType<typeof waiting>>[] = [];
    for (let i = 0; i < 51; i++) line.push(await waiting("agent:a", 200 - i));

    const fiftieth = await linePlace(db, line[49]?.sessionId ?? "", ANY_SPEND);
    const past = await linePlace(db, line[50]?.sessionId ?? "", ANY_SPEND);

    expect(fiftieth).toEqual({ place: 50, counted: 50 });
    expect(past).toEqual({ place: null, counted: 50 });
  });

  test("the session API reads the reason, and the detail its place", async () => {
    const back = await waiting("agent:a", 60);
    await gaveSlotBack(back.sessionId);
    const plain = await waiting("agent:b", 30);
    const reader = createPostgresSessionReader(db, {
      lineBudget: async () => ANY_SPEND,
    });

    const detail = await reader.getSession(back.ownerId, back.sessionId);
    const other = await reader.getSession(plain.ownerId, plain.sessionId);
    const blind = await createPostgresSessionReader(db).getSession(
      back.ownerId,
      back.sessionId,
    );

    expect(detail?.wait_reason).toBe("waiting_after_slot_return");
    expect(detail?.wait_position).toEqual({ place: 2, counted: 50 });
    expect(other?.wait_reason).toBe("waiting_for_slot");
    expect(other?.wait_position).toEqual({ place: 1, counted: 50 });
    // A reader not told the line's budget says nothing of the line.
    expect(blind?.wait_reason).toBeNull();
    expect(blind?.wait_position).toBeNull();
  });

  test("a session whose worker waits for room says so, with no place in line", async () => {
    const roomless = await waiting("agent:a", 60);
    const launch = await launchSession(db, { sessionId: roomless.sessionId });
    const since = new Date(Date.now() - 31_000);
    await db
      .update(workerLaunches)
      .set({ capacityWaitSince: since })
      .where(eq(workerLaunches.executionId, launch.executionId));
    const reader = createPostgresSessionReader(db, {
      lineBudget: async () => ANY_SPEND,
    });

    const detail = await reader.getSession(
      roomless.ownerId,
      roomless.sessionId,
    );

    expect(detail?.wait_reason).toBe("waiting_for_capacity");
    expect(detail?.waiting_since).toBe(since.toISOString());
    expect(detail?.wait_position).toBeNull();
  });

  test("the run queue counts the sessions in line and those that gave a slot back", async () => {
    const back = await waiting("agent:a", 60);
    await gaveSlotBack(back.sessionId);
    await waiting("agent:b", 30);
    const idle = await waiting("agent:c", 30);
    const left = await gaveSlotBack(idle.sessionId);
    await inputCameAfter(idle.sessionId, left.executionId);

    const usage =
      await createPostgresUsageReader(db).installationUsage(ANY_SPEND);

    expect(usage.sessionsInLine).toBe(3);
    expect(usage.sessionsAfterSlotReturn).toBe(1);
  });
});
