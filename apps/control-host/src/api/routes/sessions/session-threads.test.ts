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
import {
  type ConversationId,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  continueSessionResponseSchema,
  INSTALLATION_SESSION_SCOPE_VALUES,
  parseSessionId,
  parseUserId,
  readSessionConversationResponseSchema,
  type SessionId,
  SLACK_SURFACE_ACTION_VALUES,
} from "@werft-ai/contracts";
import {
  agents,
  codeChannels,
  conversationTopics,
  createPostgresConversationAccess,
  createPostgresConversationStore,
  createPostgresSessionLinkStore,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
  type Database,
  deletedSources,
  linkedAccounts,
  memberTeamMembers,
  memberTeams,
  sessionContinuations,
  sessionLinks,
  sessionShares,
  sessions,
  surfaceBindings,
  turns,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { moveToChannel } from "@werft-ai/db/testing/channel-session";
import {
  fixtureTeam,
  joinFixtureTeam,
} from "@werft-ai/db/testing/fixture-team";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { fixtureSessionThread } from "@werft-ai/db/testing/session-thread";
import {
  type Caller,
  createSessionShareService,
  createThreadSessionRouter,
  messageOrigin,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { errorOf } from "../../../testing/api-error.ts";
import {
  endLastTurn,
  type HandoffWorld,
  handoffSessions,
  handoffWorld,
  hidingBy,
  makeReceiverPrivate,
} from "../../../testing/handoffs.ts";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerSessionRoutes } from "./sessions.ts";

const createApiApp = recordRouteErrors(
  "routes/sessions/session-threads.test.ts",
);

// A session as a thread of a team's talk or a DM, and going on from it once
// its work ended.

const ASKED = "Sort the open tickets.";
const ANSWER = "Sorted, twelve in all.";
const NONE = {
  conversation: null,
  continues: null,
  continued_by: null,
  going_on: {
    refused: "no_conversation",
    giver_session_id: null,
    not_carried: null,
  },
};

let client: PGlite;
let db: Database;
let world: HandoffWorld;
let app: ReturnType<typeof createApiApp>;
let web: ReturnType<typeof fakeWebSessions>;
let room: ConversationId;
/** Another of the agent's team. */
let colleague: Caller;
/** Outside the agent's team; anyone in the workspace may use the agent. */
let outsider: Caller;
let authorization: ReturnType<typeof databasePolicy>;
/** Who linked their Slack account, and who is in the channel. */
const linked = new Set<string>();
const inChannel = new Set<string>();

const appOver = (service: ReturnType<typeof handoffSessions>) =>
  createApiApp({
    identity: web.identity,
    keyStore: web.keyStore,
    hiddenAgentRefs: service.hiddenAgentRefs,
    registerRoutes: (router) => registerSessionRoutes(router, service),
  });

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  world = await handoffWorld(db);
  web = fakeWebSessions(world.workspaceId);
  linked.clear();
  inChannel.clear();
  authorization = databasePolicy(db, {
    conversations: createPostgresConversationAccess(db, {
      members: {
        subject: async ({ userId }) =>
          (linked.has(userId) ? {} : null) as never,
      },
      channelMembers: {
        isMember: async ({ userId }) => inChannel.has(userId),
      },
    }),
    channelMembers: {
      isMember: async ({ userId }) => inChannel.has(userId),
      membership: async ({ userId }) =>
        inChannel.has(userId) ? "member" : "not_member",
      cachedMembership: async ({ userId }) =>
        inChannel.has(userId) ? "member" : "not_member",
      answerMembership: async ({ userId }) =>
        inChannel.has(userId) ? "member" : "not_member",
    },
  });
  app = appOver(handoffSessions(db, { authorization }));
  colleague = await person(db, world.workspaceId, "member");
  await joinFixtureTeam(db, world.workspaceId, idOf(colleague), "member");
  outsider = await person(db, world.workspaceId, "member");
  room = await talkOf(await fixtureTeam(db, world.workspaceId));
}, 60_000);

async function talkOf(managingTeamId: string): Promise<ConversationId> {
  const talk = await createPostgresConversationStore(
    db,
  ).findOrCreateConversation({
    kind: "team",
    workspaceId: world.workspaceId,
    agentId: world.giver.agentId,
    managingTeamId,
  });
  return talk.id;
}

const dmOf = async (who: Caller) =>
  (
    await createPostgresConversationStore(db).findOrCreateConversation({
      kind: "dm",
      workspaceId: world.workspaceId,
      agentId: world.giver.agentId,
      personUserId: parseUserId(idOf(who)),
    })
  ).id;

type Start = Partial<
  Parameters<ReturnType<typeof handoffSessions>["createSession"]>[1]
>;

/** A session with one turn done, a thread of the room unless `start` says. */
async function thread(
  who: Caller,
  start: Start = { talkId: room },
): Promise<SessionId> {
  const { session_id } = await handoffSessions(db).createSession(who, {
    idempotencyKey: randomUUID(),
    body: { agent_id: world.giver.agentId, message: ASKED },
    ...start,
  });
  const id = session_id as SessionId;
  await endLastTurn(db, id, "completed", { result: ANSWER });
  return id;
}

const end = (id: string) =>
  db
    .update(sessions)
    .set({ admissionState: "closed" })
    .where(eq(sessions.id, id));

async function endedThread(who: Caller, start?: Start): Promise<SessionId> {
  const id = await thread(who, start);
  await end(id);
  return id;
}

const share = (
  who: Caller,
  id: SessionId,
  to: Parameters<ReturnType<typeof createSessionShareService>["setShare"]>[2],
) =>
  createSessionShareService({
    authorization: databasePolicy(db),
    store: createPostgresSessionShareStore(db),
  }).setShare(who, id, to);

function send(
  who: Caller,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return app.request(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Cookie: web.cookieFor("member", { userId: idOf(who) }),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const goOn = (
  who: Caller,
  from: string,
  { key = randomUUID() as string, message = "Now the closed ones." } = {},
) =>
  send(
    who,
    "POST",
    `/v1/sessions/${from}/continue`,
    { message },
    { "Idempotency-Key": key },
  );

async function wentOn(response: Response) {
  const text = await response.text();
  expect(response.status, text).toBe(201);
  return continueSessionResponseSchema.parse(JSON.parse(text));
}

async function place(who: Caller, id: string) {
  const response = await send(who, "GET", `/v1/sessions/${id}/conversation`);
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return readSessionConversationResponseSchema.parse(JSON.parse(text));
}

async function refusal(response: Response) {
  const { details } = await errorOf(response);
  return [response.status, details];
}

const carriedInto = async (id: string) =>
  (
    await createPostgresSessionReader(db).carriedTurns(world.workspaceId, id)
  ).map(({ asked, answered }) => ({ asked, answered }));

const saidIn = async (id: string) =>
  (
    await db
      .select({ message: turns.message })
      .from(turns)
      .where(eq(turns.sessionId, id))
  ).map(({ message }) => message);

const threadsOf = (conversationId: string) =>
  db.$count(
    conversationTopics,
    and(
      eq(conversationTopics.conversationId, conversationId),
      isNotNull(conversationTopics.sessionId),
    ),
  );

const SAID = { asked: ASKED, answered: `Let me look.\n\n${ANSWER}` };

async function moveToAnotherTeam(): Promise<string> {
  const teamId = randomUUID();
  await db
    .insert(memberTeams)
    .values({ id: teamId, workspaceId: world.workspaceId, name: "others" });
  await db.insert(memberTeamMembers).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    teamId,
    userId: idOf(await person(db, world.workspaceId, "member")),
    role: "manager",
  });
  await manage(teamId);
  return teamId;
}

const manage = (teamId: string) =>
  db
    .update(agents)
    .set({ managingTeamId: teamId })
    .where(eq(agents.id, world.giver.agentId));

describe("a thread of a team's talk", () => {
  test("takes the message itself while its work is open", async () => {
    const id = await thread(world.asker);
    expect(await wentOn(await goOn(colleague, id))).toMatchObject({
      session_id: id,
      turn_id: "2",
      created: false,
      not_carried: null,
    });
    expect(await threadsOf(room)).toBe(1);
  });

  test("goes on in a new thread of the talk once it ended, with what was said", async () => {
    const id = await endedThread(world.asker);
    const next = await wentOn(await goOn(colleague, id));
    expect(next).toMatchObject({ created: true, not_carried: null });
    expect(next.session_id).not.toBe(id);
    expect(await carriedInto(next.session_id)).toEqual([SAID]);
    const [there] = await db
      .select({ conversationId: conversationTopics.conversationId })
      .from(conversationTopics)
      .where(eq(conversationTopics.sessionId, parseSessionId(next.session_id)));
    expect(there?.conversationId).toBe(room);
    expect(await place(world.asker, id)).toMatchObject({
      conversation: { id: room, kind: "team" },
      continues: null,
      continued_by: next.session_id,
    });
    expect(await place(world.asker, next.session_id)).toMatchObject({
      conversation: { id: room, kind: "team" },
      continues: { session_id: id, not_carried: null },
      continued_by: null,
      going_on: { refused: null, not_carried: null },
    });
  });

  test("is gone on from once by two people who speak at once", async () => {
    const id = await endedThread(world.asker);
    const both = await Promise.all([
      goOn(world.asker, id, { message: "First of two." }),
      goOn(colleague, id, { message: "Second of two." }),
    ]).then((answers) => Promise.all(answers.map(wentOn)));
    expect(new Set(both.map(({ session_id }) => session_id)).size).toBe(1);
    expect(both.map(({ created }) => created).sort()).toEqual([false, true]);
    expect(await db.$count(sessionContinuations)).toBeGreaterThan(0);
    const said = (await saidIn(both[0]?.session_id ?? "")).join();
    expect(said).toContain("First of two.");
    expect(said).toContain("Second of two.");
    expect(await threadsOf(room)).toBe(2);
  });

  test("sends a message to the end of the threads that go on from it", async () => {
    const id = await endedThread(world.asker);
    const second = await wentOn(await goOn(colleague, id));
    await endLastTurn(db, second.session_id as SessionId, "completed", {
      result: "Closed ones too.",
    });
    await end(second.session_id);
    const third = await wentOn(await goOn(world.asker, id));
    expect(third.created).toBe(true);
    expect(await place(world.asker, third.session_id)).toMatchObject({
      continues: { session_id: second.session_id },
    });
    expect(await carriedInto(third.session_id)).toEqual([
      SAID,
      {
        asked: "Now the closed ones.",
        answered: "Let me look.\n\nClosed ones too.",
      },
    ]);
    expect((await wentOn(await goOn(colleague, id))).session_id).toBe(
      third.session_id,
    );
  });

  test("answers the same request the same, whatever ended since", async () => {
    const id = await endedThread(world.asker);
    const key = randomUUID();
    const first = await wentOn(await goOn(world.asker, id, { key }));
    await end(first.session_id);
    expect(await wentOn(await goOn(world.asker, id, { key }))).toEqual(first);
    expect(await saidIn(first.session_id)).toHaveLength(1);
    const other = await goOn(world.asker, id, { key, message: "Else." });
    expect((await errorOf(other)).code).toBe("IDEMPOTENCY_CONFLICT");
  });

  test("a next thread the speaker may not see takes nothing and is not told of", async () => {
    const id = await endedThread(world.asker);
    const theirs = await wentOn(await goOn(colleague, id));
    await share(colleague, theirs.session_id as SessionId, {
      scope: "private",
    });
    expect(await place(world.asker, id)).toMatchObject({ continued_by: null });
    const own = await wentOn(
      await goOn(world.asker, id, { message: "Mine to say." }),
    );
    expect(own.created).toBe(true);
    expect(own.session_id).not.toBe(theirs.session_id);
    expect(await saidIn(theirs.session_id)).toHaveLength(1);
    expect(await place(world.asker, id)).toMatchObject({
      continued_by: own.session_id,
    });
  });
});

describe("what was said stays behind", () => {
  const leftBehind = async (id: SessionId) => {
    expect((await place(world.asker, id)).going_on).toEqual({
      refused: null,
      giver_session_id: null,
      not_carried: "audience",
    });
    const next = await wentOn(await goOn(world.asker, id));
    expect(next).toMatchObject({ created: true, not_carried: "audience" });
    expect(await carriedInto(next.session_id)).toEqual([]);
    expect(await place(world.asker, next.session_id)).toMatchObject({
      continues: { session_id: id, not_carried: "audience" },
    });
    return next.session_id;
  };

  test("where the ended thread was closed to all but its person", async () => {
    const id = await thread(world.asker);
    await share(world.asker, id, { scope: "private" });
    await end(id);
    const next = await leftBehind(id);
    expect(await place(colleague, next)).toMatchObject({ continues: null });
  });

  test("where another team had the agent since, though the first is back", async () => {
    const team = await fixtureTeam(db, world.workspaceId);
    const id = await endedThread(world.asker);
    await moveToAnotherTeam();
    await manage(team);
    await leftBehind(id);
  });

  test("of an earlier thread closed to the speaker since", async () => {
    const id = await endedThread(world.asker);
    const second = await wentOn(await goOn(colleague, id));
    await endLastTurn(db, second.session_id as SessionId, "completed", {
      result: "Closed ones too.",
    });
    await end(second.session_id);
    await db
      .update(sessions)
      .set({ admissionState: "active" })
      .where(eq(sessions.id, id));
    await share(world.asker, id, { scope: "private" });
    await end(id);
    const third = await wentOn(await goOn(colleague, second.session_id));
    expect(third.not_carried).toBeNull();
    expect(await carriedInto(third.session_id)).toEqual([
      {
        asked: "Now the closed ones.",
        answered: "Let me look.\n\nClosed ones too.",
      },
    ]);
  });
});

describe("a thread an owner hid", () => {
  const hide = async (id: string) =>
    hidingBy(
      db,
      world.workspaceId,
      await person(db, world.workspaceId, "owner"),
    ).hide(id);
  /** Its one person's alone, so that it stays when the owner hides another. */
  const keepToSelf = (id: string) =>
    share(colleague, id as SessionId, { scope: "private" });

  test("is not named as the one that goes on, and takes no message", async () => {
    const id = await endedThread(world.asker);
    const hidden = await wentOn(await goOn(colleague, id));
    await hide(hidden.session_id);
    expect(await place(world.asker, id)).toMatchObject({ continued_by: null });
    const next = await wentOn(await goOn(world.asker, id));
    expect(next.created).toBe(true);
    expect(next.session_id).not.toBe(hidden.session_id);
    expect(await place(world.asker, id)).toMatchObject({
      continued_by: next.session_id,
    });
  });

  test("is not named as the one a kept thread goes on from", async () => {
    const id = await endedThread(world.asker);
    const next = await wentOn(await goOn(colleague, id));
    await keepToSelf(next.session_id);
    await hide(id);
    expect(await place(colleague, next.session_id)).toMatchObject({
      conversation: { id: room },
      continues: null,
    });
  });

  test("gives no words to a new thread through one that was kept", async () => {
    const id = await endedThread(world.asker);
    const kept = await wentOn(await goOn(colleague, id));
    await endLastTurn(db, kept.session_id as SessionId, "completed", {
      result: "Closed ones too.",
    });
    await end(kept.session_id);
    await keepToSelf(kept.session_id);
    await hide(id);
    // Seen by the team again, or none of its words would go along.
    await db
      .update(sessionShares)
      .set({ scope: "workspace" })
      .where(eq(sessionShares.sessionId, kept.session_id));
    const next = await wentOn(await goOn(colleague, kept.session_id));
    expect(await carriedInto(next.session_id)).toEqual([
      {
        asked: "Now the closed ones.",
        answered: "Let me look.\n\nClosed ones too.",
      },
    ]);
  });
});

describe("words that rest on a Slack message deleted since", () => {
  const POST = { team_id: "T0GOON", channel_id: "C0GOON", ts: "1.000100" };

  const restsOn = (id: string, sources: { direct: object[] }, turn = 1) =>
    db
      .update(turns)
      .set({ sources: { inherited: [], ...sources } as never })
      .where(and(eq(turns.sessionId, id), eq(turns.sequence, turn)));
  const deletePost = () =>
    db.insert(deletedSources).values({
      workspaceId: world.workspaceId,
      teamId: POST.team_id,
      channelId: POST.channel_id,
      ts: POST.ts,
      deletedAt: new Date(),
    });

  test("stay behind, and what was said before it goes along", async () => {
    const id = await thread(world.asker);
    await wentOn(await goOn(colleague, id, { message: "And this one?" }));
    await endLastTurn(db, id, "completed", { result: "Read it." });
    await restsOn(id, { direct: [POST] }, 2);
    await end(id);
    await deletePost();
    const next = await wentOn(await goOn(colleague, id));
    expect(next.not_carried).toBeNull();
    expect(await carriedInto(next.session_id)).toEqual([SAID]);
  });

  test("leave nothing to go along when all of them do", async () => {
    const id = await endedThread(world.asker);
    await restsOn(id, { direct: [POST] });
    await deletePost();
    const next = await wentOn(await goOn(colleague, id));
    expect(next.not_carried).toBe("nothing_said");
    expect(await carriedInto(next.session_id)).toEqual([]);
  });
});

describe("a Slack thread whose work ended", () => {
  /** An ended session of a public channel's thread, its link closed. */
  async function endedInChannel() {
    linked.add(idOf(world.asker)).add(idOf(colleague));
    const id = await thread(world.asker, {});
    await fixtureSessionThread(db, id);
    const conversation = await createPostgresConversationStore(
      db,
    ).findOrCreateConversation({
      kind: "channel",
      workspaceId: world.workspaceId,
      agentId: world.giver.agentId,
      teamId: "T1",
      channelId: "C1",
    });
    await db
      .update(sessions)
      .set({ parentConversationId: conversation.id })
      .where(eq(sessions.id, id));
    await end(id);
    const [link] = await db
      .update(sessionLinks)
      .set({ closedAt: new Date(), closedReason: "abandoned" })
      .where(eq(sessionLinks.sessionId, id))
      .returning();
    if (link === undefined) throw new Error("no link");
    const service = handoffSessions(db, { authorization });
    return {
      id,
      service,
      router: createThreadSessionRouter({
        links: createPostgresSessionLinkStore(db),
        sessions: service,
        conversations: createPostgresConversationStore(db),
      }),
      parent: { conversationId: conversation.id },
      reservation: (openedByTs: string) => ({
        workspaceId: link.workspaceId,
        installationId: link.installationId,
        surfaceBindingId: link.surfaceBindingId,
        surfaceRef: link.surfaceRef,
        channelId: link.channelId,
        threadId: link.threadId,
        agentId: link.agentId,
        releaseId: link.releaseId,
        createdBy: null,
        openedByTs,
      }),
    };
  }

  test("goes on in one new session of the same thread, however many write at once", async () => {
    const { id, router, parent, reservation } = await endedInChannel();
    const [mine, theirs] = await Promise.all([
      router.reserveLink(reservation("200.1")),
      router.reserveLink(reservation("200.2")),
    ]);
    expect(theirs.id).toBe(mine.id);
    const opening = {
      message: "Now the closed ones.",
      shareScope: undefined,
      parent,
      goesOn: true as const,
    };
    const opened = await Promise.all([
      router.open(world.asker, mine, opening),
      router.open(world.asker, mine, opening),
    ]);
    expect(new Set(opened).size).toBe(1);
    const [next] = opened;
    expect(await carriedInto(next)).toEqual([SAID]);
    expect(
      await db
        .select({
          sessionId: sessionContinuations.sessionId,
          notCarried: sessionContinuations.notCarried,
        })
        .from(sessionContinuations)
        .where(eq(sessionContinuations.fromSessionId, id)),
    ).toEqual([{ sessionId: next, notCarried: null }]);
    expect(
      await router.route(mine.installationId, mine.surfaceRef),
    ).toMatchObject({ sessionId: next });
    const late = await router.claim(theirs, "200.2");
    expect(late).toMatchObject({ link: { sessionId: next }, reopened: false });
  });

  test("starts anew where its work is open, was a preview's or another agent's, or is not the speaker's to see", async () => {
    const { id, service } = await endedInChannel();
    const set = (values: Partial<typeof sessions.$inferInsert>) =>
      db.update(sessions).set(values).where(eq(sessions.id, id));
    const goesOn = async (who = world.asker) =>
      (await service.endedInSlack(who, id)) !== null;
    expect(await goesOn()).toBe(true);
    expect(await goesOn(colleague)).toBe(true);
    await set({ admissionState: "active" });
    expect(await goesOn()).toBe(false);
    await set({ admissionState: "closed", preview: true });
    expect(await goesOn()).toBe(false);
    await set({ preview: false, handedByAgentId: world.receiver.agentId });
    expect(await goesOn()).toBe(false);
    await set({ handedByAgentId: null });
    await share(world.asker, id, { scope: "private" });
    expect(await goesOn(colleague)).toBe(false);
    expect(await goesOn()).toBe(true);
  });

  const postAt = (ts: string) => ({ team_id: "T1", channel_id: "C1", ts });
  const placeAt = (ts: string) => ({
    ...postAt(ts),
    thread_ts: "100.1",
    permalink: null,
  });
  const shareAs = (id: string, scope: "private" | "private_channel") =>
    db
      .insert(sessionShares)
      .values({
        sessionId: parseSessionId(id),
        ownerId: world.workspaceId,
        workspaceId: world.workspaceId,
        scope,
        revision: 1,
      })
      .onConflictDoUpdate({
        target: sessionShares.sessionId,
        set: { scope },
      });
  const binding = (values: Partial<typeof surfaceBindings.$inferInsert>) =>
    db
      .update(surfaceBindings)
      .set(values)
      .where(eq(surfaceBindings.workspaceId, world.workspaceId));

  /** What a mention at `ts` in the thread opens, going on from its last work. */
  async function mentioned(
    ended: Awaited<ReturnType<typeof endedInChannel>>,
    ts: string,
    intake?: Parameters<typeof messageOrigin>[1],
  ) {
    const link = await ended.router.reserveLink(ended.reservation(ts));
    const asker = await inSlack(world.asker, link.installationId);
    return ended.router.open(asker, link, {
      message: "Now the closed ones.",
      shareScope: undefined,
      parent: ended.parent,
      origin: messageOrigin(placeAt(ts), intake),
      goesOn: true,
    });
  }
  /** `who`, as their message in the channel is judged. */
  async function inSlack(who: Caller, id: string): Promise<Caller> {
    const userId = idOf(who);
    const account = { id: randomUUID(), revision: 1 };
    await db.insert(linkedAccounts).values({
      ...account,
      workspaceId: world.workspaceId,
      userId,
      provider: "slack",
      externalTenant: "T1",
      externalUserId: `U${userId.slice(0, 8).toUpperCase()}`,
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
    return {
      ownerId: world.workspaceId,
      actor: {
        principal: { kind: "installation", id },
        userId,
        workspaceId: world.workspaceId,
        apiKeyId: null,
        agentId: world.giver.agentId,
        linkedAccount: account,
        slackUserKind: "member",
      },
      subject: {
        principal: {
          kind: "installation",
          id,
          owner_id: world.workspaceId,
          workspace_id: world.workspaceId,
          scopes: [...INSTALLATION_SESSION_SCOPE_VALUES],
        },
        actor_user_id: userId,
        linked_account: account,
        surface: {
          kind: "slack",
          slack_user_kind: "member",
          agent_id: world.giver.agentId,
          channel_id: "C1",
          ceiling: {
            actions: [...SLACK_SURFACE_ACTION_VALUES],
            disclosure: "full",
          },
        },
      },
      requestId: randomUUID(),
    };
  }

  const openLink = async () =>
    db
      .select()
      .from(sessionLinks)
      .where(
        and(
          eq(sessionLinks.workspaceId, world.workspaceId),
          isNull(sessionLinks.closedAt),
        ),
      );

  /** The ended thread's first turn came from `post`, which it says. */
  const saidFrom = (id: string, post: object) =>
    db
      .update(turns)
      .set({ sources: { direct: [post], inherited: [] } as never })
      .where(eq(turns.sessionId, id));

  test("is asked on by a message whose first turn names it and the posts behind the words taken along", async () => {
    const ended = await endedInChannel();
    const before = postAt("100.000100");
    await saidFrom(ended.id, before);
    const [asked, read] = [postAt("200.000100"), postAt("199.000100")];
    const next = await mentioned(ended, asked.ts, {
      sources: { direct: [asked, read], inherited: [] },
      standings: [],
    });
    expect(await carriedInto(next)).toEqual([SAID]);
    const [first] = await db
      .select({ sources: turns.sources })
      .from(turns)
      .where(eq(turns.sessionId, next));
    expect(first?.sources).toEqual({
      direct: [asked, read],
      inherited: [expect.objectContaining(before)],
    } as never);
  });

  test("starts anew, with nothing of it, where nothing may go on from it", async () => {
    const ended = await endedInChannel();
    await db
      .update(sessions)
      .set({ sourceDeletedAt: new Date() })
      .where(eq(sessions.id, ended.id));
    const next = await mentioned(ended, "200.1");
    expect(next).not.toBe(ended.id);
    expect(await carriedInto(next)).toEqual([]);
    expect(
      await db.$count(
        sessionContinuations,
        eq(sessionContinuations.sessionId, parseSessionId(next)),
      ),
    ).toBe(0);
  });

  test("goes on in the same Slack thread for a message on the web", async () => {
    const { id } = await endedInChannel();
    expect((await place(colleague, id)).going_on).toEqual({
      refused: null,
      giver_session_id: null,
      not_carried: null,
    });
    const next = await wentOn(await goOn(colleague, id));
    expect(next).toMatchObject({ created: true, not_carried: null });
    expect(await carriedInto(next.session_id)).toEqual([SAID]);
    expect(await place(world.asker, next.session_id)).toMatchObject({
      conversation: { kind: "channel", channel: { id: "C1" } },
      continues: { session_id: id, not_carried: null },
    });
    const links = await openLink();
    expect(links).toMatchObject([
      {
        sessionId: next.session_id,
        surfaceRef: "slack:T1:C1:100.1",
        threadId: "100.1",
        createdBy: idOf(colleague),
      },
    ]);
    // Asked no earlier than the thread had it: the thread is shown the words.
    const [asked] = await db
      .select({ at: turns.createdAt })
      .from(turns)
      .where(eq(turns.sessionId, next.session_id));
    expect(asked?.at.getTime()).toBeGreaterThanOrEqual(
      links[0]?.createdAt.getTime() ?? Number.POSITIVE_INFINITY,
    );
  });

  test("has one session, whether they write in Slack or on the web", async () => {
    const ended = await endedInChannel();
    const inSlack = await mentioned(ended, "200.1");
    expect(await wentOn(await goOn(colleague, ended.id))).toMatchObject({
      session_id: inSlack,
      created: false,
    });
    expect(await openLink()).toHaveLength(1);
  });

  test("gives a message on the web to other work that has the thread now", async () => {
    const { id, router, reservation, parent } = await endedInChannel();
    const link = await router.reserveLink(reservation("200.1"));
    const busy = await goOn(colleague, id);
    expect((await errorOf(busy)).code).toBe("BACKEND_UNAVAILABLE");
    const other = await router.open(world.asker, link, {
      message: "Another matter.",
      shareScope: undefined,
      parent,
    });
    expect(await wentOn(await goOn(colleague, id))).toMatchObject({
      session_id: other,
      created: false,
    });
  });

  test("says nothing of other work there that the speaker may not see", async () => {
    const { id, router, reservation, parent } = await endedInChannel();
    const link = await router.reserveLink(reservation("200.1"));
    const other = await router.open(world.asker, link, {
      message: "Another matter.",
      shareScope: undefined,
      parent,
    });
    await shareAs(other, "private");
    const response = await goOn(colleague, id);
    const text = await response.clone().text();
    expect(text).not.toContain(other);
    expect(await refusal(response)).toEqual([
      403,
      { reason_code: "slack_thread" },
    ]);
  });

  test("takes none on the web from who has no Slack account here, or once the agent or the session left the thread", async () => {
    const { id } = await endedInChannel();
    const refused = async () => {
      expect((await place(colleague, id)).going_on.refused).toBe(
        "slack_thread",
      );
      expect(await refusal(await goOn(colleague, id))).toEqual([
        403,
        { reason_code: "slack_thread" },
      ]);
    };
    linked.delete(idOf(colleague));
    await refused();
    linked.add(idOf(colleague));
    await binding({ revokedAt: new Date(), status: "revoked" });
    await refused();
    await binding({ revokedAt: null, status: "ready" });
    const link = (revokedAt: Date | null) =>
      db
        .update(sessionLinks)
        .set({ revokedAt })
        .where(eq(sessionLinks.sessionId, id));
    await link(new Date());
    await refused();
    await link(null);
    await wentOn(await goOn(colleague, id));
  });

  test("does not go on while an owner has the channel stopped", async () => {
    const { id } = await endedInChannel();
    await binding({
      emergencyStoppedAt: new Date(),
      emergencyStopReason: "wrong answers",
      mode: "off",
    });
    expect((await place(colleague, id)).going_on.refused).toBeNull();
    expect(await refusal(await goOn(colleague, id))).toEqual([
      403,
      { reason_code: "channel_stopped" },
    ]);
    expect(await openLink()).toEqual([]);
  });

  describe("leaves what was said behind", () => {
    const leaves = async (
      change: (
        ended: Awaited<ReturnType<typeof endedInChannel>>,
      ) => Promise<unknown>,
    ) => {
      const ended = await endedInChannel();
      await change(ended);
      const next = await mentioned(ended, "200.1");
      expect(await carriedInto(next)).toEqual([]);
      const [link] = await db
        .select({ notCarried: sessionContinuations.notCarried })
        .from(sessionContinuations)
        .where(eq(sessionContinuations.sessionId, parseSessionId(next)));
      expect(link).toEqual({ notCarried: "audience" });
    };

    test("where it was its person's from the start", () =>
      leaves(({ id }) =>
        db
          .update(sessions)
          .set({ staysPrivate: true })
          .where(eq(sessions.id, id)),
      ));

    test("where the session had left the thread", () =>
      leaves(({ id }) =>
        db
          .update(sessionLinks)
          .set({ revokedAt: new Date() })
          .where(eq(sessionLinks.sessionId, id)),
      ));

    test("where the work had gone to a code channel", () =>
      leaves(async ({ id }) => {
        const [link] = await db
          .select()
          .from(sessionLinks)
          .where(eq(sessionLinks.sessionId, id));
        if (link === undefined) throw new Error("no link");
        await db.insert(codeChannels).values({
          id: randomUUID(),
          workspaceId: link.workspaceId,
          agentId: link.agentId,
          sessionId: id,
          installationId: link.installationId,
          originLinkId: link.id,
          originChannelId: link.channelId,
          originThreadTs: link.threadId,
          originPrivate: false,
          requestedSlackUserId: "U1",
          locale: "en",
        });
      }));

    test("where only the channel's members saw it, and more will see the next", () =>
      leaves(async ({ id }) => {
        inChannel.add(idOf(world.asker));
        await shareAs(id, "private_channel");
      }));
  });

  test("takes its words along in a private channel, to its members alone", async () => {
    const ended = await endedInChannel();
    inChannel.add(idOf(world.asker)).add(idOf(colleague));
    await binding({ surfaceKind: "private_channel" });
    await shareAs(ended.id, "private_channel");
    linked.add(idOf(outsider));
    expect((await goOn(outsider, ended.id)).status).toBe(404);
    const next = await wentOn(await goOn(colleague, ended.id));
    expect(next.not_carried).toBeNull();
    expect(await carriedInto(next.session_id)).toEqual([SAID]);
    const [shared] = await db
      .select({ scope: sessionShares.scope })
      .from(sessionShares)
      .where(eq(sessionShares.sessionId, parseSessionId(next.session_id)));
    expect(shared).toEqual({ scope: "private_channel" });
  });
});

describe("a session one sees, of a conversation one does not", () => {
  const alike = async (who: Caller, id: SessionId) => {
    expect(await place(who, id)).toEqual(NONE as never);
    expect(await refusal(await goOn(who, id))).toEqual([
      403,
      { reason_code: "no_conversation" },
    ]);
  };

  test("reads as one no conversation asked for", async () => {
    const people = [parseUserId(idOf(outsider))];
    const threaded = await thread(world.asker);
    await share(world.asker, threaded, { scope: "people", user_ids: people });
    const apart = await thread(world.asker, {});
    await share(world.asker, apart, { scope: "people", user_ids: people });
    await end(threaded);
    await end(apart);
    await alike(outsider, threaded);
    await alike(outsider, apart);
  });

  test("a talk of the team that no longer has the agent", async () => {
    const id = await endedThread(world.asker);
    // Inside the agent whichever team has it.
    const owner = await person(db, world.workspaceId, "owner");
    expect(await place(owner, id)).not.toEqual(NONE as never);
    await moveToAnotherTeam();
    await alike(world.asker, id);
    await alike(owner, id);
  });

  test("a session one may not see is not there", async () => {
    const id = await thread(world.asker);
    await share(world.asker, id, { scope: "private" });
    await end(id);
    for (const response of [
      await goOn(colleague, id),
      await send(colleague, "GET", `/v1/sessions/${id}/conversation`),
    ]) {
      expect(response.status).toBe(404);
    }
  });
});

describe("a thread of one's own DM", () => {
  test("goes on in the DM, for them alone, with what was said", async () => {
    const dm = await dmOf(world.asker);
    const id = await endedThread(world.asker, {
      shareScope: "private",
      parentConversationId: dm,
      talkId: dm,
    });
    const next = await wentOn(await goOn(world.asker, id));
    expect(next).toMatchObject({ created: true, not_carried: null });
    expect(await carriedInto(next.session_id)).toEqual([SAID]);
    expect(await place(world.asker, next.session_id)).toMatchObject({
      conversation: { id: dm, kind: "dm" },
      continues: { session_id: id },
    });
    const seen = await send(
      colleague,
      "GET",
      `/v1/sessions/${next.session_id}/conversation`,
    );
    expect(seen.status).toBe(404);
  });

  test("does not name the agent to them once it is closed to them", async () => {
    const dm = await dmOf(outsider);
    const id = await thread(outsider, {
      shareScope: "private",
      parentConversationId: dm,
      talkId: dm,
    });
    const { agentId } = world.giver;
    expect((await place(outsider, id)).conversation).toMatchObject({
      id: dm,
      agent_id: agentId,
    });
    await makeReceiverPrivate(db, { ...world, receiver: world.giver });
    const after = await place(outsider, id);
    expect(after.conversation).toMatchObject({ id: dm, agent_id: null });
    expect(JSON.stringify(after)).not.toContain(agentId);
  });

  test("not while the agent takes no one-to-one conversations", async () => {
    const dm = await dmOf(world.asker);
    const id = await endedThread(world.asker, {
      shareScope: "private",
      parentConversationId: dm,
      talkId: dm,
    });
    await db
      .update(agents)
      .set({ dmEnabled: false })
      .where(eq(agents.id, world.giver.agentId));
    expect(await refusal(await goOn(world.asker, id))).toEqual([
      403,
      { reason_code: "talk_closed" },
    ]);
    expect(await threadsOf(dm)).toBe(1);
  });
});

describe("a thread nothing goes on from says why", () => {
  test("work another agent handed on, with the giver one sees", async () => {
    const id = await thread(world.asker);
    const giver = await thread(world.asker);
    await db
      .update(sessions)
      .set({
        handedByAgentId: world.receiver.agentId,
        handedFromSessionId: giver,
        handedShareScope: "workspace",
      })
      .where(eq(sessions.id, id));
    const refused = {
      reason_code: "handed_work",
      giver_session_id: giver,
    };
    expect(await refusal(await goOn(world.asker, id))).toEqual([422, refused]);
    await end(id);
    expect(await refusal(await goOn(colleague, id))).toEqual([422, refused]);
    expect((await place(colleague, id)).going_on).toEqual({
      refused: "handed_work",
      giver_session_id: giver,
      not_carried: null,
    });
    // Closed to them, the giver takes what it handed on along.
    await share(world.asker, giver, { scope: "private" });
    for (const response of [
      await goOn(colleague, id),
      await send(colleague, "GET", `/v1/sessions/${id}/conversation`),
    ]) {
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(giver);
    }
  });

  test("work handed on in a conversation, with no session to name", async () => {
    const id = await endedThread(world.asker);
    await db
      .update(sessions)
      .set({
        handedByAgentId: world.receiver.agentId,
        handedShareScope: "workspace",
      })
      .where(eq(sessions.id, id));
    expect(await refusal(await goOn(colleague, id))).toEqual([
      422,
      { reason_code: "handed_work" },
    ]);
  });

  test("a preview", async () => {
    const id = await endedThread(world.asker);
    await db.update(sessions).set({ preview: true }).where(eq(sessions.id, id));
    expect(await refusal(await goOn(world.asker, id))).toEqual([
      403,
      { reason_code: "preview" },
    ]);
  });

  test("a thread of a Slack channel", async () => {
    const id = await endedThread(world.asker, {});
    await moveToChannel(db, id, "public_channel");
    const { conversation, going_on } = await place(world.asker, id);
    expect(conversation).toMatchObject({ kind: "channel", team: null });
    expect(conversation?.channel?.id).toMatch(/^C0/);
    expect(going_on.refused).toBe("slack_thread");
    expect(await refusal(await goOn(world.asker, id))).toEqual([
      403,
      { reason_code: "slack_thread" },
    ]);
  });
});

test("one who only views a thread writes nothing in it, and goes on from it once it ended", async () => {
  const id = await thread(world.asker);
  app = appOver(
    handoffSessions(db, {
      authorization: databasePolicy(db, {
        conversations: createPostgresConversationAccess(db, {
          members: { subject: async () => null as never },
          channelMembers: { isMember: async () => false },
        }),
        sessions: {
          ...createPostgresSessionShareStore(db),
          shareAccess: async (_ownerId, sessionId) =>
            sessionId === id ? "view" : "continue",
        },
      }),
    }),
  );
  expect(await refusal(await goOn(colleague, id))).toEqual([
    403,
    { reason_code: "share_view_only" },
  ]);
  expect(await saidIn(id)).toEqual([ASKED]);
  expect(await threadsOf(room)).toBe(1);
  await end(id);
  expect(await wentOn(await goOn(colleague, id))).toMatchObject({
    created: true,
  });
  expect(await saidIn(id)).toEqual([ASKED]);
});

test("an API key is refused both", async () => {
  const id = await endedThread(world.asker);
  for (const [method, path] of [
    ["GET", "conversation"],
    ["POST", "continue"],
  ] as const) {
    const response = await app.request(`/v1/sessions/${id}/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${web.key.plaintext}`,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      ...(method === "POST" && {
        body: JSON.stringify({ message: "Go on." }),
      }),
    });
    expect(response.status).toBe(403);
  }
});

test("what no new session could start with is refused as it is there", async () => {
  const id = await endedThread(world.asker);
  expect((await goOn(world.asker, id, { message: " " })).status).toBe(400);
  await db
    .update(agents)
    .set({ status: "paused" })
    .where(eq(agents.id, world.giver.agentId));
  expect((await errorOf(await goOn(world.asker, id))).code).toBe(
    "AGENT_NOT_RUNNABLE",
  );
  expect(await threadsOf(room)).toBe(1);
  await db
    .update(agents)
    .set({ status: "active" })
    .where(eq(agents.id, world.giver.agentId));
  app = appOver(handoffSessions(db, { authorization, storageLimitBytes: 1 }));
  expect((await goOn(world.asker, id)).status).toBe(413);
});
