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
  type AssistantDraft,
  draftCardWords,
  SEND_DRAFT_REQUEST_TOOL,
  SEND_DRAFT_TOOL,
  type SessionId,
} from "@werft-ai/contracts";
import {
  agents,
  assistantDrafts,
  createPostgresPendingRequests,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
  createPostgresSlackOutboxStore,
  createPostgresWorkerPendingStore,
  type Database,
  receipts,
  sessionShares,
  sessions,
  turns,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { answerAs } from "@werft-ai/db/testing/asking-session";
import {
  type TestWorker,
  testWorkerGateway,
} from "@werft-ai/db/testing/gateway";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { fixtureSessionThread } from "@werft-ai/db/testing/session-thread";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import {
  type Caller,
  createAuthorizationPolicy,
  createSessionShareService,
  createWerftMcpServer,
  SEND_TO_SESSION_TOOL,
  START_TEAM_SESSION_TOOL,
  type WorkerGateway,
} from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import {
  callTool,
  differing,
  endLastTurn,
  givenToWorker,
  type HandoffWorld,
  handoffWorld,
  hidingBy,
  joinTeamOf,
  makeReceiverPrivate,
  passOf,
  toolsOf,
} from "../testing/handoffs.ts";
import { wireWorkFinding } from "../wiring/agent-status.ts";

/**
 * What the assistant sends in its person's name: at once where the person
 * alone reads, and anywhere else only the very text they were shown, to the
 * place and the readers they were shown, once they sent it.
 */

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let world: HandoffWorld;
let workers: Map<string, TestWorker>;

const TEXT = "Please put the release off until Friday.";
const TITLE = "Release 42";

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, testCatalog(), {
    authorization: createAuthorizationPolicy(),
    pending: createPostgresWorkerPendingStore(db),
  });
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  world = await handoffWorld(db);
  workers = new Map();
  await shownTo("private", world.giverSessionId);
  await client.exec("SET session_replication_role = replica");
  await db
    .update(agents)
    .set({
      kind: "assistant",
      githubEnabled: false,
      packagesEnabled: false,
      dockerPolicy: "blocked",
    })
    .where(eq(agents.id, world.giver.agentId));
  await client.exec("SET session_replication_role = DEFAULT");
}, 60_000);

const shownTo = async (scope: "private" | "workspace", sessionId: string) => {
  await db
    .delete(sessionShares)
    .where(eq(sessionShares.sessionId, sessionId as SessionId));
  await db.insert(sessionShares).values({
    sessionId: sessionId as SessionId,
    ownerId: world.workspaceId,
    workspaceId: world.workspaceId,
    scope,
  });
};

/** A session of the other agent's, its first turn over. */
async function sessionOf(
  by: Caller,
  scope: "private" | "workspace",
): Promise<SessionId> {
  const { session_id } = await world.sessions.createSession(by, {
    idempotencyKey: randomUUID(),
    body: {
      agent_id: world.receiver.agentId,
      message: "Get the release ready.",
      title: TITLE,
    },
  });
  const id = session_id as SessionId;
  await shownTo(scope, id);
  await endLastTurn(db, id, "completed", { result: "It is ready." });
  return id;
}

const messagesOf = async (sessionId: SessionId) =>
  (
    await db
      .select({ message: turns.message })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(turns.sequence)
  ).map(({ message }) => message);

/** The assistant's last turn, on its worker's attempt. */
async function running(sessionId = world.giverSessionId) {
  let worker = workers.get(sessionId);
  if (worker === undefined) {
    worker = (await claimLaunch(db, gateway, sessionId)).worker;
    workers.set(sessionId, worker);
  }
  const [last] = await db
    .select({ id: turns.id, sequence: turns.sequence })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(desc(turns.sequence))
    .limit(1);
  if (last === undefined) throw new Error("no turn");
  await db
    .update(turns)
    .set({
      status: "running",
      attemptId: worker.scope.attempt_id,
      startedAt: new Date(),
    })
    .where(eq(turns.id, last.id));
  return { worker, turnId: String(last.sequence) };
}

const call = (name: string, args: Record<string, unknown>) =>
  callTool(db, world, world.giverSessionId, name, args);
const sendTo = (session_id: string, message = TEXT) =>
  call(SEND_TO_SESSION_TOOL, { session_id, message });
const startWith = (message = TEXT) =>
  call(START_TEAM_SESSION_TOOL, { agent_id: world.receiver.agentId, message });
const confirm = (draft_id: string, message = TEXT) =>
  call(SEND_DRAFT_TOOL, { draft_id, message });

const draftIn = (text: string): string => {
  const id = / draft_id ([0-9a-f-]{36}) /.exec(text)?.[1];
  if (id === undefined) throw new Error(text);
  return id;
};
const offered = async (
  answer: Promise<{ text: string; isError: boolean }>,
): Promise<string> => {
  const { text, isError } = await answer;
  expect(isError).toBe(true);
  expect(text).toContain("other people read it there");
  return draftIn(text);
};

/** The card of a draft as the engine has its worker ask; its request's id. */
async function asked(draft_id: string, message = TEXT): Promise<string> {
  const { worker, turnId } = await running();
  const input = { draft_id, message };
  const requestId = `req_${randomUUID()}`;
  await gateway.registerPending(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    request_id: requestId,
    input_hash: approvalInputHash(SEND_DRAFT_REQUEST_TOOL, input),
    request: {
      kind: "permission",
      tool: SEND_DRAFT_REQUEST_TOOL,
      input,
      remember_offer: [{ tool_name: SEND_DRAFT_REQUEST_TOOL }],
    },
    announce: {
      tool_use_id: `toolu_${requestId}`,
      tool: SEND_DRAFT_REQUEST_TOOL,
    },
  });
  return requestId;
}

const answers = (
  requestId: string,
  decision: "allow" | "deny",
  { by = world.asker, remember = false } = {},
) =>
  answerAs(db, by, world.giverSessionId, {
    request_id: requestId,
    kind: "permission",
    decision,
    ...(remember && { remember: "session" as const }),
  });

const allowed = async (draftId: string, message = TEXT): Promise<string> => {
  const requestId = await asked(draftId, message);
  await answers(requestId, "allow");
  return requestId;
};

const rowOf = async (id: string) => {
  const [row] = await db
    .select()
    .from(assistantDrafts)
    .where(eq(assistantDrafts.id, id));
  if (row === undefined) throw new Error("no draft");
  return row;
};

/** The card's context of the request, as a surface and the API read it. */
const cardOf = async (requestId: string) => {
  const store = createPostgresPendingRequests(db);
  const display = await store.displayOf(
    world.workspaceId,
    world.giverSessionId,
    requestId,
  );
  return display?.kind === "permission" ? display.context.draft : undefined;
};

const gone = async () =>
  (await sendTo(randomUUID())) as { text: string; isError: boolean };

test("only the assistant has them", async () => {
  const names = [
    SEND_TO_SESSION_TOOL,
    START_TEAM_SESSION_TOOL,
    SEND_DRAFT_TOOL,
  ];
  const listed = await toolsOf(db, world, world.giverSessionId);
  expect(listed).toEqual(expect.arrayContaining(names));
  const other = await sessionOf(world.asker, "private");
  const others = await toolsOf(db, world, other);
  expect(names.filter((name) => others.includes(name))).toHaveLength(0);
});

test("a session its person alone reads takes the text at once, as the assistant's word", async () => {
  const target = await sessionOf(world.asker, "private");
  expect(await sendTo(target)).toMatchObject({
    isError: false,
    text: expect.stringContaining("answered in that session's own thread"),
  });
  expect(await messagesOf(target)).toEqual(["Get the release ready.", TEXT]);
  const { items: shown } = await world.sessions.listTurns(world.asker, target, {
    limit: 20,
  });
  expect(shown.at(-1)?.requester).toMatchObject({
    id: idOf(world.asker),
    via_assistant: true,
    by_agent: true,
  });
  // Nothing of the assistant's own session is told with it.
  expect(JSON.stringify(shown)).not.toContain(world.giverSessionId);
  // The same call of the same turn sends nothing twice.
  expect((await sendTo(target)).text).toContain("already");
  expect(await messagesOf(target)).toHaveLength(2);
});

describe("[보안] where others read", () => {
  test("nothing goes before its person sends it, and then once", async () => {
    const target = await sessionOf(world.asker, "workspace");
    const draft = await offered(sendTo(target));
    expect(await messagesOf(target)).toHaveLength(1);

    // Called with nobody asked: a model told to skip the question gets here.
    expect((await confirm(draft)).text).toContain(
      "has not sent this very text",
    );
    expect(await messagesOf(target)).toHaveLength(1);

    const request = await allowed(draft);
    expect(await cardOf(request)).toMatchObject({
      to: "session",
      name: TITLE,
      state: "open",
      readers: { channel: null, share: { scope: "workspaceLimited" } },
    });
    const both = await Promise.all([confirm(draft), confirm(draft)]);
    expect(both.some(({ isError }) => !isError)).toBe(true);
    expect((await confirm(draft)).text).toContain("went already");
    expect(await messagesOf(target)).toEqual(["Get the release ready.", TEXT]);
    expect((await cardOf(request))?.state).toBe("sent");

    const { items: shown } = await world.sessions.listTurns(
      world.asker,
      target,
      { limit: 20 },
    );
    const requester = shown.at(-1)?.requester;
    expect(requester?.via_assistant).toBe(true);
    // Its person saw it: their own word, not an agent's.
    expect(requester?.by_agent).toBeUndefined();
    expect(JSON.stringify(shown)).not.toContain(world.giverSessionId);
  });

  test("a text its person did not send does not go", async () => {
    const target = await sessionOf(world.asker, "workspace");
    const draft = await offered(sendTo(target));
    await answers(await asked(draft), "deny");
    expect((await confirm(draft)).isError).toBe(true);
    expect(await messagesOf(target)).toHaveLength(1);
  });

  test("one sent for a text or a draft is for no other", async () => {
    const target = await sessionOf(world.asker, "workspace");
    const draft = await offered(sendTo(target));
    await allowed(draft);
    expect((await confirm(draft, `${TEXT} And Monday.`)).isError).toBe(true);
    const another = await offered(sendTo(target, "Another text."));
    expect((await confirm(another, "Another text.")).isError).toBe(true);
    expect(await messagesOf(target)).toHaveLength(1);
  });

  test("an allow for the session sends no later text", async () => {
    const target = await sessionOf(world.asker, "workspace");
    const draft = await offered(sendTo(target));
    await answers(await asked(draft), "allow", { remember: true });
    const later = await offered(sendTo(target, "Another text."));
    expect((await confirm(later, "Another text.")).text).toContain(
      "has not sent this very text",
    );
    expect(await messagesOf(target)).not.toContain("Another text.");
  });

  const changes = {
    "its title": async (target: SessionId) => {
      await db
        .update(sessions)
        .set({ title: "Release 43", titleSource: "user" })
        .where(eq(sessions.id, target));
    },
    "who reads it": async (target: SessionId) => {
      const other = await person(db, world.workspaceId, "member");
      await createSessionShareService({
        authorization: databasePolicy(db),
        store: createPostgresSessionShareStore(db),
      }).setShare(world.asker, target, {
        scope: "people",
        user_ids: [idOf(other)],
      });
    },
  };
  for (const [what, change] of Object.entries(changes)) {
    test(`once ${what} changed it does not go, and is shown again`, async () => {
      const target = await sessionOf(world.asker, "workspace");
      const draft = await offered(sendTo(target));
      const request = await allowed(draft);
      await change(target);
      const { text, isError } = await confirm(draft);
      expect(isError).toBe(true);
      expect(text).toContain("changed since the person was shown it");
      expect(await messagesOf(target)).toHaveLength(1);
      expect((await cardOf(request))?.state).toBe("changed");

      const again = draftIn(text);
      expect(again).not.toBe(draft);
      await allowed(again);
      expect((await confirm(again)).isError).toBe(false);
      expect(await messagesOf(target)).toHaveLength(2);
    });
  }

  test("a session it may not write to is as one that is not there", async () => {
    const none = await gone();
    expect(none.isError).toBe(true);
    const other = await person(db, world.workspaceId, "member");
    await joinTeamOf(db, world, world.receiver.agentId, other);
    const theirs = await sessionOf(other, "private");
    expect(await sendTo(theirs)).toEqual(none);
    expect(await messagesOf(theirs)).toHaveLength(1);

    const shared = await sessionOf(world.asker, "workspace");
    const draft = await offered(sendTo(shared));
    const request = await allowed(draft);
    await makeReceiverPrivate(db, world);
    expect(await confirm(draft)).toEqual(none);
    expect(await messagesOf(shared)).toHaveLength(1);
    const card = await cardOf(request);
    expect(card?.state).toBe("refused");
  });

  test("a hidden session is as one that is not there, also once its person sent it", async () => {
    const none = await gone();
    const target = await sessionOf(world.asker, "workspace");
    const draft = await offered(sendTo(target));
    await allowed(draft);
    await hidingBy(
      db,
      world.workspaceId,
      await person(db, world.workspaceId, "owner"),
    ).hide(target);
    expect(await sendTo(target, "Another text.")).toEqual(none);
    expect(await confirm(draft)).toEqual(none);
    expect(await messagesOf(target)).toHaveLength(1);
  });

  test("a stopped session is not written to, and the card says no more than that", async () => {
    const target = await sessionOf(world.asker, "workspace");
    const draft = await offered(sendTo(target));
    const request = await allowed(draft);
    await db
      .update(sessions)
      .set({ admissionState: "paused", pauseReason: "emergency_stopped" })
      .where(eq(sessions.id, target));
    expect((await confirm(draft)).isError).toBe(true);
    expect(await messagesOf(target)).toHaveLength(1);
    const card = await cardOf(request);
    expect(card?.state).toBe("refused");
    expect(draftCardWords(card as AssistantDraft, "ko").ended).toBe(
      "🚫 보내지 않았습니다. 지금은 이 세션에 보낼 수 없습니다.",
    );
  });

  test("the card names nothing its person may not see now", async () => {
    const other = await person(db, world.workspaceId, "member");
    await joinTeamOf(db, world, world.receiver.agentId, other);
    const target = await sessionOf(other, "workspace");
    const request = await asked(await offered(sendTo(target)));
    expect(await cardOf(request)).toMatchObject({ name: TITLE });
    await shownTo("private", target);
    const card = await cardOf(request);
    expect(card).toMatchObject({ to: "session", readers: "others" });
    expect(card).not.toHaveProperty("name");
  });

  test("neither the text nor a title is kept with the draft or its receipt", async () => {
    const target = await sessionOf(world.asker, "workspace");
    const draft = await offered(sendTo(target));
    await allowed(draft);
    await confirm(draft);
    const kept = JSON.stringify([
      await rowOf(draft),
      await db
        .select()
        .from(receipts)
        .where(eq(receipts.operation, "hand_off_work")),
    ]);
    expect(kept).toContain(draft);
    expect(kept).not.toContain("release off until Friday");
    expect(kept).not.toContain(TITLE);
  });
});

test("the session's Slack thread is shown the text as from the person's assistant", async () => {
  const target = await sessionOf(world.asker, "workspace");
  const { linkId } = await fixtureSessionThread(db, target);
  const draft = await offered(sendTo(target));
  await allowed(draft);
  expect((await confirm(draft)).isError).toBe(false);
  const owed =
    await createPostgresSlackOutboxStore(db).unpostedInstructions(100);
  expect(owed.filter((each) => each.sessionLinkId === linkId)).toMatchObject([
    { channel: "assistant", message: TEXT },
  ]);
});

test("[보안] finds the sessions its person sees of other agents, and nobody else's", async () => {
  const other = await person(db, world.workspaceId, "member");
  await joinTeamOf(db, world, world.receiver.agentId, other);
  const theirs = await sessionOf(other, "private");
  const mine = await sessionOf(world.asker, "private");
  const shared = await sessionOf(other, "workspace");
  const { worker } = await running();
  const finds = async (sessionId: SessionId, attemptId: string) => {
    const answer = await createWerftMcpServer({
      parts: [
        wireWorkFinding({
          db,
          consoleOrigin: "https://werft.example",
          authorization: databasePolicy(db),
          readers: { settle: async () => {} },
          events: createPostgresSessionReader(db),
        }).part,
      ],
      version: "test",
    })(
      { sessionId, attemptId },
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "find_work", arguments: {} },
      },
      randomUUID(),
    );
    const { structuredContent } = answer?.result as {
      structuredContent: { works: { id: string; agent?: string }[] };
    };
    return structuredContent.works;
  };
  const found = await finds(
    world.giverSessionId,
    worker.scope.attempt_id as string,
  );
  const ids = found.map(({ id }) => id);
  expect(ids).toEqual(expect.arrayContaining([mine, shared]));
  expect(ids).not.toContain(theirs);
  const [agent] = await db
    .select({ name: agents.name })
    .from(agents)
    .where(eq(agents.id, world.receiver.agentId));
  expect(found.find(({ id }) => id === mine)?.agent).toBe(agent?.name);

  // Another agent still finds its own alone.
  await client.exec("SET session_replication_role = replica");
  await db
    .update(agents)
    .set({ kind: "agent" })
    .where(eq(agents.id, world.giver.agentId));
  await client.exec("SET session_replication_role = DEFAULT");
  expect(
    await finds(world.giverSessionId, worker.scope.attempt_id as string),
  ).toHaveLength(0);
});

describe("a new session the team sees", () => {
  test("[보안] begins once its person sent it, and the assistant hears of its end once", async () => {
    const before = await db.$count(sessions);
    const draft = await offered(startWith());
    expect(await db.$count(sessions)).toBe(before);
    const request = await allowed(draft);
    expect(await cardOf(request)).toMatchObject({ to: "agent", state: "open" });
    expect((await confirm(draft)).isError).toBe(false);
    const { toSessionId } = await rowOf(draft);
    const made = toSessionId as SessionId;
    expect(await messagesOf(made)).toEqual([TEXT]);
    const colleague = await person(db, world.workspaceId, "member");
    await joinTeamOf(db, world, world.receiver.agentId, colleague);
    expect(
      (await world.sessions.getSession(colleague, made)).id as string,
    ).toBe(made);

    const pass = () => passOf(db, world.sessions).runOnce();
    await pass();
    expect(await messagesOf(world.giverSessionId)).toHaveLength(1);
    await endLastTurn(db, world.giverSessionId, "completed", { result: "Ok." });
    await endLastTurn(db, made, "completed", { result: "A secret of theirs." });
    await db.update(assistantDrafts).set({ lookAgainAt: null });
    await pass();
    await pass();
    const told = await messagesOf(world.giverSessionId);
    expect(told).toHaveLength(2);
    expect(told[1]).toContain(made);
    // What it says is read as its person sees it then.
    expect(told[1]).not.toContain("A secret of theirs.");
  });

  test("its worker is given what one its person began is given", async () => {
    const draft = await offered(startWith());
    await allowed(draft);
    await confirm(draft);
    const { session_id: own } = await world.sessions.createSession(
      world.asker,
      {
        idempotencyKey: randomUUID(),
        body: { agent_id: world.receiver.agentId, message: TEXT },
      },
    );
    const { toSessionId } = await rowOf(draft);
    expect(
      differing(
        await givenToWorker(db, toSessionId as SessionId),
        await givenToWorker(db, own),
      ),
    ).toEqual([]);
  });

  test("[보안] an agent its person may not use is as one that is not there", async () => {
    const none = await call(START_TEAM_SESSION_TOOL, {
      agent_id: randomUUID(),
      message: TEXT,
    });
    const draft = await offered(startWith());
    await allowed(draft);
    await makeReceiverPrivate(db, world);
    expect(await startWith("Another text.")).toEqual(none);
    const before = await db.$count(sessions);
    expect(await confirm(draft)).toEqual(none);
    expect(await db.$count(sessions)).toBe(before);
  });
});
