import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { GITHUB_LINK_TENANT, GOOGLE_DRIVE_MCP } from "@werft-ai/contracts";
import {
  createDocumentPlaces,
  createMcpConnectionChoice,
  type TextAuthor,
  UNKNOWN_AUTHOR,
  unnamedInsideAuthor,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { captureWorkspaceMcpStart } from "../extensions/index.ts";
import {
  createPostgresSessionToolsStore,
  createPostgresWorkspaceMcpEgressStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentMcpServerSettings,
  agents,
  apiKeys,
  attempts,
  githubMentions,
  linkedAccounts,
  memberships,
  memberTeamMembers,
  memberTeams,
  pendingRequests,
  queueMessages,
  receipts,
  sessionLinks,
  sessionShares,
  sessions,
  slackChannelMemberCache,
  slackPeopleKinds,
  slackPeopleReads,
  surfaceBindings,
  turns,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import { slackSessionPlaceParticipation } from "../surface/session-slack-place.ts";
import {
  fixtureTeam,
  joinFixtureTeam,
  managedAllAlong,
} from "../testing/fixture-team.ts";
import { conversationTurnOf } from "../testing/memory-scenes.ts";
import { idOf, person, teamPerson } from "../testing/people.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import { queuedSession } from "../testing/sessions.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";
import { nextMcpTurn } from "./session-mcp-audience.ts";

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

const personal = (insideAgent: boolean) =>
  ({ kind: "personal", insideAgent }) as const;
const team = (insideAgent: boolean) =>
  ({ kind: "team_web", insideAgent }) as const;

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
  const { place } = await state();
  if (place?.kind !== "channels") throw new Error("not in a channel");
  return place.channels.map((channel) => channel.agentAccount);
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

async function share(scope: string, sessionId = world.sessionId) {
  const [session] = await db
    .select({ ownerId: sessions.ownerId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (session === undefined) throw new Error("no session");
  await db
    .insert(sessionShares)
    .values({
      sessionId,
      ownerId: session.ownerId,
      workspaceId: world.workspaceId,
      scope,
    })
    .onConflictDoUpdate({ target: sessionShares.sessionId, set: { scope } });
}

describe("the agent's own connection", () => {
  test("is read beside the workspace's; none, or one never finished, reads as none and no place is read", async () => {
    expect(await state()).toMatchObject({
      connection: { state: "active", generation: 1 },
      authKind: "oauth",
      agentConnection: null,
      place: null,
    });
    await connect(agentSubject(), 4);
    expect(await state()).toMatchObject({
      connection: { state: "active", generation: 1 },
      agentConnection: { state: "active", generation: 4, authKind: "bearer" },
      place: { kind: "channels" },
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

test("a new spreadsheet goes to the folder of the account the channel uses, and stays a file once the channel is private", async () => {
  const { url } = GOOGLE_DRIVE_MCP;
  const tools = ["mcp__tracker__create_file"];
  await db
    .update(workspaceMcpServers)
    .set({ url, tools: [{ name: "create_file", description: null }] });
  await db
    .update(sessions)
    .set({
      workspaceMcpStart: {
        servers: [{ id: serverId, name: "tracker", url, tools }],
      },
    })
    .where(eq(sessions.id, world.sessionId));
  const places = createDocumentPlaces({
    store: createPostgresWorkspaceMcpEgressStore(db),
    tools: async () => ({ refused: null, shared: false }),
    absent: { driveOn: async () => false, absentDrive: async () => null },
    chosen: createMcpConnectionChoice({}),
    folderOf: async (_workspace, server, subject) => ({
      folder: {
        id: `${server === serverId ? "" : "another "}${subject.kind}`,
        name: "Sales",
        shared_drive: true,
        writable: true,
        readers: null,
      },
      outside: null,
    }),
    personWords: async () => [],
  });
  const place = async () =>
    (
      await places.placeOf(
        { sessionId: world.sessionId, attemptId: attempt },
        "not_said",
      )
    )?.place;
  await setChannel({ surfaceKind: "public_channel" });
  expect(await place()).toMatchObject({
    in: "folder",
    folder: { id: "workspace" },
  });
  await setChannel({ surfaceKind: "private_channel" });
  expect(await place()).toEqual({ in: "file", why: "nothing_said" });
  await setChannel({ surfaceKind: "public_channel" });
  await db
    .update(workspaceMcpConnections)
    .set({ state: "needs_reauth", reauthReason: "invalid_grant" })
    .where(eq(workspaceMcpConnections.serverId, serverId));
  expect(await place()).toEqual({
    in: "file",
    why: { signInAgain: "workspace" },
  });
  expect(await places.serverOf(randomUUID())).toBeNull();
});

describe("what was said of a document's place", () => {
  const session = () => ({ sessionId: world.sessionId, attemptId: attempt });
  const store = () => createPostgresWorkspaceMcpEgressStore(db);

  test("is kept once each, of the turn that runs", async () => {
    await turn(2, { status: "completed" });
    for (const asked of ["google", "folder", "google"] as const)
      await store().noteDocumentAsk(session(), asked);
    expect((await store().documentAsks(session())).sort()).toEqual([
      "folder",
      "google",
    ]);
    const kept = await db
      .select({ sequence: turns.sequence, asks: turns.documentAsks })
      .from(turns)
      .where(eq(turns.sessionId, world.sessionId))
      .orderBy(turns.sequence);
    expect(kept).toEqual([
      { sequence: 1, asks: ["google", "folder"] },
      { sequence: 2, asks: null },
    ]);
  });

  test("holds while the work goes on, and not for another message or attempt", async () => {
    await store().noteDocumentAsk(session(), "google");
    await turn(1, { status: "completed" });
    await turn(2, { status: "running", askedSequence: 1 });
    expect(await store().documentAsks(session())).toEqual(["google"]);
    expect(
      await store().documentAsks({ ...session(), attemptId: randomUUID() }),
    ).toEqual([]);
    await turn(2, { status: "completed", askedSequence: 1 });
    await turn(3, { status: "running" });
    expect(await store().documentAsks(session())).toEqual([]);
  });
});

describe("a session's channels", () => {
  beforeEach(() => connect(agentSubject(), 4));

  test("read off until an owner turns the channel on, and paused once a guest was seen", async () => {
    expect(await switchOf()).toEqual(["off"]);
    await setChannel({ agentAccount: true });
    expect((await state()).place).toEqual({
      kind: "channels",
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
      expect((await state()).place?.kind).toBe("channels");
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
    expect((await state()).place).toEqual(personal(true));
    // A team is never left empty.
    await teamPerson(db, world.workspaceId);
    await leaveTeam(insider);
    expect((await state()).place).toEqual(personal(false));
    await joinFixtureTeam(db, world.workspaceId, insider);
    expect((await state()).place).toEqual(personal(true));
  });

  test("only those it still answers in choose the account, from the next call on; one it left still decides on tools", async () => {
    const tools = () =>
      createPostgresSessionToolsStore(db).placeOf({
        sessionId: world.sessionId,
      });
    await setChannel({
      agentAccount: true,
      externalShared: false,
      externalSharedAt: new Date(),
    });
    expect(await switchOf()).toEqual(["on"]);
    await leaveSlack();
    expect((await state()).place).toEqual(team(true));
    expect(await tools()).toBe("open");
    await db
      .update(sessionLinks)
      .set({ revokedAt: null })
      .where(eq(sessionLinks.sessionId, world.sessionId));
    expect(await switchOf()).toEqual(["on"]);
    await leaveSlack();
    await setChannel({ externalShared: true });
    expect((await state()).place).toEqual(team(true));
    expect(await tools()).toBe("workspace_off");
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
    expect((await state()).place).toEqual({ kind: "wide_web" });
    await setChannel({ surfaceKind: "private_channel" });
    expect((await state()).place).toEqual(team(true));
    await setChannel({ surfaceKind: "public_channel" });
    await db.delete(sessionLinks).where(eq(sessionLinks.sessionId, sessionId));
    expect(await switchOf()).toEqual(["on"]);
    await share("private");
    expect((await state()).place).toEqual(personal(true));
  });

  for (const agentAccount of [false, true]) {
    test(`one it left, turned ${agentAccount ? "on" : "off"}, is not asked: the session's share is`, async () => {
      await setChannel({ agentAccount });
      for (const [scope, place] of [
        ["private", personal(true)],
        ["people", { kind: "wide_web" }],
        ["team", { kind: "wide_web" }],
      ] as const) {
        await share(scope);
        expect((await state()).place).toEqual(place);
      }
      await leaveSlack();
      await share("private");
      expect((await state()).place).toEqual(personal(true));
    });
  }
});

describe("a session in no channel", () => {
  beforeEach(async () => {
    await connect(agentSubject(), 4);
    await leaveSlack();
  });

  const seen = async () => (await state()).place;

  for (const [scope, whileInside, else_] of [
    ["private", personal(true), personal(false)],
    ["workspace", team(true), team(false)],
  ] as const) {
    describe(`shown to ${scope}, lets the agent's account be used only while everyone whose words its turns take in is inside the agent`, () => {
      beforeEach(() => share(scope));
      const inside = async () => {
        expect(await seen()).toEqual(whileInside);
      };
      const notAll = async () => {
        expect(await seen()).toMatchObject(else_);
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
        // Who asks now may start one of their own that it is used in.
        expect(await seen()).toEqual({ ...else_, todo: "new_session" });
        await turn(1, { attemptId: randomUUID(), ...someone });
        await inside();
        await turn(2, { status: "running", ...someone });
        expect(await seen()).toEqual(else_);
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
        await inside();
        expect((await state()).askedBy).toBe("routine");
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
          await inside();
        }
        await answer(1, await outsider());
        for (const next of [agentsOwn(), woken, routine]) {
          await turn(2, { status: "running", ...next });
          await notAll();
        }
        await inNewSession();
        await share(scope);
        await turn(1, { status: "running", ...routine });
        await inside();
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

  const startedBy = (
    set: Pick<
      Partial<typeof sessions.$inferInsert>,
      "createdByUserId" | "createdByApiKeyId"
    >,
    sessionId = world.sessionId,
  ) => db.update(sessions).set(set).where(eq(sessions.id, sessionId));

  const another = { todo: "new_session", outsiderReads: true } as const;
  for (const [scope, whileInside, notInside] of [
    ["private", personal(true), personal(false)],
    ["workspace", team(true), team(false)],
  ] as const) {
    const else_ = { ...notInside, ...another };
    describe(`shown to ${scope}, lets the agent's account be used only while whoever started it is inside the agent, whoever asks now`, () => {
      beforeEach(() => share(scope));

      test("a person, now and at every call", async () => {
        const starter = await outsider();
        await startedBy({ createdByUserId: insider });
        expect(await seen()).toEqual(whileInside);
        await startedBy({ createdByUserId: starter });
        expect(await seen()).toEqual(else_);
        await joinFixtureTeam(db, world.workspaceId, starter);
        expect(await seen()).toEqual(whileInside);
        await leaveTeam(starter);
        expect(await seen()).toEqual(else_);
        // Gone from the workspace, they read it no more.
        await db.delete(memberships).where(eq(memberships.userId, starter));
        expect(await seen()).toEqual({ ...notInside, todo: "new_session" });
      });

      test("a routine's run in it too", async () => {
        await turn(1, {
          status: "running",
          requesterKind: "routine",
          requesterId: randomUUID(),
        });
        await startedBy({ createdByUserId: insider });
        expect(await seen()).toEqual(whileInside);
        await startedBy({ createdByUserId: await outsider() });
        expect(await seen()).toEqual(else_);
      });

      test("a key counts as its maker, and one without a maker as not inside", async () => {
        for (const [maker, inside] of [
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
          await startedBy({ createdByApiKeyId: id });
          await turn(1, { status: "running", ...asked(insider) });
          expect(await seen()).toEqual(inside ? whileInside : else_);
          // Asked with that key itself, it is the key that is to be another.
          await turn(1, {
            status: "running",
            requesterKind: "api_key",
            requesterId: id,
          });
          expect(await seen()).toEqual(
            inside ? whileInside : { ...notInside, todo: "new_key" },
          );
        }
      });

      test("work handed on, by whoever started what it was handed on from", async () => {
        const giver = world.sessionId;
        await inNewSession();
        await db
          .update(sessions)
          .set({
            handedByAgentId: world.agentId,
            handedFromSessionId: giver,
            handedShareScope: scope,
          })
          .where(eq(sessions.id, world.sessionId));
        await turn(1, { status: "running", ...asked(insider) });
        await startedBy({ createdByUserId: insider }, giver);
        expect(await seen()).toEqual(whileInside);
        await startedBy({ createdByUserId: await outsider() }, giver);
        expect(await seen()).toEqual(else_);
      });
    });
  }

  describe("work another agent handed on", () => {
    let giver: { sessionId: string; teamId: string };

    // The giving agent's team: the insider, and whoever a test adds.
    beforeEach(async () => {
      const teamId = randomUUID();
      await db
        .insert(memberTeams)
        .values({ id: teamId, workspaceId: world.workspaceId, name: "Giving" });
      giver = { sessionId: world.sessionId, teamId };
      await joinGiving(insider);
      const by = await releaseAgent(
        db,
        await makeFixtureRelease(db, { workspaceId: world.workspaceId }),
      );
      await managedAllAlong(db, by.agentId, teamId);
      await inNewSession();
      await db
        .update(sessions)
        .set({
          handedByAgentId: by.agentId,
          handedFromSessionId: giver.sessionId,
        })
        .where(eq(sessions.id, world.sessionId));
      await turn(1, { status: "running", ...asked(insider) });
      await startedBy({ createdByUserId: insider }, giver.sessionId);
    });

    const joinGiving = (userId: string) =>
      db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId: world.workspaceId,
        teamId: giver.teamId,
        userId,
        role: "manager",
      });
    const handedFrom = async (scope: "private" | "workspace") => {
      await share(scope, giver.sessionId);
      await db
        .update(sessions)
        .set({ handedShareScope: scope })
        .where(eq(sessions.id, world.sessionId));
    };

    test("is the team's only while everyone on the giving agent's is inside this one", async () => {
      await handedFrom("workspace");
      expect(await seen()).toEqual(team(true));
      const other = await outsider();
      await joinGiving(other);
      expect(await seen()).toEqual({ kind: "wide_web" });
      await joinFixtureTeam(db, world.workspaceId, other);
      expect(await seen()).toEqual(team(true));
    });

    test("is seen by who started what it was handed on from, who is to be inside this agent and not only the giving one", async () => {
      await handedFrom("private");
      expect(await seen()).toEqual(personal(true));
      const starter = await outsider();
      await joinGiving(starter);
      await startedBy({ createdByUserId: starter }, giver.sessionId);
      expect(await seen()).toEqual({ ...personal(false), ...another });
      await joinFixtureTeam(db, world.workspaceId, starter);
      expect(await seen()).toEqual(personal(true));
    });
  });

  test("opened to a team that managed the agent before is wide, until it is opened to the present one", async () => {
    const manage = (managingTeamId: string) =>
      db
        .update(agents)
        .set({ managingTeamId })
        .where(eq(agents.id, world.agentId));
    await share("workspace");
    expect(await seen()).toEqual(team(true));
    const next = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: next, workspaceId: world.workspaceId, name: "Next" });
    await db.insert(memberTeamMembers).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      teamId: next,
      userId: insider,
      role: "manager",
    });
    await manage(next);
    expect(await seen()).toEqual({ kind: "wide_web", ...another });
    await db
      .update(sessionShares)
      .set({ revision: 1, updatedAt: new Date(Date.now() + 1_000) })
      .where(eq(sessionShares.sessionId, world.sessionId));
    expect(await seen()).toEqual(team(true));
  });

  test("shared with the workspace, or never shared, is the team's", async () => {
    expect(await seen()).toEqual(team(true));
    await share("workspace");
    expect(await seen()).toEqual(team(true));
  });

  test("seen by its owner alone is personal; by named people or teams, or a private channel's members, wide", async () => {
    await share("private");
    expect(await seen()).toEqual(personal(true));
    for (const scope of ["people", "team", "private_channel"]) {
      await share(scope);
      expect(await seen()).toEqual({ kind: "wide_web" });
    }
  });
});

describe("who a turn was asked by, from outside", () => {
  const AUTHOR = 41;

  beforeEach(() => connect(agentSubject(), 4));

  const from = async () => (await state()).askedFromOutside;

  async function madeBy(maker: string | null) {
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
    return { requesterKind: "api_key", requesterId: id, requesterAuth: null };
  }

  /** A turn of the agent's that goes on for one comment on GitHub. */
  async function commented() {
    const id = randomUUID();
    await db.insert(githubMentions).values({
      id,
      workspaceId: world.workspaceId,
      githubRepositoryId: 77,
      repositoryId: "sample-app",
      number: 7,
      source: "comment",
      commentId: 1,
      authorId: AUTHOR,
      authorLogin: "mina",
      state: "working",
      agentId: world.agentId,
      sessionId: world.sessionId,
      turnSequence: 1,
    });
    return {
      ...agentsOwn(),
      requesterAuth: {
        method: "github_mention",
        mention_id: id,
        root: {
          requester_kind: "agent",
          requester_id: world.agentId,
          requester_auth: null,
          mention_id: id,
          via: [],
        },
      },
    };
  }
  const linksGitHub = (userId: string) =>
    db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      userId,
      provider: "github",
      externalTenant: GITHUB_LINK_TENANT,
      externalUserId: String(AUTHOR),
      verifiedVia: "github_oauth",
      verifiedAt: new Date(),
    });

  test("a person, a routine, and the agent for a person, are not", async () => {
    expect(await from()).toBeNull();
    await turn(1, asked(await outsider()));
    expect(await from()).toBeNull();
    await turn(1, { requesterKind: "routine", requesterId: randomUUID() });
    expect(await from()).toBeNull();
  });

  test("a key goes by its maker, as they are now", async () => {
    await turn(1, await madeBy(null));
    expect(await from()).toBe("key");
    const maker = await outsider();
    await turn(1, await madeBy(maker));
    expect(await from()).toBe("key");
    await joinFixtureTeam(db, world.workspaceId, maker);
    expect(await from()).toBeNull();
    // A team is never left empty.
    await leaveTeam(maker);
    expect(await from()).toBe("key");
  });

  test("a comment goes by whoever linked the GitHub account it was written with", async () => {
    await turn(1, await commented());
    expect(await from()).toBe("comment");
    const writer = await outsider();
    await linksGitHub(writer);
    expect(await from()).toBe("comment");
    await joinFixtureTeam(db, world.workspaceId, writer);
    expect(await from()).toBeNull();
    await db.delete(linkedAccounts).where(eq(linkedAccounts.userId, writer));
    expect(await from()).toBe("comment");
  });

  test("is judged of the turn that runs, on one worker or the next, and of the one cut off that it takes up", async () => {
    const key = await madeBy(await outsider());
    await turn(1, key);
    await turn(2, { status: "running", ...asked(insider) });
    expect(await from()).toBeNull();
    await turn(2, { status: "running", ...key });
    await turn(1, asked(insider));
    expect(await from()).toBe("key");
    await turn(1, { attemptId: randomUUID(), ...key });
    await turn(2, { status: "running", ...asked(insider) });
    expect(await from()).toBeNull();
    await turn(2, {
      status: "running",
      ...asked(insider),
      prependedTurn: 1,
      prependSkipReason: "continuation",
    });
    expect(await from()).toBe("key");
  });

  test("with no turn to tell by is not known", async () => {
    await db.delete(queueMessages);
    await db.delete(turns).where(eq(turns.sessionId, world.sessionId));
    expect(await from()).toBe("unknown");
  });

  test("in a channel turned on, a key is to be another", async () => {
    const todo = async () => (await state()).place?.todo;
    await setChannel({ agentAccount: true });
    await turn(1, await madeBy(insider));
    expect(await todo()).toBeUndefined();
    await turn(1, await madeBy(await outsider()));
    expect(await todo()).toBe("new_key");
    await setChannel({ agentAccount: false });
    expect(await todo()).toBeUndefined();
  });
});

describe("the tools the session's next turn is listed", () => {
  const OWN = ["mcp__tracker__look", "mcp__tracker__merge"];
  const SHARED = ["mcp__tracker__create"];

  beforeEach(async () => {
    await connect(agentSubject(), 4);
    await list(["look", "merge"]);
    await db.delete(queueMessages);
    await waits(asked(insider));
  });

  /** What the server lists to the agent's own connection. */
  const list = (names: string[], generation = 4) =>
    db
      .update(workspaceMcpConnections)
      .set({
        toolList: {
          tools: names.map((name) => ({
            name,
            description: null,
            readOnly: name === "look",
          })),
          skipped: 0,
          unlistable: null,
          incomplete: null,
          generation,
          readAt: new Date().toISOString(),
        },
      })
      .where(eq(workspaceMcpConnections.subject, agentSubject()));

  /** The session's next turn, asked by `by`. */
  async function waits(by: Partial<typeof turns.$inferInsert>) {
    await turn(1, {
      status: "queued",
      attemptId: null,
      startedAt: null,
      ...by,
    });
    const [next] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, world.sessionId));
    if (next === undefined) throw new Error("no turn");
    await db.delete(queueMessages);
    await db.insert(queueMessages).values({
      sessionId: world.sessionId,
      turnId: next.id,
      kind: "message",
      payload: {},
    });
  }

  /** The tools by server the next turn starts with, null for no server. */
  async function listed() {
    const [session] = await db
      .select({
        id: sessions.id,
        parentConversationId: sessions.parentConversationId,
        createdByUserId: sessions.createdByUserId,
        releaseId: sessions.agentReleaseId,
      })
      .from(sessions)
      .where(eq(sessions.id, world.sessionId));
    if (!session?.releaseId) throw new Error("no session");
    const start = await captureWorkspaceMcpStart(
      db,
      session.releaseId,
      false,
      nextMcpTurn(db, slackSessionPlaceParticipation, session),
    );
    return start?.servers.map(({ tools }) => tools) ?? null;
  }

  /** The channel's members, as Slack last said: `kind` beside a member. */
  async function reads(kind: "member" | "guest") {
    const { installationId } = world;
    await setChannel({
      agentAccount: true,
      externalShared: false,
      externalSharedAt: new Date(),
    });
    await db.insert(slackChannelMemberCache).values({
      installationId,
      channelId: "C1",
      memberIds: ["U1", "U2"],
      fetchedAt: new Date(),
    });
    await db.insert(slackPeopleKinds).values([
      { installationId, slackUserId: "U1", kind: "member", seenAt: new Date() },
      { installationId, slackUserId: "U2", kind, seenAt: new Date() },
    ]);
    await db
      .insert(slackPeopleReads)
      .values({ installationId, readAt: new Date() });
  }

  const withoutWorkspaces = () =>
    db
      .delete(workspaceMcpConnections)
      .where(eq(workspaceMcpConnections.subject, "workspace"));

  test("in a channel turned on that only members read are the agent's account's, the workspace's connected or not", async () => {
    await reads("member");
    expect(await listed()).toEqual([OWN]);
    await withoutWorkspaces();
    expect(await listed()).toEqual([OWN]);
  });

  for (const [place, set] of [
    ["turned off", () => setChannel({ agentAccount: false })],
    ["turned on, a guest in it", () => reads("guest")],
    [
      "turned on, whose members nobody has heard",
      () => setChannel({ agentAccount: true }),
    ],
  ] as const) {
    test(`in a channel ${place}, are the workspace's account's, and none without it`, async () => {
      await set();
      expect(await listed()).toEqual([SHARED]);
      await withoutWorkspaces();
      expect(await listed()).toBeNull();
    });
  }

  test("in no channel go by who sees the session and whose words the turn takes in", async () => {
    await leaveSlack();
    const other = await outsider();
    for (const [scope, by, tools] of [
      ["workspace", insider, OWN],
      ["workspace", other, SHARED],
      ["team", insider, SHARED],
      ["private", insider, OWN],
      ["private", other, SHARED],
    ] as const) {
      await share(scope);
      await waits(asked(by));
      expect(await listed()).toEqual([tools]);
    }
  });

  test("in a routine's turn of its owner's session are the agent's account's", async () => {
    await leaveSlack();
    await share("private");
    await waits({ requesterKind: "routine", requesterId: randomUUID() });
    expect(await listed()).toEqual([OWN]);
  });

  test("go by the owner's rules for the server and the agent's blocks, with the read-only marks of that list", async () => {
    await leaveSlack();
    await share("workspace");
    const rule = (set: Partial<typeof workspaceMcpServers.$inferInsert>) =>
      db
        .update(workspaceMcpServers)
        .set(set)
        .where(eq(workspaceMcpServers.id, serverId));
    await rule({ toolDefault: "read_only" });
    expect(await listed()).toEqual([["mcp__tracker__look"]]);
    await rule({ toolDefault: "allow_all", toolChoices: { look: "block" } });
    expect(await listed()).toEqual([["mcp__tracker__merge"]]);
    await rule({ toolChoices: {} });
    await db.insert(agentMcpServerSettings).values({
      agentId: world.agentId,
      workspaceId: world.workspaceId,
      serverId,
      blockedTools: ["merge"],
      blockedAt: new Date(),
    });
    expect(await listed()).toEqual([["mcp__tracker__look"]]);
  });

  test("are none of a list read with an earlier connection", async () => {
    await leaveSlack();
    await share("workspace");
    await list(["look"], 3);
    expect(await listed()).toEqual([[]]);
  });

  test("never hold another agent's connection's", async () => {
    await db
      .update(workspaceMcpConnections)
      .set({ subject: `agent:${randomUUID()}` })
      .where(eq(workspaceMcpConnections.subject, agentSubject()));
    await leaveSlack();
    await share("workspace");
    expect(await listed()).toEqual([SHARED]);
    await withoutWorkspaces();
    expect(await listed()).toBeNull();
  });
});

describe("what a call's receipt says of the turn", () => {
  test("where its answer goes: each kind of channel, one whose kind was not kept, or none", async () => {
    const answersIn = async () => (await state()).answersIn;
    expect(await answersIn()).toEqual(["public_channel"]);
    await setChannel({ surfaceKind: "private_channel" });
    expect(await answersIn()).toEqual(["private_channel"]);
    await setChannel({ surfaceKind: null, status: "partial" });
    expect(await answersIn()).toEqual(["unknown"]);
    await setChannel({
      surfaceKind: "dm",
      externalSurfaceId: null,
      home: false,
    });
    expect(await answersIn()).toEqual(["dm"]);
    await leaveSlack();
    expect(await answersIn()).toEqual(["web"]);
    await turn(1, {
      status: "running",
      requesterKind: "api_key",
      requesterId: randomUUID(),
    });
    expect(await answersIn()).toEqual(["api"]);
  });

  test("who had it run again after it ended unknown, on it and on what it caused, not on the next person's", async () => {
    const auth = { method: "web_session", web_session_id: randomUUID() };
    await turn(1, { ...asked(insider), requesterAuth: auth });
    expect((await state()).recoveredBy).toBeUndefined();
    await turn(1, { status: "outcome_unknown" });
    const presser = idOf(await person(db, world.workspaceId, "owner"));
    const by = {
      principal: { kind: "user" as const, id: presser },
      actor_user_id: presser,
      agent_id: null,
    };
    // As a start_fresh that ran the turn again left it.
    const again = { ...auth, recovered_by: by };
    await turn(2, {
      status: "running",
      ...asked(insider),
      requesterAuth: again,
    });
    expect(await state()).toMatchObject({ turnId: "2", recoveredBy: by });

    await turn(2, {});
    await turn(3, {
      status: "running",
      ...agentsOwn(),
      requesterAuth: {
        method: "wait",
        wait_id: randomUUID(),
        root: {
          requester_kind: "user",
          requester_id: insider,
          requester_auth: again,
          via: [],
        },
      },
    });
    expect((await state()).recoveredBy).toEqual(by);
    await turn(3, {});
    await turn(4, { status: "running", ...asked(insider) });
    expect((await state()).recoveredBy).toBeUndefined();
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
        place: read.answersIn,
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
    place: ["public_channel"],
  });
});
