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
  type AgentId,
  HANDOFF_TEXT_MAX,
  type HandoffId,
  listSessionsQuerySchema,
  SLACK_NOTICE_MESSAGES,
  type TurnStatus,
} from "@werft-ai/contracts";
import {
  agentHandoffs,
  agents,
  createPostgresHandoffReader,
  createPostgresSlackOutboxStore,
  type Database,
  handoffMessages,
  memberships,
  memberTeamMembers,
  recordBudgetAccountRefusal,
  recordSessionLimitRefusal,
  saveBudgetLimit,
  sessionStops,
  sessions,
  slackOutbox,
  turns,
  users,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { idOf, person } from "@werft-ai/db/testing/people";
import { fixtureSessionThread } from "@werft-ai/db/testing/session-thread";
import { saidInTurn } from "@werft-ai/db/testing/turn-events";
import { armedWait } from "@werft-ai/db/testing/waits";
import { RETURNS_LATE_MS, SessionServiceError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { fakeSecret, whileChecksFail } from "@werft-ai/testkit/secret-shapes";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  endLastTurn,
  type HandoffWorld,
  handIn,
  handoffRow,
  handoffSessions,
  handoffWorld,
  lookAgain,
  makeReceiverPrivate,
  passOf,
  receiverSessionOf,
  storeOf,
  talkOf,
} from "../testing/handoffs.ts";

/**
 * Work one agent hands another, from the giver's turn to the answer written
 * back, on the real policy and acceptance: once however often it is tried,
 * and never past what the person who asked may do now.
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

/** A pass late enough to look again at what the one before could not do. */
const pass = async (warnings?: unknown[]) => {
  await lookAgain(db);
  await passOf(db, world.sessions, warnings).runOnce();
};

/** A pass while the installation has no room for another message. */
const fullPass = async () => {
  await lookAgain(db);
  await passOf(db, handoffSessions(db, { storageLimitBytes: 0 })).runOnce();
};

const stands = async (id: HandoffId) => {
  const { state, endReason } = await handoffRow(db, id);
  return endReason === null ? state : `${state}: ${endReason}`;
};

const turnsIn = (sessionId: string) =>
  db
    .select()
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(turns.sequence);

const receiverSessions = async () => {
  const [row] = await db
    .select({ sessions: count() })
    .from(sessions)
    .where(eq(sessions.handedByAgentId, world.giver.agentId));
  return row?.sessions;
};

/** Has a retry that waits for its time be due now. */
const dueNow = (id: HandoffId) =>
  db.execute(sql`UPDATE agent_handoffs
    SET next_open_at = now() - interval '1 second' WHERE id = ${id}::uuid`);

const refusal = async (call: Promise<unknown>) => {
  try {
    await call;
    return "taken";
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    const details = error.details as { reason_code?: string } | null;
    return details?.reason_code ?? error.code;
  }
};

const send = (sessionId: string, caller = world.asker) =>
  world.sessions.appendMessage(caller, sessionId, {
    idempotencyKey: randomUUID(),
    body: { message: "And the fourth quarter?", mode: "enqueue" },
  });

describe("handing work on", () => {
  test("opens a session of the receiver's for the person who asked, and brings its last answer back", async () => {
    const id = await handIn(db, world);
    await pass();

    const sessionId = await receiverSessionOf(db, id);
    const [session] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(session).toMatchObject({
      handedByAgentId: world.giver.agentId,
      handedFromSessionId: world.giverSessionId,
      requesterKind: "user",
      requesterId: idOf(world.asker),
      channel: null,
    });
    const [turn] = await turnsIn(sessionId);
    expect(turn?.message).toContain("| Add up the third quarter's sales.");
    expect(turn).toMatchObject({
      requesterKind: "user",
      requesterId: idOf(world.asker),
      requesterAuth: { via: [{ agent_id: world.giver.agentId }] },
    });
    expect(await stands(id)).toBe("working");

    await endLastTurn(db, sessionId, "completed", { result: "It is 1,204." });
    await pass();
    expect(await stands(id)).toBe("ended: done");
    expect(
      (await talkOf(db, id)).map(({ kind, body }) => [kind, body]),
    ).toEqual([
      ["request", "Add up the third quarter's sales."],
      ["result", "It is 1,204."],
    ]);
  });

  test("the same call of a turn run again hands nothing on twice", async () => {
    const request = { text: "Add them up.", key: "call-1" };
    const id = await handIn(db, world, { request });
    expect(await handIn(db, world, { request })).toBe(id);
    await pass();
    expect(await handIn(db, world, { request })).toBe(id);
    await pass();
    expect(await receiverSessions()).toBe(1);
    expect(await talkOf(db, id)).toHaveLength(1);
  });

  test("replicas that run at once open one session and write one result", async () => {
    const id = await handIn(db, world);
    await Promise.all([pass(), pass(), pass()]);
    expect(await receiverSessions()).toBe(1);
    await endLastTurn(db, await receiverSessionOf(db, id), "completed", {
      result: "Done.",
    });
    await Promise.all([pass(), pass(), pass()]);
    expect(await talkOf(db, id)).toHaveLength(2);
  });

  test("of two replicas that found the same work over, one ends it", async () => {
    const id = await handIn(db, world);
    await pass();
    await endLastTurn(db, await receiverSessionOf(db, id), "completed", {
      result: "Done.",
    });
    const store = storeOf(db);
    await lookAgain(db);
    const lookedAt = await Promise.all([
      store.settleEnded(100),
      store.settleEnded(100),
    ]);
    expect(lookedAt.flat().filter((one) => one === id)).toEqual([id]);
    expect(await stands(id)).toBe("ended: done");
  });

  test("a replica that died after it made the session loses and repeats nothing", async () => {
    const id = await handIn(db, world);
    const dies = {
      ...world.sessions,
      createSession: async (
        ...input: Parameters<typeof world.sessions.createSession>
      ) => {
        await world.sessions.createSession(...input);
        throw new Error("the connection was lost");
      },
    };
    await passOf(db, dies).runOnce();
    expect(await stands(id)).toBe("working");
    await pass();
    expect(await receiverSessions()).toBe(1);
  });

  test("one that cannot open for now is tried again, and given up in the end", async () => {
    const id = await handIn(db, world);
    const down = {
      ...world.sessions,
      createSession: async () => {
        throw new SessionServiceError("BACKEND_UNAVAILABLE", "down");
      },
    };
    const tries = async () => {
      await dueNow(id);
      await passOf(db, down).runOnce();
    };
    await tries();
    await tries();
    await tries();
    // Three tries within seconds are not enough: a restart takes longer.
    expect(await stands(id)).toBe("opening");
    await db.execute(sql`UPDATE agent_handoffs
      SET created_at = now() - interval '3 minutes' WHERE id = ${id}::uuid`);
    await tries();
    expect(await stands(id)).toBe("ended: could_not_start");
    await pass();
    expect(await receiverSessions()).toBe(0);
  });
});

describe("who the work is done for", () => {
  test.each([
    [
      "the person cannot use the agent",
      () => makeReceiverPrivate(db, world),
      "agent_unavailable",
    ],
    [
      "the agent is paused",
      () =>
        db
          .update(agents)
          .set({ status: "paused" })
          .where(eq(agents.id, world.receiver.agentId)),
      "agent_paused",
    ],
    [
      "the agent is deleted",
      () =>
        db
          .update(agents)
          .set({ status: "archived" })
          .where(eq(agents.id, world.receiver.agentId)),
      "agent_paused",
    ],
    [
      "the agent's budget is 0",
      () =>
        saveBudgetLimit(
          db,
          world.workspaceId,
          { kind: "agent", agentId: world.receiver.agentId as AgentId },
          { costUsd: 0 },
        ),
      "no_budget",
    ],
    [
      "the person was disabled",
      () =>
        db
          .update(users)
          .set({ disabledAt: new Date() })
          .where(eq(users.id, idOf(world.asker))),
      "asker_gone",
    ],
    [
      "the person left the workspace",
      async () => {
        const userId = idOf(world.asker);
        const stays = await person(db, world.workspaceId, "member");
        await joinFixtureTeam(db, world.workspaceId, idOf(stays));
        await db
          .delete(memberTeamMembers)
          .where(eq(memberTeamMembers.userId, userId));
        await db.delete(memberships).where(eq(memberships.userId, userId));
      },
      "asker_gone",
    ],
  ])(
    "when %s, nothing starts and it ends at once",
    async (_, change, reason) => {
      const id = await handIn(db, world);
      await change();
      await pass();
      expect(await stands(id)).toBe(`ended: ${reason}`);
      expect(await receiverSessions()).toBe(0);
    },
  );

  test("the receiver's session starts told of the giver, whose channel's switches it is judged by", async () => {
    await handIn(db, world);
    const givers: unknown[] = [];
    await passOf(db, {
      ...world.sessions,
      createSession: (
        ...input: Parameters<typeof world.sessions.createSession>
      ) => {
        givers.push(input[1].giverAgentId);
        return world.sessions.createSession(...input);
      },
    }).runOnce();
    expect(givers).toEqual([world.giver.agentId]);
  });

  test("only the giver's session's viewers see the receiver's", async () => {
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    const other = await person(db, world.workspaceId, "member");
    expect((await world.sessions.getSession(world.asker, sessionId)).id).toBe(
      sessionId,
    );
    expect(await refusal(world.sessions.getSession(other, sessionId))).toBe(
      "NOT_FOUND",
    );
  });

  test("it is not among the sessions the person started", async () => {
    const id = await handIn(db, world);
    await pass();
    const listed = async (relation: "started" | "all") =>
      (
        await world.sessions.listSessions(
          world.asker,
          listSessionsQuerySchema.parse({ relation }),
        )
      ).items.map((session) => session.id);
    const sessionId = await receiverSessionOf(db, id);
    expect(await listed("started")).toEqual([world.giverSessionId]);
    expect((await listed("all")).sort()).toEqual(
      [world.giverSessionId, sessionId].sort(),
    );
  });

  test("[보안] another workspace's session does not take the work", async () => {
    const id = await handIn(db, world);
    const elsewhere = await handoffWorld(db);
    expect(
      await refusal(
        elsewhere.sessions.createSession(elsewhere.asker, {
          idempotencyKey: randomUUID(),
          handoffId: id,
          body: { agent_id: elsewhere.receiver.agentId, message: "Take it." },
        }),
      ),
    ).not.toBe("taken");
    expect(await stands(id)).toBe("opening");
  });

  test("no person writes to it, not even the one who asked", async () => {
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    expect(await refusal(send(sessionId))).toBe("handed_work");
    expect(await turnsIn(sessionId)).toHaveLength(1);
  });
});

// `HANDOFF_END_REASON_VALUES` as v0.7.0 and v0.8.0 have it: all that a version
// taken back to reads, and refuses anything else in the same column.
const ENDS_BEFORE_DETAILS: (string | null)[] = [
  "done",
  "declined",
  "agent_unavailable",
  "agent_paused",
  "no_budget",
  "asker_gone",
  "could_not_start",
  "not_answered",
  "failed",
  "stopped",
  "giver_stopped",
  "source_deleted",
];

type BudgetTurn = { sessionId: string; attemptId: string; turnId: string };

describe("what the receiver's turn came to", () => {
  test.each<[TurnStatus, string | null, string | null, string]>([
    ["failed", null, null, "failed"],
    ["completed", null, null, "failed"],
    ["completed", null, "  ", "failed"],
    ["interrupted", null, null, "stopped"],
    ["cancelled", "stop_requested", null, "stopped"],
    ["interrupted", "requester_disabled", null, "asker_gone"],
    ["interrupted", "agent_deleted", null, "agent_unavailable"],
    ["outcome_unknown", null, null, "failed"],
  ])(
    "%s (%s) with result %p ends it: %s",
    async (status, reason, result, end) => {
      const id = await handIn(db, world);
      await pass();
      await endLastTurn(db, await receiverSessionOf(db, id), status, {
        reason,
        result,
      });
      await pass();
      expect(await stands(id)).toBe(`ended: ${end}`);
      expect(await talkOf(db, id)).toHaveLength(1);
    },
  );

  test.each<[string, (turn: BudgetTurn) => Promise<unknown>]>([
    [
      "no_budget",
      (turn) => recordBudgetAccountRefusal(db, { ...turn, owner: "agent" }),
    ],
    [
      "no_budget",
      (turn) =>
        recordBudgetAccountRefusal(db, {
          ...turn,
          owner: "agent",
          budgetZero: true,
        }),
    ],
    [
      "budget_too_small",
      (turn) =>
        recordBudgetAccountRefusal(db, {
          ...turn,
          owner: "agent",
          reserveCostUsd: 4.85,
          budgetLeftUsd: 1.2,
        }),
    ],
    [
      "budget_held",
      (turn) =>
        recordBudgetAccountRefusal(db, {
          ...turn,
          owner: "agent",
          reserveCostUsd: 4.85,
          budgetLeftUsd: 12.3,
          budgetHeld: true,
        }),
    ],
    [
      "session_limit",
      (turn) => recordSessionLimitRefusal(db, { ...turn, limit: "spend" }),
    ],
    [
      "unknown_price",
      (turn) =>
        recordSessionLimitRefusal(db, {
          ...turn,
          limit: "unknown_price_tokens",
        }),
    ],
  ])("a budget that ended its turn is named: %s", async (end, refuse) => {
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    const turnRow = await endLastTurn(db, sessionId, "failed");
    const [turn] = await db.select().from(turns).where(eq(turns.id, turnRow));
    await refuse({
      sessionId,
      attemptId: turn?.attemptId as string,
      turnId: String(turn?.sequence),
    });
    await pass();
    expect(await stands(id)).toBe("ended: no_budget");
    const { rows } = await client.query<{ end_detail: string | null }>(
      "SELECT end_detail FROM agent_handoffs WHERE id = $1",
      [id],
    );
    expect(rows).toEqual([{ end_detail: end === "no_budget" ? null : end }]);
    expect(ENDS_BEFORE_DETAILS).toContain((await handoffRow(db, id)).endReason);
    const { received } = await createPostgresHandoffReader(db).ofSession(
      sessionId,
      { userId: idOf(world.asker), apiKeyId: null, agentIds: [] },
    );
    expect(received?.end_reason).toBe(end as never);
  });

  test("[보안] a secret in its answer does not reach the giver", async () => {
    const id = await handIn(db, world);
    await pass();
    const secret = `ghp_${randomUUID().replaceAll("-", "").padEnd(36, "a")}`;
    await endLastTurn(db, await receiverSessionOf(db, id), "completed", {
      result: `I signed in with ${secret}.`,
    });
    await pass();
    const [, result] = await talkOf(db, id);
    expect(result?.body).toStartWith("I signed in with ");
    expect(result?.body).not.toContain(secret);
  });

  // Where no check is done within the time a request may take for it.
  test("[보안] a very long answer ends the work on a slow server, a secret at its cut hidden", async () => {
    const id = await handIn(db, world);
    await pass();
    const secret = fakeSecret("github-pat");
    const before = "x ".repeat((HANDOFF_TEXT_MAX - 60) / 2);
    await endLastTurn(db, await receiverSessionOf(db, id), "completed", {
      result: `${before}${secret} ${"y ".repeat(300_000)}`,
    });
    await whileChecksFail(() => pass());
    expect(await stands(id)).toBe("ended: done");
    const body = (await talkOf(db, id)).at(-1)?.body ?? "";
    expect(body.length).toBeLessThanOrEqual(HANDOFF_TEXT_MAX);
    expect(body).toEndWith("[The rest is left out: it was too long.]");
    expect(body).not.toContain(secret.slice(0, 12));
  });

  test("[보안] an answer that can never be checked ends the work after five tries, told by its session and not by its words", async () => {
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    const words = "The sum is 1,204.";
    // Longer than is ever checked, on this thread or on the one aside.
    await endLastTurn(db, sessionId, "completed", {
      result: `${words} ${"a ".repeat(17 * 1024 * 1024)}`,
    });
    const warnings: unknown[] = [];
    for (let tries = 1; tries < 5; tries += 1) {
      await pass(warnings);
      expect(await stands(id)).toBe("working");
    }
    await pass(warnings);
    expect(await stands(id)).toBe("ended: failed");
    expect(await talkOf(db, id)).toHaveLength(1);
    expect(JSON.stringify(warnings)).not.toContain(words);

    const [given] = await storeOf(db).givenBy({
      sessionId: world.giverSessionId,
    });
    expect(given).toMatchObject({ word: null, unchecked: { sessionId } });
    await endLastTurn(db, world.giverSessionId, "completed", {
      result: "I handed it on.",
    });
    await pass();
    const told = (await turnsIn(world.giverSessionId)).at(-1)?.message;
    expect(told).toContain(sessionId);
    expect(told).toContain("could not be checked for secrets");
    expect(told).not.toContain(words);
  }, 60_000);

  test("an answer checked after a late try is told as any other, and the tries before it say nothing", async () => {
    const id = await handIn(db, world);
    await pass();
    await endLastTurn(db, await receiverSessionOf(db, id), "completed", {
      result: "It is 1,204.",
    });
    await db
      .update(agentHandoffs)
      .set({ answerTries: 4 })
      .where(eq(agentHandoffs.id, id));
    await pass();
    expect(await stands(id)).toBe("ended: done");
    expect((await talkOf(db, id)).at(-1)?.body).toBe("It is 1,204.");
    const [given] = await storeOf(db).givenBy({
      sessionId: world.giverSessionId,
    });
    expect(given?.unchecked).toBeUndefined();
  });

  /** The receiver's turn answered, and its worker went before it was saved. */
  const answeredUnsaved = async (result: string) => {
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    await endLastTurn(db, sessionId, "failed", {
      result,
      reason: "worker_gone",
    });
    await saidInTurn(db, { sessionId, sequence: 1 }, [{ ends: "success" }]);
    await pass();
    return id;
  };

  test("an answer whose work could not be saved ends it as done, and the giver is told both", async () => {
    const id = await answeredUnsaved("It is 1,204.");
    expect(await stands(id)).toBe("ended: done");
    expect((await talkOf(db, id)).at(-1)?.body).toBe("It is 1,204.");
    const [given] = await storeOf(db).givenBy({
      sessionId: world.giverSessionId,
    });
    expect(given?.unsaved).toBe(true);
    await endLastTurn(db, world.giverSessionId, "completed", {
      result: "I handed it on.",
    });
    await pass();
    const told = (await turnsIn(world.giverSessionId)).at(-1)?.message;
    expect(told).toContain("its work could not be saved");
    expect(told).toContain("It is 1,204.");
  });

  test("[보안] a secret in such an answer does not reach the giver either", async () => {
    const secret = fakeSecret("github-pat");
    const id = await answeredUnsaved(`I signed in with ${secret}.`);
    const body = (await talkOf(db, id)).at(-1)?.body;
    expect(body).toStartWith("I signed in with ");
    expect(body).not.toContain(secret);
  });

  test("an answer of work that was saved says nothing of the kind", async () => {
    const id = await handIn(db, world);
    await pass();
    await endLastTurn(db, await receiverSessionOf(db, id), "completed", {
      result: "It is 1,204.",
    });
    await pass();
    const [given] = await storeOf(db).givenBy({
      sessionId: world.giverSessionId,
    });
    expect(given).toMatchObject({ endReason: "done" });
    expect(given?.unsaved).toBeUndefined();
  });

  test("a turn under way, in line or waiting on a person is not its end", async () => {
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    for (const status of ["queued", "running", "needs_input"] as const) {
      await db
        .update(turns)
        .set({ status })
        .where(eq(turns.sessionId, sessionId));
      await pass();
      expect(await stands(id)).toBe("working");
    }
  });

  test("a wait the session armed holds its end back until it is over", async () => {
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    const wait = await armedWait(db, {
      workspaceId: world.workspaceId as never,
      agentId: world.receiver.agentId as never,
      releaseId: world.receiver.releaseId,
      asker: world.asker,
      sessionId,
    });
    await endLastTurn(db, sessionId, "completed", { result: "I will wait." });
    await pass();
    expect(await stands(id)).toBe("working");
    await db.execute(sql`UPDATE agent_waits SET state = 'ended',
      ended_at = now(), end_reason = 'cancelled_by_agent', next_check_at = NULL,
      note = NULL
      WHERE id = ${wait}::uuid`);
    await pass();
    expect(await stands(id)).toBe("ended: done");
  });

  test.each([
    ["one of its people was told that nobody could", sql`told_at = now()`],
    ["it goes on from its save", sql`continued_at = now()`],
    ["there is nothing more to look at", sql`next_look_at = NULL`],
    ["the session waits at no save", sql`saved_at = NULL`],
  ])(
    "a turn cut off holds its end back while what it left outside is being confirmed, until %s",
    async (_, settled) => {
      const id = await handIn(db, world);
      await pass();
      const sessionId = await receiverSessionOf(db, id);
      await endLastTurn(db, sessionId, "failed", { reason: "worker_gone" });
      await db.execute(sql`INSERT INTO session_endings
      (receipt_id, session_id, turn_id, open_push_ids, work, gone_at, saved_at)
      SELECT gen_random_uuid(), t.session_id, t.id, '{}', '[]'::jsonb, now(), now()
      FROM turns t WHERE t.session_id = ${sessionId}::uuid`);
      await pass();
      expect(await stands(id)).toBe("working");
      await db.execute(sql`UPDATE session_endings SET ${settled}
      WHERE session_id = ${sessionId}::uuid`);
      await pass();
      expect(await stands(id)).toBe("ended: failed");
    },
  );

  test("a session closed under it ends it", async () => {
    const id = await handIn(db, world);
    await pass();
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, await receiverSessionOf(db, id)));
    await pass();
    expect(await stands(id)).toBe("ended: stopped");
  });
});

describe("a question and its answer", () => {
  const asked = async () => {
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    const question = { text: "Gross or net?", key: "call-1" };
    const ask = () => storeOf(db).ask(sessionId, question);
    expect(await ask()).toEqual({ outcome: "written", state: "asking" });
    // The tool call sent again by a worker that lost the answer to it.
    expect(await ask()).toEqual({ outcome: "written", state: "asking" });
    await endLastTurn(db, sessionId, "completed", { result: "I asked." });
    return { id, sessionId };
  };
  const answer = (
    id: HandoffId,
    key = "answer-1",
    personWroteAt: Date | null = null,
    askerUserId: string | null = idOf(world.asker),
  ) =>
    storeOf(db).answer(id, {
      giverAgentId: world.giver.agentId,
      askerUserId,
      giver: {
        at: "session",
        sessionId: world.giverSessionId,
        turnSequence: 1,
      },
      personWroteAt,
      toldChannels: null,
      writing: { text: "Net.", key },
    });

  test("the turn that asked is no result, and the answer goes in once", async () => {
    const { id, sessionId } = await asked();
    const { openedAt } = await handoffRow(db, id);
    await pass();
    expect(await stands(id)).toBe("asking");

    expect(await answer(id)).toEqual({ outcome: "written", state: "asking" });
    expect(await answer(id)).toEqual({ outcome: "written", state: "asking" });
    expect(await answer(id, "another")).toEqual({ outcome: "not_open" });
    await Promise.all([pass(), pass()]);
    await pass();
    expect(await stands(id)).toBe("working");
    expect((await handoffRow(db, id)).openedAt).toEqual(openedAt);
    const [, second, ...rest] = await turnsIn(sessionId);
    expect(rest).toEqual([]);
    expect(second?.message).toContain("| Net.");
    expect(second).toMatchObject({
      requesterKind: "user",
      requesterId: idOf(world.asker),
      requesterAuth: { via: [{ agent_id: world.giver.agentId }] },
    });

    await endLastTurn(db, sessionId, "completed", { result: "1,204 net." });
    await pass();
    expect(
      (await talkOf(db, id)).map(({ kind, body }) => [kind, body]),
    ).toEqual([
      ["request", "Add up the third quarter's sales."],
      ["question", "Gross or net?"],
      ["answer", "Net."],
      ["result", "1,204 net."],
    ]);
  });

  test("only the answer that waits is brought, and not once it is deleted", async () => {
    const { id, sessionId } = await asked();
    await answer(id);
    const [due] = await storeOf(db).answersToTake({
      limit: 9,
      lateAfterMs: 60_000,
    });
    const bring = (messageId: string) =>
      refusal(
        world.sessions.appendMessage(world.asker, sessionId, {
          idempotencyKey: randomUUID(),
          body: { message: "Net.", mode: "enqueue" },
          handoffAnswer: { messageId, readBefore: undefined },
        }),
      );
    expect(await bring(randomUUID())).not.toBe("taken");
    await db
      .update(handoffMessages)
      .set({ body: null })
      .where(eq(handoffMessages.handoffId, id));
    expect(await bring(due?.messageId ?? "")).not.toBe("taken");
    expect(await turnsIn(sessionId)).toHaveLength(1);
    expect(await stands(id)).toBe("asking");
  });

  test("another agent's or another place's answer is not taken", async () => {
    const { id } = await asked();
    const store = storeOf(db);
    const writing = { text: "Net.", key: "x" };
    const giver = {
      at: "session" as const,
      sessionId: world.giverSessionId,
      turnSequence: 1,
    };
    const { agentId } = world.receiver;
    expect(
      await store.answer(id, {
        giverAgentId: agentId,
        giver,
        askerUserId: idOf(world.asker),
        personWroteAt: null,
        toldChannels: null,
        writing,
      }),
    ).toEqual({ outcome: "not_open" });
    const elsewhere = await handoffWorld(db);
    expect(
      await store.answer(id, {
        giverAgentId: world.giver.agentId,
        giver: { ...giver, sessionId: elsewhere.giverSessionId },
        askerUserId: idOf(world.asker),
        personWroteAt: null,
        toldChannels: null,
        writing,
      }),
    ).toEqual({ outcome: "not_open" });
  });

  test("the person losing the agent meanwhile ends it: the answer starts nothing", async () => {
    const { id, sessionId } = await asked();
    await answer(id);
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, idOf(world.asker)));
    await pass();
    expect(await stands(id)).toBe("ended: asker_gone");
    expect(await turnsIn(sessionId)).toHaveLength(1);
  });

  test("the same question three times waits for a person, whose answer goes on", async () => {
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    const round = async (n: number) => {
      const written = await storeOf(db).ask(sessionId, {
        text: "Gross or net?",
        key: `ask-${n}`,
      });
      await endLastTurn(db, sessionId, "completed", { result: "I asked." });
      return written;
    };
    // The first exchange is the request's; the next ones say the same.
    for (const n of [1, 2, 3]) {
      expect(await round(n)).toEqual({ outcome: "written", state: "asking" });
      await answer(id, `answer-${n}`);
      await pass();
    }
    expect(await round(4)).toEqual({ outcome: "written", state: "held" });
    expect(await answer(id, "by-itself")).toEqual({ outcome: "not_open" });
    expect(await answer(id, "by-a-person", new Date())).toEqual({
      outcome: "written",
      state: "held",
    });
    await pass();
    expect(await stands(id)).toBe("working");
    // Counted anew from what the person wrote.
    expect(await round(5)).toEqual({ outcome: "written", state: "asking" });
  });

  test("half an hour of questions with no result waits for a person", async () => {
    const { id, sessionId } = await asked();
    await answer(id);
    await pass();
    const asks = (text: string) =>
      storeOf(db).ask(sessionId, { text, key: text });
    await db.execute(sql`UPDATE handoff_messages
      SET created_at = now() - interval '31 minutes'
      WHERE handoff_id = ${id}::uuid AND kind = 'question'`);
    expect(await asks("Which currency?")).toEqual({
      outcome: "written",
      state: "held",
    });
  });
});

describe("telling the giver what came back", () => {
  const giverTurns = () => turnsIn(world.giverSessionId);
  const giverDone = () =>
    endLastTurn(db, world.giverSessionId, "completed", {
      result: "I asked for the numbers.",
    });
  /** Work handed on by the giver's turn, now over, and taken up. */
  const handedTwo = async () => {
    const [sales, costs] = [await handIn(db, world), await handIn(db, world)];
    await giverDone();
    await pass();
    return { sales, costs };
  };
  const finish = async (id: HandoffId, result: string) =>
    endLastTurn(db, await receiverSessionOf(db, id), "completed", { result });
  const asks = async (
    id: HandoffId,
    text: string,
    key: string = randomUUID(),
  ) => {
    const sessionId = await receiverSessionOf(db, id);
    await storeOf(db).ask(sessionId, { text, key });
    await endLastTurn(db, sessionId, "completed", { result: "I asked." });
  };

  test("results come together once all are done, in one turn for the person who asked", async () => {
    const { sales, costs } = await handedTwo();
    await finish(sales, "Sales are 1,204.");
    await pass();
    await pass();
    expect(await stands(sales)).toBe("ended: done");
    expect(await giverTurns()).toHaveLength(1);

    await finish(costs, "Costs are 800.");
    await Promise.all([pass(), pass(), pass()]);
    await pass();
    const [, woken, ...rest] = await giverTurns();
    expect(rest).toEqual([]);
    expect(woken?.message).toContain("| Sales are 1,204.");
    expect(woken?.message).toContain("| Costs are 800.");
    expect(woken).toMatchObject({
      status: "queued",
      requesterKind: "user",
      requesterId: idOf(world.asker),
      requesterAuth: {
        method: "web_session",
        via: [{ agent_id: world.receiver.agentId }],
      },
      // The person did not write it: it neither wakes a pause of theirs nor
      // starts the count of what the two said over.
      sentByPerson: false,
      fromPersonMessage: true,
      channel: null,
    });
  });

  test("work that never started comes back at once, and says why", async () => {
    const id = await handIn(db, world);
    await giverDone();
    await makeReceiverPrivate(db, world);
    await pass();
    await pass();
    expect(await stands(id)).toBe("ended: agent_unavailable");
    const [, woken, ...rest] = await giverTurns();
    expect(rest).toEqual([]);
    expect(woken?.message).toContain("cannot use that agent");
  });

  test("nothing comes back while the turn that handed it on still runs", async () => {
    const id = await handIn(db, world);
    await pass();
    await finish(id, "Sales are 1,204.");
    await pass();
    expect(await giverTurns()).toHaveLength(1);
    await giverDone();
    await pass();
    expect(await giverTurns()).toHaveLength(2);
  });

  test.each([
    "whoever stopped it",
    "whoever asked for the turn",
    "whoever may control the session",
  ])(
    "what a turn stopped on its own handed on waits for the word of %s",
    async (whose) => {
      const id = await handIn(db, world);
      await pass();
      await finish(id, "Sales are 1,204.");
      const stopper = await person(db, world.workspaceId, "member");
      const asked = await person(db, world.workspaceId, "member");
      await db
        .update(turns)
        .set({ requesterId: idOf(asked) })
        .where(eq(turns.sessionId, world.giverSessionId));
      await db.insert(sessionStops).values({
        sessionId: world.giverSessionId,
        idempotencyKey: randomUUID(),
        kind: "interrupt",
        cancelled: 0,
        runningTurnId: "1",
        ownInputOf: idOf(stopper),
      });
      await giverDone();
      await pass();
      expect(await giverTurns()).toHaveLength(1);
      const says = async (who: typeof stopper, sequence: number) =>
        db.insert(turns).values({
          sessionId: world.giverSessionId,
          sequence,
          message: "go on",
          status: "completed",
          requesterKind: "user",
          requesterId: idOf(who),
          requesterAuth: { method: "web_session" },
          sentByPerson: true,
          deliveryStartedAt: sql`clock_timestamp()`,
        });
      await says(await person(db, world.workspaceId, "member"), 2);
      await pass();
      expect(await giverTurns()).toHaveLength(2);
      const may = {
        "whoever stopped it": stopper,
        "whoever asked for the turn": asked,
        "whoever may control the session": await person(
          db,
          world.workspaceId,
          "owner",
        ),
      };
      await says(may[whose as keyof typeof may], 3);
      await pass();
      const back = (await giverTurns()).at(-1);
      expect(back).toMatchObject({ sequence: 4, status: "queued" });
      expect(back?.message).toContain("| Sales are 1,204.");
    },
  );

  test("a question and work that cannot be done come at once, the rest once all is over", async () => {
    const { sales, costs } = await handedTwo();
    await asks(sales, "Gross or net?");
    expect(
      await storeOf(db).returnsToTell({ limit: 9, lateAfterMs: 60_000 }),
    ).toMatchObject([
      { back: [{ id: sales }], others: [{ id: costs, is: "going_on" }] },
    ]);
    await pass();
    await pass();
    expect((await giverTurns()).map(({ message }) => message)).toEqual([
      expect.anything(),
      expect.stringContaining("| Gross or net?"),
    ]);
    await giverDone();
    await storeOf(db).decline(await receiverSessionOf(db, costs), {
      text: "I cannot open the books.",
      key: "c",
    });
    await pass();
    await pass();
    const [, , declined, ...rest] = await giverTurns();
    expect(rest).toEqual([]);
    expect(declined?.message).toContain("| I cannot open the books.");
    expect(declined?.message).toContain("still to come (1)");
    expect(declined?.message).not.toContain("Gross or net?");
  });

  test.each([
    ["the first", 0],
    ["the second", 1],
  ])(
    "stopped while the other works: %s, and which is over is told with each",
    async (_, at) => {
      const titles = ["The sales", "The costs"];
      const ids = [
        await handIn(db, world, { title: titles[0] as string }),
        await handIn(db, world, { title: titles[1] as string }),
      ];
      const [stopped, done] = [ids[at], ids[1 - at]] as [HandoffId, HandoffId];
      await giverDone();
      await pass();
      await storeOf(db).end(stopped, "stopped");
      await pass();
      const first = (await giverTurns()).at(-1)?.message;
      expect(first).toContain(`Handoff ${stopped}, "${titles[at]}", to `);
      expect(first).toContain(`- "${titles[1 - at]}": still going.`);
      await giverDone();
      await finish(done, "It is 1,204.");
      await pass();
      await pass();
      const last = (await giverTurns()).at(-1)?.message;
      expect(last).toContain(`Handoff ${done}, "${titles[1 - at]}", to `);
      expect(last).toContain(`- "${titles[at]}": not done, as you were told`);
      expect(last).toContain("All of it is over");
    },
  );

  test("one held for a person says so once", async () => {
    const id = await handIn(db, world);
    await giverDone();
    await pass();
    await db.execute(sql`UPDATE agent_handoffs
      SET state = 'working' WHERE id = ${id}::uuid`);
    for (const n of [1, 2, 3, 4]) {
      await asks(id, "Gross or net?", `ask-${n}`);
      await pass();
      await giverDone();
      await storeOf(db).answer(id, {
        giverAgentId: world.giver.agentId,
        giver: {
          at: "session",
          sessionId: world.giverSessionId,
          turnSequence: n + 1,
        },
        askerUserId: idOf(world.asker),
        personWroteAt: null,
        toldChannels: null,
        writing: { text: "Net.", key: `answer-${n}` },
      });
      await pass();
    }
    expect(await stands(id)).toBe("held");
    await pass();
    const turnsNow = await giverTurns();
    expect(turnsNow).toHaveLength(5);
    expect(turnsNow.at(-1)?.message).toContain(
      "only once the person who asked for the work writes",
    );
  });

  test("a replica that died after the giver took it repeats nothing", async () => {
    const id = await handIn(db, world);
    await giverDone();
    await pass();
    await finish(id, "Sales are 1,204.");
    const dies = {
      ...world.sessions,
      appendMessage: async (
        ...input: Parameters<typeof world.sessions.appendMessage>
      ) => {
        await world.sessions.appendMessage(...input);
        throw new Error("the connection was lost");
      },
    };
    await passOf(db, dies).runOnce();
    await pass();
    expect(await giverTurns()).toHaveLength(2);
  });

  test("what the giver cannot take for now is kept, and comes later", async () => {
    const id = await handIn(db, world);
    await giverDone();
    await pass();
    await finish(id, "Sales are 1,204.");
    const giverIs = (admissionState: "paused" | "active") =>
      db
        .update(sessions)
        .set({ admissionState })
        .where(eq(sessions.id, world.giverSessionId));
    await giverIs("paused");
    await pass();
    expect(await giverTurns()).toHaveLength(1);
    await giverIs("active");
    // Refused after its words were read: they are not taken by that.
    await fullPass();
    expect(await giverTurns()).toHaveLength(1);
    await pass();
    expect(await giverTurns()).toHaveLength(2);
  });

  test("what comes back once the giver's budget is used waits for room, however late, and its thread hears so once", async () => {
    const { sales, costs } = await handedTwo();
    const { linkId } = await fixtureSessionThread(db, world.giverSessionId);
    await db.execute(
      sql`UPDATE surface_bindings SET external_shared = false, external_shared_at = now()`,
    );
    const said = () =>
      db
        .select({
          text: sql<string>`${slackOutbox.body} ->> 'text'`,
          linkId: slackOutbox.sessionLinkId,
        })
        .from(slackOutbox)
        .where(eq(slackOutbox.sessionId, world.giverSessionId));
    const stands = async () => {
      const [line] = await db
        .select({ id: slackOutbox.id })
        .from(slackOutbox)
        .where(eq(slackOutbox.sessionId, world.giverSessionId));
      return createPostgresSlackOutboxStore(db).cards?.standing(line as never);
    };
    const budgetOf = (costUsd: number) =>
      saveBudgetLimit(
        db,
        world.workspaceId,
        { kind: "agent", agentId: world.giver.agentId as AgentId },
        { costUsd },
      );
    await budgetOf(0);
    for (const id of [sales, costs]) await finish(id, "Sales are 1,204.");
    for (const late of [false, true]) {
      if (late) {
        await db
          .update(agentHandoffs)
          .set({ endedAt: new Date(Date.now() - RETURNS_LATE_MS - 1) })
          .where(inArray(agentHandoffs.id, [sales, costs]));
      }
      await pass();
      expect(await said()).toEqual([
        { text: SLACK_NOTICE_MESSAGES.en.returnsBudget, linkId },
      ]);
      expect(await giverTurns()).toHaveLength(1);
      expect(await stands()).toMatchObject({ standing: "up" });
    }
    await budgetOf(10);
    await pass();
    expect(await giverTurns()).toHaveLength(2);
    expect(await stands()).toMatchObject({ standing: "over" });
  });

  test("the line that they wait for the budget says so once they will not come after all", async () => {
    const { sales, costs } = await handedTwo();
    await fixtureSessionThread(db, world.giverSessionId);
    await db.execute(
      sql`UPDATE surface_bindings SET external_shared = false, external_shared_at = now()`,
    );
    const agent = {
      kind: "agent",
      agentId: world.giver.agentId as AgentId,
    } as const;
    await saveBudgetLimit(db, world.workspaceId, agent, { costUsd: 0 });
    for (const id of [sales, costs]) await finish(id, "Sales are 1,204.");
    await pass();
    await db
      .update(slackOutbox)
      .set({ status: "sent", slackTs: "1700000000.000900" })
      .where(eq(slackOutbox.sessionId, world.giverSessionId));
    await saveBudgetLimit(db, world.workspaceId, agent, { costUsd: 10 });
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, idOf(world.asker)));
    await pass();
    expect(
      await db
        .select({
          tells: sql<string>`${slackOutbox.body} ->> 'tells'`,
          // What its post shows is not this: it is drawn again.
          shows: slackOutbox.settleRendered,
        })
        .from(slackOutbox)
        .where(eq(slackOutbox.sessionId, world.giverSessionId)),
    ).toEqual([{ tells: "returnsGaveUp", shows: "said:" }]);
    expect(await giverTurns()).toHaveLength(1);
  });

  test("[보안] in a channel Slack never tells of, nothing is brought back, and its thread hears so once", async () => {
    const { sales, costs } = await handedTwo();
    // Its channel was never heard to be shared, or not to be.
    const { linkId } = await fixtureSessionThread(db, world.giverSessionId);
    const said = () =>
      db
        .select({
          text: sql<string>`${slackOutbox.body} ->> 'text'`,
          linkId: slackOutbox.sessionLinkId,
        })
        .from(slackOutbox)
        .where(eq(slackOutbox.sessionId, world.giverSessionId));
    const line = {
      text: SLACK_NOTICE_MESSAGES.en.returnsUnconfirmed,
      linkId,
    };
    for (const id of [sales, costs]) await finish(id, "Sales are 1,204.");
    await pass();
    expect(await said()).toEqual([]);
    await db
      .update(agentHandoffs)
      .set({ endedAt: new Date(Date.now() - RETURNS_LATE_MS - 1) })
      .where(inArray(agentHandoffs.id, [sales, costs]));
    for (const _ of [1, 2]) {
      await pass();
      expect(await said()).toEqual([line]);
    }
    expect(await giverTurns()).toHaveLength(1);
  });

  test("a person who lost the agent has nothing brought back, and an open question ends", async () => {
    const { sales, costs } = await handedTwo();
    await asks(sales, "Gross or net?");
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, idOf(world.asker)));
    await pass();
    expect(await handoffRow(db, sales)).toMatchObject({
      endReason: "asker_gone",
      endToldAt: expect.any(Date),
    });
    expect(await stands(costs)).toBe("working");
    await finish(costs, "Costs are 800.");
    await pass();
    await pass();
    expect(await giverTurns()).toHaveLength(1);
    expect(
      await storeOf(db).returnsToTell({ limit: 9, lateAfterMs: 1 }),
    ).toEqual([]);
  });

  test("words deleted before the giver took them do not reach it", async () => {
    const id = await handIn(db, world);
    await giverDone();
    await pass();
    await finish(id, "Sales are 1,204.");
    await storeOf(db).settleEnded(9);
    const [due] = await storeOf(db).returnsToTell({
      limit: 9,
      lateAfterMs: 60_000,
    });
    await db
      .update(handoffMessages)
      .set({ body: null })
      .where(eq(handoffMessages.handoffId, id));
    // One that read the words before they went is refused, and tells nothing.
    expect(
      await refusal(
        world.sessions.appendMessage(world.asker, world.giverSessionId, {
          idempotencyKey: randomUUID(),
          body: { message: "stale", mode: "enqueue" },
          handoffReturns: { back: due?.back ?? [], readBefore: undefined },
        }),
      ),
    ).toBe("handoff_ended");
    await pass();
    const [, woken] = await giverTurns();
    expect(woken?.message).toContain("What it wrote is deleted");
    expect(woken?.message).not.toContain("1,204");
  });

  test("another session's returns are not taken", async () => {
    const id = await handIn(db, world);
    await giverDone();
    await pass();
    await finish(id, "Sales are 1,204.");
    await storeOf(db).settleEnded(9);
    const [due] = await storeOf(db).returnsToTell({
      limit: 9,
      lateAfterMs: 60_000,
    });
    const { session_id } = await world.sessions.createSession(world.asker, {
      idempotencyKey: randomUUID(),
      body: { agent_id: world.giver.agentId, message: "Something else." },
    });
    expect(
      await refusal(
        world.sessions.appendMessage(world.asker, session_id, {
          idempotencyKey: randomUUID(),
          body: { message: "not yours", mode: "enqueue" },
          handoffReturns: { back: due?.back ?? [], readBefore: undefined },
        }),
      ),
    ).toBe("handoff_ended");
    await pass();
    expect(await giverTurns()).toHaveLength(2);
  });
});

describe("an end with no result", () => {
  test("a decline ends it, and what the turn says after is no result", async () => {
    const id = await handIn(db, world);
    await pass();
    const sessionId = await receiverSessionOf(db, id);
    const decline = () =>
      storeOf(db).decline(sessionId, { text: "I have no access.", key: "c" });
    expect(await decline()).toEqual({ outcome: "written", state: "ended" });
    expect(await decline()).toEqual({ outcome: "written", state: "ended" });
    await endLastTurn(db, sessionId, "completed", { result: "I declined." });
    await pass();
    expect(await stands(id)).toBe("ended: declined");
    expect(
      (await talkOf(db, id)).map(({ kind, body }) => [kind, body]),
    ).toEqual([
      ["request", "Add up the third quarter's sales."],
      ["decline", "I have no access."],
    ]);
    expect(
      await storeOf(db).ask(sessionId, { text: "Really?", key: "late" }),
    ).toEqual({ outcome: "not_open" });
  });

  test("a request emptied before its session opened starts nothing", async () => {
    const id = await handIn(db, world);
    await db
      .update(handoffMessages)
      .set({ body: null })
      .where(
        and(
          eq(handoffMessages.handoffId, id),
          eq(handoffMessages.kind, "request"),
        ),
      );
    await pass();
    expect(await stands(id)).toBe("ended: source_deleted");
    expect(await receiverSessions()).toBe(0);
  });

  test("the first end stays, and only a deleted source empties the words", async () => {
    const [kept, deleted] = [await handIn(db, world), await handIn(db, world)];
    const store = storeOf(db);
    expect(await store.end(kept, "failed")).toBe(true);
    expect(await store.end(kept, "source_deleted")).toBe(false);
    expect(await stands(kept)).toBe("ended: failed");
    expect(await talkOf(db, kept)).toMatchObject([
      { body: "Add up the third quarter's sales." },
    ]);
    expect(await store.end(deleted, "source_deleted")).toBe(true);
    expect(await talkOf(db, deleted)).toMatchObject([{ body: null }]);
  });

  test("the same work handed and answered the same three times is refused until a person writes", async () => {
    const again = async () => {
      const id = await handIn(db, world);
      await pass();
      await endLastTurn(db, await receiverSessionOf(db, id), "completed", {
        result: "It is 1,204.",
      });
      await pass();
    };
    await again();
    await again();
    await again();
    await expect(handIn(db, world)).rejects.toThrow("repeats");
    await handIn(db, world, { personWroteAt: new Date() });
  });

  test("so is work that ended the same way three times with no word back", async () => {
    for (const _ of [1, 2, 3]) {
      await storeOf(db).end(await handIn(db, world), "failed");
    }
    await expect(handIn(db, world)).rejects.toThrow("repeats");
  });

  test("the same work that still goes on is no repeat", async () => {
    for (const _ of [1, 2, 3]) await handIn(db, world);
    await handIn(db, world);
  });
});

describe("a giver whose turn may write nothing more", () => {
  test("hands nothing on once the turn is over", async () => {
    await endLastTurn(db, world.giverSessionId, "completed", { result: "Ok." });
    await expect(handIn(db, world)).rejects.toThrow("stopped");
  });

  test("hands nothing on once its session is closed, though the turn still runs", async () => {
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, world.giverSessionId));
    await expect(handIn(db, world)).rejects.toThrow("stopped");
  });
});
