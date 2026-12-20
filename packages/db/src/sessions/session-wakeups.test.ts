import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import { createPostgresSessionReader } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { attempts, events, sessions, turns } from "../schema.ts";
import { newPartitionedSession, queuedSession } from "../testing/sessions.ts";
import { fixtureRelease } from "../testing/spec-pins.ts";
import { deliveredTurnInput } from "./cut-off-input.ts";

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
) {
  sequence += 1;
  await db.insert(events).values({
    sessionId,
    attemptId,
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

describe("a session list row's wakeup", () => {
  const reader = () => createPostgresSessionReader(db);

  async function listed(ownerId: string) {
    const page = await reader().listSessions(
      ownerId,
      { limit: 50 },
      { userId: null, apiKeyId: null },
    );
    return page.items.map((item) => ({ id: item.id, wakeup: item.wakeup }));
  }

  test("is null for a session whose engine set none", async () => {
    const s = await newPartitionedSession(db, "wakeup");
    await attempt(s.sessionId, "running", "2027-01-15T07:00:00.000Z");

    expect(await listed(s.ownerId)).toEqual([
      { id: s.sessionId, wakeup: null },
    ]);
  });

  test("is next with the earliest still set while its worker runs, and gone once each fired", async () => {
    const s = await newPartitionedSession(db, "wakeup");
    const a = await attempt(s.sessionId, "running", "2027-01-15T07:00:00.000Z");
    await notice(s.sessionId, a, "wakeup_set", NINE);
    await notice(s.sessionId, a, "wakeup_set", EIGHT);

    expect(await listed(s.ownerId)).toEqual([
      { id: s.sessionId, wakeup: { state: "next", at: EIGHT } },
    ]);
    const detail = await reader().getSession(s.ownerId, s.sessionId);
    expect(detail?.wakeup).toEqual({ state: "next", at: EIGHT });

    await notice(s.sessionId, a, "wakeup_fired", EIGHT);
    expect(await listed(s.ownerId)).toEqual([
      { id: s.sessionId, wakeup: { state: "next", at: NINE } },
    ]);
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
    return (
      await deliveredTurnInput(
        db,
        { turn, workspaceId: null, redelivery },
        conversationSessionSourceParticipation,
      )
    ).message;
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
    await notice(sessionId, first, "wakeup_set", NINE);
    await notice(sessionId, first, "wakeup_set", EIGHT);
    await notice(sessionId, first, "wakeup_dropped", EIGHT);

    expect(await delivered(await queued(sessionId, 2))).toBe(
      `${TWO}\n\nturn 2`,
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
