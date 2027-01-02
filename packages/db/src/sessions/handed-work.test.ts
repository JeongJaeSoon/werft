import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { HandoffId, SessionId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresHandoffStore } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentHandoffs, agents, handoffMessages, sessions } from "../schema.ts";
import { slackSessionPurgeParticipation } from "../surface/session-purge-participation.ts";
import { slackSessionPlaceParticipation } from "../surface/session-slack-place.ts";
import { idOf } from "../testing/people.ts";
import { queuedSession } from "../testing/sessions.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import { type WaitWorld, waitWorld } from "../testing/waits.ts";
import { memoryNow } from "./memory-turns.ts";
import { nextTurnOf } from "./next-turn.ts";
import { createPostgresSessionForks } from "./session-forks.ts";

// What a session that does another agent's work may not do that the same
// session of the same person may: each reads the two side by side.

let client: PGlite;
let db: Database;
let world: WaitWorld;
let own: SessionId;
let handed: SessionId;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

const session = async () =>
  (await queuedSession(db, {
    principal: world.asker,
    agentReleaseId: world.releaseId,
  })) as SessionId;

beforeEach(async () => {
  world = await waitWorld(db);
  await db
    .update(agents)
    .set({ memoryAccess: "read_write" })
    .where(eq(agents.id, world.agentId));
  own = await session();
  handed = await session();
  await db
    .update(sessions)
    .set({ handedByAgentId: randomUUID() })
    .where(eq(sessions.id, handed));
}, 60_000);

test("it is given no memory, and does not say that it saves any", async () => {
  const memory = async (sessionId: string) => {
    const next = await nextTurnOf(db, sessionId);
    if (next === null) throw new Error("no turn waits");
    const { access, read, write, saving } = await memoryNow(
      db,
      next,
      slackSessionPlaceParticipation,
    );
    return { access, reads: read.length > 0, writes: write !== null, saving };
  };
  expect(await memory(own)).toEqual({
    access: "read_write",
    reads: true,
    writes: true,
    saving: "here",
  });
  expect(await memory(handed)).toEqual({
    access: "off",
    reads: false,
    writes: false,
    saving: "nowhere",
  });
});

test("no session is forked from it", async () => {
  const fork = async (sourceSessionId: string) =>
    (
      await createPostgresSessionForks(db).request({
        asker: { ownerId: world.workspaceId, userId: idOf(world.asker) },
        principal: world.asker,
        firstInput: "go on from there",
        requestKey: randomUUID(),
        sourceSessionId,
      })
    ).outcome;
  expect(await fork(own)).toBe("no_checkpoint");
  expect(await fork(handed)).toBe("handed_work");
});

test("purging either side's session empties what the two wrote, and no other's", async () => {
  const store = createPostgresHandoffStore(db, {
    goesOn: () => sql<boolean>`false`,
    endWaits: async () => {},
    placeOf: slackSessionPlaceParticipation.place,
    takeWords: async () => {},
    tellUnconfirmed: async () => {},
    tellBudget: async () => {},
    tellGaveUp: async () => {},
    conversationTurnRuns: async () => false,
    answersNotForAll: async () => new Set(),
    onError: (_, error) => {
      throw error;
    },
    onUnread: (_, error) => {
      throw error;
    },
  });
  const { workspaceId } = world;
  const receiver = await releaseAgent(
    db,
    await makeFixtureRelease(db, { workspaceId }),
  );
  const handFrom = async (sessionId: SessionId) => {
    const made = await store.hand({
      workspaceId,
      giverAgentId: world.agentId,
      receiverAgentId: receiver.agentId,
      giver: { at: "session", sessionId, turnSequence: 1 },
      asker: { userId: idOf(world.asker), auth: null },
      personWroteAt: new Date(0),
      toldChannels: null,
      title: "The numbers",
      request: { text: "Add them up.", key: "call" },
    });
    if (made.outcome !== "handed") throw new Error(made.outcome);
    return made.id;
  };
  const gone = await handFrom(own);
  const stays = await handFrom(await session());
  const post = { team_id: "T1", channel_id: "C1", ts: "1793000000.000001" };
  const ASKED = [
    { ...post, text: "Have them added up." },
    { ...post, ts: "1793000000.000002" },
  ];
  await db.update(agentHandoffs).set({ askedPosts: ASKED });
  await slackSessionPurgeParticipation.clear(db, {
    sessionId: own,
    turnIds: [],
  });
  const wordsOf = async (id: HandoffId) =>
    (
      await db
        .select({
          title: agentHandoffs.title,
          asked: agentHandoffs.askedPosts,
          body: handoffMessages.body,
        })
        .from(agentHandoffs)
        .innerJoin(
          handoffMessages,
          eq(handoffMessages.handoffId, agentHandoffs.id),
        )
        .where(eq(agentHandoffs.id, id))
    )[0];
  expect(await wordsOf(gone)).toEqual({ title: null, asked: null, body: null });
  expect(await wordsOf(stays)).toEqual({
    title: "The numbers",
    asked: ASKED,
    body: "Add them up.",
  });
});
