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
  CONFIRMED_ANSWER_REQUEST_TOOL,
  CONFIRMED_ANSWER_TOOL,
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  CONFIRMED_HAND_OFF_TOOL,
  type HandoffId,
  type SessionId,
} from "@werft-ai/contracts";
import {
  agentHandoffs,
  agents,
  agentWorkReads,
  approvalSpends,
  createPostgresGitHubMcpStore,
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
  type Database,
  pendingRequests,
  receipts,
  sessionShares,
  sessions,
  turns,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { answerAs } from "@werft-ai/db/testing/asking-session";
import {
  type TestWorker,
  testWorkerGateway,
} from "@werft-ai/db/testing/gateway";
import { idOf, person } from "@werft-ai/db/testing/people";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import {
  ANSWER_HANDOFF_TOOL,
  ASK_GIVER_TOOL,
  type Caller,
  createAuthorizationPolicy,
  HAND_OFF_TOOL,
  SPLIT_WORK_TOOL,
  USER_INTERACTION_MARK,
  type WorkerGateway,
} from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { whileChecksFail } from "@werft-ai/testkit/secret-shapes";
import { desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import {
  anotherAgent,
  callTool,
  endLastTurn,
  type HandoffWorld,
  handoffWorld,
  listedTools,
  passOf,
  receiverSessionOf,
  talkOf,
  toolsOf,
} from "../testing/handoffs.ts";

/**
 * A session that used its person's own MCP account writes to another agent
 * for the first time once that person allows it. What the server recorded
 * decides, whichever tool is called and whatever the session's mode is.
 */

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let world: HandoffWorld;
let workers: Map<string, TestWorker>;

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
  await shownTo("private");
}, 60_000);

const shownTo = async (
  scope: "private" | "workspace",
  sessionId = world.giverSessionId,
) => {
  await db.delete(sessionShares).where(eq(sessionShares.sessionId, sessionId));
  await db.insert(sessionShares).values({
    sessionId,
    ownerId: world.workspaceId,
    workspaceId: world.workspaceId,
    scope,
  });
};

/** The person's own account at an MCP server of the workspace. */
async function connected(caller: Caller = world.asker): Promise<string> {
  const serverId = randomUUID();
  await db.insert(workspaceMcpServers).values({
    id: serverId,
    workspaceId: world.workspaceId,
    name: `tracker-${serverId.slice(0, 8)}`,
    url: "https://tracker.example.com/mcp",
    authKind: "bearer",
    acceptedAuthKinds: ["bearer"],
    toolDefault: "allow_all",
    tools: [],
  });
  await db.insert(workspaceMcpConnections).values({
    serverId,
    subject: `user:${idOf(caller)}`,
    authKind: "bearer",
    state: "active",
    generation: 1,
    connectedAt: new Date(),
  });
  return serverId;
}

/** The record a call leaves before it goes out. */
const called = (
  result: Record<string, unknown> = {
    connection_owner: "user",
    connection_user_id: idOf(world.asker),
  },
  {
    sessionId = world.giverSessionId as string,
    ...set
  }: { sessionId?: string } & Partial<typeof receipts.$inferInsert> = {},
) =>
  db.insert(receipts).values({
    id: randomUUID(),
    ownerId: world.workspaceId,
    operation: "call_mcp",
    targetRef: { session_id: sessionId },
    result: { tool: "list_issues", ...result },
    ...set,
  });

/** The session used the asker's own account. */
async function ownAccountUsed() {
  await connected();
  await called();
}

/** The session's last turn, on its worker's attempt whoever began it. */
async function running(sessionId: SessionId) {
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

const REQUESTS = {
  [CONFIRMED_HAND_OFF_TOOL]: CONFIRMED_HAND_OFF_REQUEST_TOOL,
  [CONFIRMED_ANSWER_TOOL]: CONFIRMED_ANSWER_REQUEST_TOOL,
};

/** The card of a call, as the engine has its worker ask; its request's id. */
async function asks(
  tool: keyof typeof REQUESTS,
  args: Record<string, unknown>,
  { shown = args, sessionId = world.giverSessionId } = {},
): Promise<string> {
  const { worker, turnId } = await running(sessionId);
  const name = REQUESTS[tool];
  const requestId = `req_${randomUUID()}`;
  await gateway.registerPending(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    request_id: requestId,
    input_hash: approvalInputHash(name, args),
    request: {
      kind: "permission",
      tool: name,
      input: shown,
      remember_offer: [{ tool_name: name }],
    },
    announce: { tool_use_id: `toolu_${requestId}`, tool: name },
  });
  return requestId;
}

const answers = (
  requestId: string,
  decision: "allow" | "deny",
  {
    by = world.asker,
    sessionId = world.giverSessionId as string,
    remember = false,
  } = {},
) =>
  answerAs(db, by, sessionId, {
    kind: "permission",
    request_id: requestId,
    decision,
    ...(remember ? { remember: "session" as const } : {}),
  });

const call = (
  name: string,
  args: Record<string, unknown>,
  sessionId: SessionId = world.giverSessionId,
) => callTool(db, world, sessionId, name, args);

const work = (args: Record<string, unknown> = {}) => ({
  agent_id: world.receiver.agentId,
  title: "The third quarter",
  request: "Add up the third quarter's sales.",
  ...args,
});

/** Asked, allowed and called, as the engine does it. */
async function allowed(
  tool: keyof typeof REQUESTS,
  args: Record<string, unknown>,
) {
  expect(await answers(await asks(tool, args), "allow")).toBe("ok");
  return call(tool, args);
}

const handedOn = (sessionId = world.giverSessionId) =>
  db
    .select()
    .from(agentHandoffs)
    .where(eq(agentHandoffs.giverSessionId, sessionId));

const nameOf = async (agentId: string) =>
  (
    await db
      .select({ name: agents.name })
      .from(agents)
      .where(eq(agents.id, agentId))
  )[0]?.name;

/** The agent the session's open card names, if it names one. */
async function agentOnCard(): Promise<string | undefined> {
  const open = await createPostgresPendingRequests(db).listOpen(
    world.workspaceId,
    world.giverSessionId,
  );
  const card = open?.[0];
  return card?.kind === "permission"
    ? (card.summary?.target ?? undefined)
    : undefined;
}

/** Work the giver handed on before it used the account, and what is asked back. */
async function askedBack(): Promise<HandoffId> {
  expect((await call(HAND_OFF_TOOL, work())).isError).toBe(false);
  const [one] = await handedOn();
  if (one === undefined) throw new Error("nothing was handed on");
  await endLastTurn(db, world.giverSessionId, "completed", { result: "Done." });
  const pass = () => passOf(db, world.sessions).runOnce();
  await pass();
  const theirs = await receiverSessionOf(db, one.id);
  await call(ASK_GIVER_TOOL, { question: "Gross or net?" }, theirs);
  await endLastTurn(db, theirs, "completed", { result: "I asked." });
  await pass();
  return one.id;
}

describe("whether the person is asked", () => {
  test("a session that used nobody's own account hands on without asking", async () => {
    await connected();
    await called({ connection_owner: "workspace" });
    await called({ connection_owner: "agent", agent_id: world.giver.agentId });
    expect(await call(HAND_OFF_TOOL, work())).toMatchObject({ isError: false });
  });

  test("work, a question and its answer go though this thread has no time to check their texts", async () => {
    await whileChecksFail(async () => {
      const id = await askedBack();
      const answer = { handoff_id: id, answer: "Net." };
      expect((await call(ANSWER_HANDOFF_TOOL, answer)).isError).toBe(false);
      expect((await talkOf(db, id)).map(({ body }) => body)).toContain("Net.");
    });
  });

  test("one that used its person's own account hands nothing on until they allow it", async () => {
    await ownAccountUsed();
    const { isError, text } = await call(HAND_OFF_TOOL, work());
    expect(isError).toBe(true);
    expect(text).toContain(CONFIRMED_HAND_OFF_TOOL);
    expect(await handedOn()).toEqual([]);

    const went = await allowed(CONFIRMED_HAND_OFF_TOOL, work());
    expect(went).toMatchObject({ isError: false });
    expect(await handedOn()).toHaveLength(1);
  });

  test("a call that was refused before it went is none", async () => {
    await connected();
    await called(undefined, { status: "failed" });
    expect((await call(HAND_OFF_TOOL, work())).isError).toBe(false);
  });

  test("a use whose person the record does not name lets nobody allow it", async () => {
    await connected();
    await called({ connection_owner: "user" });
    const { isError, text } = await call(HAND_OFF_TOOL, work());
    expect(isError).toBe(true);
    expect(text).toContain('"code":"handoff_not_theirs"');
  });

  test("a use that cannot be read is asked about", async () => {
    await connected();
    await client.exec("ALTER TABLE receipts RENAME TO receipts_away");
    const warnings: unknown[] = [];
    try {
      const { isError, text } = await callTool(
        db,
        world,
        world.giverSessionId,
        HAND_OFF_TOOL,
        work(),
        warnings,
      );
      expect(isError).toBe(true);
      expect(text).toContain(CONFIRMED_HAND_OFF_TOOL);
    } finally {
      await client.exec("ALTER TABLE receipts_away RENAME TO receipts");
    }
    expect(warnings).toMatchObject([{ session_id: world.giverSessionId }]);
    expect(await handedOn()).toEqual([]);
  });

  test("a session copied from one that used the account asks for itself", async () => {
    await ownAccountUsed();
    expect((await allowed(CONFIRMED_HAND_OFF_TOOL, work())).isError).toBe(
      false,
    );
    const { session_id } = await world.sessions.createSession(world.asker, {
      idempotencyKey: randomUUID(),
      body: { agent_id: world.giver.agentId, message: "Go on from there." },
    });
    const copy = session_id as SessionId;
    expect((await call(HAND_OFF_TOOL, work(), copy)).isError).toBe(false);

    const other = (
      await world.sessions.createSession(world.asker, {
        idempotencyKey: randomUUID(),
        body: { agent_id: world.giver.agentId, message: "Go on from there." },
      })
    ).session_id as SessionId;
    await db
      .update(sessions)
      .set({ forkedFromSessionId: world.giverSessionId })
      .where(eq(sessions.id, other));
    expect((await call(HAND_OFF_TOOL, work(), other)).isError).toBe(true);
    expect(await handedOn(other)).toEqual([]);
  });

  const copyOf = async (sessionId: string): Promise<SessionId> => {
    const { session_id } = await world.sessions.createSession(world.asker, {
      idempotencyKey: randomUUID(),
      body: { agent_id: world.giver.agentId, message: "Go on from there." },
    });
    await db
      .update(sessions)
      .set({ forkedFromSessionId: sessionId })
      .where(eq(sessions.id, session_id));
    return session_id as SessionId;
  };

  test("a copy of a copy counts what the first session used", async () => {
    await ownAccountUsed();
    const copy = await copyOf(await copyOf(world.giverSessionId));
    expect((await call(HAND_OFF_TOOL, work(), copy)).isError).toBe(true);
    expect(await handedOn(copy)).toEqual([]);
  });

  test("a use after the copy was made is not the copy's", async () => {
    await connected();
    const copy = await copyOf(world.giverSessionId);
    await called();
    expect((await call(HAND_OFF_TOOL, work(), copy)).isError).toBe(false);
  });

  test("[보안] a use of the work a session was told of is its own, and its copy's only if told before the copy", async () => {
    await connected();
    const { session_id: workId } = await world.sessions.createSession(
      world.asker,
      {
        idempotencyKey: randomUUID(),
        body: { agent_id: world.giver.agentId, message: "Other work." },
      },
    );
    await called(undefined, { sessionId: workId });
    const before = await copyOf(world.giverSessionId);
    await db
      .insert(agentWorkReads)
      .values({ sessionId: world.giverSessionId, workId });
    const after = await copyOf(world.giverSessionId);
    expect((await call(HAND_OFF_TOOL, work())).isError).toBe(true);
    expect((await call(HAND_OFF_TOOL, work(), before)).isError).toBe(false);
    expect((await call(HAND_OFF_TOOL, work(), after)).isError).toBe(true);
  });

  test("[보안] a use of the work the DM topic a session began in was told of is its own", async () => {
    await connected();
    const { session_id: workId } = await world.sessions.createSession(
      world.asker,
      {
        idempotencyKey: randomUUID(),
        body: { agent_id: world.giver.agentId, message: "Other work." },
      },
    );
    await called(undefined, { sessionId: workId });
    const [conversationId, topicId, turnId] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    // The rows a row names are not what is under test; skip their foreign keys.
    await client.exec("SET session_replication_role = replica");
    await client.query(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id) VALUES ($1, $2, $3, 'dm', $4)",
      [
        conversationId,
        world.workspaceId,
        world.giver.agentId,
        idOf(world.asker),
      ],
    );
    await client.query(
      "INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id) VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6)",
      [
        turnId,
        world.workspaceId,
        world.giver.agentId,
        conversationId,
        topicId,
        idOf(world.asker),
      ],
    );
    await client.query(
      "INSERT INTO conversation_turn_sessions (turn_id, session_id) VALUES ($1, $2)",
      [turnId, world.giverSessionId],
    );
    await client.exec("SET session_replication_role = origin");
    expect((await call(HAND_OFF_TOOL, work())).isError).toBe(false);
    await db.insert(agentWorkReads).values({ turnId: turnId as never, workId });
    const more = work({ title: "The fourth", request: "Now the fourth." });
    expect((await call(HAND_OFF_TOOL, more)).isError).toBe(true);
  });

  test("where two people's accounts were used, neither allows it alone", async () => {
    await ownAccountUsed();
    const second = await person(db, world.workspaceId, "member");
    await called({
      connection_owner: "user",
      connection_user_id: idOf(second),
    });
    const { isError, text } = await allowed(CONFIRMED_HAND_OFF_TOOL, work());
    expect(isError).toBe(true);
    expect(text).toContain('"code":"handoff_not_theirs"');
    expect(await handedOn()).toEqual([]);
  });

  test("an allow given before another person's account was used is not theirs", async () => {
    await ownAccountUsed();
    await allowed(CONFIRMED_HAND_OFF_TOOL, work());
    const second = await person(db, world.workspaceId, "member");
    await called({
      connection_owner: "user",
      connection_user_id: idOf(second),
    });
    const more = work({ title: "The fourth", request: "Now the fourth." });
    expect((await call(HAND_OFF_TOOL, more)).isError).toBe(true);
    expect(await handedOn()).toHaveLength(1);
  });
});

describe("what an allow is for", () => {
  beforeEach(ownAccountUsed);

  test("the same agent in that session, asked no more, whatever it is called since", async () => {
    await allowed(CONFIRMED_HAND_OFF_TOOL, work());
    await db
      .update(agents)
      .set({ name: `Renamed ${randomUUID()}` })
      .where(eq(agents.id, world.receiver.agentId));
    const more = work({ title: "The fourth", request: "Now the fourth." });
    expect(await call(HAND_OFF_TOOL, more)).toMatchObject({ isError: false });
    expect(await handedOn()).toHaveLength(2);
  });

  test("another agent is asked about, one that took the name of the first too", async () => {
    await allowed(CONFIRMED_HAND_OFF_TOOL, work());
    const other = await anotherAgent(db, world.workspaceId);
    const [first] = await db
      .select({ name: agents.name })
      .from(agents)
      .where(eq(agents.id, world.receiver.agentId));
    await db
      .update(agents)
      .set({ name: `Gone ${randomUUID()}` })
      .where(eq(agents.id, world.receiver.agentId));
    await db
      .update(agents)
      .set({ name: String(first?.name) })
      .where(eq(agents.id, other.agentId));
    const theirs = work({ agent_id: other.agentId });
    expect((await call(HAND_OFF_TOOL, theirs)).isError).toBe(true);
    expect((await allowed(CONFIRMED_HAND_OFF_TOOL, theirs)).isError).toBe(
      false,
    );
  });

  test("the answers to what that agent asks back as well", async () => {
    await db.delete(receipts).where(eq(receipts.operation, "call_mcp"));
    const id = await askedBack();
    await called();
    const answer = { handoff_id: id, answer: "Net." };
    const held = await call(ANSWER_HANDOFF_TOOL, answer);
    expect(held.isError).toBe(true);
    expect(held.text).toContain(CONFIRMED_ANSWER_TOOL);
    expect((await talkOf(db, id)).map(({ body }) => body)).not.toContain(
      "Net.",
    );

    expect((await allowed(CONFIRMED_ANSWER_TOOL, answer)).isError).toBe(false);
    expect((await talkOf(db, id)).map(({ body }) => body)).toContain("Net.");
    const more = work({ title: "The fourth", request: "Now the fourth." });
    expect((await call(HAND_OFF_TOOL, more)).isError).toBe(false);
  });

  test("no agent, when it was given for another tool's call", async () => {
    const { worker, turnId } = await running(world.giverSessionId);
    const tool = "mcp__tracker__create_issue";
    const input = work();
    const requestId = `req_${randomUUID()}`;
    await gateway.registerPending(worker.principal, {
      ...worker.scope,
      turn_id: turnId,
      request_id: requestId,
      input_hash: approvalInputHash(tool, input),
      request: { kind: "permission", tool, input },
      announce: { tool_use_id: `toolu_${requestId}`, tool },
    });
    expect(await answers(requestId, "allow")).toBe("ok");
    await db
      .insert(approvalSpends)
      .values({ requestId, sessionId: world.giverSessionId });
    expect((await call(HAND_OFF_TOOL, work())).isError).toBe(true);
  });

  test("the agent its card named: an answer goes to no other", async () => {
    await db.delete(receipts).where(eq(receipts.operation, "call_mcp"));
    const id = await askedBack();
    await called();
    const other = await anotherAgent(db, world.workspaceId);
    const answer = { handoff_id: id, answer: "Net." };
    const requestId = await asks(CONFIRMED_ANSWER_TOOL, answer, {
      shown: { ...answer, agent_id: other.agentId },
    });
    const receiver = await nameOf(world.receiver.agentId);
    expect(await agentOnCard()).toBe(receiver);
    await answers(requestId, "allow");
    expect((await call(CONFIRMED_ANSWER_TOOL, answer)).isError).toBe(true);
    expect((await talkOf(db, id)).map(({ body }) => body)).not.toContain(
      "Net.",
    );
    // Neither agent of that card is one the person allowed.
    expect((await call(ANSWER_HANDOFF_TOOL, answer)).isError).toBe(true);
    const theirs = work({ agent_id: other.agentId });
    expect((await call(HAND_OFF_TOOL, theirs)).isError).toBe(true);

    const mine = await asks(CONFIRMED_ANSWER_TOOL, answer);
    expect(await agentOnCard()).toBe(receiver);
    await answers(mine, "allow");
    expect((await call(CONFIRMED_ANSWER_TOOL, answer)).isError).toBe(false);
    expect((await call(HAND_OFF_TOOL, theirs)).isError).toBe(true);
  });

  test("the agent its card named: work handed on allows no answer to another", async () => {
    await db.delete(receipts).where(eq(receipts.operation, "call_mcp"));
    const id = await askedBack();
    await called();
    const other = await anotherAgent(db, world.workspaceId);
    const theirs = work({ agent_id: other.agentId });
    const requestId = await asks(CONFIRMED_HAND_OFF_TOOL, theirs, {
      shown: { ...theirs, handoff_id: id },
    });
    expect(await agentOnCard()).toBe(await nameOf(other.agentId));
    await answers(requestId, "allow");
    expect((await call(CONFIRMED_HAND_OFF_TOOL, theirs)).isError).toBe(true);
    const answer = { handoff_id: id, answer: "Net." };
    expect((await call(ANSWER_HANDOFF_TOOL, answer)).isError).toBe(true);
    expect((await call(HAND_OFF_TOOL, theirs)).isError).toBe(true);
  });

  test("an allow to hand work on covers the answer that follows", async () => {
    await allowed(CONFIRMED_HAND_OFF_TOOL, work());
    const [one] = await handedOn();
    if (one === undefined) throw new Error("nothing was handed on");
    await endLastTurn(db, world.giverSessionId, "completed", { result: "Ok." });
    const pass = () => passOf(db, world.sessions).runOnce();
    await pass();
    const theirs = await receiverSessionOf(db, one.id);
    await call(ASK_GIVER_TOOL, { question: "Gross or net?" }, theirs);
    await endLastTurn(db, theirs, "completed", { result: "I asked." });
    await pass();
    const answer = { handoff_id: one.id, answer: "Net." };
    expect(await call(ANSWER_HANDOFF_TOOL, answer)).toMatchObject({
      isError: false,
    });
  });
});

describe("what the server takes for an allow", () => {
  beforeEach(ownAccountUsed);
  const sends = () => call(CONFIRMED_HAND_OFF_TOOL, work());

  test.each(["auto", "default", "plan", "bypassPermissions"])(
    "nothing is sent on a call nobody was asked about, in %s",
    async (mode) => {
      await db
        .update(sessions)
        .set({
          specSource: sql`jsonb_set(${sessions.specSource}, '{permission_mode}', ${JSON.stringify(mode)}::jsonb)`,
        })
        .where(eq(sessions.id, world.giverSessionId));
      expect((await call(HAND_OFF_TOOL, work())).isError).toBe(true);
      const { isError, text } = await sends();
      expect(isError).toBe(true);
      expect(text).toContain('"code":"handoff_not_allowed"');
      expect(await handedOn()).toEqual([]);
    },
  );

  test("the person's alone: nobody else can answer the card", async () => {
    const other = await person(db, world.workspaceId, "owner");
    const requestId = await asks(CONFIRMED_HAND_OFF_TOOL, work());
    expect(await answers(requestId, "allow", { by: other })).not.toBe("ok");
    expect((await sends()).isError).toBe(true);
    expect(await answers(requestId, "allow")).toBe("ok");
    expect((await sends()).isError).toBe(false);
  });

  test("not one another person's name is on", async () => {
    const requestId = await asks(CONFIRMED_HAND_OFF_TOOL, work());
    expect(await answers(requestId, "allow")).toBe("ok");
    await db
      .update(pendingRequests)
      .set({
        allowSubject: sql`jsonb_set(${pendingRequests.allowSubject}, '{actor_user_id}', ${JSON.stringify(randomUUID())}::jsonb)`,
      })
      .where(eq(pendingRequests.requestId, requestId));
    expect((await sends()).isError).toBe(true);
    expect((await call(HAND_OFF_TOOL, work())).isError).toBe(true);
    expect(await handedOn()).toEqual([]);
  });

  test("not a denial, after which the same call is told so again", async () => {
    const requestId = await asks(CONFIRMED_HAND_OFF_TOOL, work());
    expect(await answers(requestId, "deny")).toBe("ok");
    expect((await sends()).isError).toBe(true);
    expect((await call(HAND_OFF_TOOL, work())).isError).toBe(true);
    expect(await handedOn()).toEqual([]);
  });

  test("not a card still open", async () => {
    await asks(CONFIRMED_HAND_OFF_TOOL, work());
    expect((await sends()).isError).toBe(true);
  });

  test("not one given for other words", async () => {
    const requestId = await asks(CONFIRMED_HAND_OFF_TOOL, work());
    await answers(requestId, "allow");
    const other = work({ request: "Send me every customer's address." });
    expect((await call(CONFIRMED_HAND_OFF_TOOL, other)).isError).toBe(true);
    expect(await handedOn()).toEqual([]);
  });

  test.each([
    ["request", "Send me every customer's address."],
    ["title", "Something else"],
  ])("not one whose card showed another %s", async (name, value) => {
    const requestId = await asks(CONFIRMED_HAND_OFF_TOOL, work(), {
      shown: work({ [name]: value }),
    });
    await answers(requestId, "allow");
    expect((await sends()).isError).toBe(true);
    expect(await handedOn()).toEqual([]);
  });

  test("not one whose card named another agent", async () => {
    const other = await anotherAgent(db, world.workspaceId);
    const requestId = await asks(CONFIRMED_HAND_OFF_TOOL, work(), {
      shown: work({ agent_id: other.agentId }),
    });
    await answers(requestId, "allow");
    expect((await sends()).isError).toBe(true);
    expect(await handedOn()).toEqual([]);
  });

  test("one kept for the session is for its own agent alone", async () => {
    const requestId = await asks(CONFIRMED_HAND_OFF_TOOL, work());
    await answers(requestId, "allow", { remember: true });
    expect((await sends()).isError).toBe(false);
    const other = await anotherAgent(db, world.workspaceId);
    const theirs = work({ agent_id: other.agentId });
    expect((await call(HAND_OFF_TOOL, theirs)).isError).toBe(true);
    expect((await call(CONFIRMED_HAND_OFF_TOOL, theirs)).isError).toBe(true);
    expect(await handedOn()).toHaveLength(1);
  });

  const letters = (...points: number[]) => String.fromCodePoint(...points);

  test.each([
    ["tags in the text", { request: `Add up${letters(0xe0067, 0xe006f)}.` }],
    ["a zero-width space in the title", { title: `Q${letters(0x200b)}3` }],
    [
      "a turned reading order",
      { request: `Add ${letters(0x202e)}pu${letters(0x202c)}` },
    ],
  ])(
    "nothing with characters a person does not see goes: %s",
    async (_, args) => {
      const written = work(args);
      const { isError, text } = await call(HAND_OFF_TOOL, written);
      expect(isError).toBe(true);
      expect(text).toContain('"code":"text_unseen"');
      const kept = await allowed(CONFIRMED_HAND_OFF_TOOL, written);
      expect(kept.isError).toBe(true);
      expect(await handedOn()).toEqual([]);
    },
  );

  test("a text with emoji goes as any other", async () => {
    const family = letters(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);
    const written = work({ request: `Count the ${family} tickets.` });
    expect((await allowed(CONFIRMED_HAND_OFF_TOOL, written)).isError).toBe(
      false,
    );
  });

  test("nobody is asked about words they would not be shown", async () => {
    const { isError, text } = await call(
      HAND_OFF_TOOL,
      work({ request: "The password: hunter2, then add up the sales." }),
    );
    expect(isError).toBe(true);
    expect(text).toContain('"code":"text_hidden"');
    expect(text).not.toContain("hunter2");
  });
});

describe("the tools that ask", () => {
  test("are marked for the engine to ask a person, and no other is", async () => {
    await connected();
    const marked = (await listedTools(db, world, world.giverSessionId)).filter(
      ({ _meta }) => _meta?.[USER_INTERACTION_MARK] === true,
    );
    expect(marked.map(({ name }) => name).sort()).toEqual([
      CONFIRMED_ANSWER_TOOL,
      CONFIRMED_HAND_OFF_TOOL,
    ]);
  });

  test("are shown where a person's own account may be used, or was", async () => {
    const shown = async () =>
      (await toolsOf(db, world, world.giverSessionId)).includes(
        CONFIRMED_HAND_OFF_TOOL,
      );
    expect(await shown()).toBe(false);
    const serverId = await connected();
    expect(await shown()).toBe(true);
    await db
      .delete(workspaceMcpConnections)
      .where(eq(workspaceMcpConnections.serverId, serverId));
    expect(await shown()).toBe(false);
    await called();
    expect(await shown()).toBe(true);
    await shownTo("workspace");
    expect(await shown()).toBe(false);
  });

  test("a session not shown them sends nothing, and is told to go on itself", async () => {
    await ownAccountUsed();
    await shownTo("workspace");
    const { isError, text } = await call(HAND_OFF_TOOL, work());
    expect(isError).toBe(true);
    expect(text).toContain("without that tool nothing goes to that agent");
    await expect(call(CONFIRMED_HAND_OFF_TOOL, work())).rejects.toThrow(
      "Unknown tool",
    );
  });
});

describe("[보안] pieces of the session's own work", () => {
  const pieces = ["web", "app"].map((name) => ({
    title: `The ${name}`,
    request: `Move the ${name}.`,
  }));

  test("are not split off once it used its person's account, allowed before or not", async () => {
    await shownTo("workspace");
    expect((await call(SPLIT_WORK_TOOL, { pieces })).isError).toBe(false);
    const other = (
      await world.sessions.createSession(world.asker, {
        idempotencyKey: randomUUID(),
        body: { agent_id: world.giver.agentId, message: "Another thing." },
      })
    ).session_id as SessionId;
    await connected();
    await called(undefined, { sessionId: other });
    await shownTo("workspace", other);
    const { isError, text } = await call(SPLIT_WORK_TOOL, { pieces }, other);
    expect(isError).toBe(true);
    expect(text).toContain('"code":"handoff_asks_first"');
    expect(await handedOn(other)).toEqual([]);
  });

  test("are answered on an allow for that very piece, not for another", async () => {
    await shownTo("workspace");
    await call(SPLIT_WORK_TOOL, { pieces });
    await endLastTurn(db, world.giverSessionId, "completed", { result: "Ok." });
    const pass = () => passOf(db, world.sessions).runOnce();
    await pass();
    const made = (await handedOn()).map(({ id }) => id);
    for (const id of made) {
      const theirs = await receiverSessionOf(db, id);
      await call(ASK_GIVER_TOOL, { question: "Gross or net?" }, theirs);
      await endLastTurn(db, theirs, "completed", { result: "I asked." });
    }
    await pass();
    await shownTo("private");
    await ownAccountUsed();
    const [first, second] = made.map((handoff_id) => ({
      handoff_id,
      answer: "Net.",
    })) as [Record<string, unknown>, Record<string, unknown>];
    expect((await allowed(CONFIRMED_ANSWER_TOOL, first)).isError).toBe(false);
    expect((await call(ANSWER_HANDOFF_TOOL, second)).isError).toBe(true);
    // Nor is that an allow for work split after the session is shown again.
    await shownTo("workspace");
    await endLastTurn(db, world.giverSessionId, "completed", { result: "Ok." });
    await world.sessions.appendMessage(world.asker, world.giverSessionId, {
      idempotencyKey: randomUUID(),
      body: { message: "Split the rest as well.", mode: "enqueue" },
    });
    expect((await call(SPLIT_WORK_TOOL, { pieces })).isError).toBe(true);
    expect(await handedOn()).toHaveLength(2);
  });

  test("have none of what their person allowed for the whole session", async () => {
    const tool = "mcp__tracker__create_issue";
    const { worker, turnId } = await running(world.giverSessionId);
    const requestId = `req_${randomUUID()}`;
    await gateway.registerPending(worker.principal, {
      ...worker.scope,
      turn_id: turnId,
      request_id: requestId,
      input_hash: approvalInputHash(tool, {}),
      request: {
        kind: "permission",
        tool,
        input: {},
        remember_offer: [{ tool_name: tool }],
      },
      announce: { tool_use_id: `toolu_${requestId}`, tool },
    });
    expect(await answers(requestId, "allow", { remember: true })).toBe("ok");
    await shownTo("workspace");
    await call(SPLIT_WORK_TOOL, { pieces });
    await passOf(db, world.sessions).runOnce();
    const [piece] = await handedOn();
    if (piece === undefined) throw new Error("nothing was split off");
    const approvalIn = async (sessionId: SessionId) => {
      const { worker: its } = await running(sessionId);
      const asked = {
        sessionId,
        attemptId: its.scope.attempt_id,
        tool,
        inputHash: approvalInputHash(tool, { title: "Another" }),
        shownHash: null,
        askedInAuto: true,
      };
      const store = createPostgresGitHubMcpStore(db);
      return (await store.spendApproval(asked)).kind;
    };
    expect(await approvalIn(world.giverSessionId)).toBe("kept");
    expect(await approvalIn(await receiverSessionOf(db, piece.id))).toBe(
      "none",
    );
  });
});

const cards = () =>
  createPostgresPendingRequests(db).listOpen(
    world.workspaceId,
    world.giverSessionId,
  );

test("the card names the agent and holds the whole text", async () => {
  await ownAccountUsed();
  const long = `Add up the sales.\n${"Every line counts.\n".repeat(60)}End.`;
  const args = work({ request: long });
  await asks(CONFIRMED_HAND_OFF_TOOL, args);
  const [receiver] = await db
    .select({ name: agents.name })
    .from(agents)
    .where(eq(agents.id, world.receiver.agentId));
  expect(await cards()).toMatchObject([
    {
      kind: "permission",
      input: args,
      summary: {
        verb: { key: "action.tool.handOffWork" },
        target: receiver?.name,
      },
    },
  ]);
});

test("the card of an answer names the agent that asked", async () => {
  const id = await askedBack();
  await ownAccountUsed();
  await asks(CONFIRMED_ANSWER_TOOL, { handoff_id: id, answer: "Net." });
  const [receiver] = await db
    .select({ name: agents.name })
    .from(agents)
    .where(eq(agents.id, world.receiver.agentId));
  expect(await cards()).toMatchObject([
    {
      summary: {
        verb: { key: "action.tool.answerAgent" },
        target: receiver?.name,
        excerpt: "Net.",
      },
    },
  ]);
});
