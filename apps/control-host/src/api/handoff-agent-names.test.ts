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
import type { SessionId } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agents,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
  type Database,
  events,
  turns,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { testWorkerGateway } from "@werft-ai/db/testing/gateway";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import {
  ANSWER_HANDOFF_TOOL,
  ASK_GIVER_TOOL,
  agentMark,
  type Caller,
  createSessionShareService,
  HAND_OFF_TOOL,
  HANDOFF_AGENTS_TOOL,
  READ_HANDOFFS_TOOL,
  UNTOLD_AGENT,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, desc, eq, notInArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import {
  callTool,
  endLastTurn,
  type HandoffWorld,
  handoffWorld,
  joinTeamOf,
  makeReceiverPrivate,
  passOf,
  receiverSessionOf,
} from "../testing/handoffs.ts";
import { workspaceRelease } from "../testing/releases.ts";

/**
 * Which agent worked with which, in what is read of the two sessions: told
 * to whoever is told of that agent, and to the engine that works with it.
 */

const GIVER = "the planner";
const RECEIVER = "the bookkeeper";

let client: PGlite;
let db: Database;
let world: HandoffWorld;
/** Sees the giver's session by a share, and may use neither agent's own. */
let outsider: Caller;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  world = await handoffWorld(db);
  const { workspaceId, giver, receiver, asker, giverSessionId } = world;
  for (const [{ agentId }, name] of [
    [giver, GIVER],
    [receiver, RECEIVER],
  ] as const) {
    await db.update(agents).set({ name }).where(eq(agents.id, agentId));
  }
  await makeReceiverPrivate(db, world);
  await joinTeamOf(db, world, receiver.agentId, asker);
  outsider = await person(db, workspaceId, "member");
  await createSessionShareService({
    authorization: databasePolicy(db),
    store: createPostgresSessionShareStore(db),
  }).setShare(asker, giverSessionId, {
    scope: "people",
    user_ids: [idOf(outsider)],
  });
}, 60_000);

const pass = () => passOf(db, world.sessions).runOnce();

/** The giver's agent left to a team neither of the two is in. */
const hideGiver = () =>
  makeReceiverPrivate(db, {
    workspaceId: world.workspaceId,
    receiver: world.giver,
  });

async function lastTurnOf(sessionId: SessionId) {
  const [last] = await db
    .select()
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(desc(turns.sequence))
    .limit(1);
  if (last === undefined) throw new Error("the session has no turn");
  return last;
}

/** Calls the tool, and keeps the call's events as its worker sends them. */
async function call(
  name: string,
  input: Record<string, unknown>,
  sessionId = world.giverSessionId,
) {
  const answer = await callTool(db, world, sessionId, name, input);
  const id = randomUUID();
  const event = {
    sessionId,
    turnId: (await lastTurnOf(sessionId)).id,
    attemptId: randomUUID(),
  };
  await db.insert(events).values([
    {
      ...event,
      type: "tool_use",
      sourceSequence: 1,
      payload: {
        type: "assistant",
        tool_call: { id, name: `mcp__werft__${name}`, input },
      },
    },
    {
      ...event,
      type: "tool_result",
      sourceSequence: 2,
      payload: {
        tool_result: {
          tool_call_id: id,
          text: answer.text,
          is_error: answer.isError,
        },
      },
    },
  ]);
  return answer.text;
}

const handOff = () =>
  call(HAND_OFF_TOOL, {
    agent_id: world.receiver.agentId,
    title: "The numbers",
    request: "Add up the sales.",
  });

const giverDone = () =>
  endLastTurn(db, world.giverSessionId, "completed", { result: "I asked." });

async function handoff() {
  const [row] = await db
    .select()
    .from(schema.agentHandoffs)
    .where(eq(schema.agentHandoffs.giverSessionId, world.giverSessionId));
  if (row === undefined) throw new Error("nothing was handed on");
  return row;
}

/** Handed on, the giver's turn over, and the receiver's session open. */
async function working() {
  await handOff();
  await giverDone();
  await pass();
  const { id } = await handoff();
  return { id, sessionId: await receiverSessionOf(db, id) };
}

const turnsRead = async (caller: Caller, sessionId: SessionId) =>
  (await world.sessions.listTurns(caller, sessionId, { limit: 50 })).items;

/** All that is read of the session, as text. */
async function read(caller: Caller, sessionId = world.giverSessionId) {
  const items = await turnsRead(caller, sessionId);
  const one = await Promise.all(
    items.map(({ turn_id }) =>
      world.sessions.getTurn(caller, sessionId, turn_id),
    ),
  );
  const page = await world.sessions.readEvents(caller, sessionId, {
    limit: 100,
    maxBytes: 1_000_000,
  });
  return JSON.stringify([items, one, page.items]);
}

const names = (text: string) => ({
  receiver: text.includes(RECEIVER),
  receiverId: text.includes(world.receiver.agentId),
  giver: text.includes(GIVER),
  giverId: text.includes(world.giver.agentId),
});
const nobody = {
  receiver: false,
  receiverId: false,
  giver: false,
  giverId: false,
};

describe("[보안] the session that handed work on names the agent that does it to those told of it", () => {
  test("where the work was done", async () => {
    const { sessionId } = await working();
    await endLastTurn(db, sessionId, "completed", { result: "It is 950." });
    await pass();
    await call(READ_HANDOFFS_TOOL, {});
    expect(names(await read(outsider))).toEqual(nobody);
    expect(names(await read(world.asker))).toMatchObject({
      receiver: true,
      receiverId: true,
    });
  });

  test("where the work never began", async () => {
    await handOff();
    await db
      .update(agents)
      .set({ status: "paused" })
      .where(eq(agents.id, world.receiver.agentId));
    await giverDone();
    await pass();
    await pass();
    expect(await handoff()).toMatchObject({
      state: "ended",
      receiverSessionId: null,
    });
    expect(names(await read(outsider))).toEqual(nobody);
    // Why nothing came of it is no word of an agent's.
    const told = (await turnsRead(outsider, world.giverSessionId)).at(-1);
    expect(told).not.toHaveProperty("message_withheld");
    expect(told?.message).toContain("that agent is paused");
    expect(told?.message).toContain(`to ${UNTOLD_AGENT}.`);
    expect(
      (await turnsRead(world.asker, world.giverSessionId)).at(-1)?.message,
    ).toContain(`to "${RECEIVER}".`);
  });

  test("in the list of those work can be handed to, though none was", async () => {
    expect(await call(HANDOFF_AGENTS_TOOL, {})).toContain(RECEIVER);
    const seen = await read(outsider);
    expect(names(seen)).toEqual(nobody);
    // That it asked is there.
    expect(seen).toContain(HANDOFF_AGENTS_TOOL);
    expect(names(await read(world.asker))).toMatchObject({ receiver: true });
    // Nor from the page that begins with the answer.
    const { items } = await world.sessions.readEvents(
      outsider,
      world.giverSessionId,
      { limit: 100, maxBytes: 1_000_000 },
    );
    const at = items.findIndex(({ event }) => event === "tool_use");
    const rest = await world.sessions.readEvents(
      outsider,
      world.giverSessionId,
      { limit: 100, maxBytes: 1_000_000, after: String(items[at]?.id) },
    );
    expect(rest.items[0]?.event).toBe("tool_result");
    expect(names(JSON.stringify(rest.items))).toEqual(nobody);
  });

  test("in a call that named it and was refused", async () => {
    await endLastTurn(db, world.giverSessionId, "completed", { result: "ok" });
    await call(HAND_OFF_TOOL, {
      agent_id: world.receiver.agentId.toUpperCase(),
      title: "The numbers",
      request: "Add up the sales.",
    });
    const seen = await read(outsider);
    expect(seen.toLowerCase()).not.toContain(world.receiver.agentId);
    expect(names(await read(world.asker)).receiverId).toBe(false);
    expect(await read(world.asker)).toContain(
      world.receiver.agentId.toUpperCase(),
    );
  });
});

describe("[보안] the session that was handed work names the agent that handed it to those told of it", () => {
  /** Its first turn asked something, and the giver's answer came in a next. */
  async function answered() {
    const { id, sessionId } = await working();
    await call(ASK_GIVER_TOOL, { question: "Gross or net?" }, sessionId);
    await endLastTurn(db, sessionId, "completed", { result: "I asked." });
    await pass();
    await call(ANSWER_HANDOFF_TOOL, { handoff_id: id, answer: "Net." });
    await pass();
    return sessionId;
  }

  test("in the request and in the answer, as it is called now", async () => {
    const sessionId = await answered();
    const messages = async () =>
      (await turnsRead(world.asker, sessionId)).map(({ message }) => message);
    const [request, answer] = await messages();
    expect(request).toContain(`Another agent, "${GIVER}", hands you`);
    expect(answer).toContain(`The agent, "${GIVER}", that handed you`);

    const renamed = "the planner of the north";
    await db
      .update(agents)
      .set({ name: renamed })
      .where(eq(agents.id, world.giver.agentId));
    for (const message of await messages()) expect(message).toContain(renamed);

    await hideGiver();
    for (const { message } of await servedTo(outsider, sessionId)) {
      expect(message).toContain(UNTOLD_AGENT);
      expect(names(message)).toEqual(nobody);
    }
  });

  /** The turns as the store serves them to someone let in to the session. */
  const servedTo = async (caller: Caller, sessionId: SessionId) => {
    const page = await createPostgresSessionReader(db).listTurns(
      world.workspaceId,
      sessionId,
      { limit: 50 },
      async () => ({ userId: idOf(caller), apiKeyId: null, agentIds: [] }),
    );
    // Whose turn it is stays with the service, which serves none of it.
    return (page?.items ?? []).map(({ agentId: _agent, ...turn }) => turn);
  };

  test("nor in a turn that runs that input again, whoever has it run", async () => {
    const { sessionId } = await working();
    const { id: _id, ...row } = await lastTurnOf(sessionId);
    const { via: _via, ...own } = row.requesterAuth as Record<string, unknown>;
    await db
      .insert(turns)
      .values({ ...row, sequence: row.sequence + 1, requesterAuth: own });
    await hideGiver();
    const items = await servedTo(outsider, sessionId);
    expect(items).toHaveLength(2);
    expect(names(JSON.stringify(items))).toEqual(nobody);
  });
});

test("the engine is told by name who works with it", async () => {
  const { sessionId } = await working();
  const gateway = testWorkerGateway(db, testCatalog());
  const { worker } = await claimLaunch(db, gateway, sessionId);
  const { input } = await gateway.nextInput(worker.principal, worker.scope);
  expect(input?.message).toContain(`Another agent, "${GIVER}", hands you`);
  expect(input?.message).not.toContain(world.giver.agentId);
});

test("[보안] what the judge of achievements reads of an input says neither the agent's id nor its name", async () => {
  const { sessionId } = await working();
  await endLastTurn(db, sessionId, "completed", { result: "It is 950." });
  const read = await schema
    .createPostgresAchievementJudgments(db)
    .transcript(sessionId, 20, new Date(0).toISOString());
  expect(read).toHaveLength(1);
  expect(read[0]?.message).toContain(`Another agent, ${UNTOLD_AGENT}, hands`);
  expect(names(JSON.stringify(read))).toEqual(nobody);
});

test("[보안] an id written into the work itself names no agent, to no reader and not to the engine", async () => {
  await workspaceRelease(db, { workspaceId: world.workspaceId });
  const { giver, receiver } = world;
  const [other] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, world.workspaceId),
        notInArray(agents.id, [giver.agentId, receiver.agentId]),
      ),
    );
  const third = other?.id ?? "";
  await db
    .update(agents)
    .set({ name: "the auditor" })
    .where(eq(agents.id, third));
  await call(HAND_OFF_TOOL, {
    agent_id: world.receiver.agentId,
    title: "The numbers",
    request: `Ask ${agentMark(third)} for the books.`,
  });
  await giverDone();
  await pass();
  const sessionId = await receiverSessionOf(db, (await handoff()).id);
  const [first] = await turnsRead(world.asker, sessionId);
  expect(first?.message).toContain(`"${GIVER}"`);
  expect(first?.message).toContain(`Ask ${UNTOLD_AGENT} for the books.`);
  const gateway = testWorkerGateway(db, testCatalog());
  const { worker } = await claimLaunch(db, gateway, sessionId);
  const { input } = await gateway.nextInput(worker.principal, worker.scope);
  expect(input?.message).not.toContain("the auditor");
});

test("[보안] what is kept of an input holds the agent's id and never its name", async () => {
  const { sessionId } = await working();
  await endLastTurn(db, sessionId, "completed", { result: "It is 950." });
  await pass();
  const kept = await db
    .select({ message: turns.message })
    .from(turns)
    .where(eq(turns.sessionId, world.giverSessionId));
  kept.push(await lastTurnOf(sessionId));
  const text = JSON.stringify(kept.map(({ message }) => message));
  expect(names(text)).toEqual({
    receiver: false,
    receiverId: true,
    giver: false,
    giverId: true,
  });
});

test("an audit read, whose reader is told of every agent, names them", async () => {
  const { sessionId } = await working();
  const owner = await person(db, world.workspaceId, "owner");
  await db
    .update(schema.workspaces)
    .set({ primaryOwnerUserId: idOf(owner) })
    .where(eq(schema.workspaces.id, world.workspaceId));
  const audit = await world.sessions.auditRead(owner, sessionId, {
    justification: "A person asked what was handed on.",
    justification_category: "other",
    justification_reference: "INC-1",
    limit: 50,
  });
  const [first] = audit.turns.items;
  expect(first?.message).toContain(`Another agent, "${GIVER}", hands you`);
  expect(first?.message).not.toContain("⟨agent:");
});

test("a list of agents says as much to one told of them all", async () => {
  await call(HANDOFF_AGENTS_TOOL, {});
  const rows = await db
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.sessionId, world.giverSessionId),
        eq(events.type, "tool_result"),
      ),
    );
  const seen = await read(world.asker);
  for (const { payload } of rows) {
    const { tool_result } = payload as { tool_result: { text: string } };
    expect(seen).toContain(JSON.stringify(tool_result.text).slice(1, -1));
  }
});
