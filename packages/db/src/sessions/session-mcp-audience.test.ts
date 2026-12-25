import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type TextAuthor,
  UNKNOWN_AUTHOR,
  unnamedInsideAuthor,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresWorkspaceMcpEgressStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  apiKeys,
  attempts,
  memberTeamMembers,
  pendingRequests,
  queueMessages,
  receipts,
  sessionLinks,
  sessionShares,
  sessions,
  surfaceBindings,
  turns,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import {
  fixtureTeam,
  holdFixtureTeam,
  joinFixtureTeam,
} from "../testing/fixture-team.ts";
import { conversationTurnOf } from "../testing/memory-scenes.ts";
import { idOf, person, teamPerson } from "../testing/people.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import { queuedSession } from "../testing/sessions.ts";

// What the egress reads to choose whose connection a session's call uses: the
// agent's own connection, and the channels or share the session's answers
// are seen through.

let client: PGlite;
let db: Database;
let world: RoutineWorld;
let serverId: string;
/** Of the agent's managing team: whoever asked, unless a test says. */
let insider: string;
const attempt = randomUUID();

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
  serverId = randomUUID();
  const url = "https://tracker.example.com/mcp";
  await db
    .update(agents)
    .set({ managingTeamId: await fixtureTeam(db, world.workspaceId) })
    .where(eq(agents.id, world.agentId));
  await db.insert(workspaceMcpServers).values({
    id: serverId,
    workspaceId: world.workspaceId,
    name: "tracker",
    url,
    authKind: "oauth",
    oauth: {} as never,
    acceptedAuthKinds: ["bearer", "oauth"],
    toolDefault: "allow_all",
    tools: [{ name: "create", description: null }],
  });
  await connect("workspace", 1);
  await db
    .update(sessions)
    .set({
      workspaceId: world.workspaceId,
      workspaceMcpStart: {
        servers: [
          {
            id: serverId,
            name: "tracker",
            url,
            tools: ["mcp__tracker__create"],
          },
        ],
      },
    })
    .where(eq(sessions.id, world.sessionId));
  insider = await teamPerson(db, world.workspaceId);
  await turn(1, { status: "running", ...asked(insider) });
}, 60_000);

afterEach(async () => {
  await client.close();
});

const agentSubject = () => `agent:${world.agentId}`;

async function connect(subject: string, generation: number) {
  await db.insert(workspaceMcpConnections).values({
    serverId,
    subject,
    authKind: subject === "workspace" ? null : "bearer",
    state: "active",
    generation,
    connectedAt: new Date(),
  });
}

async function state() {
  const read = await createPostgresWorkspaceMcpEgressStore(db).sessionState({
    sessionId: world.sessionId,
    attemptId: attempt,
    server: "tracker",
  });
  if (read === null) throw new Error("no state");
  return read;
}

const setChannel = (set: Partial<typeof surfaceBindings.$inferInsert>) =>
  db
    .update(surfaceBindings)
    .set(set)
    .where(eq(surfaceBindings.agentId, world.agentId));

const everyPublicChannel = () =>
  db
    .update(agents)
    .set({ agentAccountPublicChannels: true })
    .where(eq(agents.id, world.agentId));

const switchOf = async () => {
  const { audience } = await state();
  if (audience?.kind !== "channels") throw new Error("not in a channel");
  return audience.channels.map((channel) => channel.agentAccount);
};

const asked = (userId: string) => ({
  requesterKind: "user",
  requesterId: userId,
  requesterAuth: null,
});
const agentsOwn = () => ({
  requesterKind: "agent",
  requesterId: world.agentId,
  requesterAuth: null,
});

/** The session's turn at `sequence`, of the attempt unless told. */
async function turn(
  sequence: number,
  set: Partial<typeof turns.$inferInsert>,
): Promise<void> {
  const values = {
    status: "completed",
    attemptId: attempt,
    startedAt: new Date(),
    textAuthors: [],
    ...set,
  };
  await db
    .insert(turns)
    .values({
      sessionId: world.sessionId,
      sequence,
      message: `turn ${sequence}`,
      ...values,
    })
    .onConflictDoUpdate({
      target: [turns.sessionId, turns.sequence],
      set: values,
    });
}

/** `userId` answers what the turn at `sequence` asked. */
async function answer(sequence: number, userId: string) {
  const [of] = await db
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, sequence)),
    );
  if (of === undefined) throw new Error("no turn asked");
  await db.insert(pendingRequests).values({
    requestId: randomUUID(),
    sessionId: world.sessionId,
    turnId: of.id,
    attemptId: attempt,
    kind: "question",
    payload: { kind: "question", questions: [] },
    inputHash: "hash",
    expiresAt: new Date(),
    answeredAt: new Date(),
    answeredByKind: "member",
    answeredBy: { actor_user_id: userId },
    answerSurface: "web",
    answerDecisionId: randomUUID(),
  });
}

/** A member of the workspace who is on no team. */
const outsider = async () =>
  idOf(await person(db, world.workspaceId, "member"));

const leaveTeam = (userId: string) =>
  db.delete(memberTeamMembers).where(eq(memberTeamMembers.userId, userId));

/** From here on the test is of another session of the agent, in no channel. */
async function inNewSession() {
  const [session] = await db
    .select({
      ownerId: sessions.ownerId,
      agentReleaseId: sessions.agentReleaseId,
      workspaceMcpStart: sessions.workspaceMcpStart,
    })
    .from(sessions)
    .where(eq(sessions.id, world.sessionId));
  if (!session?.agentReleaseId) throw new Error("no session");
  const { ownerId, agentReleaseId, workspaceMcpStart } = session;
  const sessionId = await queuedSession(db, {
    principal: { ownerId },
    agentReleaseId,
  });
  await db
    .update(sessions)
    .set({ workspaceId: world.workspaceId, workspaceMcpStart })
    .where(eq(sessions.id, sessionId));
  world = { ...world, sessionId };
}

/** The session answers in no channel. */
const leaveSlack = () =>
  db
    .update(sessionLinks)
    .set({ revokedAt: new Date() })
    .where(eq(sessionLinks.sessionId, world.sessionId));

async function share(scope: string) {
  const [session] = await db
    .select({ ownerId: sessions.ownerId })
    .from(sessions)
    .where(eq(sessions.id, world.sessionId));
  if (session === undefined) throw new Error("no session");
  await db
    .insert(sessionShares)
    .values({
      sessionId: world.sessionId,
      ownerId: session.ownerId,
      workspaceId: world.workspaceId,
      scope,
    })
    .onConflictDoUpdate({ target: sessionShares.sessionId, set: { scope } });
}

describe("the agent's own connection", () => {
  test("is read beside the workspace's; none, or one never finished, reads as none and no audience is read", async () => {
    expect(await state()).toMatchObject({
      connection: { state: "active", generation: 1 },
      authKind: "oauth",
      agentConnection: null,
      audience: null,
    });
    await connect(agentSubject(), 4);
    expect(await state()).toMatchObject({
      connection: { state: "active", generation: 1 },
      agentConnection: { state: "active", generation: 4, authKind: "bearer" },
      audience: { kind: "channels" },
    });
    await db
      .update(workspaceMcpConnections)
      .set({ state: "none" })
      .where(eq(workspaceMcpConnections.subject, agentSubject()));
    expect((await state()).agentConnection).toBeNull();
  });

  test("another agent's or a person's is never read", async () => {
    await connect(`agent:${randomUUID()}`, 5);
    await connect(`user:${randomUUID()}`, 6);
    expect((await state()).agentConnection).toBeNull();
  });
});

describe("a session's channels", () => {
  beforeEach(() => connect(agentSubject(), 4));

  test("read off until an admin turns the channel on, and paused once a guest was seen", async () => {
    expect(await switchOf()).toEqual(["off"]);
    await setChannel({ agentAccount: true });
    expect((await state()).audience).toEqual({
      kind: "channels",
      routine: false,
      channels: [
        {
          installationId: world.installationId,
          channelId: "C1",
          agentAccount: "on",
        },
      ],
    });
    await setChannel({ agentAccountGuestPausedAt: new Date() });
    expect(await switchOf()).toEqual(["paused"]);
  });

  test("the agent's every public channel turns on a public channel no one set, not a private one or one turned off", async () => {
    await everyPublicChannel();
    expect(await switchOf()).toEqual(["on"]);
    await setChannel({ surfaceKind: "private_channel" });
    expect(await switchOf()).toEqual(["off"]);
    await setChannel({ surfaceKind: "public_channel", agentAccount: false });
    expect(await switchOf()).toEqual(["off"]);
  });

  test("a channel shared with another organization, or one the agent was taken out of, reads off however it is set", async () => {
    await everyPublicChannel();
    await setChannel({ externalShared: true });
    expect(await switchOf()).toEqual(["off"]);
    await setChannel({ externalShared: false, agentAccount: true });
    expect(await switchOf()).toEqual(["on"]);
    await setChannel({ status: "revoked", revokedAt: new Date() });
    expect(await switchOf()).toEqual(["off"]);
  });

  test("count over the session's own share while it is shown to all who read there, whoever asked", async () => {
    await turn(1, asked(await outsider()));
    for (const scope of ["workspace", "private_channel"]) {
      await share(scope);
      expect((await state()).audience?.kind).toBe("channels");
    }
  });

  test("a direct message is none of them: its session, seen by its owner alone, is personal while everyone whose words its turns take in is inside the agent", async () => {
    await setChannel({
      surfaceKind: "dm",
      externalSurfaceId: null,
      home: false,
    });
    await db
      .update(sessionLinks)
      .set({ channelId: "D1" })
      .where(eq(sessionLinks.sessionId, world.sessionId));
    await share("private");
    expect((await state()).audience).toEqual({ kind: "personal" });
    // A team is never left empty.
    await teamPerson(db, world.workspaceId);
    await leaveTeam(insider);
    expect((await state()).audience).toEqual({ kind: "wide_web" });
    await joinFixtureTeam(db, world.workspaceId, insider);
    expect((await state()).audience).toEqual({ kind: "personal" });
  });

  test("only those it still answers in choose the account, from the next call on; one it left still says who read there", async () => {
    await setChannel({
      agentAccount: true,
      externalShared: false,
      externalSharedAt: new Date(),
    });
    expect(await switchOf()).toEqual(["on"]);
    await leaveSlack();
    expect(await state()).toMatchObject({
      audience: { kind: "team_web" },
      place: "internal",
    });
    await db
      .update(sessionLinks)
      .set({ revokedAt: null })
      .where(eq(sessionLinks.sessionId, world.sessionId));
    expect(await switchOf()).toEqual(["on"]);
    await leaveSlack();
    await setChannel({ externalShared: true });
    expect(await state()).toMatchObject({
      audience: { kind: "team_web" },
      place: "external",
    });
  });

  test("its parent conversation's is one of them until the session is shown to fewer people or left it", async () => {
    await setChannel({ agentAccount: true });
    const { workspaceId, agentId, sessionId } = world;
    const { scope } = await conversationTurnOf(
      db,
      { workspaceId, agentId, userId: insider },
      { teamId: "T1", channelId: "C1" },
    );
    await db
      .update(sessions)
      .set({ parentConversationId: scope.conversation_id })
      .where(eq(sessions.id, sessionId));
    await leaveSlack();
    // Whoever may use the agent still reads it, being a public channel's; of
    // any other kind, they do not.
    expect((await state()).audience).toEqual({ kind: "wide_web" });
    await setChannel({ surfaceKind: "private_channel" });
    expect((await state()).audience).toEqual({ kind: "team_web" });
    await setChannel({ surfaceKind: "public_channel" });
    await db.delete(sessionLinks).where(eq(sessionLinks.sessionId, sessionId));
    expect(await switchOf()).toEqual(["on"]);
    await share("private");
    expect((await state()).audience).toEqual({ kind: "personal" });
  });

  for (const agentAccount of [false, true]) {
    test(`one it left, turned ${agentAccount ? "on" : "off"}, is not asked: the session's share is`, async () => {
      await setChannel({ agentAccount });
      for (const [scope, kind] of [
        ["private", "personal"],
        ["people", "wide_web"],
        ["team", "wide_web"],
      ] as const) {
        await share(scope);
        expect((await state()).audience).toEqual({ kind });
      }
      await leaveSlack();
      await share("private");
      expect((await state()).audience).toEqual({ kind: "personal" });
    });
  }
});

describe("a session in no channel", () => {
  beforeEach(async () => {
    await connect(agentSubject(), 4);
    await leaveSlack();
  });

  const seen = async () => (await state()).audience;

  for (const [scope, kind] of [
    ["private", "personal"],
    ["workspace", "team_web"],
  ] as const) {
    describe(`shown to ${scope}, is ${kind} only while everyone whose words its turns take in is inside the agent`, () => {
      beforeEach(() => share(scope));
      const inside = async () => {
        expect(await seen()).toEqual({ kind });
      };
      const notAll = async () => {
        expect(await seen()).toEqual({ kind: "wide_web" });
      };

      test("whoever asked, now and at every call", async () => {
        await inside();
        // A team is never left empty.
        await teamPerson(db, world.workspaceId);
        await leaveTeam(insider);
        await notAll();
        await joinFixtureTeam(db, world.workspaceId, insider);
        await inside();
      });

      test("whoever asked an earlier turn of the attempt, and not one of another", async () => {
        const someone = asked(await outsider());
        await turn(1, someone);
        await turn(2, { status: "running", ...asked(insider) });
        await notAll();
        await turn(1, { attemptId: randomUUID(), ...someone });
        await inside();
      });

      test("whoever wrote what a turn was given, and nobody known is not inside", async () => {
        const authors: [TextAuthor, boolean][] = [
          [{ kind: "user", id: insider }, true],
          [{ kind: "user", id: await outsider() }, false],
          [{ kind: "agent", id: world.agentId }, true],
          [UNKNOWN_AUTHOR, false],
        ];
        for (const [author, all] of authors) {
          await turn(1, { ...asked(insider), textAuthors: [author] });
          await (all ? inside() : notAll());
        }
      });

      test("a writer known to be of the workspace but not by name is not known to be inside, beside others who are", async () => {
        const named: TextAuthor = { kind: "user", id: insider };
        await turn(1, { ...asked(insider), textAuthors: [named] });
        await inside();
        await turn(1, {
          ...asked(insider),
          textAuthors: [named, unnamedInsideAuthor("T1")],
        });
        await notAll();
      });

      test("whoever answered what it asked", async () => {
        await answer(1, insider);
        await inside();
        await answer(1, await outsider());
        await notAll();
      });

      test("whoever asked the cut-off turn it takes up again, on an earlier attempt", async () => {
        const attemptId = randomUUID();
        await turn(1, { attemptId, ...asked(await outsider()) });
        await turn(2, {
          status: "running",
          ...asked(insider),
          prependedTurn: 1,
          prependSkipReason: "continuation",
        });
        await notAll();
        await turn(1, { attemptId, ...asked(insider) });
        await inside();
      });

      test("everyone before a turn that went on by itself, and not before a person's", async () => {
        const attemptId = randomUUID();
        await turn(1, { attemptId, ...asked(await outsider()) });
        await turn(2, { attemptId, ...asked(insider) });
        await turn(3, { status: "running", ...agentsOwn() });
        await notAll();
        await turn(1, { attemptId, ...asked(insider) });
        await inside();
        await turn(1, { attemptId, ...asked(await outsider()) });
        await turn(3, { status: "running", ...asked(insider) });
        await inside();
      });

      test("whoever a wait or a follow-up woke it for", async () => {
        const someone = await outsider();
        for (const by of [
          { method: "wait", wait_id: randomUUID() },
          { method: "follow_up", follow_up_id: randomUUID() },
        ]) {
          const wokenFor = (userId: string) => ({
            status: "running",
            ...agentsOwn(),
            requesterAuth: {
              ...by,
              root: {
                requester_kind: "user",
                requester_id: userId,
                requester_auth: null,
                via: [],
              },
            },
          });
          await turn(1, wokenFor(insider));
          await inside();
          await turn(1, wokenFor(someone));
          await notAll();
        }
      });

      test("nobody known to have asked is not everyone", async () => {
        await turn(1, { status: "running", ...agentsOwn() });
        await notAll();
      });

      test("a key counts as its maker, and one without a maker as nobody known", async () => {
        for (const [maker, all] of [
          [insider, true],
          [await outsider(), false],
          [null, false],
        ] as const) {
          const id = randomUUID();
          await db.insert(apiKeys).values({
            id,
            keyHash: Buffer.from(id),
            ownerId: world.workspaceId,
            ...(maker === null
              ? { kind: "operator" }
              : {
                  kind: "personal",
                  workspaceId: world.workspaceId,
                  createdByUserId: maker,
                }),
          });
          await turn(1, { requesterKind: "api_key", requesterId: id });
          await (all ? inside() : notAll());
        }
      });

      test("a routine's run is the agent's own, until someone not inside joins in", async () => {
        await turn(1, {
          status: "running",
          requesterKind: "routine",
          requesterId: randomUUID(),
        });
        expect(await seen()).toEqual({ kind: "team_web" });
        await answer(1, await outsider());
        await notAll();
      });

      test("whoever joined in on a routine's run, for every turn it goes on with, and not for its run in a new session", async () => {
        const routine = {
          requesterKind: "routine",
          requesterId: randomUUID(),
          requesterAuth: null,
        };
        const woken = {
          ...agentsOwn(),
          requesterAuth: {
            method: "wait",
            wait_id: randomUUID(),
            root: {
              requester_kind: "routine",
              requester_id: routine.requesterId,
              requester_auth: null,
              via: [],
            },
          },
        };
        await turn(1, { attemptId: randomUUID(), ...routine });
        for (const next of [agentsOwn(), woken, routine]) {
          await turn(2, { status: "running", ...next });
          expect(await seen()).toEqual({ kind: "team_web" });
        }
        await answer(1, await outsider());
        for (const next of [agentsOwn(), woken, routine]) {
          await turn(2, { status: "running", ...next });
          await notAll();
        }
        await inNewSession();
        await share(scope);
        await turn(1, { status: "running", ...routine });
        expect(await seen()).toEqual({ kind: "team_web" });
      });

      test("before its attempt's first turn, of the turn it takes next", async () => {
        const waiting = { status: "queued", attemptId: null, startedAt: null };
        await turn(1, { ...waiting, ...asked(insider) });
        await db.delete(queueMessages);
        await notAll();
        const [next] = await db
          .select({ id: turns.id })
          .from(turns)
          .where(eq(turns.sessionId, world.sessionId));
        if (next === undefined) throw new Error("no turn");
        await db.insert(queueMessages).values({
          sessionId: world.sessionId,
          turnId: next.id,
          kind: "message",
          payload: {},
        });
        await inside();
        await turn(1, { ...waiting, ...asked(await outsider()) });
        await notAll();
      });
    });
  }

  test("shared with the workspace, or never shared, is the team's while a real team manages the agent", async () => {
    expect(await seen()).toEqual({ kind: "team_web" });
    await share("workspace");
    expect(await seen()).toEqual({ kind: "team_web" });
    await holdFixtureTeam(db, world.workspaceId);
    expect(await seen()).toEqual({ kind: "wide_web" });
  });

  test("seen by its owner alone is personal; by named people or teams, or a private channel's members, wide", async () => {
    await share("private");
    expect(await seen()).toEqual({ kind: "personal" });
    for (const scope of ["people", "team", "private_channel"]) {
      await share(scope);
      expect(await seen()).toEqual({ kind: "wide_web" });
    }
  });
});

test("a call on the agent's connection is recorded while that connection stands, whatever the workspace's does", async () => {
  await connect(agentSubject(), 4);
  const attemptId = randomUUID();
  const [session] = await db
    .select({
      leaseEpoch: sessions.leaseEpoch,
      executionGeneration: sessions.executionGeneration,
      authRevision: sessions.authRevision,
    })
    .from(sessions)
    .where(eq(sessions.id, world.sessionId));
  if (session === undefined) throw new Error("no session");
  await db.insert(attempts).values({
    id: attemptId,
    sessionId: world.sessionId,
    executionId: `exec-${attemptId}`,
    ...session,
    state: "running",
    leaseExpiresAt: new Date(Date.now() + 3_600_000),
  });
  const read = await state();
  const call = async (generation: number) => {
    const id = randomUUID();
    const outcome = await createPostgresWorkspaceMcpEgressStore(db).recordCall({
      id,
      ownerId: read.ownerId,
      sessionId: world.sessionId,
      turnId: null,
      actor: null,
      result: {
        attempt_id: attemptId,
        agent_id: world.agentId,
        release_id: read.releaseId,
        server_id: "tracker",
        workspace_server_id: serverId,
        connection_generation: generation,
        connection_owner: "agent",
        connection_auth_kind: "bearer",
        tool: "create",
      },
    });
    return { id, outcome };
  };
  // The workspace's generation is not the agent's.
  expect((await call(1)).outcome).toBe("reconnected");
  await db
    .update(workspaceMcpConnections)
    .set({ state: "none" })
    .where(
      and(
        eq(workspaceMcpConnections.serverId, serverId),
        eq(workspaceMcpConnections.subject, "workspace"),
      ),
    );
  const sent = await call(4);
  expect(sent.outcome).toBe("recorded");
  const [row] = await db
    .select({ result: receipts.result })
    .from(receipts)
    .where(eq(receipts.id, sent.id));
  expect(row?.result).toMatchObject({
    connection_owner: "agent",
    connection_auth_kind: "bearer",
    connection_generation: 4,
  });
});
