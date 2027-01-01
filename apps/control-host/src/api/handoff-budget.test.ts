import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentId } from "@werft-ai/contracts";
import {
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
import { type ProviderUsage, reservationCostUsd } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  handIn,
  handoffWorld,
  passOf,
  receiverSessionOf,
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
