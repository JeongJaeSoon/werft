import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { queueOwnerKeySchema } from "@werft-ai/contracts/queue-keys";
import {
  planLaunches,
  SEAT_RULES,
  type SeatSettings,
  type SessionBudget,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresSessionReader } from "../index.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { turns, workerLaunches } from "../schema.ts";
import { confirmExecutionGone, launchSession } from "../testing/launches.ts";
import { routineInput, routineWorld } from "../testing/routines.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createPostgresUsageReader } from "../usage/usage-reader.ts";
import { awaitingLaunch, readLineFacts } from "./line-facts.ts";
import { linePlace, lineWaits } from "./line-waits.ts";
import { turnPersonFlags } from "./queue-keys.ts";
import { seatHandoverStore } from "./slot-room.ts";

const ANY_SPEND: SessionBudget = {
  costUsd: Number.POSITIVE_INFINITY,
  tokens: null,
};

/** Two slots; a turn is long past a minute. */
const SEATS: SeatSettings = {
  slotLimit: 2,
  ownerSharePercent: 50,
  slotHoldSec: 0,
  longTurnSec: 60,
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

  test("a session held because its installation's lowest level cannot run says so", async () => {
    const floor = await waiting("agent:a", 60);
    const other = await waiting("agent:b", 60);
    for (const [{ sessionId }, installedLowest] of [
      [floor, "standard"],
      [other, "reduced"],
    ] as const) {
      await db.insert(schema.launchPlans).values({
        sessionId,
        outcome: "hold",
        level: "highest",
        deviation: "highest_unavailable",
        decidedBy: "installation",
        installedStandard: false,
        installedHighest: false,
        installedLowest,
      });
    }

    const waits = await lineWaits(
      db,
      [floor.sessionId, other.sessionId],
      ANY_SPEND,
    );

    expect(waits.get(floor.sessionId)?.reason).toBe("waiting_for_isolation");
    expect(waits.get(other.sessionId)?.reason).toBe("waiting_for_slot");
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

  test("long work waits behind the short session in line and has its place: second, though it came first and a long turn holds a slot", async () => {
    // One of the two slots runs a turn open two minutes.
    const running = await waiting("agent:a", 300);
    await launchSession(db, { sessionId: running.sessionId });
    const long = await waiting("agent:b", 200);
    const short = await waiting("agent:c", 10);
    await db
      .update(turns)
      .set({ startedAt: sql`clock_timestamp() - interval '2 minutes'` })
      .where(eq(turns.sessionId, running.sessionId));
    // Long work: its last turn ran two minutes, past the long-turn time.
    await db
      .update(turns)
      .set({ sequence: 2 })
      .where(eq(turns.sessionId, long.sessionId));
    await db.insert(turns).values({
      sessionId: long.sessionId,
      sequence: 1,
      message: "ran long",
      status: "completed",
      startedAt: sql`clock_timestamp() - interval '5 minutes'`,
      endedAt: sql`clock_timestamp() - interval '3 minutes'`,
    });
    const reader = createPostgresSessionReader(db, {
      line: async () => ({ budget: ANY_SPEND, seats: SEATS }),
    });

    const passed = await reader.getSession(long.ownerId, long.sessionId);
    const next = await reader.getSession(short.ownerId, short.sessionId);

    expect(passed?.wait_reason).toBe("waiting_for_slot");
    expect(passed?.wait_position).toEqual({ place: 2, counted: 50 });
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
  /** Two slots and the shipped long-work times. */
  const DAY: SeatSettings = {
    slotLimit: 2,
    ownerSharePercent: 50,
    slotHoldSec: 0,
    longTurnSec: 300,
  };
  const LONG_WORK = { turnSec: 300 };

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

  /**
   * A short session that came after every other here: short work is placed
   * ahead of it by the line, and long work behind it.
   */
  const shortCameLast = () => waiting("agent:marker", -10);

  const placeOf = (sessionId: string) =>
    linePlace(db, sessionId, ANY_SPEND, DAY);

  test("a person's own message on a session that ran 2,000 seconds in the day waits as short work: ahead of the short session that came after it", async () => {
    const person = await ranLongThenQueued("agent:b", [true]);
    const marker = await shortCameLast();

    const line = await readLineFacts(db, {
      limit: 10,
      excluding: [],
      eligible: awaitingLaunch(db, ANY_SPEND),
      longWork: LONG_WORK,
    });

    expect(
      line.waiting.find((w) => w.sessionId === person.sessionId)?.long,
    ).toBe(false);
    expect(await placeOf(person.sessionId)).toEqual({ place: 1, counted: 50 });
    expect(await placeOf(marker.sessionId)).toEqual({ place: 2, counted: 50 });
  });

  test("the same session's automatic continuation waits as long work: behind the short session that came after it", async () => {
    const carried = await ranLongThenQueued("agent:b", [false]);
    const marker = await shortCameLast();

    expect(await placeOf(carried.sessionId)).toEqual({ place: 2, counted: 50 });
    expect(await placeOf(marker.sessionId)).toEqual({ place: 1, counted: 50 });
  });

  test("a turn queued first decides the session's line", async () => {
    const carriedFirst = await ranLongThenQueued("agent:b", [false, true]);
    const personFirst = await ranLongThenQueued("agent:c", [true, false]);

    expect(await placeOf(carriedFirst.sessionId)).toEqual({
      place: 2,
      counted: 50,
    });
    expect(await placeOf(personFirst.sessionId)).toEqual({
      place: 1,
      counted: 50,
    });
  });

  test("a task turn a person's message handed on still waits as the session's long work", async () => {
    const handedOn = await ranLongThenQueued("agent:b", [false]);
    await db
      .update(turns)
      .set({ fromPersonMessage: true })
      .where(eq(turns.sessionId, handedOn.sessionId));
    await shortCameLast();

    expect(await placeOf(handedOn.sessionId)).toEqual({
      place: 2,
      counted: 50,
    });
  });

  test("a turn from a release that does not write the mark keeps the session's day", async () => {
    const old = await ranLongThenQueued("agent:b", [null]);
    await shortCameLast();

    expect(await placeOf(old.sessionId)).toEqual({ place: 2, counted: 50 });
  });
});

describe("a turn another app's bot started", () => {
  /**
   * A session that never ran, whose first input waits in line for `owner`
   * since `ago` seconds back, asked for by a requester of `kind`.
   */
  async function queuedBy(
    kind: string | null,
    owner: string,
    ago: number,
    sentByPerson = false,
  ) {
    const session = await waiting(owner, ago);
    await db
      .update(turns)
      .set({ requesterKind: kind, sentByPerson })
      .where(eq(turns.sessionId, session.sessionId));
    return session;
  }

  const placeOf = async (session: { sessionId: string }) =>
    (await linePlace(db, session.sessionId, ANY_SPEND, SEATS)).place;

  const longOf = async (session: { sessionId: string }) =>
    (
      await readLineFacts(db, {
        limit: 10,
        excluding: [],
        eligible: awaitingLaunch(db, ANY_SPEND),
      })
    ).waiting.find((w) => w.sessionId === session.sessionId)?.long;

  test("waits behind a person's turn, though it stood in line 400 seconds and the person's one", async () => {
    const bot = await queuedBy("slack_bot", "agent:a", 400);
    const person = await queuedBy("user", "user:p1", 1, true);

    expect(await placeOf(person)).toBe(1);
    expect(await placeOf(bot)).toBe(2);
  });

  test("waits behind a key's turn that came after it", async () => {
    const bot = await queuedBy("slack_bot", "agent:a", 400);
    const key = await queuedBy("api_key", "agent:b", 1);

    expect(await placeOf(key)).toBe(1);
    expect(await placeOf(bot)).toBe(2);
  });

  test("two of them go in the order they came", async () => {
    const later = await queuedBy("slack_bot", "agent:a", 100);
    const earlier = await queuedBy("slack_bot", "agent:b", 400);

    expect(await placeOf(earlier)).toBe(1);
    expect(await placeOf(later)).toBe(2);
  });

  test("alone in line it is first: no slot is kept from it", async () => {
    const bot = await queuedBy("slack_bot", "agent:a", 1);

    expect(await placeOf(bot)).toBe(1);
  });

  test.each([
    ["a wait", { method: "wait", wait_id: randomUUID() }],
    ["a follow-up", { method: "follow_up", follow_up_id: randomUUID() }],
  ] as const)(
    "a turn %s woke waits as long work, behind a person's turn that came after it",
    async (_name, by) => {
      const woken = await queuedBy("agent", "agent:a", 400);
      await db
        .update(turns)
        .set({
          requesterAuth: {
            ...by,
            root: {
              requester_kind: "user",
              requester_id: randomUUID(),
              requester_auth: null,
              via: [],
            },
          },
        })
        .where(eq(turns.sessionId, woken.sessionId));
      const person = await queuedBy("user", "user:p1", 1, true);

      expect(await longOf(woken)).toBe(true);
      expect(await placeOf(person)).toBe(1);
      expect(await placeOf(woken)).toBe(2);
    },
  );

  test("only a bot's requester kind makes a session that never ran long work", async () => {
    const bot = await queuedBy("slack_bot", "agent:a", 60);
    expect(await longOf(bot)).toBe(true);
    for (const kind of [null, "user", "api_key", "agent"]) {
      const other = await queuedBy(kind, "agent:b", 60);
      expect(await longOf(other)).toBe(false);
    }
  });
});

describe("whether a person waits on a session in line", () => {
  const OPENS_S = SEAT_RULES.personSeatOpensAfterMs / 1_000;

  type Requester = {
    kind: string | null;
    method?: string;
    carried?: boolean;
    handedOn?: boolean;
  };

  /** The turn as the store writes it for its requester (`turnPersonFlags`). */
  const asWritten = (requester: Requester) => {
    const requesterAuth =
      requester.method === undefined
        ? null
        : {
            method: requester.method,
            ...(requester.carried
              ? { carried_from: { turn: "1", reason: "boundary_stop" } }
              : {}),
          };
    return {
      requesterKind: requester.kind,
      requesterAuth,
      ...turnPersonFlags({
        requesterKind: requester.kind,
        requesterAuth,
        handedOn: requester.handedOn ?? false,
      }),
    };
  };

  /** A session whose first input, queued for `owner`, came from `requester`. */
  async function queuedFrom(requester: Requester, owner = "user:p1", ago = 60) {
    const session = await waiting(owner, ago);
    await db
      .update(turns)
      .set(asWritten(requester))
      .where(eq(turns.sessionId, session.sessionId));
    return session;
  }

  const lineRead = (limit = 10, personFirst?: number) =>
    readLineFacts(db, {
      limit,
      excluding: [],
      eligible: awaitingLaunch(db, ANY_SPEND),
      ...(personFirst === undefined ? {} : { personFirst }),
    });

  const idsRead = async (limit: number, personFirst?: number) =>
    new Set(
      (await lineRead(limit, personFirst)).waiting.map(
        (w): string => w.sessionId,
      ),
    );

  // A person's seat to fill: with none, no session is marked.
  const entryOf = async (session: { sessionId: string }) =>
    (await lineRead(10, 1)).waiting.find(
      (w) => w.sessionId === session.sessionId,
    );

  const awaitedByPerson = async (session: { sessionId: string }) =>
    (await entryOf(session))?.awaitedByPerson === true;

  test("a person waits on a turn they sent on the web, on their own key or on Slack", async () => {
    for (const method of ["web_session", "personal_key", "slack_link"]) {
      const sent = await queuedFrom({ kind: "user", method });
      expect(await awaitedByPerson(sent)).toBe(true);
    }
  });

  test("no person waits on a key's, a bot's, a routine's or the agent's own turn, nor on a person's turn carried on after a stop", async () => {
    const none: Requester[] = [
      { kind: "api_key", method: "api_key" },
      { kind: "slack_bot" },
      { kind: "routine" },
      { kind: "agent" },
      { kind: "user", method: "web_session", carried: true },
    ];
    for (const requester of none) {
      // In a person's own line, so the owner key alone would mark it.
      const session = await queuedFrom(requester, "user:p1");
      expect(await entryOf(session)).toBeDefined();
      expect(await awaitedByPerson(session)).toBe(false);
    }
  });

  test("a person waits on a turn their own mention or DM handed on to the session", async () => {
    const handedOn = await queuedFrom(
      { kind: "user", method: "slack_link", handedOn: true },
      "agent:a",
    );
    const [turn] = await db
      .select({ sent: turns.sentByPerson, from: turns.fromPersonMessage })
      .from(turns)
      .where(eq(turns.sessionId, handedOn.sessionId));
    expect(turn).toEqual({ sent: false, from: true });

    expect(await awaitedByPerson(handedOn)).toBe(true);
  });

  test("a person waits on a turn back from their answer to a parked request, though it carries the parked turn on", async () => {
    const answered = await queuedFrom({
      kind: "user",
      method: "web_session",
      carried: true,
    });
    await db
      .update(turns)
      .set({ sentByPerson: true })
      .where(eq(turns.sessionId, answered.sessionId));

    expect(await awaitedByPerson(answered)).toBe(true);
  });

  test("a person's turn queued behind a routine's still has a person waiting on the session", async () => {
    const session = await queuedFrom({ kind: "routine" }, "agent:a");
    await db.insert(turns).values({
      sessionId: session.sessionId,
      sequence: 2,
      message: "mine",
      status: "queued",
      ...asWritten({ kind: "user", method: "web_session" }),
    });

    expect(await awaitedByPerson(session)).toBe(true);
  });

  test("a person's turn that already ran waits on nothing: only a routine's turn is queued", async () => {
    const session = await queuedFrom(
      { kind: "user", method: "web_session" },
      "agent:a",
    );
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.sessionId, session.sessionId));
    await db.insert(turns).values({
      sessionId: session.sessionId,
      sequence: 2,
      message: "scheduled",
      status: "queued",
      ...asWritten({ kind: "routine" }),
    });

    expect(await entryOf(session)).toBeDefined();
    expect(await awaitedByPerson(session)).toBe(false);
  });

  test("a session that holds a slot is not in line: its person's next turn goes to its worker", async () => {
    const held = await queuedFrom({ kind: "user", method: "web_session" });
    await launchSession(db, { sessionId: held.sessionId });

    expect(await entryOf(held)).toBeUndefined();
  });

  test("a routine's turn asks for a seat, but no person waits on it", async () => {
    const session = await queuedFrom({ kind: "routine" }, "agent:a");

    expect(await seatHandoverStore(db).seatAskerInLine()).toBe(true);
    expect(await awaitedByPerson(session)).toBe(false);
    const line = await lineRead(3, 1);
    expect(line.waiting.map((w) => w.awaitedByRoutine)).toEqual([true]);

    // A look-around run can wait.
    const world = await routineWorld(db);
    const look = await createPostgresRoutineStore(db).create(
      routineInput(world, {
        kind: "look_around",
        sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
      }),
    );
    await db
      .update(turns)
      .set({ requesterId: look.id })
      .where(eq(turns.sessionId, session.sessionId));
    expect(await seatHandoverStore(db).seatAskerInLine()).toBe(false);
  });

  test("a routine's turn that has ended asks for no seat for the turns behind it", async () => {
    const session = await queuedFrom(
      { kind: "api_key", method: "api_key" },
      "key:k1",
    );
    await db.insert(turns).values({
      sessionId: session.sessionId,
      sequence: 2,
      message: "scheduled",
      status: "completed",
      ...asWritten({ kind: "routine" }),
    });

    const line = await lineRead(3, 1);
    expect(line.waiting).toHaveLength(1);
    expect(line.waiting[0]?.awaitedByRoutine).toBeFalsy();
    expect(await seatHandoverStore(db).seatAskerInLine()).toBe(false);
  });

  test("a seat is asked for only while a session in line has a queued turn that asks", async () => {
    const inLine = () => seatHandoverStore(db).seatAskerInLine();
    expect(await inLine()).toBe(false);
    await queuedFrom({ kind: "api_key", method: "api_key" }, "key:k1");
    expect(await inLine()).toBe(false);

    const sent = await queuedFrom({ kind: "user", method: "web_session" });
    expect(await inLine()).toBe(true);
    await launchSession(db, { sessionId: sent.sessionId });
    expect(await inLine()).toBe(false);

    await queuedFrom(
      { kind: "user", method: "slack_link", handedOn: true },
      "agent:b",
    );
    expect(await inLine()).toBe(true);
  });

  test("the sessions a person waits on are read past an owner's source's limit for the first seats, and only when asked", async () => {
    // One person's line: three of their turns carried on after a stop stand
    // ahead of their new message.
    const carried = { kind: "user", method: "web_session", carried: true };
    const oldest = await queuedFrom(carried, "user:p1", 300);
    await queuedFrom(carried, "user:p1", 200);
    await queuedFrom(carried, "user:p1", 100);
    const sent = await queuedFrom(
      { kind: "user", method: "web_session" },
      "user:p1",
      10,
    );
    const ids = (line: Awaited<ReturnType<typeof lineRead>>) =>
      line.waiting.map((w): string => w.sessionId);

    const asked = await lineRead(1, 1);
    expect(ids(asked)).toEqual([oldest.sessionId, sent.sessionId]);
    expect(asked.truncated).toBe(true);

    const plain = await lineRead(1);
    expect(ids(plain)).toEqual([oldest.sessionId]);
    expect(plain.truncated).toBe(true);
  });

  test("a session a person waits on read just past the limit still tells there is more in line behind it", async () => {
    const carried = { kind: "user", method: "web_session", carried: true };
    const oldest = await queuedFrom(carried, "user:p1", 300);
    const sent = await queuedFrom(
      { kind: "user", method: "web_session" },
      "user:p1",
      200,
    );
    await queuedFrom(carried, "user:p1", 100);

    const asked = await lineRead(1, 1);

    expect(asked.waiting.map((w): string => w.sessionId)).toEqual([
      oldest.sessionId,
      sent.sessionId,
    ]);
    expect(asked.truncated).toBe(true);
  });

  test("a session no person waits on, in line under five minutes, is not read past the limit for a person's seat, though it stands first among them", async () => {
    const carried = { kind: "user", method: "web_session", carried: true };
    const sent = await queuedFrom(
      { kind: "user", method: "web_session" },
      "user:p1",
      300,
    );
    await queuedFrom(carried, "user:p1", 200);
    await queuedFrom(carried, "user:p1", 100);

    const asked = await lineRead(1, 1);

    expect(asked.waiting.map((w): string => w.sessionId)).toEqual([
      sent.sessionId,
    ]);
    expect(asked.truncated).toBe(true);
  });

  test("a person's seat reads the session a person waits on that stands first in line, not the last", async () => {
    const carried = { kind: "user", method: "web_session", carried: true };
    const person = { kind: "user", method: "web_session" };
    const oldest = await queuedFrom(carried, "user:p1", 400);
    const first = await queuedFrom(person, "user:p1", 300);
    await queuedFrom(person, "user:p1", 200);

    const asked = await lineRead(1, 1);

    expect(asked.waiting.map((w): string => w.sessionId)).toEqual([
      oldest.sessionId,
      first.sessionId,
    ]);
  });

  test("a session a person waits on that just gave its slot back for room takes no place a person's seat is read for", async () => {
    const carried = { kind: "user", method: "web_session", carried: true };
    const person = { kind: "user", method: "web_session" };
    const oldest = await queuedFrom(carried, "user:p1", 900);
    const roomless = await queuedFrom(person, "user:p1", 600);
    const launch = await gaveSlotBack(roomless.sessionId);
    await db
      .update(workerLaunches)
      .set({
        claimedAttemptId: null,
        capacityWaitMessage: "no room on the node",
        capacityWaitSince: null,
        slotReleasedAt: sql`clock_timestamp() - interval '300 seconds'`,
      })
      .where(eq(workerLaunches.executionId, launch.executionId));
    const usable = await queuedFrom(person, "user:p1", 200);

    const asked = await lineRead(1, 1);

    expect(
      asked.waiting.map((w): [string, boolean | undefined] => [
        w.sessionId,
        w.returnedForRoom,
      ]),
    ).toEqual([
      [oldest.sessionId, false],
      [usable.sessionId, false],
    ]);
  });

  test("a session nobody waits on that stood in line five minutes is read past the limit for a person's seat, behind the newer work it waits behind", async () => {
    const carried = { kind: "user", method: "web_session", carried: true };
    const newest = await queuedFrom(carried, "user:p1", 100);
    await queuedFrom(carried, "user:p1", 50);
    // Long work, so behind both; in line past the time a person's seat opens.
    const old = await queuedFrom(
      { kind: "slack_bot" },
      "user:p1",
      OPENS_S + 60,
    );
    await queuedFrom({ kind: "slack_bot" }, "user:p1", OPENS_S - 60);

    expect(await idsRead(1, 1)).toEqual(
      new Set([newest.sessionId, old.sessionId]),
    );
    expect(await idsRead(1)).toEqual(new Set([newest.sessionId]));
  });

  test("the sessions a person's seat goes to are read as deep as the seats: the one behind a session that took an entrusted seat is there for the person's", async () => {
    const carried = { kind: "user", method: "web_session", carried: true };
    const person = { kind: "user", method: "web_session" };
    const first = await queuedFrom(person, "user:p1", 250);
    const unmarked = await queuedFrom(carried, "user:p1", 200);
    await queuedFrom(carried, "user:p1", 150);
    const second = await queuedFrom(person, "user:p1", 50);

    const asked = await lineRead(2, 1);

    expect(new Set(asked.waiting.map((w): string => w.sessionId))).toEqual(
      new Set([first.sessionId, unmarked.sessionId, second.sessionId]),
    );
    const { launches } = planLaunches({
      seats: 2,
      slotLimit: 2,
      owners: asked.owners,
      waiting: asked.waiting,
      entrusted: 1,
      personFirst: 1,
    });
    expect(launches.map((l): string => l.sessionId)).toEqual([
      first.sessionId,
      second.sessionId,
    ]);
  });

  test("sessions long in line take none of the places read for the ones a person waits on", async () => {
    const key = { kind: "api_key", method: "api_key" };
    const oldest = await queuedFrom(key, "agent:a", OPENS_S + 300);
    await queuedFrom(key, "agent:a", OPENS_S + 200);
    await queuedFrom(key, "agent:a", OPENS_S + 100);
    const sent = await queuedFrom(
      { kind: "user", method: "slack_link", handedOn: true },
      "agent:a",
      30,
    );

    expect(await idsRead(1, 1)).toEqual(
      new Set([oldest.sessionId, sent.sessionId]),
    );
  });

  test("with no person's seat the line does not look for a person in each session's queued turns", async () => {
    const dialect = new PgDialect();
    const seen: string[] = [];
    const watched = new Proxy(db, {
      get(target, property, receiver) {
        if (property !== "execute") {
          return Reflect.get(target, property, receiver);
        }
        return (query: SQL) => {
          seen.push(dialect.sqlToQuery(query).sql);
          return target.execute(query);
        };
      },
    });
    const queryOf = async (personFirst: number) => {
      seen.length = 0;
      await readLineFacts(watched, {
        limit: 10,
        excluding: [],
        eligible: awaitingLaunch(db, ANY_SPEND),
        personFirst,
      });
      return seen.join("\n");
    };

    const plain = await queryOf(0);
    const asked = await queryOf(1);

    expect(plain).not.toContain("from_person_message");
    expect(plain).not.toContain("source_key, ((person_waits");
    expect(asked).toContain("from_person_message");
    expect(asked).toContain("source_key, ((person_waits");
  });
});
