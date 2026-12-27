import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { pendingRequests, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { newKeyOwner } from "../testing/people.ts";
import { queuedSession } from "../testing/sessions.ts";
import { fixtureRelease } from "../testing/spec-pins.ts";
import { parkStanding } from "./parked-group-waits.ts";

let client: PGlite;
let db: Database;
let sessionId: string;
let turnId: number;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  const principal = await newKeyOwner(db);
  sessionId = await queuedSession(db, {
    principal,
    agentReleaseId: await fixtureRelease(db),
  });
  const [turn] = await db
    .update(turns)
    .set({ status: "interrupted", endedAt: new Date() })
    .where(eq(turns.sessionId, sessionId))
    .returning({ id: turns.id });
  turnId = turn?.id as number;
  await paused("awaiting_input");
}, 60_000);

const paused = (
  pauseReason: "awaiting_input" | null,
  admissionState: "active" | "pausing" | "paused" = "paused",
) =>
  db
    .update(sessions)
    .set({ admissionState, pauseReason })
    .where(eq(sessions.id, sessionId));

const at = (ms: number) => new Date(Date.now() + ms);

/** A request the park left open; with `over`, as it stands by now. */
const parked = (over: Partial<typeof pendingRequests.$inferInsert> = {}) =>
  db.insert(pendingRequests).values({
    requestId: `req_${randomUUID()}`,
    sessionId,
    turnId,
    attemptId: "attempt-1",
    kind: "permission",
    payload: { kind: "permission" },
    inputHash: "a".repeat(64),
    parkedAt: at(-60_000),
    expiresAt: at(60_000),
    ...over,
  });
const LAPSED = { expiresAt: at(-1_000) };

async function standing() {
  const [row] = rowsOf<{ park: string | null }>(
    await db.execute(
      sql`SELECT ${parkStanding("s")} AS park FROM sessions s WHERE s.id = ${sessionId}`,
    ),
  );
  return row?.park;
}

test.each<[string, () => Promise<unknown>, string | null]>([
  ["nothing was asked", async () => {}, null],
  [
    "a request is asked by a turn that runs",
    () => parked({ parkedAt: null }),
    null,
  ],
  ["a request can be answered", () => parked(), "open"],
  ["its time went by", () => parked(LAPSED), "lapsed"],
  [
    "a pass settled it as expired",
    () =>
      parked({
        settledOutcome: "expired",
        settledAt: at(0),
        resolvedAt: at(0),
      }),
    "lapsed",
  ],
  [
    "one went by and another can be answered",
    () => Promise.all([parked(LAPSED), parked()]),
    "open",
  ],
  [
    "one went by and another was answered",
    () =>
      Promise.all([
        parked(LAPSED),
        parked({ ...LAPSED, answeredAt: at(-5_000), resolvedAt: at(-5_000) }),
      ]),
    "open",
  ],
  [
    "its turn was cancelled",
    () => parked({ settledOutcome: "cancelled", settledAt: at(0) }),
    null,
  ],
  [
    "its time went by in a session that runs, which carries it on by itself",
    () => Promise.all([parked(LAPSED), paused(null, "active")]),
    "open",
  ],
  [
    "its time went by in a session a person paused",
    () => Promise.all([parked(LAPSED), paused(null)]),
    "open",
  ],
  [
    "its time went by in a session not paused yet",
    () => Promise.all([parked(LAPSED), paused("awaiting_input", "pausing")]),
    "open",
  ],
])("the parked turns of a session where %s", async (_, make, park) => {
  await make();
  expect(await standing()).toBe(park as string);
});

test("a turn carried on is parked no more", async () => {
  await parked();
  const [parkedTurn] = await db
    .select()
    .from(turns)
    .where(eq(turns.id, turnId));
  const { id: _, ...row } = parkedTurn as typeof turns.$inferSelect;
  const [next] = await db
    .insert(turns)
    .values({ ...row, sequence: row.sequence + 1, status: "queued" })
    .returning({ id: turns.id });
  await db
    .insert(schema.turnContinuations)
    .values({ turnId: next?.id as number, parkedTurnId: turnId });
  expect(await standing()).toBeNull();
});
