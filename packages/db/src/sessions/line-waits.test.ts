import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { queueOwnerKeySchema } from "@werft-ai/contracts/queue-keys";
import type { SeatSettings, SessionBudget } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresSessionReader } from "../index.ts";
import * as schema from "../schema.ts";
import { turns, workerLaunches } from "../schema.ts";
import { confirmExecutionGone, launchSession } from "../testing/launches.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createPostgresUsageReader } from "../usage/usage-reader.ts";
import { awaitingLaunch, readLineFacts } from "./line-facts.ts";
import { linePlace, lineWaits } from "./line-waits.ts";

const ANY_SPEND: SessionBudget = {
  costUsd: Number.POSITIVE_INFINITY,
  tokens: null,
};

/** Two slots, half for long work; a turn or session is long past a minute. */
const SEATS: SeatSettings = {
  slotLimit: 2,
  ownerSharePercent: 50,
  slotHoldSec: 0,
  longSharePercent: 50,
  longTurnSec: 60,
  longSessionSec: 60,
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
      [b1, a1, a2].map((s) => linePlace(db, s.sessionId, ANY_SPEND, SEATS)),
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

    const fiftieth = await linePlace(
      db,
      line[49]?.sessionId ?? "",
      ANY_SPEND,
      SEATS,
    );
    const past = await linePlace(
      db,
      line[50]?.sessionId ?? "",
      ANY_SPEND,
      SEATS,
    );

    expect(fiftieth).toEqual({ place: 50, counted: 50 });
    expect(past).toEqual({ place: null, counted: 50 });
  });

  test("the session API reads the reason, and the detail its place", async () => {
    const back = await waiting("agent:a", 60);
    await gaveSlotBack(back.sessionId);
    const plain = await waiting("agent:b", 30);
    const reader = createPostgresSessionReader(db, {
      line: async () => ({ budget: ANY_SPEND, seats: SEATS }),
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

  test("a reader not told the slots reads the reason and counts no place", async () => {
    const plain = await waiting("agent:a", 30);
    const reader = createPostgresSessionReader(db, {
      line: async () => ({ budget: ANY_SPEND, seats: undefined }),
    });

    const detail = await reader.getSession(plain.ownerId, plain.sessionId);

    expect(detail?.wait_reason).toBe("waiting_for_slot");
    expect(detail?.wait_position).toBeNull();
  });

  test("long work passed over while long work holds its share has no place", async () => {
    // One of the two slots runs a turn open two minutes: long work holds
    // its one slot, so the long session waiting is passed over.
    const running = await waiting("agent:a", 300);
    await launchSession(db, { sessionId: running.sessionId });
    const long = await waiting("agent:b", 200);
    const short = await waiting("agent:c", 10);
    await db
      .update(turns)
      .set({ startedAt: sql`clock_timestamp() - interval '2 minutes'` })
      .where(inArray(turns.sessionId, [running.sessionId, long.sessionId]));
    const reader = createPostgresSessionReader(db, {
      line: async () => ({ budget: ANY_SPEND, seats: SEATS }),
    });

    const passed = await reader.getSession(long.ownerId, long.sessionId);
    const next = await reader.getSession(short.ownerId, short.sessionId);

    expect(passed?.wait_reason).toBe("waiting_for_slot");
    expect(passed?.wait_position).toBeNull();
    expect(next?.wait_position).toEqual({ place: 1, counted: 50 });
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
      line: async () => ({ budget: ANY_SPEND, seats: SEATS }),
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

describe("a person's own message in a session that ran long", () => {
  /** Two slots, one for long work, and the shipped long-work times. */
  const DAY: SeatSettings = {
    slotLimit: 2,
    ownerSharePercent: 50,
    slotHoldSec: 0,
    longSharePercent: 50,
    longTurnSec: 300,
    longSessionSec: 1_800,
  };
  const LONG_WORK = { turnSec: 300, sessionSec: 1_800 };

  /**
   * A session for `owner` whose first turn ran 2,000 seconds today and
   * ended, and whose next turns wait in line in this order: true for one a
   * person sent, false for one the platform carries on, null for one a
   * release that does not write the mark queued.
   */
  async function ranLongThenQueued(
    owner: string,
    queued: readonly (boolean | null)[],
  ) {
    const session = await waiting(owner, 60);
    await db
      .update(turns)
      .set({
        status: "completed",
        startedAt: sql`clock_timestamp() - interval '2100 seconds'`,
        endedAt: sql`clock_timestamp() - interval '100 seconds'`,
      })
      .where(eq(turns.sessionId, session.sessionId));
    for (const [index, sent] of queued.entries()) {
      await db.insert(turns).values({
        sessionId: session.sessionId,
        sequence: index + 2,
        message: "next",
        status: "queued",
        queueOwner: queueOwnerKeySchema.parse(owner),
        ...(sent === null ? {} : { sentByPerson: sent }),
      });
    }
    return session;
  }

  /** Long work holds its one slot: a turn open ten minutes. */
  async function longWorkHoldsItsSlot() {
    const running = await waiting("agent:running", 900);
    await launchSession(db, { sessionId: running.sessionId });
    await db
      .update(turns)
      .set({ startedAt: sql`clock_timestamp() - interval '10 minutes'` })
      .where(eq(turns.sessionId, running.sessionId));
  }

  const placeOf = (sessionId: string) =>
    linePlace(db, sessionId, ANY_SPEND, DAY);

  test("a person's own message on a session that ran 2,000 seconds in the day waits as short work", async () => {
    await longWorkHoldsItsSlot();
    const person = await ranLongThenQueued("agent:b", [true]);

    const line = await readLineFacts(db, {
      limit: 10,
      excluding: [],
      eligible: awaitingLaunch(db, ANY_SPEND),
      longWork: LONG_WORK,
    });

    expect(line.longRunning).toBe(1);
    expect(
      line.waiting.find((w) => w.sessionId === person.sessionId)?.long,
    ).toBe(false);
    expect(await placeOf(person.sessionId)).toEqual({ place: 1, counted: 50 });
  });

  test("the same session's automatic continuation waits as long work", async () => {
    await longWorkHoldsItsSlot();
    const carried = await ranLongThenQueued("agent:b", [false]);

    expect(await placeOf(carried.sessionId)).toBeNull();
  });

  test("a turn queued first decides the session's line", async () => {
    await longWorkHoldsItsSlot();
    const carriedFirst = await ranLongThenQueued("agent:b", [false, true]);
    const personFirst = await ranLongThenQueued("agent:c", [true, false]);

    expect(await placeOf(carriedFirst.sessionId)).toBeNull();
    expect(await placeOf(personFirst.sessionId)).toEqual({
      place: 1,
      counted: 50,
    });
  });

  test("a task turn a person's message handed on still waits as the session's long work", async () => {
    await longWorkHoldsItsSlot();
    const handedOn = await ranLongThenQueued("agent:b", [false]);
    await db
      .update(turns)
      .set({ fromPersonMessage: true })
      .where(eq(turns.sessionId, handedOn.sessionId));

    expect(await placeOf(handedOn.sessionId)).toBeNull();
  });

  test("a turn from a release that does not write the mark keeps the session's day", async () => {
    await longWorkHoldsItsSlot();
    const old = await ranLongThenQueued("agent:b", [null]);

    expect(await placeOf(old.sessionId)).toBeNull();
  });

  test("a person's turn in a long session holds its slot as short work until it is open past the long-turn time", async () => {
    const person = await ranLongThenQueued("agent:b", [true]);
    await launchSession(db, { sessionId: person.sessionId });
    const runFor = async (seconds: number) => {
      await db
        .update(turns)
        .set({
          status: "running",
          startedAt: sql`clock_timestamp() - make_interval(secs => ${seconds})`,
        })
        .where(
          and(eq(turns.sessionId, person.sessionId), eq(turns.sequence, 2)),
        );
      const line = await readLineFacts(db, {
        limit: 10,
        excluding: [],
        eligible: awaitingLaunch(db, ANY_SPEND),
        longWork: LONG_WORK,
      });
      return line.longRunning;
    };

    expect(await runFor(60)).toBe(0);
    expect(await runFor(400)).toBe(1);
  });

  test("a slot whose first unfinished turn no person sent is long work by the session's day", async () => {
    const carried = await ranLongThenQueued("agent:b", [false]);
    await launchSession(db, { sessionId: carried.sessionId });
    await db
      .update(turns)
      .set({
        status: "running",
        startedAt: sql`clock_timestamp() - interval '60 seconds'`,
      })
      .where(
        and(eq(turns.sessionId, carried.sessionId), eq(turns.sequence, 2)),
      );

    const line = await readLineFacts(db, {
      limit: 10,
      excluding: [],
      eligible: awaitingLaunch(db, ANY_SPEND),
      longWork: LONG_WORK,
    });

    expect(line.longRunning).toBe(1);
  });

  test("a slot running no person's turn is long work though a person's turn waits behind it", async () => {
    const held = await ranLongThenQueued("agent:b", [false, true]);
    await launchSession(db, { sessionId: held.sessionId });
    await db
      .update(turns)
      .set({
        status: "running",
        startedAt: sql`clock_timestamp() - interval '60 seconds'`,
      })
      .where(and(eq(turns.sessionId, held.sessionId), eq(turns.sequence, 2)));

    const line = await readLineFacts(db, {
      limit: 10,
      excluding: [],
      eligible: awaitingLaunch(db, ANY_SPEND),
      longWork: LONG_WORK,
    });

    expect(line.longRunning).toBe(1);
  });
});
