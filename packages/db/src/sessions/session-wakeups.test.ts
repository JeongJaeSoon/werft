import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import { createPostgresSessionReader } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { attempts, events, sessions, turns, users } from "../schema.ts";
import { newPartitionedSession, queuedSession } from "../testing/sessions.ts";
import { fixtureRelease } from "../testing/spec-pins.ts";
import { deliveredTurnInput, NEW_WORKER_LINE } from "./cut-off-input.ts";

/*
 * The wakeup a session list row shows, read off the session's latest
 * attempt, and the line the first turn a new attempt takes starts with when
 * the engine before it had wakeups set.
 */

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const EIGHT = "2027-01-15T08:00:00.000Z";
const NINE = "2027-01-15T09:00:00.000Z";

async function attempt(
  sessionId: string,
  state: "running" | "exited" | "lost",
  startedAt: string,
): Promise<string> {
  const id = `att-${crypto.randomUUID()}`;
  await db.insert(attempts).values({
    id,
    sessionId,
    executionId: `exec-${id}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state,
    leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
    startedAt: new Date(startedAt),
    ...(state === "running" ? {} : { endedAt: new Date(startedAt) }),
  });
  return id;
}

let sequence = 0;
async function notice(
  sessionId: string,
  attemptId: string,
  subtype: "wakeup_set" | "wakeup_fired" | "wakeup_dropped",
  at: string,
  turnId?: number,
) {
  sequence += 1;
  await db.insert(events).values({
    sessionId,
    attemptId,
    turnId,
    sourceSequence: sequence,
    type: "system",
    payload: {
      type: "system",
      subtype,
      at,
      ...(subtype === "wakeup_dropped" ? { reason: "turn_stopped" } : {}),
    },
  });
}

// The state tests below read what stands; when it was set and by whom is
// read in its own describe.
const stateAndAt = (
  wakeup: { state: string; at: string } | null | undefined,
) => (wakeup ? { state: wakeup.state, at: wakeup.at } : (wakeup ?? null));

describe("a session list row's wakeup", () => {
  const reader = () => createPostgresSessionReader(db);

  async function listed(ownerId: string) {
    const page = await reader().listSessions(
      ownerId,
      { limit: 50 },
      { userId: null, apiKeyId: null, agentIds: [] },
    );
    return page.items.map((item) => ({
      id: item.id,
      wakeup: stateAndAt(item.wakeup),
    }));
  }

  test("is null for a session whose engine set none", async () => {
    const s = await newPartitionedSession(db, "wakeup");
    await attempt(s.sessionId, "running", "2027-01-15T07:00:00.000Z");

    expect(await listed(s.ownerId)).toEqual([
      { id: s.sessionId, wakeup: null },
    ]);
  });

  test("is next with the one set last, which took the earlier one's place, and gone once that fired", async () => {
    const s = await newPartitionedSession(db, "wakeup");
    const a = await attempt(s.sessionId, "running", "2027-01-15T07:00:00.000Z");
    await notice(s.sessionId, a, "wakeup_set", EIGHT);
    await notice(s.sessionId, a, "wakeup_set", NINE);

    expect(await listed(s.ownerId)).toEqual([
      { id: s.sessionId, wakeup: { state: "next", at: NINE } },
    ]);
    const detail = await reader().getSession(s.ownerId, s.sessionId);
    expect(stateAndAt(detail?.wakeup)).toEqual({ state: "next", at: NINE });

    await notice(s.sessionId, a, "wakeup_fired", NINE);
    expect(await listed(s.ownerId)).toEqual([
      { id: s.sessionId, wakeup: null },
    ]);
  });

  test("is paused when its worker ended with one still set", async () => {
    const s = await newPartitionedSession(db, "wakeup");
    const a = await attempt(s.sessionId, "lost", "2027-01-15T07:00:00.000Z");
    await notice(s.sessionId, a, "wakeup_set", NINE);

    expect(await listed(s.ownerId)).toEqual([
      { id: s.sessionId, wakeup: { state: "paused", at: NINE } },
    ]);
  });

  test("is paused at the one its running worker dropped, until a turn starts after the drop", async () => {
    const s = await newPartitionedSession(db, "wakeup");
    const a = await attempt(s.sessionId, "running", "2027-01-15T07:00:00.000Z");
    await notice(s.sessionId, a, "wakeup_set", EIGHT);
    await notice(s.sessionId, a, "wakeup_dropped", EIGHT);

    expect(await listed(s.ownerId)).toEqual([
      { id: s.sessionId, wakeup: { state: "paused", at: EIGHT } },
    ]);

    await db
      .update(turns)
      .set({ deliveryStartedAt: sql`now() + interval '1 minute'` })
      .where(and(eq(turns.sessionId, s.sessionId), eq(turns.sequence, 1)));
    expect(await listed(s.ownerId)).toEqual([
      { id: s.sessionId, wakeup: null },
    ]);
  });

  test("stays paused while the only turn after the drop was never handed over, whatever its started_at", async () => {
    const s = await newPartitionedSession(db, "wakeup");
    const a = await attempt(s.sessionId, "running", "2027-01-15T07:00:00.000Z");
    await notice(s.sessionId, a, "wakeup_set", EIGHT);
    await notice(s.sessionId, a, "wakeup_dropped", EIGHT);
    await db
      .update(turns)
      .set({ startedAt: sql`now() + interval '1 minute'` })
      .where(and(eq(turns.sessionId, s.sessionId), eq(turns.sequence, 1)));

    expect(await listed(s.ownerId)).toEqual([
      { id: s.sessionId, wakeup: { state: "paused", at: EIGHT } },
    ]);
  });

  test("two sessions of one owner in one list keep their own wakeup", async () => {
    const owner = crypto.randomUUID();
    const release = await fixtureRelease(db);
    const first = await queuedSession(db, {
      principal: { ownerId: owner },
      agentReleaseId: release,
    });
    const second = await queuedSession(db, {
      principal: { ownerId: owner },
      agentReleaseId: release,
    });
    const a = await attempt(first, "running", "2027-01-15T07:00:00.000Z");
    const b = await attempt(second, "running", "2027-01-15T07:00:00.000Z");
    await notice(first, a, "wakeup_set", NINE);
    await notice(second, b, "wakeup_set", EIGHT);

    const rows = await listed(owner);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === first)?.wakeup).toEqual({
      state: "next",
      at: NINE,
    });
    expect(rows.find((row) => row.id === second)?.wakeup).toEqual({
      state: "next",
      at: EIGHT,
    });
  });

  test("reads the latest worker alone: one an earlier worker set is not shown", async () => {
    const s = await newPartitionedSession(db, "wakeup");
    const old = await attempt(
      s.sessionId,
      "exited",
      "2027-01-15T06:00:00.000Z",
    );
    await notice(s.sessionId, old, "wakeup_set", EIGHT);
    await attempt(s.sessionId, "running", "2027-01-15T07:00:00.000Z");

    expect(await listed(s.ownerId)).toEqual([
      { id: s.sessionId, wakeup: null },
    ]);
  });

  test("is null for a closed session", async () => {
    const s = await newPartitionedSession(db, "wakeup");
    const a = await attempt(s.sessionId, "exited", "2027-01-15T07:00:00.000Z");
    await notice(s.sessionId, a, "wakeup_set", EIGHT);
    await client.exec("SET session_replication_role = replica");
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, s.sessionId));
    await client.exec("SET session_replication_role = origin");

    expect(
      (await reader().getSession(s.ownerId, s.sessionId))?.wakeup,
    ).toBeNull();
  });

  test("never carries another workspace's session's wakeup", async () => {
    const mine = await newPartitionedSession(db, "wakeup-mine");
    const theirs = await newPartitionedSession(db, "wakeup-theirs");
    const a = await attempt(
      mine.sessionId,
      "running",
      "2027-01-15T07:00:00.000Z",
    );
    const b = await attempt(
      theirs.sessionId,
      "running",
      "2027-01-15T07:00:00.000Z",
    );
    await notice(mine.sessionId, a, "wakeup_set", NINE);
    await notice(theirs.sessionId, b, "wakeup_set", EIGHT);

    expect(await listed(mine.ownerId)).toEqual([
      { id: mine.sessionId, wakeup: { state: "next", at: NINE } },
    ]);
    expect(await listed(theirs.ownerId)).toEqual([
      { id: theirs.sessionId, wakeup: { state: "next", at: EIGHT } },
    ]);
    expect(await reader().getSession(mine.ownerId, theirs.sessionId)).toBe(
      null,
    );
  });
});

describe("when a wakeup was set and who asked", () => {
  const WROTE_NINE = "2027-01-15T07:30:00.000Z";
  const WROTE_EIGHT = "2027-01-15T07:40:00.000Z";

  async function person(displayName: string): Promise<string> {
    const id = crypto.randomUUID();
    await db.insert(users).values({
      id,
      email: `${id}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName,
    });
    return id;
  }

  /** The session's first turn, asked by `actorId` as a `requesterKind`. */
  async function turnAskedBy(
    sessionId: string,
    actorId: string | null,
    requesterKind: string | null,
  ): Promise<number> {
    const [turn] = await db
      .update(turns)
      .set({ actorId, requesterKind })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)))
      .returning({ id: turns.id });
    if (turn === undefined) throw new Error("turn not found");
    return turn.id;
  }

  async function wrote(
    sessionId: string,
    attemptId: string,
    at: string,
    createdAt: string,
    turnId: number,
  ) {
    await notice(sessionId, attemptId, "wakeup_set", at, turnId);
    await db
      .update(events)
      .set({ createdAt: new Date(createdAt) })
      .where(
        and(
          eq(events.sessionId, sessionId),
          sql`${events.payload} ->> 'at' = ${at}`,
        ),
      );
  }

  const wakeupOf = async (s: { ownerId: string; sessionId: string }) => {
    const detail = await createPostgresSessionReader(db).getSession(
      s.ownerId,
      s.sessionId,
    );
    const page = await createPostgresSessionReader(db).listSessions(
      s.ownerId,
      { limit: 50 },
      { userId: null, apiKeyId: null, agentIds: [] },
    );
    expect(page.items[0]?.wakeup).toEqual(detail?.wakeup);
    return detail?.wakeup;
  };

  test("a person's turn gives the time, their id and name, no email", async () => {
    const s = await newPartitionedSession(db, "asked");
    const a = await attempt(s.sessionId, "running", "2027-01-15T07:00:00.000Z");
    const personId = await person("서윤");
    const turnId = await turnAskedBy(s.sessionId, personId, "user");
    await wrote(s.sessionId, a, NINE, WROTE_NINE, turnId);

    expect(await wakeupOf(s)).toEqual({
      state: "next",
      at: NINE,
      set_at: WROTE_NINE,
      asked_by: { user_id: personId, display_name: "서윤" },
    });
  });

  test("a routine's turn names no one", async () => {
    const s = await newPartitionedSession(db, "asked-routine");
    const a = await attempt(s.sessionId, "running", "2027-01-15T07:00:00.000Z");
    const turnId = await turnAskedBy(
      s.sessionId,
      await person("서윤"),
      "routine",
    );
    await wrote(s.sessionId, a, NINE, WROTE_NINE, turnId);

    expect(await wakeupOf(s)).toEqual({
      state: "next",
      at: NINE,
      set_at: WROTE_NINE,
      asked_by: null,
    });
  });

  test("two set in one worker give the time of the one shown", async () => {
    const s = await newPartitionedSession(db, "asked-two");
    const a = await attempt(s.sessionId, "running", "2027-01-15T07:00:00.000Z");
    const turnId = await turnAskedBy(s.sessionId, null, null);
    await wrote(s.sessionId, a, NINE, WROTE_NINE, turnId);
    await wrote(s.sessionId, a, EIGHT, WROTE_EIGHT, turnId);

    expect(await wakeupOf(s)).toEqual({
      state: "next",
      at: EIGHT,
      set_at: WROTE_EIGHT,
      asked_by: null,
    });
  });
});

describe("the first turn a new worker takes after the engine set wakeups", () => {
  const ONE =
    "The wakeup you set for 2027-01-15T08:00:00.000Z did not run: this session was restored on a new worker, and wakeups do not carry over. Set it again if you still need it.";
  const TWO =
    "The wakeups you set for 2027-01-15T08:00:00.000Z, 2027-01-15T09:00:00.000Z did not run: this session was restored on a new worker, and wakeups do not carry over. Set them again if you still need them.";

  /** Turn 1 ran on a first worker; a second one has claimed the session. */
  async function restored() {
    const s = await newPartitionedSession(db, "restored");
    const first = await attempt(
      s.sessionId,
      "exited",
      "2027-01-15T06:00:00.000Z",
    );
    await db
      .update(turns)
      .set({
        status: "completed",
        attemptId: first,
        deliveryStartedAt: new Date("2027-01-15T06:00:00.000Z"),
        startedAt: new Date("2027-01-15T06:00:00.000Z"),
        endedAt: new Date("2027-01-15T06:01:00.000Z"),
      })
      .where(and(eq(turns.sessionId, s.sessionId), eq(turns.sequence, 1)));
    const second = await attempt(
      s.sessionId,
      "running",
      "2027-01-15T07:00:00.000Z",
    );
    return { sessionId: s.sessionId, first, second };
  }

  async function queued(sessionId: string, sequence: number) {
    await client.exec("SET session_replication_role = replica");
    const [row] = await db
      .insert(turns)
      .values({
        sessionId,
        sequence,
        message: `turn ${sequence}`,
        status: "queued",
      })
      .returning();
    await client.exec("SET session_replication_role = origin");
    if (row === undefined) throw new Error("turn not written");
    return row;
  }

  async function delivered(
    turn: Awaited<ReturnType<typeof queued>>,
    redelivery = false,
  ) {
    const { message } = await deliveredTurnInput(
      db,
      { turn, attemptId: "the-new-attempt", workspaceId: null, redelivery },
      conversationSessionSourceParticipation,
    );
    // What a new worker is told ahead of an input is cut-off-input's to test.
    return message.replace(`${NEW_WORKER_LINE}\n\n`, "");
  }

  test("starts with one line naming the wakeup that never ran", async () => {
    const { sessionId, first } = await restored();
    await notice(sessionId, first, "wakeup_set", EIGHT);

    expect(await delivered(await queued(sessionId, 2))).toBe(
      `${ONE}\n\nturn 2`,
    );
  });

  test("names every wakeup still set, told dropped or not, and none that fired", async () => {
    const { sessionId, first } = await restored();
    await notice(sessionId, first, "wakeup_set", "2027-01-15T07:30:00.000Z");
    await notice(sessionId, first, "wakeup_fired", "2027-01-15T07:30:00.000Z");
    await notice(sessionId, first, "wakeup_set", EIGHT);
    await notice(sessionId, first, "wakeup_dropped", EIGHT);
    await notice(sessionId, first, "wakeup_set", NINE);

    expect(await delivered(await queued(sessionId, 2))).toBe(
      `${TWO}\n\nturn 2`,
    );
  });

  test("does not call one a later one replaced a wakeup that never ran", async () => {
    const { sessionId, first } = await restored();
    // Told dropped for a pause that was withdrawn, so set again, then replaced.
    await notice(sessionId, first, "wakeup_set", NINE);
    await notice(sessionId, first, "wakeup_dropped", NINE);
    await notice(sessionId, first, "wakeup_set", NINE);
    await notice(sessionId, first, "wakeup_set", EIGHT);

    expect(await delivered(await queued(sessionId, 2))).toBe(
      `${ONE}\n\nturn 2`,
    );
  });

  test("is said once: a redelivery says the same, the next turn of that worker nothing", async () => {
    const { sessionId, first, second } = await restored();
    await notice(sessionId, first, "wakeup_set", EIGHT);
    const two = await queued(sessionId, 2);
    expect(await delivered(two)).toBe(`${ONE}\n\nturn 2`);

    await db
      .update(turns)
      .set({
        status: "completed",
        attemptId: second,
        deliveryStartedAt: new Date("2027-01-15T07:00:00.000Z"),
      })
      .where(eq(turns.id, two.id));
    expect(await delivered(two, true)).toBe(`${ONE}\n\nturn 2`);
    expect(await delivered(await queued(sessionId, 3))).toBe("turn 3");
  });

  test("a third worker does not repeat what the second already told", async () => {
    const { sessionId, first, second } = await restored();
    await notice(sessionId, first, "wakeup_set", EIGHT);
    await notice(sessionId, second, "wakeup_set", NINE);
    const two = await queued(sessionId, 2);
    await db
      .update(turns)
      .set({
        status: "completed",
        attemptId: second,
        deliveryStartedAt: new Date("2027-01-15T07:00:00.000Z"),
      })
      .where(eq(turns.id, two.id));
    await db
      .update(attempts)
      .set({ state: "exited", endedAt: new Date("2027-01-15T07:30:00.000Z") })
      .where(eq(attempts.id, second));
    await attempt(sessionId, "running", "2027-01-15T08:00:00.000Z");

    expect(await delivered(await queued(sessionId, 3))).toBe(
      "The wakeup you set for 2027-01-15T09:00:00.000Z did not run: this session was restored on a new worker, and wakeups do not carry over. Set it again if you still need it.\n\nturn 3",
    );
  });

  test("is not said while the same worker goes on, nor when the engine before set none", async () => {
    const same = await newPartitionedSession(db, "restored");
    const only = await attempt(
      same.sessionId,
      "running",
      "2027-01-15T06:00:00.000Z",
    );
    await db
      .update(turns)
      .set({
        status: "completed",
        attemptId: only,
        deliveryStartedAt: new Date("2027-01-15T06:00:00.000Z"),
      })
      .where(and(eq(turns.sessionId, same.sessionId), eq(turns.sequence, 1)));
    await notice(same.sessionId, only, "wakeup_set", EIGHT);
    expect(await delivered(await queued(same.sessionId, 2))).toBe("turn 2");

    const { sessionId } = await restored();
    expect(await delivered(await queued(sessionId, 2))).toBe("turn 2");
  });
});
