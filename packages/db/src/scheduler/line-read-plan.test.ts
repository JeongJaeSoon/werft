import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { queueOwnerKeySchema } from "@werft-ai/contracts/queue-keys";
import {
  planLaunches,
  SEAT_RULES,
  type SessionBudget,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { sessions, turns, workerLaunches } from "../schema.ts";
import { awaitingLaunch, readLineFacts } from "../sessions/line-facts.ts";
import { turnPersonFlags } from "../sessions/queue-keys.ts";
import { confirmExecutionGone, launchSession } from "../testing/launches.ts";
import { newPartitionedSession } from "../testing/sessions.ts";

/**
 * The line is read a few of each owner's source at a time (`readLineFacts`)
 * and `planLaunches` picks from what was read. Its picks have to be the ones
 * it makes from the whole line, whichever of its first seats are kept for
 * short sessions (`entrusted`) or for a person (`personFirst`).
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

describe("a line read a few of each owner's source at a time", () => {
  test("is planned as the whole line is, for 1 to 3 seats, the first 0 to 2 entrusted and the next 0 to 2 a person's", async () => {
    const random = seeded(3546);
    const between = (from: number, to: number) =>
      from + Math.floor(random() * (to - from + 1));
    const one = <T>(of: readonly T[]): T => of[between(0, of.length - 1)] as T;
    // A minute clear of the time a person's seat opens at, on either side,
    // and of the fifteen minutes a slot given back for room is marked: the
    // reads below are moments apart on the storage clock.
    const waitedS = () =>
      random() < 0.5 ? between(5, OPENS_S - 60) : between(OPENS_S + 60, 840);

    let compared = 0;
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
        const { sessionId } = await newPartitionedSession(db, "line");
        const { kind, method, carried } = TURNS[from];
        const requesterAuth =
          method === undefined
            ? null
            : {
                method,
                ...(carried
                  ? { carried_from: { turn: "1", reason: "boundary_stop" } }
                  : {}),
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
        let returned = "";
        if (random() < 0.2) {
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
      const eligible = and(
        awaitingLaunch(db, ANY_SPEND),
        inArray(sessions.id, [...told.keys()]),
      ) as SQL;
      const read = (limit: number, personFirst: number) =>
        readLineFacts(db, { limit, excluding: [], eligible, personFirst });
      const whole = await read(told.size, told.size);
      expect(whole.waiting).toHaveLength(told.size);
      for (const seats of [1, 2, 3]) {
        for (const personFirst of [0, 1, 2]) {
          const part = await read(seats, personFirst);
          for (const entrusted of [0, 1, 2]) {
            const picks = (line: typeof whole) =>
              planLaunches({
                seats,
                slotLimit: 10,
                owners: line.owners,
                waiting: line.waiting,
                entrusted,
                personFirst,
              }).launches.map((launch): string => launch.sessionId);
            const [fromWhole, fromPart] = [picks(whole), picks(part)];
            compared += 1;
            if (fromWhole.join() !== fromPart.join()) {
              differing.push({
                seats,
                entrusted,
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
      differing: differing.length,
      first: differing.slice(0, 2),
    }).toEqual({ compared: LINES * 27, differing: 0, first: [] });
  }, 60_000);
});
