// What a session told of a package update writes to the agent on the other side
// of a handoff: whichever way the words go, who takes them is closed to guests.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { HandoffId, SessionId } from "@werft-ai/contracts";
import {
  createPostgresWorkReadStore,
  type Database,
  sessions,
  turns,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  ANSWER_HANDOFF_TOOL,
  ASK_GIVER_TOOL,
  DECLINE_HANDOFF_TOOL,
  READ_HANDOFFS_TOOL,
  UPDATE_NOT_SAVED,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  callTool,
  endLastTurn,
  type HandoffWorld,
  handIn,
  handoffWorld,
  passOf,
  receiverSessionOf,
} from "../testing/handoffs.ts";

let client: PGlite;
let db: Database;
let world: HandoffWorld;
/** A session that updates a repository's packages. */
let update: SessionId;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

beforeEach(async () => {
  world = await handoffWorld(db);
  update = await sessionOf(world.receiver.agentId);
  const repositoryId = `app-${randomUUID()}`;
  await db.insert(schema.catalogRepositories).values({
    id: repositoryId,
    owner: "acme",
    name: repositoryId,
    url: `https://example.invalid/acme/${repositoryId}.git`,
    branch: "main",
    authKind: "none",
    source: "console",
  });
  await db
    .insert(schema.packageUpdateSessions)
    .values({ sessionId: update, repositoryId });
  await closed(update, []);
});

async function sessionOf(agentId: string): Promise<SessionId> {
  const { session_id } = await world.sessions.createSession(world.asker, {
    idempotencyKey: randomUUID(),
    body: { agent_id: agentId, message: "Something else." },
  });
  return session_id as SessionId;
}

/** Closed to guests, and told what was said in `channels`. */
const closed = (sessionId: SessionId, channels: string[]) =>
  db
    .update(sessions)
    .set({ closedToGuests: true, toldChannelIds: channels })
    .where(eq(sessions.id, sessionId));

/** Has the running turn of the session read of the work `of`. */
async function reads(sessionId: SessionId, of = update) {
  const attemptId = `attempt-${randomUUID()}`;
  const [last] = await db
    .select({ id: turns.id })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(desc(turns.sequence))
    .limit(1);
  await db
    .update(turns)
    .set({ status: "running", attemptId, startedAt: new Date() })
    .where(eq(turns.id, last?.id ?? 0));
  const kept = await createPostgresWorkReadStore(db).keepForSession(
    { sessionId, attemptId },
    [{ id: of, channels: [], sources: [], staysPrivate: false }],
  );
  expect(kept).toBe(true);
}

const markOf = async (sessionId: SessionId) => {
  const [row] = await db
    .select({ closed: sessions.closedToGuests, told: sessions.toldChannelIds })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return [row?.closed, row?.told];
};
const CLOSED = [true, []];
const OPEN = [false, null];

const pass = () => passOf(db, world.sessions).runOnce();
const call = (sessionId: SessionId, name: string, args = {}) =>
  callTool(db, world, sessionId, name, args);

/** Work handed on whose giver's turn is over, and the session that does it. */
async function working(): Promise<{ id: HandoffId; receiver: SessionId }> {
  const id = await handIn(db, world);
  await pass();
  await endLastTurn(db, world.giverSessionId, "completed", { result: "Sent." });
  return { id, receiver: await receiverSessionOf(db, id) };
}

test.each([
  ["what came of it", null, {}],
  ["a question", ASK_GIVER_TOOL, { question: "Is 2.3.0 the one?" }],
  ["a refusal", DECLINE_HANDOFF_TOOL, { reason: "2.3.0 is still held." }],
])(
  "[보안] %s closes the session that takes it to guests, once the one that wrote it was told of a package update",
  async (_, tool, args) => {
    const { receiver } = await working();
    await reads(receiver);
    if (tool !== null) {
      expect((await call(receiver, tool, args)).isError).toBe(false);
    }
    await endLastTurn(db, receiver, "completed", { result: "2.3.0 is held." });
    expect(await markOf(world.giverSessionId)).toEqual(OPEN);
    await pass();
    expect(await markOf(world.giverSessionId)).toEqual(CLOSED);
    // And what is told of that session in turn.
    const next = await sessionOf(world.giver.agentId);
    await reads(next, world.giverSessionId);
    expect(await markOf(next)).toEqual(CLOSED);
  },
);

test("[보안] whether it closes is asked of the session as the words are handed over: of a request and of an answer", async () => {
  const id = await handIn(db, world);
  await reads(world.giverSessionId);
  await pass();
  const receiver = await receiverSessionOf(db, id);
  expect(await markOf(receiver)).toEqual(CLOSED);

  world = await handoffWorld(db);
  const { id: asking, receiver: asker } = await working();
  await call(asker, ASK_GIVER_TOOL, { question: "Which one?" });
  await endLastTurn(db, asker, "completed", { result: "I asked." });
  await pass();
  const answer = { handoff_id: asking, answer: "2.3.0." };
  expect(
    (await call(world.giverSessionId, ANSWER_HANDOFF_TOOL, answer)).isError,
  ).toBe(false);
  await reads(world.giverSessionId);
  expect(await markOf(asker)).toEqual(OPEN);
  await pass();
  expect(await markOf(asker)).toEqual(CLOSED);
});

test("[보안] reading again what the other agent wrote closes the session that reads it, a list that shows none of it does not", async () => {
  const { id, receiver } = await working();
  await endLastTurn(db, receiver, "completed", { result: "2.3.0 is held." });
  await pass();
  await reads(receiver);
  // The agent has a memory, and its session a folder guests may read.
  await db
    .update(schema.agents)
    .set({ memoryAccess: "read_write" })
    .where(eq(schema.agents.id, world.giver.agentId));
  const share = { scope: "workspace" as const };
  await db
    .insert(schema.sessionShares)
    .values({
      ...share,
      sessionId: world.giverSessionId,
      ownerId: world.workspaceId,
      workspaceId: world.workspaceId,
    })
    .onConflictDoUpdate({ target: schema.sessionShares.sessionId, set: share });
  await db
    .update(turns)
    .set({ memoryAccess: "off" })
    .where(eq(turns.sessionId, world.giverSessionId));
  const listed = await call(world.giverSessionId, READ_HANDOFFS_TOOL);
  expect(listed.text).not.toContain(UPDATE_NOT_SAVED);
  expect(await markOf(world.giverSessionId)).toEqual(OPEN);
  const read = await call(world.giverSessionId, READ_HANDOFFS_TOOL, {
    handoff_id: id,
  });
  expect(read.text).toContain("2.3.0 is held.");
  expect(read.text).toContain(UPDATE_NOT_SAVED);
  expect(await markOf(world.giverSessionId)).toEqual(CLOSED);
});

test("what a session closed for another channel's work writes back leaves the one that takes it as it was", async () => {
  const { receiver } = await working();
  await closed(receiver, ["C0OTHER"]);
  await endLastTurn(db, receiver, "completed", { result: "It came to 412." });
  await pass();
  expect(await markOf(world.giverSessionId)).toEqual(OPEN);
});

test("[보안] one told of another channel's work and of a package update closes it all the same", async () => {
  const { receiver } = await working();
  await closed(receiver, ["C0OTHER"]);
  await reads(receiver);
  await endLastTurn(db, receiver, "completed", { result: "2.3.0 is held." });
  await pass();
  expect(await markOf(world.giverSessionId)).toEqual([true, ["C0OTHER"]]);
});
