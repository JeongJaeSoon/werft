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
import type { AgentId, HandoffId, SessionId } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agentHandoffs,
  agents,
  channelContexts,
  conversations,
  createPostgresSessionStops,
  createPostgresTurnInterrupts,
  type Database,
  sessions,
  slackInstallations,
  surfaceBindings,
  turns,
  users,
} from "@werft-ai/db";
import { testWorkerGateway } from "@werft-ai/db/testing/gateway";
import { idOf } from "@werft-ai/db/testing/people";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import {
  ANSWER_HANDOFF_TOOL,
  ASK_GIVER_TOOL,
  DECLINE_HANDOFF_TOOL,
  HAND_OFF_TOOL,
  HANDOFF_AGENTS_TOOL,
  READ_HANDOFFS_TOOL,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import {
  callTool,
  endLastTurn,
  type HandoffWorld,
  handoffRow,
  handoffWorld,
  makeReceiverPrivate,
  passOf,
  receiverSessionOf,
  talkOf,
  toolsOf,
} from "../testing/handoffs.ts";

/**
 * The tools a session's agent hands work on with, called as the built-in
 * `werft` server is: what the server knows of the calling turn decides, and
 * nothing an argument says does.
 */

let client: PGlite;
let db: Database;
let world: HandoffWorld;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  world = await handoffWorld(db);
}, 60_000);

const pass = () => passOf(db, world.sessions).runOnce();

const call = (
  name: string,
  args: Record<string, unknown> = {},
  sessionId: SessionId = world.giverSessionId,
) => callTool(db, world, sessionId, name, args);

const handOff = (args: Record<string, unknown> = {}) =>
  call(HAND_OFF_TOOL, {
    agent_id: world.receiver.agentId,
    title: "The third quarter",
    request: "Add up the third quarter's sales.",
    ...args,
  });

const handedOn = () =>
  db
    .select()
    .from(agentHandoffs)
    .where(eq(agentHandoffs.giverSessionId, world.giverSessionId))
    .orderBy(asc(agentHandoffs.createdAt));

/** The one handoff there is, made by a call of the tool. */
async function handed(): Promise<HandoffId> {
  const { isError, text } = await handOff();
  expect({ isError, text }).toMatchObject({ isError: false });
  const [one] = await handedOn();
  if (one === undefined) throw new Error("nothing was handed on");
  expect(text).toContain(one.id);
  return one.id;
}

const giverDone = () =>
  endLastTurn(db, world.giverSessionId, "completed", { result: "I asked." });

/** Handed on, the giver's turn over, and the receiver's session open. */
async function working() {
  const id = await handed();
  await giverDone();
  await pass();
  return { id, sessionId: await receiverSessionOf(db, id) };
}

/** Another turn of the giver's session, stored as told. */
async function nextTurn(as: Partial<typeof turns.$inferInsert>) {
  const [last] = await db
    .select()
    .from(turns)
    .where(eq(turns.sessionId, world.giverSessionId))
    .orderBy(desc(turns.sequence))
    .limit(1);
  if (last === undefined) throw new Error("the session has no turn");
  const { id: _id, startedAt: _started, ...row } = last;
  await db.insert(turns).values({
    ...row,
    sequence: last.sequence + 1,
    status: "queued",
    attemptId: null,
    endedAt: null,
    terminalReason: null,
    resultJson: null,
    createdAt: new Date(),
    ...as,
  });
}

/** Every value in it, by where it is. */
function leavesOf(value: unknown, at = ""): Map<string, string> {
  if (typeof value !== "object" || value === null || value instanceof Date) {
    return new Map([[at, String(value)]]);
  }
  return new Map(
    Object.entries(value).flatMap(([key, inner]) => [
      ...leavesOf(inner, `${at}/${key}`),
    ]),
  );
}

const asRequester = (requesterKind: string, requesterAuth: unknown) =>
  db
    .update(turns)
    .set({ requesterKind, requesterAuth })
    .where(eq(turns.sessionId, world.giverSessionId));

const authNow = async () => {
  const [turn] = await db
    .select({ auth: turns.requesterAuth })
    .from(turns)
    .where(eq(turns.sessionId, world.giverSessionId));
  return turn?.auth as Record<string, unknown>;
};

describe("which session has which tools", () => {
  test("one that does handed work asks back and declines; any other hands on", async () => {
    const { sessionId } = await working();
    expect(await toolsOf(db, world, sessionId)).toEqual([
      ASK_GIVER_TOOL,
      DECLINE_HANDOFF_TOOL,
    ]);
    expect(await toolsOf(db, world, world.giverSessionId)).toEqual([
      HANDOFF_AGENTS_TOOL,
      HAND_OFF_TOOL,
      READ_HANDOFFS_TOOL,
      ANSWER_HANDOFF_TOOL,
    ]);
  });

  test("handed work is not handed on again, by the tool's name either", async () => {
    const { sessionId } = await working();
    const again = call(
      HAND_OFF_TOOL,
      { agent_id: world.giver.agentId, title: "Again", request: "You do it." },
      sessionId,
    );
    await expect(again).rejects.toThrow("Unknown tool");
  });
});

describe("handing work on", () => {
  test("the turn's person, words and agents are the server's, the rest the agent's", async () => {
    const id = await handed();
    expect(await handoffRow(db, id)).toMatchObject({
      workspaceId: world.workspaceId,
      giverAgentId: world.giver.agentId,
      receiverAgentId: world.receiver.agentId,
      giverSessionId: world.giverSessionId,
      giverTurnSequence: 1,
      title: "The third quarter",
      askedByUserId: idOf(world.asker),
      askedAuth: { method: "web_session" },
      state: "opening",
    });
    expect(
      (await talkOf(db, id)).map(({ kind, body }) => [kind, body]),
    ).toEqual([["request", "Add up the third quarter's sales."]]);
  });

  test("the same work goes once in a turn, called twice at once or later; other work goes too", async () => {
    await Promise.all([handOff(), handOff()]);
    await handOff();
    expect(await handedOn()).toHaveLength(1);
    await handOff({ request: "Add up the costs." });
    expect(await handedOn()).toHaveLength(2);
  });

  test("a secret in what the agent writes does not reach the other one", async () => {
    const secret = `ghp_${randomUUID().replaceAll("-", "")}abcd`;
    await handOff({ title: `With ${secret}`, request: `Use ${secret}.` });
    const [one] = await handedOn();
    if (one === undefined) throw new Error("nothing was handed on");
    expect(JSON.stringify([one, await talkOf(db, one.id)])).not.toContain(
      secret,
    );
  });

  test.each([
    ["the agent itself", () => world.giver.agentId],
    ["no agent at all", () => randomUUID()],
  ] as const)("%s is no agent to hand to", async (_, agentId) => {
    const answer = await handOff({ agent_id: agentId() });
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("no agent with that id");
    expect(await handedOn()).toEqual([]);
  });

  test("an agent the person may not use is not listed, and refused as one that is not there", async () => {
    expect((await call(HANDOFF_AGENTS_TOOL)).text).toContain(
      world.receiver.agentId,
    );
    await makeReceiverPrivate(db, world);
    const listed = await call(HANDOFF_AGENTS_TOOL);
    expect(listed.text).not.toContain(world.receiver.agentId);
    expect((await handOff()).text).toContain("no agent with that id");
    expect(await handedOn()).toEqual([]);
  });

  test("the list holds the other agents, never the one that asks", async () => {
    const { text } = await call(HANDOFF_AGENTS_TOOL);
    expect(text).toContain(world.receiver.agentId);
    expect(text).not.toContain(world.giver.agentId);
  });

  test("a deleted agent takes no work", async () => {
    await db
      .update(agents)
      .set({
        status: "archived",
        deletedAt: new Date(),
        deletedBy: idOf(world.asker),
      })
      .where(eq(agents.id, world.receiver.agentId as AgentId));
    expect((await handOff()).text).toContain("no agent with that id");
  });

  test("a person who lost their place here has nothing handed on for them", async () => {
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, idOf(world.asker)));
    const answer = await handOff();
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("may not start work here now");
    expect(await handedOn()).toEqual([]);
  });

  test("what the other agent may see of other channels is what this session may", async () => {
    await db
      .update(sessions)
      .set({ closedToGuests: true, toldChannelIds: ["C1"] })
      .where(eq(sessions.id, world.giverSessionId));
    const id = await handed();
    expect((await handoffRow(db, id)).toldChannels).toEqual({
      channels: ["C1"],
    });
  });
});

test("[보안] the receiver's worker is handed what the person's own session with that agent is, and the request", async () => {
  const { sessionId } = await working();
  const { session_id: own } = await world.sessions.createSession(world.asker, {
    idempotencyKey: randomUUID(),
    body: { agent_id: world.receiver.agentId, message: "Add up the sales." },
  });
  const gateway = testWorkerGateway(db, testCatalog());
  const given = async (id: string) => {
    const { claimed, worker } = await claimLaunch(db, gateway, id);
    const next = await gateway.nextInput(worker.principal, worker.scope);
    return { claimed, next };
  };
  const handedOn = leavesOf(await given(sessionId));
  const direct = leavesOf(await given(own));
  const differ = [...new Set([...handedOn.keys(), ...direct.keys()])].filter(
    (path) => handedOn.get(path) !== direct.get(path),
  );
  // Beside each session's own ids, times and tokens, only the words differ.
  const perSession =
    /\/((session|attempt|input)_id|\w+_at|lease_remaining_ms|token|session_credential|object_prefix)$/;
  expect(differ.filter((path) => !perSession.test(path))).toEqual([
    "/next/input/message",
  ]);
  const all = [...handedOn.values()].join("\n");
  expect(all).toContain("Add up the third quarter's sales.");
  for (const mine of ["Get the numbers and a plan.", world.giver.releaseId]) {
    expect(all).not.toContain(mine);
  }
});

describe("which turn hands work on", () => {
  const refusedAs = async (says: string) => {
    for (const answer of [await handOff(), await call(HANDOFF_AGENTS_TOOL)]) {
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain(says);
    }
    expect(await handedOn()).toEqual([]);
  };
  const NOT_A_PERSONS = "no person asked for this work";

  test.each([
    ["a routine's", "routine", { method: "routine" }],
    ["a bot's", "service", { method: "service_key" }],
    ["a personal key's", "user", { method: "personal_key" }],
    ["one of no known requester", null, null],
  ] as const)("%s does not", async (_, kind, auth) => {
    await db
      .update(turns)
      .set({
        requesterKind: kind,
        requesterAuth:
          auth?.method === "personal_key"
            ? { ...auth, api_key_id: randomUUID() }
            : auth,
      })
      .where(eq(turns.sessionId, world.giverSessionId));
    await refusedAs(NOT_A_PERSONS);
  });

  const woken = (method: "wait" | "follow_up", root: string) => ({
    method,
    [method === "wait" ? "wait_id" : "follow_up_id"]: randomUUID(),
    root: {
      requester_kind: root,
      requester_id: idOf(world.asker),
      requester_auth: null,
      via: [],
    },
  });

  test("one a wait or a follow-up woke does not, though a person began it", async () => {
    await asRequester("agent", woken("wait", "user"));
    await refusedAs("not a person");
    await asRequester("agent", woken("follow_up", "user"));
    await refusedAs("not a person");
    await asRequester("agent", woken("wait", "routine"));
    await refusedAs(NOT_A_PERSONS);
  });

  test("one another agent's answer woke does, as long as a person began it", async () => {
    const via = [{ agent_id: world.receiver.agentId }];
    await asRequester("user", { ...(await authNow()), via });
    const id = await handed();
    // The next session is that person's again, with no agent before it.
    expect((await handoffRow(db, id)).askedAuth).not.toHaveProperty("via");
  });

  test("one another agent's answer woke does not where no person began it", async () => {
    const via = [{ agent_id: world.receiver.agentId }];
    await asRequester("routine", { method: "routine", via });
    await refusedAs(NOT_A_PERSONS);
  });

  /** The session's answers go to a Slack channel, as its binding last heard. */
  async function answersIn(channel: { shared: boolean; heardAt: Date | null }) {
    const { workspaceId } = world;
    const { agentId } = world.giver;
    const [installationId, conversationId] = [randomUUID(), randomUUID()];
    const channelId = `C${randomUUID().slice(0, 8).toUpperCase()}`;
    const teamId = "T1";
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId,
      appId: `A${randomUUID().slice(0, 8)}`,
      teamId,
    });
    await db.insert(surfaceBindings).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: channelId,
      surfaceKind: "public_channel",
      mode: "on",
      ceilingActions: ["session.read", "session.submit"],
      ceilingDisclosure: "full",
      externalShared: channel.shared,
      externalSharedAt: channel.heardAt,
    });
    await db
      .insert(channelContexts)
      .values({ id: randomUUID(), workspaceId, teamId, channelId });
    await db.insert(conversations).values({
      id: conversationId,
      workspaceId,
      agentId,
      kind: "channel",
      teamId,
      channelId,
    });
    await db
      .update(sessions)
      .set({ parentConversationId: conversationId })
      .where(eq(sessions.id, world.giverSessionId));
  }

  test("one that answers in a channel of the company does", async () => {
    await answersIn({ shared: false, heardAt: new Date() });
    await handed();
  });

  test.each([
    [
      "another organization shares",
      () => ({ shared: true, heardAt: new Date() }),
    ],
    ["nobody said who shares", () => ({ shared: false, heardAt: null })],
    [
      "was last heard of long ago",
      () => ({ shared: false, heardAt: new Date(0) }),
    ],
  ] as const)(
    "one that answers in a channel %s does not",
    async (_, channel) => {
      await answersIn(channel());
      await refusedAs("another organization may read");
    },
  );

  test("one a person stops does not", async () => {
    // Running by now, so the interrupt waits on it.
    await call(READ_HANDOFFS_TOOL);
    await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: world.asker,
      sessionId: world.giverSessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      targetTurnId: "1",
    });
    await refusedAs("a person is stopping it");
  });

  test("one whose session was started over does not", async () => {
    await call(READ_HANDOFFS_TOOL);
    await createPostgresSessionStops(db).cancelQueued({
      principal: world.asker,
      sessionId: world.giverSessionId,
      idempotencyKey: randomUUID(),
      restart: true,
    });
    await refusedAs("a person is stopping it");
  });

  test("one that is over does not", async () => {
    await call(READ_HANDOFFS_TOOL);
    await giverDone();
    await refusedAs("no turn is running here");
  });
});

describe("a turn that runs a cut-off one again", () => {
  beforeEach(async () => {
    await handed();
    await endLastTurn(db, world.giverSessionId, "failed", {
      reason: "worker_lost",
    });
    await nextTurn({ prependedTurn: 1, prependSkipReason: null });
  });

  test("the same work is not handed on again", async () => {
    const [first] = await handedOn();
    const answer = await handOff();
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain(first?.id ?? "?");
    expect(await handedOn()).toHaveLength(1);
  });

  test("the work in other words is asked about, and goes only as other work", async () => {
    const [first] = await handedOn();
    const other = { request: "Please sum up the sales of quarter three." };
    const answer = await handOff(other);
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain(first?.id ?? "?");
    expect(await handedOn()).toHaveLength(1);

    expect((await handOff({ ...other, again: true })).isError).toBe(false);
    await handOff({ ...other, again: true });
    expect(await handedOn()).toHaveLength(2);
  });
});

test("a later turn that runs nothing again hands the same work on anew", async () => {
  await handed();
  await giverDone();
  await nextTurn({});
  expect((await handOff()).isError).toBe(false);
  expect(await handedOn()).toHaveLength(2);
});

test("the same said and answered three times waits for the person to write", async () => {
  for (const _ of [1, 2, 3]) {
    expect((await handOff()).isError).toBe(false);
    const id = (await handedOn()).at(-1)?.id as HandoffId;
    await giverDone();
    await pass();
    await endLastTurn(db, await receiverSessionOf(db, id), "completed", {
      result: "I need the books.",
    });
    await pass();
  }
  // Woken by the third answer: no person wrote since the first turn.
  const answer = await handOff();
  expect(answer.isError).toBe(true);
  expect(answer.text).toContain("Tell the person what is missing");
  await giverDone();
  await nextTurn({
    requesterAuth: { method: "web_session", web_session_id: randomUUID() },
    sentByPerson: true,
    fromPersonMessage: false,
  });
  expect((await handOff()).isError).toBe(false);
});

describe("asking, answering and declining", () => {
  const stateOf = async (id: HandoffId) => (await handoffRow(db, id)).state;

  test("a question goes to the giver, whose answer goes on with the work", async () => {
    const { id, sessionId } = await working();
    const asked = await call(
      ASK_GIVER_TOOL,
      { question: "Gross or net?" },
      sessionId,
    );
    expect(asked.isError).toBe(false);
    expect(await stateOf(id)).toBe("asking");
    const second = await call(
      ASK_GIVER_TOOL,
      { question: "Which year?" },
      sessionId,
    );
    expect(second.isError).toBe(true);
    await endLastTurn(db, sessionId, "completed", { result: "I asked." });
    await pass();

    const answer = { handoff_id: id, answer: "Net." };
    expect((await call(ANSWER_HANDOFF_TOOL, answer)).isError).toBe(false);
    await pass();
    expect(await stateOf(id)).toBe("working");
    const late = await call(ANSWER_HANDOFF_TOOL, {
      ...answer,
      answer: "Gross.",
    });
    expect(late.isError).toBe(true);
    expect((await talkOf(db, id)).map(({ body }) => body)).toEqual([
      "Add up the third quarter's sales.",
      "Gross or net?",
      "Net.",
    ]);

    // The same question of a later turn is asked again, not taken for the first.
    const again = await call(
      ASK_GIVER_TOOL,
      { question: "Gross or net?" },
      sessionId,
    );
    expect(again.isError).toBe(false);
    expect(await stateOf(id)).toBe("asking");
  });

  test("what is declined ends", async () => {
    const { id, sessionId } = await working();
    const reason = "I cannot open the books.";
    await call(DECLINE_HANDOFF_TOOL, { reason }, sessionId);
    expect(await handoffRow(db, id)).toMatchObject({
      state: "ended",
      endReason: "declined",
    });
  });

  test("a held question takes the answer of a person's turn alone", async () => {
    const { id, sessionId } = await working();
    await call(ASK_GIVER_TOOL, { question: "Gross or net?" }, sessionId);
    await endLastTurn(db, sessionId, "completed", { result: "I asked." });
    await db
      .update(agentHandoffs)
      .set({ state: "held" })
      .where(eq(agentHandoffs.id, id));
    await pass();
    // The turn the question woke is the person's request, not their word.
    const answer = { handoff_id: id, answer: "Net." };
    expect((await call(ANSWER_HANDOFF_TOOL, answer)).isError).toBe(true);
    await giverDone();
    await nextTurn({
      requesterAuth: { method: "web_session", web_session_id: randomUUID() },
      sentByPerson: true,
      fromPersonMessage: false,
    });
    expect((await call(ANSWER_HANDOFF_TOOL, answer)).isError).toBe(false);
  });

  test("another session's handoff is not this one's to answer or read", async () => {
    const { id, sessionId } = await working();
    await call(ASK_GIVER_TOOL, { question: "Gross or net?" }, sessionId);
    const { session_id } = await world.sessions.createSession(world.asker, {
      idempotencyKey: randomUUID(),
      body: { agent_id: world.giver.agentId, message: "Something else." },
    });
    const other = session_id as SessionId;
    const answer = { handoff_id: id, answer: "Net." };
    expect((await call(ANSWER_HANDOFF_TOOL, answer, other)).isError).toBe(true);
    const read = await call(READ_HANDOFFS_TOOL, { handoff_id: id }, other);
    expect(read.text).toBe("Nothing was handed on from here with that id.");
  });
});

describe("reading what was handed on", () => {
  const read = async (id?: HandoffId) =>
    (await call(READ_HANDOFFS_TOOL, id === undefined ? {} : { handoff_id: id }))
      .text;

  test("the words come only once a turn took them, then whole", async () => {
    expect(await read()).toBe("Nothing was handed on from here.");
    const { id, sessionId } = await working();
    expect(await read(id)).toContain("It wrote nothing yet.");
    const result = `It is 1,204. ${"All of it. ".repeat(1_000)}`;
    await endLastTurn(db, sessionId, "completed", { result });
    // Written back, and not told while a new turn of the giver runs.
    await nextTurn({});
    await db
      .update(agentHandoffs)
      .set({ giverTurnSequence: 2 })
      .where(eq(agentHandoffs.id, id));
    await pass();
    const untold = await read(id);
    expect(untold).toContain("It did the work.");
    expect(untold).not.toContain("1,204");

    await giverDone();
    await pass();
    expect(await read(id)).toContain(`| ${result.trim()}`);
    expect(await read()).toContain(id);
    expect(await read()).not.toContain("1,204");
  });
});
