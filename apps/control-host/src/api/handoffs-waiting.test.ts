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
  createPostgresSessionControl,
  type Database,
  handoffMessages,
  saveBudgetLimit,
  sessions,
  turns,
} from "@werft-ai/db";
import { idOf } from "@werft-ai/db/testing/people";
import { seedSessionCleanup } from "@werft-ai/db/testing/session-cleanups";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  ANSWER_TTL_MS,
  endLastTurn,
  type HandoffWorld,
  handIn,
  handoffRow,
  handoffWorld,
  lookAgain,
  passOf,
  receiverSessionOf,
  storeOf,
} from "../testing/handoffs.ts";

/**
 * Work that waits: for the answer of the person who asked, till that is no
 * longer to come, and for its place in the pass, which one that can do
 * nothing keeps from nobody.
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
  await db.execute(sql`DELETE FROM agent_handoffs`);
  world = await handoffWorld(db);
}, 60_000);

/** The pass as it runs next, with nothing made due that is not. */
const pass = (of = world) => passOf(db, of.sessions).runOnce();
const later = async () => {
  await lookAgain(db);
  await pass();
};

const stands = async (id: HandoffId) => {
  const { state, endReason } = await handoffRow(db, id);
  return endReason === null ? state : `${state}: ${endReason}`;
};

const giverTurns = (of = world) =>
  db
    .select()
    .from(turns)
    .where(eq(turns.sessionId, of.giverSessionId))
    .orderBy(turns.sequence);

const giverTold = async (words: string, of = world) =>
  (await giverTurns(of)).filter(({ message }) => message.includes(words))
    .length;

const giverDone = (of = world) =>
  endLastTurn(db, of.giverSessionId, "completed", { result: "I asked." });

const finish = async (id: HandoffId, result: string) =>
  endLastTurn(db, await receiverSessionOf(db, id), "completed", { result });

const admission = (id: string, admissionState: "closed" | "paused") =>
  db.update(sessions).set({ admissionState }).where(eq(sessions.id, id));

const answer = (id: HandoffId, of = world) =>
  storeOf(db).answer(id, {
    giverAgentId: of.giver.agentId,
    giver: { at: "session", sessionId: of.giverSessionId, turnSequence: 1 },
    askerUserId: idOf(of.asker),
    personWroteAt: null,
    toldChannels: null,
    writing: { text: "Net.", key: randomUUID() },
  });

const asks = async (id: HandoffId) => {
  const sessionId = await receiverSessionOf(db, id);
  await storeOf(db).ask(sessionId, { text: "Gross or net?", key: "q" });
  await endLastTurn(db, sessionId, "completed", { result: "I asked." });
  return sessionId;
};

const asking = async (of = world) => {
  const id = await handIn(db, of);
  await pass(of);
  return { id, sessionId: await asks(id) };
};

/** The question is as old as `ms`. */
const askedAgo = (id: HandoffId, ms: number) =>
  db
    .update(handoffMessages)
    .set({ createdAt: new Date(Date.now() - ms) })
    .where(eq(handoffMessages.handoffId, id));

describe("a question whose session is over ends with it", () => {
  test.each<[string, (sessionId: SessionId) => Promise<unknown>, string]>([
    ["closed", (id) => admission(id, "closed"), "stopped"],
    [
      "ended by a person",
      async (id) => {
        const [row] = await db
          .select({ revision: sessions.revision })
          .from(sessions)
          .where(eq(sessions.id, id));
        const ended = await createPostgresSessionControl(db).terminateAtomic({
          principal: world.asker,
          sessionId: id,
          idempotencyKey: randomUUID(),
          payloadHash: randomUUID(),
          expectedRevision: row?.revision ?? 0,
          reason: null,
          now: new Date(),
        });
        expect(ended.outcome).toBe("accepted");
      },
      "stopped",
    ],
    [
      "cleaned up",
      (sessionId) =>
        seedSessionCleanup(db, {
          sessionId,
          workspaceId: world.workspaceId,
          state: "deleted",
        }),
      "stopped",
    ],
    [
      "without the message it came from",
      (id) =>
        db
          .update(sessions)
          .set({ sourceDeletedAt: new Date() })
          .where(eq(sessions.id, id)),
      "source_deleted",
    ],
  ])("%s", async (_, end, reason) => {
    const { id, sessionId } = await asking();
    await giverDone();
    await end(sessionId);
    await pass();
    expect(await stands(id)).toBe(`ended: ${reason}`);
    // Its giver is told so, and is not left to wait.
    expect(await giverTurns()).toHaveLength(2);
  });

  test("one held for the person who asked does too", async () => {
    const { id, sessionId } = await asking();
    await db
      .update(agentHandoffs)
      .set({ state: "held" })
      .where(eq(agentHandoffs.id, id));
    await admission(sessionId, "closed");
    await pass();
    expect(await stands(id)).toBe("ended: stopped");
  });

  test("an answer already written does not keep it open", async () => {
    const { id, sessionId } = await asking();
    await answer(id);
    await admission(sessionId, "closed");
    await pass();
    await later();
    expect(await stands(id)).toStartWith("ended");
  });

  test("one still open waits on, and its turn's end is no result", async () => {
    const { id } = await asking();
    await pass();
    await later();
    expect(await stands(id)).toBe("asking");
  });
});

describe("a question with no answer", () => {
  test("ends once it waited as long as a request may, and says so", async () => {
    const { id } = await asking();
    await giverDone();
    await askedAgo(id, ANSWER_TTL_MS - 60_000);
    await pass();
    expect(await stands(id)).toBe("asking");
    await giverDone();
    await askedAgo(id, ANSWER_TTL_MS + 1_000);
    await later();
    expect(await stands(id)).toBe("ended: not_answered");
    expect(await giverTold("Not done")).toBe(1);
  });

  test("goes on with an answer that came just before the time was up", async () => {
    const { id } = await asking();
    await answer(id);
    await askedAgo(id, ANSWER_TTL_MS + 1_000);
    await pass();
    expect(await stands(id)).toBe("working");
  });

  test("does not end once it has one, though its session has not taken it", async () => {
    const { id } = await asking();
    const end = () =>
      storeOf(db).endUnanswered({ limit: 9, afterMs: ANSWER_TTL_MS });
    await askedAgo(id, ANSWER_TTL_MS + 1_000);
    await answer(id);
    await lookAgain(db);
    await end();
    expect(await stands(id)).toBe("asking");
  });

  test("keeps no finished result from the giver", async () => {
    const [sales, costs] = [await handIn(db, world), await handIn(db, world)];
    await giverDone();
    await pass();
    await asks(sales);
    await pass();
    await giverDone();
    await finish(costs, "Costs are 800.");
    await later();
    expect(await stands(sales)).toBe("asking");
    expect(await giverTold("Costs are 800.")).toBe(1);
  });
});

describe("what can do nothing for now keeps nobody else waiting", () => {
  // More than the pass takes up at once.
  const MANY = 12;

  test("answers to sessions that are paused", async () => {
    for (let n = 0; n < MANY; n += 1) {
      const of = await handoffWorld(db);
      const { id, sessionId } = await asking(of);
      await answer(id, of);
      await admission(sessionId, "paused");
    }
    const { id } = await asking();
    await answer(id);
    await pass();
    expect(await stands(id)).toBe("working");
  }, 60_000);

  test("what came back to givers with no budget", async () => {
    for (let n = 0; n < MANY; n += 1) {
      const of = await handoffWorld(db);
      const id = await handIn(db, of);
      await giverDone(of);
      await pass(of);
      await finish(id, "1,204.");
      await saveBudgetLimit(
        db,
        of.workspaceId,
        { kind: "agent", agentId: of.giver.agentId as AgentId },
        { costUsd: 0, tokens: null },
      );
    }
    const id = await handIn(db, world);
    await giverDone();
    await pass();
    await finish(id, "Costs are 800.");
    await pass();
    expect(await giverTold("Costs are 800.")).toBe(1);
  }, 60_000);

  test("it is looked at again only after the others", async () => {
    const { id, sessionId } = await asking();
    await answer(id);
    await admission(sessionId, "paused");
    await pass();
    const store = storeOf(db);
    const take = () => store.answersToTake({ limit: 9, lateAfterMs: 60_000 });
    expect(await take()).toEqual([]);
    await lookAgain(db);
    expect(await take()).toMatchObject([{ id }]);
  });
});
