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
import type { HandoffId } from "@werft-ai/contracts";
import {
  conversations,
  createPostgresSessionShareStore,
  createPostgresSlackSourceMarkStore,
  createPostgresSurfaceBindingStore,
  type Database,
  sessionShares,
  sessions,
  surfaceBindings,
  turns,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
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
  handInThread,
  PLACE_TEAM,
  placeOf as placeIn,
} from "../testing/handoff-places.ts";
import {
  endLastTurn,
  type HandoffWorld,
  handIn,
  handoffRow,
  handoffSessions,
  handoffWorld,
  joinTeamOf,
  makeReceiverPrivate,
  passOf,
  receiverSessionOf,
  talkOf,
} from "../testing/handoffs.ts";

/**
 * Who sees work one agent handed another, by where it was handed on, here and
 * in a release that knows no handoffs, and what is left of it when what it
 * came from is deleted.
 */

const POST = {
  team_id: PLACE_TEAM,
  channel_id: "C0HANDS",
  ts: "1792800000.000100",
};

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

const placeOf = (kind: Parameters<typeof placeIn>[2]) =>
  placeIn(db, world, kind);
const handInConversation = (
  conversationId: string,
  shareScope: Parameters<typeof handInThread>[3],
  sources: unknown = null,
) => handInThread(db, world, conversationId, shareScope, sources);

/** Work handed on in a session that a conversation there asked for. */
async function handInSessionOf(
  kind: "public_channel" | "private_channel" | "dm",
) {
  await db
    .update(sessions)
    .set({ parentConversationId: await placeOf(kind) })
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
  return handIn(db, world);
}

const handInPrivateChannel = {
  session: () => handInSessionOf("private_channel"),
  thread: async () =>
    handInConversation(await placeOf("private_channel"), "private_channel"),
};

describe("who sees the receiver's session", () => {
  test("one handed on in a DM is its person's alone", async () => {
    const id = await handInConversation(await placeOf("dm"), "private");
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    expect(await seen(sessionId, world.asker)).toBe(true);
    expect(await seen(sessionId, await colleague())).toBe(false);
  });

  test.each(["session", "thread"] as const)(
    "[보안] one handed on in a %s of a private channel is its members' of now, however public the channel is later",
    async (from) => {
      const other = await colleague();
      inChannel.add(idOf(world.asker));
      const id = await handInPrivateChannel[from]();
      await pass();
      const sessionId = await receiverSessionOf(db, id);
      const listed = async (caller: Caller) =>
        (await service().listSessions(caller, { limit: 50 })).items.some(
          ({ id }) => id === sessionId,
        );
      const follows = async () => {
        inChannel.delete(idOf(other));
        expect(await seen(sessionId, other)).toBe(false);
        expect(await listed(other)).toBe(false);
        inChannel.add(idOf(other));
        for (const one of [other, world.asker]) {
          expect(await seen(sessionId, one)).toBe(true);
          expect(await listed(one)).toBe(true);
        }
      };
      await follows();
      await db.update(surfaceBindings).set({ surfaceKind: "public_channel" });
      await follows();
    },
  );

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

  test("one of a session of a public channel is seen by whoever may use both agents", async () => {
    // Outside both agents, which everyone may use.
    const other = await person(db, world.workspaceId, "member");
    const id = await handInSessionOf("public_channel");
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    expect(await seen(world.giverSessionId, other)).toBe(true);
    expect(await seen(sessionId, other)).toBe(true);
    await makeReceiverPrivate(db, world);
    expect(await seen(world.giverSessionId, other)).toBe(true);
    expect(await seen(sessionId, other)).toBe(false);
  });

  test("whoever sees one is told why nobody writes in it, and nobody else that it is there", async () => {
    const other = await colleague();
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    const refused = async (scope: "workspace" | "private") => {
      await shares().setShare(world.asker, world.giverSessionId, { scope });
      return service()
        .appendMessage(other, sessionId, {
          idempotencyKey: randomUUID(),
          body: { message: "Leave out the north.", mode: "enqueue" },
        })
        .catch((error) => error);
    };
    expect(await refused("workspace")).toMatchObject({
      details: { reason_code: "handed_work" },
    });
    expect(await refused("private")).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("[보안] a release that knows no handoffs", () => {
  const handInSharedAs = async (scope: "workspace" | "private") => {
    await shares().setShare(world.asker, world.giverSessionId, { scope });
    return handIn(db, world);
  };
  /**
   * Handed on in each place, whether one who may use both agents sees it, and
   * the share it is read with.
   */
  const places = {
    "a session of its asker's alone": [
      () => handInSharedAs("private"),
      false,
      "workspace",
    ],
    "a session of the workspace's": [
      () => handInSharedAs("workspace"),
      true,
      "workspace",
    ],
    "a session of a public channel": [
      () => handInSessionOf("public_channel"),
      true,
      "workspace",
    ],
    "a session of a private channel": [
      handInPrivateChannel.session,
      true,
      "private_channel",
    ],
    "a session of a direct message": [
      () => handInSessionOf("dm"),
      false,
      "private",
    ],
    "a direct message": [
      async () => handInConversation(await placeOf("dm"), "private"),
      false,
      "private",
    ],
    "a thread of a public channel": [
      async () => handInConversation(await placeOf("public_channel"), null),
      true,
      "workspace",
    ],
    "a thread of a private channel": [
      handInPrivateChannel.thread,
      true,
      "private_channel",
    ],
  } as const;
  type Place = keyof typeof places;

  /** What each of three sees: the asker, one of both agents, one of the giver alone. */
  async function handedIn(place: Place) {
    const insider = await colleague();
    const outsider = await colleague();
    await makeReceiverPrivate(db, world);
    for (const one of [world.asker, insider]) {
      await joinTeamOf(db, world, world.receiver.agentId, one);
    }
    inChannel = new Set([world.asker, insider, outsider].map(idOf));
    const id = await places[place][0]();
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    return {
      sessionId,
      seenBy: async () => ({
        asker: await seen(sessionId, world.asker),
        insider: await seen(sessionId, insider),
        outsider: await seen(sessionId, outsider),
        scope: (await shares().getShare(world.asker, sessionId)).scope,
      }),
    };
  }

  test.each(Object.keys(places) as Place[])(
    "shows work of %s to the one who asked alone, and this one as before once it is back",
    async (place) => {
      const { sessionId, seenBy } = await handedIn(place);
      const [, insider, scope] = places[place];
      const here = { asker: true, insider, outsider: false, scope };
      expect(await seenBy()).toEqual(here);

      const share = async () =>
        (
          await db
            .select({ scope: sessionShares.scope })
            .from(sessionShares)
            .where(eq(sessionShares.sessionId, sessionId))
        ).map(({ scope }) => scope);
      expect(await share()).toEqual(["private"]);
      const own = {
        handedByAgentId: sessions.handedByAgentId,
        handedFromSessionId: sessions.handedFromSessionId,
        handedShareScope: sessions.handedShareScope,
      };
      const [kept] = await db
        .select(own)
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      if (kept === undefined) throw new Error("the session is not there");
      const set = (columns: typeof kept) =>
        db.update(sessions).set(columns).where(eq(sessions.id, sessionId));
      // As one that reads none of the new columns finds the session.
      await set({
        handedByAgentId: null,
        handedFromSessionId: null,
        handedShareScope: null,
      });
      expect(await seenBy()).toEqual({
        asker: true,
        insider: false,
        outsider: false,
        scope: "private",
      });

      await set(kept);
      for (const scope of ["workspace", "private_channel"] as const) {
        await db
          .update(sessionShares)
          .set({ scope })
          .where(eq(sessionShares.sessionId, sessionId));
        expect(await seenBy()).toEqual(here);
      }
    },
  );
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
    principal: await person(db, world.workspaceId, "owner"),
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
