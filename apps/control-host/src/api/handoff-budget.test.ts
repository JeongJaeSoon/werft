import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentId, SessionId } from "@werft-ai/contracts";
import {
  agentHandoffs,
  attempts,
  budgetAccounts,
  budgetChoiceOfCall,
  createPostgresWorkerUnitOfWork,
  createProviderExchangeLedger,
  type Database,
  releaseBudgetIn,
  reserveBudgetIn,
  saveBudgetLimit,
  sessions,
  turns,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { idOf } from "@werft-ai/db/testing/people";
import { type ProviderUsage, reservationCostUsd } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  authOfTurn,
  endLastTurn,
  type HandoffWorld,
  handIn,
  handoffRow,
  handoffWorld,
  passOf,
  receiverSessionOf,
  storeOf,
} from "../testing/handoffs.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

const RESERVE: ProviderUsage = {
  model: "gpt-5.5",
  inputTokens: 1_200,
  outputTokens: 32_768,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  cacheReadInputTokens: 0,
  speed: "standard",
  inferenceGeo: "unknown",
  webSearchRequests: 0,
  webFetchRequests: 0,
  codeExecutionRequests: 0,
  estimated: true,
};
/** An attempt of its own runs the session's turn. */
async function atWork(sessionId: SessionId): Promise<string> {
  const attemptId = `att-${randomUUID()}`;
  const fence = { leaseEpoch: 1, executionGeneration: 1, authRevision: 1 };
  await db.update(sessions).set(fence).where(eq(sessions.id, sessionId));
  await db.insert(attempts).values({
    id: attemptId,
    sessionId,
    executionId: `exec-${attemptId}`,
    ...fence,
    state: "running",
    leaseExpiresAt: new Date(Date.now() + 60 * 60_000),
  });
  await db
    .update(turns)
    .set({ status: "running", attemptId, startedAt: new Date() })
    .where(eq(turns.sessionId, sessionId));
  return attemptId;
}

const COST = reservationCostUsd(RESERVE);
const BILLED = 0.0084;

test("a call of handed work waits for the budget of the agent that does it, and is charged there once and to the giver never", async () => {
  const world = await handoffWorld(db);
  const giver = world.giver.agentId as AgentId;
  const receiver = world.receiver.agentId as AgentId;
  // Room for one such call at a time.
  for (const agentId of [giver, receiver]) {
    await saveBudgetLimit(
      db,
      world.workspaceId,
      { kind: "agent", agentId },
      { costUsd: COST * 1.5 },
    );
  }
  const id = await handIn(db, world);
  await passOf(db, world.sessions).runOnce();
  const sessionId = await receiverSessionOf(db, id);
  const attemptId = await atWork(sessionId);

  const call = { exchangeId: randomUUID(), sessionId, attemptId };
  const open = async () => {
    const { choice } = await budgetChoiceOfCall(db, call);
    expect(choice).toEqual({
      rootKind: "user",
      owner: { kind: "agent", agentId: receiver },
    });
    if (choice === undefined) throw new Error("the call names no account");
    return createProviderExchangeLedger(db, {
      admits: async () => () => true,
    }).open({ ...call, reserve: RESERVE, budget: choice });
  };
  const accounts = async () =>
    db
      .select({
        agentId: budgetAccounts.ownerId,
        spent: budgetAccounts.spentCostUsd,
        reserved: budgetAccounts.reservedCostUsd,
      })
      .from(budgetAccounts)
      .where(inArray(budgetAccounts.ownerId, [giver, receiver]));

  const other = randomUUID();
  await reserveBudgetIn(db, {
    callId: other,
    workspaceId: world.workspaceId,
    choice: { rootKind: "user", owner: { kind: "agent", agentId: receiver } },
    reserve: { costUsd: COST, tokens: 0 },
    unmetered: false,
  });
  expect(await open()).toMatchObject({
    outcome: "budget_exceeded",
    budgetHeld: true,
  });

  await releaseBudgetIn(db, other);
  expect(await open()).toEqual({ outcome: "created" });
  for (let told = 0; told < 2; told++) {
    await createPostgresWorkerUnitOfWork(db).recordProviderUsageAtomic({
      ...call,
      usage: { ...RESERVE, outputTokens: 80, estimated: false },
      priceFor: () => ({ costUsd: BILLED, pricedBy: "table" }),
    });
  }
  expect(await accounts()).toEqual([
    { agentId: receiver, spent: BILLED, reserved: 0 },
  ]);
});

/** Three pieces of the giver's work, each recorded. */
async function splitIn(world: HandoffWorld) {
  const split = await storeOf(db).split({
    workspaceId: world.workspaceId,
    giverAgentId: world.giver.agentId,
    giver: {
      at: "session",
      sessionId: world.giverSessionId,
      turnSequence: 1,
    },
    asker: {
      userId: idOf(world.asker),
      auth: await authOfTurn(db, world.giverSessionId),
    },
    personWroteAt: new Date(0),
    toldChannels: null,
    pieces: ["web", "app", "ads"].map((name) => ({
      title: `The ${name}`,
      request: { text: `Move the ${name}.`, key: name },
    })),
  });
  if (split.outcome !== "split") throw new Error(split.outcome);
  return split.pieces.map(({ id }) => id);
}

const limitTo = (world: HandoffWorld, costUsd: number) =>
  saveBudgetLimit(
    db,
    world.workspaceId,
    { kind: "agent", agentId: world.giver.agentId as AgentId },
    { costUsd },
  );

test("pieces that call a model at the same moment share their agent's one budget", async () => {
  const world = await handoffWorld(db);
  await limitTo(world, COST * 1.5);
  const ids = await splitIn(world);
  await passOf(db, world.sessions).runOnce();
  const calls = await Promise.all(
    ids.map(async (id) => {
      const sessionId = await receiverSessionOf(db, id);
      const attemptId = await atWork(sessionId);
      return { exchangeId: randomUUID(), sessionId, attemptId };
    }),
  );
  const ledger = createProviderExchangeLedger(db, {
    admits: async () => () => true,
  });
  const opened = await Promise.all(
    calls.map(async (call) => {
      const { choice } = await budgetChoiceOfCall(db, call);
      if (choice === undefined) throw new Error("the call names no account");
      return ledger.open({ ...call, reserve: RESERVE, budget: choice });
    }),
  );
  expect(opened.map(({ outcome }) => outcome).sort()).toEqual([
    "budget_exceeded",
    "budget_exceeded",
    "created",
  ]);
  const [account] = await db
    .select({ reserved: budgetAccounts.reservedCostUsd })
    .from(budgetAccounts)
    .where(eq(budgetAccounts.ownerId, world.giver.agentId));
  expect(account?.reserved).toBeCloseTo(COST, 6);
});

test("a piece the budget has no room to open is told of at the end, with why", async () => {
  const world = await handoffWorld(db);
  const pass = () => passOf(db, world.sessions).runOnce();
  const [first, ...rest] = await splitIn(world);
  if (first === undefined) throw new Error("nothing was split off");
  const later = inArray(agentHandoffs.id, rest);
  await db
    .update(agentHandoffs)
    .set({ nextOpenAt: new Date(Date.now() + 60_000) })
    .where(later);
  await pass();
  await limitTo(world, 0);
  await db
    .update(agentHandoffs)
    .set({ nextOpenAt: new Date(0) })
    .where(later);
  await pass();
  for (const id of rest) {
    expect(await handoffRow(db, id)).toMatchObject({
      state: "ended",
      endReason: "no_budget",
      receiverSessionId: null,
    });
  }
  await limitTo(world, 100);
  await endLastTurn(db, world.giverSessionId, "completed", { result: "Ok." });
  await pass();
  const given = () =>
    db
      .select({ message: turns.message })
      .from(turns)
      .where(eq(turns.sessionId, world.giverSessionId))
      .orderBy(asc(turns.sequence));
  expect(await given()).toHaveLength(1);
  await endLastTurn(db, await receiverSessionOf(db, first), "completed", {
    result: "The web is moved.",
  });
  await pass();
  const told = (await given()).at(-1)?.message ?? "";
  expect(told).toContain("The web is moved.");
  for (const title of ["The app", "The ads"]) expect(told).toContain(title);
  expect(told.split("no budget left").length - 1).toBe(2);
});
