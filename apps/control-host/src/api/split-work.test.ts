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
import type { HandoffId, SessionId } from "@werft-ai/contracts";
import {
  agentHandoffs,
  agents,
  conversations,
  createPostgresAgentEmergencyStopStore,
  createPostgresHandoffReader,
  createPostgresSchedulerStore,
  createPostgresSessionControl,
  createPostgresTurnInterrupts,
  type Database,
  markDeletionsReplayed,
  servedBy,
  sessionShares,
  sessions,
  turns,
  users,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { deletionDone } from "@werft-ai/db/testing/cleaned-sessions";
import { rowsHolding } from "@werft-ai/db/testing/conversation-words";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { deletedBy } from "@werft-ai/db/testing/hiding";
import { planLaunchFor } from "@werft-ai/db/testing/launches";
import { idOf, person } from "@werft-ai/db/testing/people";
import {
  ANSWER_HANDOFF_TOOL,
  ASK_GIVER_TOOL,
  type Caller,
  DECLINE_HANDOFF_TOOL,
  HAND_OFF_TOOL,
  planLaunches,
  READ_HANDOFFS_TOOL,
  SPLIT_WORK_TOOL,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  callTool,
  endLastTurn,
  type HandoffWorld,
  handoffRow,
  handoffWorld,
  hiddenNow,
  hidingBy,
  passOf,
  receiverSessionOf,
  runLastTurn,
  talkOf,
  toolsOf,
} from "../testing/handoffs.ts";

/**
 * An agent splits a session's work into pieces it does itself, each in another
 * session. The two sides are one agent, so which is which goes by session.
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

const piecesOf = (count: number, of = "shop") =>
  Array.from({ length: count }, (_, at) => ({
    title: `The ${of} ${at}`,
    request: `Move ${of} ${at} to the new SDK.`,
  }));

const madeBy = (sessionId = world.giverSessionId) =>
  db
    .select()
    .from(agentHandoffs)
    .where(eq(agentHandoffs.giverSessionId, sessionId))
    .orderBy(asc(agentHandoffs.createdAt), asc(agentHandoffs.title));

const stands = async (id: HandoffId) => {
  const { state, endReason } = await handoffRow(db, id);
  return endReason === null ? state : `${state}: ${endReason}`;
};

const giverDone = (sessionId = world.giverSessionId) =>
  endLastTurn(db, sessionId, "completed", { result: "I split it." });

/** Split into so many, the turn over, and the session of each open. */
async function split(count = 3, from = world.giverSessionId, of = "shop") {
  const pieces = piecesOf(count, of);
  const answer = await call(SPLIT_WORK_TOOL, { pieces }, from);
  expect(answer).toMatchObject({ isError: false });
  await giverDone(from);
  await pass();
  const ids = (await madeBy(from)).map(({ id }) => id);
  return Promise.all(
    ids.map(async (id) => ({ id, sessionId: await receiverSessionOf(db, id) })),
  );
}

type Piece = Awaited<ReturnType<typeof split>>[number];
type Pieces = [Piece, Piece, Piece];

const messagesIn = async (sessionId: string) =>
  (
    await db
      .select({ message: turns.message })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(asc(turns.sequence))
  ).map(({ message }) => message ?? "");

const sessionRow = async (id: string) => {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
  if (row === undefined) throw new Error("no session");
  return row;
};

const share = (scope: "private" | "workspace", sessionId: string) =>
  db
    .insert(sessionShares)
    .values({
      sessionId,
      ownerId: world.workspaceId,
      workspaceId: world.workspaceId,
      scope,
    })
    .onConflictDoUpdate({ target: sessionShares.sessionId, set: { scope } });

/** Another session of the asker's with the same agent, its first turn running. */
async function anotherSession(asker = world.asker): Promise<SessionId> {
  const { session_id } = await world.sessions.createSession(asker, {
    idempotencyKey: randomUUID(),
    body: { agent_id: world.giver.agentId, message: "Another thing." },
  });
  return session_id as SessionId;
}

describe("splitting", () => {
  test("each piece is a session of the same agent, told of its piece alone and that it is one", async () => {
    const pieces = await split();
    expect(pieces).toHaveLength(3);
    for (const [at, { id, sessionId }] of pieces.entries()) {
      expect(await handoffRow(db, id)).toMatchObject({
        giverAgentId: world.giver.agentId,
        receiverAgentId: world.giver.agentId,
        giverSessionId: world.giverSessionId,
        askedByUserId: idOf(world.asker),
      });
      const session = await sessionRow(sessionId);
      expect(session.agentReleaseId).toBe(world.giver.releaseId);
      expect(session.handedFromSessionId).toBe(world.giverSessionId);
      const [first] = await messagesIn(sessionId);
      expect(first).toContain(`Move shop ${at} to the new SDK.`);
      expect(first).toContain("one piece of it");
      expect(first).toContain(DECLINE_HANDOFF_TOOL);
      expect(first).not.toContain("Another agent");
      expect(first).not.toContain(`Move shop ${(at + 1) % 3} to`);
    }
  });

  test("no number of pieces is refused", async () => {
    expect(await split(12)).toHaveLength(12);
  });

  test("one piece alone is no split", async () => {
    const answer = await call(SPLIT_WORK_TOOL, { pieces: piecesOf(1) });
    expect(answer.isError).toBe(true);
    expect(await madeBy()).toEqual([]);
  });

  test("a turn splits its work once, called twice at once or again with other words", async () => {
    const pieces = piecesOf(3);
    await runLastTurn(db, world.giverSessionId);
    const both = await Promise.all([
      call(SPLIT_WORK_TOOL, { pieces }),
      call(SPLIT_WORK_TOOL, { pieces }),
    ]);
    const again = await call(SPLIT_WORK_TOOL, { pieces: piecesOf(2, "app") });
    const made = await madeBy();
    expect(made.map(({ title }) => title)).toEqual(
      pieces.map(({ title }) => title),
    );
    for (const { isError, text } of [...both, again]) {
      expect(isError).toBe(false);
      for (const { id } of made) expect(text).toContain(id);
    }
    expect(again.text).toContain("nothing was started now");
  });

  test("a turn that runs a cut-off one again makes no second set", async () => {
    await call(SPLIT_WORK_TOOL, { pieces: piecesOf(3) });
    await endLastTurn(db, world.giverSessionId, "interrupted", {
      reason: "worker_gone",
    });
    const [last] = await db
      .select()
      .from(turns)
      .where(eq(turns.sessionId, world.giverSessionId))
      .orderBy(desc(turns.sequence))
      .limit(1);
    if (last === undefined) throw new Error("no turn");
    const { id: _, startedAt: __, ...row } = last;
    await db.insert(turns).values({
      ...row,
      sequence: last.sequence + 1,
      prependedTurn: last.sequence,
      status: "queued",
      attemptId: null,
      endedAt: null,
      terminalReason: null,
      resultJson: null,
    });
    const { text } = await call(SPLIT_WORK_TOOL, { pieces: piecesOf(3) });
    expect(text).toContain("nothing was started now");
    expect(await madeBy()).toHaveLength(3);
  });
});

describe("[보안] where work is not split, by the tool's name either", () => {
  const notHere = async (sessionId = world.giverSessionId) => {
    expect(await toolsOf(db, world, sessionId)).not.toContain(SPLIT_WORK_TOOL);
    await expect(
      call(SPLIT_WORK_TOOL, { pieces: piecesOf(2) }, sessionId),
    ).rejects.toThrow("Unknown tool");
    expect(await madeBy(sessionId)).toEqual([]);
  };

  test("a session people of the workspace see is offered it", async () => {
    expect(await toolsOf(db, world, world.giverSessionId)).toContain(
      SPLIT_WORK_TOOL,
    );
  });

  test("a piece", async () => {
    const [piece] = (await split()) as Pieces;
    await notHere(piece.sessionId);
  });

  test("a session of one person alone", async () => {
    await share("private", world.giverSessionId);
    await notHere();
  });

  test("a DM's session, whoever it is shown to", async () => {
    const id = randomUUID();
    await db.insert(conversations).values({
      id,
      workspaceId: world.workspaceId,
      agentId: world.giver.agentId,
      kind: "dm",
      personUserId: idOf(world.asker),
    });
    await db
      .update(sessions)
      .set({ parentConversationId: id })
      .where(eq(sessions.id, world.giverSessionId));
    await share("workspace", world.giverSessionId);
    await notHere();
  });

  test("the assistant's", async () => {
    // An agent keeps its kind: no row of this world can be made one otherwise.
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
    await client.exec("SET session_replication_role = origin");
    await notHere();
  });

  test.each([
    ["a routine's turn", "routine", { method: "routine" }],
    ["a bot's turn", "service", { method: "service_key" }],
    [
      "a program's turn",
      "user",
      { method: "personal_key", api_key_id: randomUUID() },
    ],
  ])("%s", async (_, requesterKind, requesterAuth) => {
    await db
      .update(turns)
      .set({ requesterKind, requesterAuth: requesterAuth as never })
      .where(eq(turns.sessionId, world.giverSessionId));
    const { isError, text } = await call(SPLIT_WORK_TOOL, {
      pieces: piecesOf(2),
    });
    expect(isError).toBe(true);
    expect(text).toContain('"code":"no_person_asked"');
    expect(await madeBy()).toEqual([]);
  });

  test("its own agent is nobody to hand work to without a person's allow", async () => {
    const answer = await call(HAND_OFF_TOOL, {
      agent_id: world.giver.agentId,
      title: "A piece",
      request: "Do a piece.",
    });
    expect(answer.text).toContain('"code":"not_found"');
  });
});

describe("what comes back", () => {
  test("is told of together once all are over, what failed with why", async () => {
    const [one, two, three] = (await split()) as Pieces;
    await endLastTurn(db, one.sessionId, "completed", { result: "PR 1." });
    await call(
      DECLINE_HANDOFF_TOOL,
      { reason: "It needs a file of shop 2." },
      two.sessionId,
    );
    await endLastTurn(db, two.sessionId, "completed", { result: "No." });
    await pass();
    expect(await stands(two.id)).toBe("ended: declined");
    expect(await messagesIn(world.giverSessionId)).toHaveLength(1);

    await endLastTurn(db, three.sessionId, "completed", { result: "PR 3." });
    await pass();
    const told = await messagesIn(world.giverSessionId);
    expect(told).toHaveLength(2);
    for (const words of [
      "Pieces of the work you split came back",
      "PR 1.",
      "It needs a file of shop 2.",
      "PR 3.",
      "All of it is over",
    ]) {
      expect(told[1]).toContain(words);
    }
    expect(told[1]).not.toContain("other agents");
  });

  test("a question comes at once, and its answer goes to that piece", async () => {
    const [one, two] = (await split()) as Pieces;
    await call(ASK_GIVER_TOOL, { question: "Which SDK?" }, one.sessionId);
    await endLastTurn(db, one.sessionId, "completed", { result: "Asked." });
    await pass();
    expect((await messagesIn(world.giverSessionId)).at(-1)).toContain(
      "Which SDK?",
    );
    const answer = { handoff_id: one.id, answer: "The third." };
    expect((await call(ANSWER_HANDOFF_TOOL, answer)).isError).toBe(false);
    await giverDone();
    await pass();
    expect((await messagesIn(one.sessionId)).at(-1)).toContain("The third.");
    expect(await messagesIn(two.sessionId)).toHaveLength(1);
  });

  test("pieces that ask the same are not two agents going in circles", async () => {
    const pieces = await split(5);
    for (const { sessionId } of pieces) {
      await call(ASK_GIVER_TOOL, { question: "Which SDK?" }, sessionId);
    }
    expect(await Promise.all(pieces.map(({ id }) => stands(id)))).toEqual(
      pieces.map(() => "asking"),
    );
  });
});

test("[보안] of three sessions of one agent, each reads and answers only what it split", async () => {
  const second = await anotherSession();
  const third = await anotherSession();
  const [mine] = (await split()) as Pieces;
  const [theirs] = (await split(3, second)) as Pieces;
  for (const { sessionId } of [mine, theirs]) {
    await call(ASK_GIVER_TOOL, { question: "Which SDK?" }, sessionId);
    await endLastTurn(db, sessionId, "completed", { result: "Asked." });
  }
  await pass();
  for (const [reader, seen, unseen] of [
    [world.giverSessionId, mine, theirs],
    [second, theirs, mine],
  ] as const) {
    const { text } = await call(READ_HANDOFFS_TOOL, {}, reader);
    expect(text).toContain(seen.id);
    expect(text).not.toContain(unseen.id);
    const other = { handoff_id: unseen.id, answer: "Not mine to say." };
    expect((await call(ANSWER_HANDOFF_TOOL, other, reader)).isError).toBe(true);
  }
  expect((await call(READ_HANDOFFS_TOOL, {}, third)).text).toContain(
    "Nothing was handed on from here.",
  );
  const bodies = [
    ...(await talkOf(db, mine.id)),
    ...(await talkOf(db, theirs.id)),
  ];
  expect(bodies.map(({ kind }) => kind)).not.toContain("answer");
});

describe("[보안] who sees a piece", () => {
  const seenBy = async (who: Caller, sessionId: string) =>
    world.sessions.getSession(who, sessionId).then(
      () => true,
      () => false,
    );

  test("those who see the session it came from, and no longer once that is one person's", async () => {
    const mate = await person(db, world.workspaceId, "member");
    await joinFixtureTeam(db, world.workspaceId, idOf(mate));
    const [piece] = (await split()) as Pieces;
    expect(await seenBy(mate, piece.sessionId)).toBe(true);
    await share("private", world.giverSessionId);
    expect(await seenBy(mate, world.giverSessionId)).toBe(false);
    expect(await seenBy(mate, piece.sessionId)).toBe(false);
    expect(await seenBy(world.asker, piece.sessionId)).toBe(true);
    const { given } = await createPostgresHandoffReader(db).ofSession(
      world.giverSessionId,
      { userId: idOf(mate), apiKeyId: null, agentIds: [world.giver.agentId] },
    );
    expect(JSON.stringify(given)).not.toContain("The shop");
  });

  test("a piece names the session it came from to those who may see that one alone", async () => {
    await db
      .update(sessions)
      .set({ title: "The move to the new SDK" })
      .where(eq(sessions.id, world.giverSessionId));
    const mate = await person(db, world.workspaceId, "member");
    await joinFixtureTeam(db, world.workspaceId, idOf(mate));
    const [piece] = (await split()) as Pieces;
    const readBy = async (who: Caller) =>
      (
        await createPostgresHandoffReader(db).ofSession(piece.sessionId, {
          userId: idOf(who),
          apiKeyId: null,
          agentIds: [world.giver.agentId],
        })
      ).received;
    expect(await readBy(mate)).toMatchObject({
      piece: { queued: true },
      giver: {
        session_id: world.giverSessionId,
        session_title: "The move to the new SDK",
      },
    });
    await runLastTurn(db, piece.sessionId);
    await share("private", world.giverSessionId);
    expect(await readBy(world.asker)).toMatchObject({
      piece: { queued: false },
      giver: { session_id: world.giverSessionId },
    });
    const withheld = await readBy(mate);
    expect(withheld?.giver).toMatchObject({
      session_id: null,
      session_title: null,
      turn_id: null,
    });
    expect(JSON.stringify(withheld)).not.toContain(world.giverSessionId);
  });

  test("a person who may have no work done any more opens no piece, and gets no answer into one", async () => {
    const [asking] = (await split()) as Pieces;
    await call(ASK_GIVER_TOOL, { question: "Which SDK?" }, asking.sessionId);
    await endLastTurn(db, asking.sessionId, "completed", { result: "Asked." });
    await call(ANSWER_HANDOFF_TOOL, {
      handoff_id: asking.id,
      answer: "The third.",
    });
    const second = await anotherSession();
    await call(SPLIT_WORK_TOOL, { pieces: piecesOf(2) }, second);
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, idOf(world.asker)));
    await pass();
    expect(await stands(asking.id)).toBe("ended: asker_gone");
    for (const { id, receiverSessionId } of await madeBy(second)) {
      expect(await stands(id)).toBe("ended: asker_gone");
      expect(receiverSessionId).toBeNull();
    }
  });
});

describe("a stop", () => {
  const interrupt = () =>
    createPostgresTurnInterrupts(db).interruptAtomic({
      principal: world.asker,
      sessionId: world.giverSessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      targetTurnId: "1",
    });

  test("before the split leaves no piece, and one after it ends those not open yet", async () => {
    await call(SPLIT_WORK_TOOL, { pieces: piecesOf(3) });
    await interrupt();
    await pass();
    for (const { id, receiverSessionId } of await madeBy()) {
      expect(await stands(id)).toBe("ended: giver_stopped");
      expect(receiverSessionId).toBeNull();
    }
    const late = await call(SPLIT_WORK_TOOL, { pieces: piecesOf(2, "app") });
    expect(late.text).toContain('"code":"turn_over"');
    expect(await madeBy()).toHaveLength(3);
  });

  test("of the session closes every piece with it", async () => {
    const pieces = await split();
    const { revision } = await sessionRow(world.giverSessionId);
    await createPostgresSessionControl(db).terminateAtomic({
      principal: world.asker,
      sessionId: world.giverSessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      expectedRevision: revision,
      reason: null,
      now: new Date(),
    });
    await pass();
    for (const { id, sessionId } of pieces) {
      expect(await stands(id)).toBe("ended: giver_stopped");
      expect((await sessionRow(sessionId)).admissionState).toBe("closed");
    }
  });

  test("of the agent in an emergency cuts the pieces at work, once each", async () => {
    const pieces = await split();
    for (const { sessionId } of pieces) await runLastTurn(db, sessionId);
    const store = createPostgresAgentEmergencyStopStore(db);
    const place = {
      workspaceId: world.workspaceId,
      agentId: world.giver.agentId,
    };
    expect(await store.preview(place)).toEqual({
      openSessions: 4,
      runningTurns: 3,
    });
    await store.stop({
      ...place,
      principal: await person(db, world.workspaceId, "owner"),
      reason: "a leak suspected",
    });
    for (const { id, sessionId } of pieces) {
      expect(await stands(id)).toBe("ended: giver_stopped");
      const [turn] = await db
        .select({ status: turns.status, reason: turns.terminalReason })
        .from(turns)
        .where(eq(turns.sessionId, sessionId));
      expect(turn).toEqual({ status: "failed", reason: "emergency_stopped" });
    }
  });
});

describe("[보안] an owner hides the work", () => {
  test.each(["the session that split it", "a piece of it"])(
    "%s: all of it is hidden, and all of it restored",
    async (which) => {
      const pieces = (await split()) as Pieces;
      const hiding = hidingBy(
        db,
        world.workspaceId,
        await person(db, world.workspaceId, "owner"),
      );
      const all = [world.giverSessionId, ...pieces.map((p) => p.sessionId)];
      const hiddenId = await hiding.hide(
        which === "a piece of it" ? pieces[1].sessionId : world.giverSessionId,
      );
      for (const id of all) expect(await hiddenNow(db, id)).toBe(true);
      await hiding.restore(hiddenId);
      for (const id of all) expect(await hiddenNow(db, id)).toBe(false);
    },
  );
});

describe("[보안] an owner deletes the work", () => {
  test.each(["the session that split it", "a piece of it"])(
    "%s: no session of it is left, nor a word of any piece",
    async (which) => {
      const of = randomUUID();
      const pieces = await split(3, world.giverSessionId, of);
      for (const { sessionId } of pieces) {
        await endLastTurn(db, sessionId, "completed", { result: `Did ${of}.` });
      }
      await pass();
      expect(await rowsHolding(db, of)).not.toEqual({});
      const owner = await person(db, world.workspaceId, "owner");
      const from =
        which === "a piece of it" ? pieces[1]?.sessionId : world.giverSessionId;
      const booked = await deletedBy(
        db,
        { workspaceId: world.workspaceId, agentId: world.giver.agentId },
        owner,
        from as SessionId,
      );
      await markDeletionsReplayed(db, await servedBy(db));
      await deletionDone(db, booked);
      expect(await rowsHolding(db, of)).toEqual({});
      for (const { id } of pieces) {
        expect(await handoffRow(db, id)).toMatchObject({ title: null });
      }
    },
  );
});

test("many pieces of one person's work do not keep another person's waiting", async () => {
  const pieces = await split(8);
  const mate = await person(db, world.workspaceId, "member");
  await joinFixtureTeam(db, world.workspaceId, idOf(mate));
  const theirs = await anotherSession(mate);
  const ours = new Set<string>([
    ...pieces.map(({ sessionId }) => sessionId),
    theirs,
  ]);
  for (const id of ours) await planLaunchFor(db, id);
  const store = createPostgresSchedulerStore(db, {
    sessionBudget: { costUsd: 1_000, tokens: null },
    connectForLock: () => Promise.reject(new Error("no pass is run")),
  });
  const line = await store.inspectDemand({ limit: 1_000 });
  const waiting = line.waiting.filter(({ sessionId }) => ours.has(sessionId));
  expect(waiting).toHaveLength(9);
  const plan = planLaunches({
    seats: 2,
    slotLimit: 2,
    owners: line.owners,
    waiting,
  });
  // Theirs came last of all, and has one of the two seats.
  expect(plan.launches.map(({ sessionId }) => `${sessionId}`)).toContain(
    theirs,
  );
});
