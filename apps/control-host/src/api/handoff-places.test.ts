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
import type {
  ConversationId,
  ConversationTopicId,
  HandoffId,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  channelContexts,
  conversations,
  conversationTopics,
  createPostgresSessionShareStore,
  createPostgresSlackSourceMarkStore,
  createPostgresSurfaceBindingStore,
  type Database,
  sessionShares,
  sessions,
  slackInstallations,
  surfaceBindings,
  turns,
} from "@werft-ai/db";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { followUpTurn } from "@werft-ai/db/testing/follow-ups";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  type Caller,
  createSessionShareService,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  endLastTurn,
  type HandoffWorld,
  handIn,
  handoffRow,
  handoffSessions,
  handoffWorld,
  makeReceiverPrivate,
  passOf,
  receiverSessionOf,
  talkOf,
} from "../testing/handoffs.ts";

/**
 * Who sees work one agent handed another, by where it was handed on, and what
 * is left of it when what it came from is deleted.
 */

const TEAM = "T0HANDS";
const POST = { team_id: TEAM, channel_id: "C0HANDS", ts: "1792800000.000100" };

let client: PGlite;
let db: Database;
let world: HandoffWorld;
/** Who Slack says is in the private channel now. */
let inChannel: Set<string>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  world = await handoffWorld(db);
  inChannel = new Set();
}, 60_000);

const membership = async ({ userId }: { userId: string }) =>
  inChannel.has(userId) ? ("member" as const) : ("not_member" as const);

const policy = () =>
  databasePolicy(db, {
    channelMembers: {
      isMember: async ({ userId }) => inChannel.has(userId),
      membership,
      cachedMembership: membership,
      answerMembership: membership,
    },
  });

const service = () => handoffSessions(db, { authorization: policy() });
const pass = () => passOf(db, service()).runOnce();
const shares = () =>
  createSessionShareService({
    authorization: policy(),
    store: createPostgresSessionShareStore(db),
  });

const seen = async (sessionId: string, caller: Caller) => {
  try {
    await service().getSession(caller, sessionId);
    return true;
  } catch (error) {
    if (error instanceof SessionServiceError && error.code === "NOT_FOUND") {
      return false;
    }
    throw error;
  }
};

/** A member who may use both agents. */
async function colleague(): Promise<Caller> {
  const one = await person(db, world.workspaceId, "member");
  await joinFixtureTeam(db, world.workspaceId, idOf(one));
  return one;
}

async function placeOf(kind: "public_channel" | "private_channel" | "dm") {
  const conversationId = randomUUID();
  const channelId = `C${randomUUID().slice(0, 8).toUpperCase()}`;
  const { workspaceId } = world;
  const { agentId } = world.giver;
  if (kind === "dm") {
    await db.insert(conversations).values({
      id: conversationId,
      workspaceId,
      agentId,
      kind: "dm",
      personUserId: idOf(world.asker),
    });
    return conversationId;
  }
  const installationId = randomUUID();
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId: `A${randomUUID().slice(0, 8)}`,
    teamId: TEAM,
  });
  await db.insert(surfaceBindings).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: channelId,
    surfaceKind: kind,
    mode: "on",
    ceilingActions: ["session.read", "session.submit"],
    ceilingDisclosure: "full",
  });
  await db
    .insert(channelContexts)
    .values({ id: randomUUID(), workspaceId, teamId: TEAM, channelId });
  await db.insert(conversations).values({
    id: conversationId,
    workspaceId,
    agentId,
    kind: "channel",
    teamId: TEAM,
    channelId,
  });
  return conversationId;
}

/** A running turn of the giver's in a thread there. */
async function runningTurnIn(conversationId: string) {
  const [place] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  if (place === undefined) throw new Error("no such conversation");
  const { workspaceId, agentId, kind } = place;
  const topicId = randomUUID() as ConversationTopicId;
  await db.insert(conversationTopics).values({
    id: topicId,
    workspaceId,
    agentId,
    conversationId: place.id,
    conversationKind: kind,
  });
  const turnId = await followUpTurn(
    db,
    { workspaceId, agentId, conversationId: place.id as ConversationId },
    topicId,
  );
  return { topicId, turnId };
}

const handInConversation = async (
  conversationId: string,
  shareScope: "private" | "private_channel" | null,
  sources: unknown = null,
): Promise<HandoffId> =>
  handIn(db, world, {
    giver: {
      at: "conversation",
      conversationId,
      ...(await runningTurnIn(conversationId)),
      earlierTurnIds: [],
      sourceTs: "1700000000.000100",
      shareScope,
      sources,
      textAuthors: [],
    },
  });

describe("who sees the receiver's session", () => {
  test("one handed on in a DM is its person's alone", async () => {
    const id = await handInConversation(await placeOf("dm"), "private");
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    expect(await seen(sessionId, world.asker)).toBe(true);
    expect(await seen(sessionId, await colleague())).toBe(false);
  });

  test("one handed on in a private channel is its members' of now", async () => {
    const other = await colleague();
    inChannel = new Set([idOf(world.asker), idOf(other)]);
    const id = await handInConversation(
      await placeOf("private_channel"),
      "private_channel",
    );
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    expect(await seen(sessionId, world.asker)).toBe(true);
    expect(await seen(sessionId, other)).toBe(true);
    inChannel.delete(idOf(other));
    expect(await seen(sessionId, other)).toBe(false);
  });

  test("one handed on in a session follows that session's share, wider or narrower", async () => {
    const other = await colleague();
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    const share = (scope: "workspace" | "private") =>
      shares().setShare(world.asker, world.giverSessionId, { scope });
    await share("workspace");
    expect(await seen(world.giverSessionId, other)).toBe(true);
    expect(await seen(sessionId, other)).toBe(true);
    await share("private");
    expect(await seen(world.giverSessionId, other)).toBe(false);
    expect(await seen(sessionId, other)).toBe(false);
    expect(await seen(sessionId, world.asker)).toBe(true);
  });

  /** Work handed on in a session that a conversation there asked for. */
  async function openedFrom(kind: "public_channel" | "private_channel") {
    const conversationId = await placeOf(kind);
    await db
      .update(sessions)
      .set({ parentConversationId: conversationId })
      .where(eq(sessions.id, world.giverSessionId));
    if (kind === "private_channel") {
      await db
        .insert(sessionShares)
        .values({
          sessionId: world.giverSessionId,
          ownerId: world.workspaceId,
          workspaceId: world.workspaceId,
          scope: kind,
        })
        .onConflictDoUpdate({
          target: sessionShares.sessionId,
          set: { scope: kind },
        });
    }
    const id = await handIn(db, world);
    await pass();
    return receiverSessionOf(db, id);
  }

  test("one of a session of a public channel is seen by whoever may use both agents", async () => {
    // Outside both agents, which everyone may use.
    const other = await person(db, world.workspaceId, "member");
    const sessionId = await openedFrom("public_channel");
    expect(await seen(world.giverSessionId, other)).toBe(true);
    expect(await seen(sessionId, other)).toBe(true);
    await makeReceiverPrivate(db, world);
    expect(await seen(world.giverSessionId, other)).toBe(true);
    expect(await seen(sessionId, other)).toBe(false);
  });

  test("one of a session of a private channel is its members' of now", async () => {
    const other = await colleague();
    inChannel.add(idOf(world.asker));
    const sessionId = await openedFrom("private_channel");
    expect(await seen(sessionId, other)).toBe(false);
    inChannel.add(idOf(other));
    expect(await seen(sessionId, other)).toBe(true);
    inChannel.delete(idOf(other));
    expect(await seen(sessionId, other)).toBe(false);
  });
});

describe("what it came from is deleted", () => {
  const sources = { direct: [POST], inherited: [] };
  const deletePost = () =>
    createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: world.workspaceId,
      teamId: POST.team_id,
      channelId: POST.channel_id,
      ts: POST.ts,
      at: new Date(),
    });
  const bodies = async (id: HandoffId) =>
    (await talkOf(db, id)).map(({ body }) => body);

  test("before the session opened: nothing starts", async () => {
    const id = await handInConversation(
      await placeOf("dm"),
      "private",
      sources,
    );
    await deletePost();
    expect(await bodies(id)).toEqual([null]);
    expect((await handoffRow(db, id)).title).toBeNull();
    await pass();
    expect((await handoffRow(db, id)).endReason).toBe("source_deleted");
  });

  test("after: the session's turn carries the post, and every word written since is emptied", async () => {
    const id = await handInConversation(
      await placeOf("dm"),
      "private",
      sources,
    );
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    const [turn] = await db
      .select({ sources: turns.sources })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    expect(turn?.sources).toEqual(sources);
    await endLastTurn(db, sessionId, "completed", { result: "1,204." });
    await pass();
    expect(await bodies(id)).toEqual([
      "Add up the third quarter's sales.",
      "1,204.",
    ]);
    await deletePost();
    expect(await bodies(id)).toEqual([null, null]);
    // What else was handed on in the place keeps its words.
    const apart = await handIn(db, world);
    await deletePost();
    expect(await bodies(apart)).toEqual(["Add up the third quarter's sales."]);
  });
});

test("an emergency stop of a channel ends what its conversations and sessions handed on, and no other's", async () => {
  const [here, there] = [
    await placeOf("public_channel"),
    await placeOf("public_channel"),
  ];
  const fromHere = await handInConversation(here, null);
  const unopened = await handInConversation(here, null);
  const fromThere = await handInConversation(there, null);
  const fromSession = await handIn(db, world);
  await db
    .update(sessions)
    .set({ parentConversationId: here as never })
    .where(eq(sessions.id, world.giverSessionId));
  await db.execute(sql`UPDATE agent_handoffs
    SET next_open_at = now() + interval '1 hour' WHERE id = ${unopened}::uuid`);
  await pass();
  const admission = async (id: HandoffId) => {
    const sessionId = await receiverSessionOf(db, id);
    const [row] = await db
      .select({ state: sessions.admissionState, idle: turns.status })
      .from(sessions)
      .innerJoin(turns, eq(turns.sessionId, sessions.id))
      .where(eq(sessions.id, sessionId));
    return row;
  };

  const [binding] = await db
    .select({ id: surfaceBindings.id })
    .from(surfaceBindings)
    .innerJoin(
      conversations,
      eq(conversations.channelId, surfaceBindings.externalSurfaceId),
    )
    .where(eq(conversations.id, here));
  const stopped = await createPostgresSurfaceBindingStore(db).emergencyStop({
    principal: await person(db, world.workspaceId, "admin"),
    workspaceId: world.workspaceId,
    agentId: world.giver.agentId,
    bindingId: binding?.id ?? "",
    reason: "a leak suspected",
  });
  expect(stopped.outcome).toBe("stopped");
  const reason = async (id: HandoffId) => (await handoffRow(db, id)).endReason;
  for (const id of [fromHere, unopened, fromSession]) {
    expect(await reason(id)).toBe("giver_stopped");
  }
  // What waited there never runs, before the pass has closed the sessions.
  for (const id of [fromHere, fromSession]) {
    expect((await admission(id))?.idle).toBe("cancelled");
  }
  expect(await reason(fromThere)).toBeNull();
  expect(await admission(fromThere)).toEqual({
    state: "active",
    idle: "queued",
  });
  await pass();
  for (const id of [fromHere, fromSession]) {
    expect((await admission(id))?.state).toBe("closed");
  }
});

test("nobody changes who sees handed work by its own share", async () => {
  const id = await handIn(db, world);
  await pass();
  const sessionId = await receiverSessionOf(db, id);
  await expect(
    shares().setShare(world.asker, sessionId, { scope: "workspace" }),
  ).rejects.toMatchObject({ details: { reason_code: "handed_work" } });
});
