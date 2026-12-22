import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { TURN_SLOT_YIELDED_REASON } from "@werft-ai/contracts";
import { queueOwnerKeySchema } from "@werft-ai/contracts/queue-keys";
import {
  entrustedSeats,
  planLaunches,
  SEAT_RULES,
  type SessionBudget,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresSchedulerStore } from "../index.ts";
import * as schema from "../schema.ts";
import { attempts, sessions, turns, workerLaunches } from "../schema.ts";
import { awaitingLaunch, readLineFacts } from "../sessions/line-facts.ts";
import { turnPersonFlags } from "../sessions/queue-keys.ts";
import {
  confirmExecutionGone,
  launchSession,
  planLaunchFor,
} from "../testing/launches.ts";
import { newPartitionedSession } from "../testing/sessions.ts";

/**
 * The line is read a few of each owner's source at a time (`readLineFacts`)
 * and `planLaunches` picks from what was read. Its picks have to be the ones
 * it makes from the whole line, whichever of its first seats are kept for
 * short sessions (`entrusted`) or for a person (`personFirst`), and when the
 * seats kept for short sessions are the ones the read counted in the whole
 * line, as a scheduler pass's first page has them.
 */

const ANY_SPEND: SessionBudget = {
  costUsd: Number.POSITIVE_INFINITY,
  tokens: null,
};

// mulberry32: a fixed series, so the lines below are the same each run.
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Who a session's first queued turn is from, as the store writes it. */
const TURNS: Record<
  "person" | "carried" | "key" | "bot",
  { kind: string; method?: string; carried?: boolean }
> = {
  // A person waits on it.
  person: { kind: "user", method: "web_session" },
  // A person's turn carried on after a stop: nobody waits on it.
  carried: { kind: "user", method: "web_session", carried: true },
  key: { kind: "api_key", method: "api_key" },
  // Long work, though it never ran.
  bot: { kind: "slack_bot" },
};

const OPENS_S = SEAT_RULES.personSeatOpensAfterMs / 1_000;

/** How many lines are made up; each is read and planned 27 ways. */
const LINES = 40;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

/** The turn a session back from a yield carries on. */
const YIELDED_TURN = 100;

/**
 * A session `ago` seconds in `owner`'s line whose first queued turn is
 * `from`'s; with `carries`, that turn carries the session's turn of that
 * sequence on.
 */
async function inLine(
  owner: string,
  from: keyof typeof TURNS,
  ago: number,
  carries?: number,
): Promise<string> {
  const { sessionId } = await newPartitionedSession(db, "line");
  const { kind, method, carried } = TURNS[from];
  const carriedFrom = carries ?? (carried ? 1 : undefined);
  const requesterAuth =
    method === undefined
      ? null
      : {
          method,
          ...(carriedFrom === undefined
            ? {}
            : {
                carried_from: {
                  turn: String(carriedFrom),
                  reason: "boundary_stop",
                },
              }),
        };
  await db
    .update(turns)
    .set({
      queueOwner: queueOwnerKeySchema.parse(owner),
      queueSince: sql`clock_timestamp() - make_interval(secs => ${ago})`,
      requesterKind: kind,
      requesterAuth,
      ...turnPersonFlags({
        requesterKind: kind,
        requesterAuth,
        handedOn: false,
      }),
    })
    .where(eq(turns.sessionId, sessionId));
  // Only a session with a plan that launches is in the line.
  await planLaunchFor(db, sessionId);
  return sessionId;
}

/** A launch of the session that gave its slot back `back` seconds ago. */
async function gaveSlotBack(sessionId: string, back: number) {
  const launch = await launchSession(db, { sessionId });
  await confirmExecutionGone(db, launch.executionId);
  await db
    .update(workerLaunches)
    .set({
      slotReleasedAt: sql`clock_timestamp() - make_interval(secs => ${back})`,
    })
    .where(eq(workerLaunches.executionId, launch.executionId));
  return launch;
}

/**
 * The session's turn `YIELDED_TURN` yielded in a launch that gave its slot
 * back `back` seconds ago. It ran long work's time, or with `short` less:
 * then the session carries no yield on. With `relaunched`, a launch after
 * that one gave the slot back `back` seconds ago some other way, and the
 * yield's launch before it.
 */
async function yieldedSlot(
  sessionId: string,
  back: number,
  how: { short?: boolean; relaunched?: boolean } = {},
): Promise<void> {
  const launch = await gaveSlotBack(
    sessionId,
    how.relaunched ? back + 60 : back,
  );
  const ranS = SEAT_RULES.longTurnSec + (how.short ? -120 : 120);
  const attemptId = `yielded-${sessionId}`;
  await db.insert(attempts).values({
    id: attemptId,
    sessionId,
    executionId: launch.executionId,
    leaseEpoch: 1,
    executionGeneration: launch.generation,
    authRevision: 1,
    state: "ended",
    leaseExpiresAt: new Date(),
  });
  const endedMs = Date.now() - (back + 10) * 1_000;
  await db.insert(turns).values({
    sessionId,
    sequence: YIELDED_TURN,
    message: "long work",
    status: "interrupted",
    terminalReason: TURN_SLOT_YIELDED_REASON,
    attemptId,
    startedAt: new Date(endedMs - ranS * 1_000),
    endedAt: new Date(endedMs),
  });
  if (how.relaunched) await gaveSlotBack(sessionId, back);
}

const lineOf = (ids: Iterable<string>) =>
  and(awaitingLaunch(db, ANY_SPEND), inArray(sessions.id, [...ids])) as SQL;

describe("a line read a few of each owner's source at a time", () => {
  test("is planned as the whole line is, for 1 to 3 seats, the first 0 to 2 entrusted or as many as the read counted yields in the whole line, and the next 0 to 2 a person's", async () => {
    const random = seeded(3546);
    const between = (from: number, to: number) =>
      from + Math.floor(random() * (to - from + 1));
    const one = <T>(of: readonly T[]): T => of[between(0, of.length - 1)] as T;
    // A minute clear of the time a person's seat opens at, on either side,
    // and of the fifteen minutes a slot given back for room is marked: the
    // reads below are moments apart on the storage clock.
    const waitedS = () =>
      random() < 0.5 ? between(5, OPENS_S - 60) : between(OPENS_S + 60, 840);
    // Ten seconds clear of `yieldEntrustMs`, and of a person's seat opening.
    const yieldedS = () =>
      random() < 0.6 ? between(5, 15) : between(60, OPENS_S - 60);

    let compared = 0;
    // Reads that hold fewer sessions that just yielded than the line has,
    // and reads that counted another number of them than the line has.
    let yieldsUnread = 0;
    let miscounted = 0;
    const differing: unknown[] = [];
    for (let trial = 0; trial < LINES; trial++) {
      const owners = [`user:t${trial}a`, `agent:t${trial}b`].slice(
        0,
        between(1, 2),
      );
      const told = new Map<string, string>();
      for (let i = between(4, 8); i > 0; i--) {
        const from = one([
          "person",
          "person",
          "carried",
          "key",
          "bot",
        ] as const);
        const owner = one(owners);
        const ago = waitedS();
        const fate = random();
        // A bot's turn has no record to carry a turn on with.
        const yielded = fate >= 0.2 && fate < 0.5 && from !== "bot";
        const sessionId = await inLine(
          owner,
          from,
          ago,
          yielded ? YIELDED_TURN : undefined,
        );
        let returned = "";
        if (yielded) {
          const back = yieldedS();
          const plain = { told: "", short: false, relaunched: false };
          const how = one([
            plain,
            plain,
            { ...plain, told: " from a short turn", short: true },
            { ...plain, told: ", a launch since gave it", relaunched: true },
          ]);
          await yieldedSlot(sessionId, back, how);
          returned = `, yielded its slot ${back} s ago${how.told}`;
        }
        if (fate < 0.2) {
          // Its last launch gave its slot back for room `back` seconds ago.
          const back = Math.min(ago, waitedS());
          const launch = await launchSession(db, { sessionId });
          await confirmExecutionGone(db, launch.executionId);
          await db
            .update(workerLaunches)
            .set({
              claimedAttemptId: null,
              capacityWaitMessage: "no room on the node",
              capacityWaitSince: null,
              slotReleasedAt: sql`clock_timestamp() - make_interval(secs => ${back})`,
            })
            .where(eq(workerLaunches.executionId, launch.executionId));
          returned = `, gave its slot back for room ${back} s ago`;
        }
        told.set(
          sessionId,
          `${owner.slice(0, owner.indexOf(":"))}'s ${from}, ${ago} s in line${returned}`,
        );
      }
      const eligible = lineOf(told.keys());
      const read = (limit: number, personFirst: number) =>
        readLineFacts(db, { limit, excluding: [], eligible, personFirst });
      const whole = await read(told.size, told.size);
      expect(whole.waiting).toHaveLength(told.size);
      const now = new Date();
      const inWhole = entrustedSeats(whole.waiting, now);
      for (const seats of [1, 2, 3]) {
        for (const personFirst of [0, 1, 2]) {
          const part = await read(seats, personFirst);
          if (entrustedSeats(part.waiting, now) < inWhole) yieldsUnread += 1;
          if (part.entrusted !== inWhole) miscounted += 1;
          // Left out: counted from the line planned, as the whole line's
          // are. The read's are the ones it counted, as a pass's first page
          // has them.
          for (const entrusted of [undefined, 0, 1, 2]) {
            const picks = (line: typeof whole, kept: number | undefined) =>
              planLaunches({
                seats,
                slotLimit: 10,
                owners: line.owners,
                waiting: line.waiting,
                now,
                ...(kept === undefined ? {} : { entrusted: kept }),
                personFirst,
              }).launches.map((launch): string => launch.sessionId);
            const [fromWhole, fromPart] = [
              picks(whole, entrusted),
              picks(part, entrusted ?? part.entrusted),
            ];
            compared += 1;
            if (fromWhole.join() !== fromPart.join()) {
              differing.push({
                seats,
                entrusted: entrusted ?? `${part.entrusted} of ${inWhole}`,
                personFirst,
                fromWhole: fromWhole.map((id) => told.get(id)),
                fromPart: fromPart.map((id) => told.get(id)),
                line: whole.waiting.map((w) => told.get(w.sessionId)),
              });
            }
          }
        }
      }
    }

    expect({
      compared,
      miscounted,
      differing: differing.length,
      first: differing.slice(0, 2),
    }).toEqual({
      compared: LINES * 36,
      miscounted: 0,
      differing: 0,
      first: [],
    });
    // Not every read held the yields it had to count.
    expect(yieldsUnread).toBeGreaterThan(0);
  }, 60_000);

  /** A line whose session that just yielded is last in its owner's source. */
  async function yieldedBehindShortSessions() {
    const first = await inLine("user:vp1", "person", 600);
    const second = await inLine("user:vp1", "person", 500);
    const yielded = await inLine("user:vp1", "key", 700, YIELDED_TURN);
    await yieldedSlot(yielded, 10);
    // In line less than `personSeatOpensAfterMs`: no person's seat is its.
    const key = await inLine("user:vp2", "key", 100);
    return { first, second, yielded, key };
  }

  test("a session that just yielded, unread behind its owner's short sessions, still keeps the first seat: the handover's seat after it goes to the person's second session, not to another owner's key session", async () => {
    const [seats, personFirst] = [2, 1];
    const { first, second, yielded, key } = await yieldedBehindShortSessions();
    const eligible = lineOf([first, second, yielded, key]);
    const read = (limit: number) =>
      readLineFacts(db, { limit, excluding: [], eligible, personFirst });

    const whole = await read(4);
    const now = new Date();
    expect(whole.waiting).toHaveLength(4);
    expect(entrustedSeats(whole.waiting, now)).toBe(1);
    // What a pass with two slots reads first.
    const part = await read(seats);
    expect(part.waiting.map((w) => w.sessionId)).not.toContain(yielded);
    expect(part.entrusted).toBe(1);

    const picks = (line: typeof whole, entrusted?: number) =>
      planLaunches({
        seats,
        slotLimit: seats,
        owners: line.owners,
        waiting: line.waiting,
        now,
        ...(entrusted === undefined ? {} : { entrusted }),
        personFirst,
      }).launches.map((launch): string => launch.sessionId);
    expect(picks(whole)).toEqual([first, second]);
    expect(picks(part, part.entrusted)).toEqual([first, second]);
    // Counted from the rows read alone, the key session took the seat.
    expect(picks(part)).toEqual([first, key]);
  });

  test("the store's `inspectDemand` hands a pass's first page the yields it counted in the whole line, so the page plans the person's second session a seat, not the key session", async () => {
    const [seats, personFirst] = [2, 1];
    const { first, second, yielded } = await yieldedBehindShortSessions();
    const store = createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: async () => {
        throw new Error("a read takes no pass lock");
      },
    });

    const page = await store.inspectDemand({ limit: seats, personFirst });
    expect(page.waiting.map((w) => w.sessionId)).not.toContain(yielded);
    expect(page.entrusted).toBe(1);
    expect(
      planLaunches({
        seats,
        slotLimit: seats,
        owners: page.owners,
        waiting: page.waiting,
        now: new Date(),
        ...(page.entrusted === undefined ? {} : { entrusted: page.entrusted }),
        personFirst,
      }).launches.map((launch): string => launch.sessionId),
    ).toEqual([first, second]);
  });
});
