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
  parseSessionId,
  parseUserId,
  readSessionConversationResponseSchema,
  type SessionId,
} from "@werft-ai/contracts";
import {
  agents,
  conversationTopics,
  createPostgresConversationAccess,
  createPostgresConversationStore,
  createPostgresSessionLinkStore,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
  type Database,
  deletedSources,
  memberTeamMembers,
  memberTeams,
  sessionContinuations,
  sessionLinks,
  sessionShares,
  sessions,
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
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNotNull } from "drizzle-orm";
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
  authorization = databasePolicy(db, {
    conversations: createPostgresConversationAccess(db, {
      members: { subject: async () => null as never },
      channelMembers: {
        isMember: async () => false,
      },
    }),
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

// Nothing calls these yet: a message in an ended Slack thread does what it did.
describe("a Slack thread whose work ended", () => {
  /** An ended session of a public channel's thread, its link closed. */
  async function endedInChannel() {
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
    const { id, service, router, parent, reservation } = await endedInChannel();
    const [mine, theirs] = await Promise.all([
      router.reserveLink(reservation("200.1")),
      router.reserveLink(reservation("200.2")),
    ]);
    expect(theirs.id).toBe(mine.id);
    const goesOnFrom = await service.endedInSlack(world.asker, id);
    if (goesOnFrom === null) throw new Error("nothing to go on from");
    const opening = {
      message: "Now the closed ones.",
      shareScope: undefined,
      parent,
      goesOnFrom,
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
