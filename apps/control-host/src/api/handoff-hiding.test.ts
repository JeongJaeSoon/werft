import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { HandoffId, SessionId } from "@werft-ai/contracts";
import { type Database, sessionShares, sessions, turns } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { person } from "@werft-ai/db/testing/people";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  endLastTurn,
  type HandoffWorld,
  handIn,
  handoffRow,
  handoffWorld,
  hiddenNow,
  hidingBy,
  lookAgain,
  passOf,
  receiverSessionOf,
} from "../testing/handoffs.ts";

/** What an owner's hiding of a session does to the work it handed on. */

let client: PGlite;
let db: Database;
let world: HandoffWorld;
let hiding: ReturnType<typeof hidingBy>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  world = await handoffWorld(db);
  const admin = await person(db, world.workspaceId, "owner");
  hiding = hidingBy(db, world.workspaceId, admin);
}, 60_000);

const pass = async () => {
  await lookAgain(db);
  await passOf(db, world.sessions).runOnce();
};

const stands = async (id: HandoffId) => {
  const { state, endReason } = await handoffRow(db, id);
  return endReason === null ? state : `${state}: ${endReason}`;
};

const admissionOf = async (sessionId: string) => {
  const [session] = await db
    .select({ admission: sessions.admissionState })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return session?.admission;
};

const turnsIn = (sessionId: string) =>
  db.$count(turns, eq(turns.sessionId, sessionId));

/** Work the turn of `giver`, over by now, handed on, and its session. */
async function working(giver = world.giverSessionId) {
  const id = await handIn(db, { ...world, giverSessionId: giver });
  await endLastTurn(db, giver, "completed", { result: "I asked." });
  await pass();
  return { id, sessionId: await receiverSessionOf(db, id) };
}

/** Another session of the asker's, forked from the giver's. */
async function copyOfGiver(): Promise<SessionId> {
  const { session_id } = await world.sessions.createSession(world.asker, {
    idempotencyKey: randomUUID(),
    body: { agent_id: world.giver.agentId, message: "Try it another way." },
  });
  const id = session_id as SessionId;
  await db
    .update(sessions)
    .set({
      forkedFromSessionId: world.giverSessionId,
      forkedFromRevision: 1,
    })
    .where(eq(sessions.id, id));
  return id;
}

describe("[보안] an owner hides a conversation that handed work on", () => {
  test("the work ends, its session is hidden with it, and nothing goes on once it is restored", async () => {
    const { id, sessionId } = await working();
    const hiddenId = await hiding.hide(world.giverSessionId);
    expect(await stands(id)).toBe("ended: giver_stopped");
    expect(await hiddenNow(db, sessionId)).toBe(true);

    await pass();
    await pass();
    expect(await admissionOf(sessionId)).toBe("closed");
    await hiding.restore(hiddenId);
    await pass();
    expect(await hiddenNow(db, sessionId)).toBe(false);
    expect(await turnsIn(world.giverSessionId)).toBe(1);
  });

  test("found by the session that does the work, it is the same conversation", async () => {
    const { sessionId } = await working();
    await hiding.hide(sessionId);
    expect(await hiddenNow(db, world.giverSessionId)).toBe(true);
    expect(await hiddenNow(db, sessionId)).toBe(true);
  });

  test("work not begun opens no session", async () => {
    const id = await handIn(db, world);
    await hiding.hide(world.giverSessionId);
    await pass();
    expect(await stands(id)).toBe("ended: giver_stopped");
    expect((await handoffRow(db, id)).receiverSessionId).toBeNull();
  });

  test("an answer that had come back and was not told yet starts no turn", async () => {
    const { id, sessionId } = await working();
    await endLastTurn(db, sessionId, "completed", { result: "It is 950." });
    const hiddenId = await hiding.hide(world.giverSessionId);
    await pass();
    await hiding.restore(hiddenId);
    await pass();
    expect(await stands(id)).toBe("ended: giver_stopped");
    expect(await turnsIn(world.giverSessionId)).toBe(1);
  });

  test.each([
    ["everybody sees", "workspace", true],
    ["its person alone sees", "private", false],
  ] as const)(
    "the work of a copy %s goes, or stays, with the copy",
    async (_, scope, goes) => {
      const copy = await copyOfGiver();
      const { id, sessionId } = await working(copy);
      await db
        .insert(sessionShares)
        .values({
          sessionId: copy,
          ownerId: world.workspaceId,
          workspaceId: world.workspaceId,
          scope,
        })
        .onConflictDoUpdate({
          target: sessionShares.sessionId,
          set: { scope },
        });
      await hiding.hide(world.giverSessionId);
      expect(await hiddenNow(db, copy)).toBe(goes);
      expect(await hiddenNow(db, sessionId)).toBe(goes);
      expect(await stands(id)).toBe(goes ? "ended: giver_stopped" : "working");
    },
  );
});
