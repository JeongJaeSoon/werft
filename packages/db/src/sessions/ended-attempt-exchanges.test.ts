import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type {
  BudgetChoice,
  HeldSpend,
  ProviderUsage,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresUsageReader,
  createPostgresWorkerUnitOfWork,
  createProviderExchangeLedger,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  budgetAccounts,
  budgetReservations,
  providerExchanges,
  providerUsage,
  sessionModelUsage,
  sessions,
} from "../schema.ts";
import { settleEndedAttemptExchanges } from "./ended-attempt-exchanges.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // The session and attempt rows are not what is under test; skip their
  // triggers and foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

// A request of 40,000 bytes, which the open counts as that many input tokens.
const RESERVE: ProviderUsage = {
  model: "claude-sonnet-5",
  inputTokens: 40_000,
  outputTokens: 64_000,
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

const SETTLED: ProviderUsage = {
  ...RESERVE,
  inputTokens: 10_000,
  outputTokens: 0,
};

type Owner = { sessionId: string; attemptId: string };

async function owner(state = "exited"): Promise<Owner> {
  const sessionId = crypto.randomUUID();
  const attemptId = `att-${crypto.randomUUID()}`;
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: "owner-ended-attempt",
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
  });
  await db.insert(attempts).values({
    id: attemptId,
    sessionId,
    executionId: `exec-${attemptId}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state,
    leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
  });
  return { sessionId, attemptId };
}

async function opened(
  who: Owner,
  options: { expired?: boolean; budget?: BudgetChoice } = {},
): Promise<string> {
  const exchangeId = crypto.randomUUID();
  const ledger = createProviderExchangeLedger(db, {
    admits: async () => () => true,
  });
  const itsAttempt = eq(attempts.id, who.attemptId);
  const [ended] = await db
    .select({ state: attempts.state })
    .from(attempts)
    .where(itsAttempt);
  // Opened while the attempt still ran, whatever became of it since.
  await db.update(attempts).set({ state: "running" }).where(itsAttempt);
  expect(
    await ledger.open({
      exchangeId,
      ...who,
      reserve: RESERVE,
      ...(options.budget === undefined ? {} : { budget: options.budget }),
    }),
  ).toEqual({ outcome: "created" });
  await db.update(attempts).set({ state: ended?.state }).where(itsAttempt);
  if (options.expired !== false) {
    await db
      .update(providerExchanges)
      .set({ leaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(providerExchanges.exchangeId, exchangeId));
  }
  return exchangeId;
}

function settle() {
  return settleEndedAttemptExchanges(db, { limit: 10, dryRun: false });
}

async function sessionCost(sessionId: string) {
  const [row] = await db
    .select({ costUsd: sessions.costUsd })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return row?.costUsd;
}

async function ledgerRows() {
  return db
    .select({
      exchangeId: providerExchanges.exchangeId,
      releasedAt: providerExchanges.releasedAt,
    })
    .from(providerExchanges);
}

describe("settling the calls of ended attempts", () => {
  test("a call of an exited attempt past its lease is settled once, as estimated: a quarter of its bytes as input, no output", async () => {
    const who = await owner("exited");
    const exchangeId = await opened(who);
    expect(await settle()).toEqual([
      {
        exchangeId,
        ...who,
        usage: SETTLED,
        costUsd: 0.022,
        pricedBy: "table",
      },
    ]);
    expect(
      await db
        .select({
          inputTokens: providerUsage.inputTokens,
          outputTokens: providerUsage.outputTokens,
          estimated: providerUsage.estimated,
          costUsd: providerUsage.costUsd,
          requestModel: providerUsage.requestModel,
        })
        .from(providerUsage)
        .where(eq(providerUsage.exchangeId, exchangeId)),
    ).toEqual([
      {
        inputTokens: 10_000,
        outputTokens: 0,
        estimated: true,
        costUsd: 0.022,
        requestModel: "claude-sonnet-5",
      },
    ]);
    expect(await sessionCost(who.sessionId)).toBe(0.022);
    expect(await ledgerRows()).toEqual([]);
    expect(
      (
        await createPostgresUsageReader(db).sessionUsage(
          "owner-ended-attempt",
          who.sessionId,
        )
      )?.estimatedCallCount,
    ).toBe(1);
    expect(await settle()).toEqual([]);
    expect(await sessionCost(who.sessionId)).toBe(0.022);
  });

  test("a lost attempt's call is settled as an exited one's", async () => {
    const who = await owner("lost");
    const exchangeId = await opened(who);
    expect((await settle()).map((line) => line.exchangeId)).toEqual([
      exchangeId,
    ]);
  });

  test("the session's next open no longer holds the reserve, only the settled estimate", async () => {
    const who = await owner("exited");
    await opened(who);
    await settle();
    // The session's next attempt opens it.
    const attemptId = `att-${crypto.randomUUID()}`;
    await db
      .update(sessions)
      .set({ leaseEpoch: 2 })
      .where(eq(sessions.id, who.sessionId));
    await db.insert(attempts).values({
      id: attemptId,
      sessionId: who.sessionId,
      executionId: `exec-${attemptId}`,
      leaseEpoch: 2,
      executionGeneration: 1,
      authRevision: 1,
      state: "running",
      leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
    });
    const judged: HeldSpend[] = [];
    const next = createProviderExchangeLedger(db, {
      admits: async () => (held) => {
        judged.push(held);
        return true;
      },
    });
    await next.open({
      exchangeId: crypto.randomUUID(),
      sessionId: who.sessionId,
      attemptId,
      reserve: RESERVE,
    });
    expect(judged.map((held) => [held.costUsd, held.reserves.length])).toEqual([
      [0.022, 1],
    ]);
  });

  test("a call of an attempt that has not ended is left, however long past its lease", async () => {
    for (const state of ["allocated", "starting", "running", "draining"]) {
      const who = await owner(state);
      const exchangeId = await opened(who);
      expect(await settle()).toEqual([]);
      expect(await ledgerRows()).toContainEqual({
        exchangeId,
        releasedAt: null,
      });
      expect(await sessionCost(who.sessionId)).toBe(0);
    }
  });

  test("a call still within its lease, or one the proxy released, is left", async () => {
    const who = await owner("exited");
    const leased = await opened(who, { expired: false });
    const released = await opened(who);
    await db
      .update(providerExchanges)
      .set({ releasedAt: sql`clock_timestamp()` })
      .where(eq(providerExchanges.exchangeId, released));
    expect(await settle()).toEqual([]);
    expect((await ledgerRows()).map((row) => row.exchangeId).sort()).toEqual(
      [leased, released].sort(),
    );
    expect(await sessionCost(who.sessionId)).toBe(0);
  });

  test("a report after the settlement replaces the estimate once; an estimate, another session's or a second report does not", async () => {
    const who = await owner("exited");
    const other = await owner("exited");
    const exchangeId = await opened(who);
    // The sums below are kept by provider_usage's triggers.
    await client.exec("SET session_replication_role = origin");
    await settle();
    const report = (
      costUsd: number,
      input: { by?: typeof who; estimated?: boolean; model?: string } = {},
    ) =>
      createPostgresWorkerUnitOfWork(db).recordProviderUsageAtomic({
        exchangeId,
        ...(input.by ?? who),
        usage: {
          ...RESERVE,
          model: input.model ?? RESERVE.model,
          inputTokens: 9_000,
          outputTokens: 80,
          estimated: input.estimated ?? false,
        },
        priceFor: () => ({ costUsd, pricedBy: "table" }),
      });
    expect(await report(0.3, { estimated: true })).toEqual({
      outcome: "conflict",
    });
    expect(await report(0.3, { by: other })).toEqual({ outcome: "conflict" });
    expect(await sessionCost(who.sessionId)).toBe(0.022);

    // The model that answered is not the one asked for.
    const answered = "claude-haiku-4-5";
    expect(await report(0.5, { model: answered })).toMatchObject({
      outcome: "recorded",
      costUsd: 0.5,
    });
    expect(await sessionCost(who.sessionId)).toBe(0.5);
    expect(await sessionCost(other.sessionId)).toBe(0);
    expect(
      await db
        .select({
          model: sessionModelUsage.model,
          inputTokens: sessionModelUsage.inputTokens,
          outputTokens: sessionModelUsage.outputTokens,
          costUsd: sessionModelUsage.costUsd,
        })
        .from(sessionModelUsage)
        .where(eq(sessionModelUsage.sessionId, who.sessionId)),
    ).toEqual([
      { model: answered, inputTokens: 9_000, outputTokens: 80, costUsd: 0.5 },
    ]);
    const [session] = await db
      .select({ tokens: sessions.providerTokens })
      .from(sessions)
      .where(eq(sessions.id, who.sessionId));
    expect(session?.tokens).toBe(9_080);

    expect(await report(0.5, { model: answered })).toMatchObject({
      outcome: "replayed",
      costUsd: 0.5,
    });
    expect(await report(0.7)).toEqual({ outcome: "conflict" });
    expect(await sessionCost(who.sessionId)).toBe(0.5);
  });

  test("a call an older replica's report settled, its ledger row still there, is not settled again", async () => {
    const who = await owner("exited");
    const exchangeId = await opened(who);
    await db.insert(providerUsage).values({
      exchangeId,
      ...who,
      model: RESERVE.model,
      inputTokens: 9_000,
      outputTokens: 80,
      cacheCreationInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      cacheReadInputTokens: 0,
      estimated: false,
      costUsd: 0.5,
      pricedBy: "table",
    });
    expect(await settle()).toEqual([]);
    expect(await sessionCost(who.sessionId)).toBe(0);
  });

  test("a call released after the pass picked it is judged again and left uncharged", async () => {
    const who = await owner("exited");
    const first = await opened(who);
    const second = await opened(who);
    // The proxy's release of the second call lands after the pass picked
    // both, before the first call's transaction.
    let released = false;
    const releasing = new Proxy(db, {
      get(target, property) {
        if (property === "transaction") {
          return async (...args: Parameters<Database["transaction"]>) => {
            if (!released) {
              released = true;
              await db
                .update(providerExchanges)
                .set({ releasedAt: sql`clock_timestamp()` })
                .where(eq(providerExchanges.exchangeId, second));
            }
            return target.transaction(...args);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    expect(
      (
        await settleEndedAttemptExchanges(releasing, {
          limit: 10,
          dryRun: false,
        })
      ).map((line) => line.exchangeId),
    ).toEqual([first]);
    expect(await sessionCost(who.sessionId)).toBe(0.022);
    expect(
      (await ledgerRows()).map((row) => [
        row.exchangeId,
        row.releasedAt !== null,
      ]),
    ).toEqual([[second, true]]);
  });

  test("two passes at once settle a call once", async () => {
    const who = await owner("exited");
    const exchangeId = await opened(who);
    const [first, second] = await Promise.all([settle(), settle()]);
    expect([...first, ...second].map((line) => line.exchangeId)).toEqual([
      exchangeId,
    ]);
    expect(await sessionCost(who.sessionId)).toBe(0.022);
  });

  test("a call held on a budget account settles the account at the estimate and holds nothing more", async () => {
    const who = await owner("exited");
    await db
      .update(sessions)
      .set({ workspaceId: "00000000-0000-4000-8000-0000000000b1" })
      .where(eq(sessions.id, who.sessionId));
    const userId = crypto.randomUUID();
    const exchangeId = await opened(who, {
      budget: { rootKind: "user", owner: { kind: "user", userId } },
    });
    await settle();
    expect(
      await db
        .select({
          state: budgetReservations.state,
          settledCostUsd: budgetReservations.settledCostUsd,
        })
        .from(budgetReservations)
        .where(eq(budgetReservations.callId, exchangeId)),
    ).toEqual([{ state: "settled", settledCostUsd: 0.022 }]);
    expect(
      await db
        .select({
          reservedCostUsd: budgetAccounts.reservedCostUsd,
          spentCostUsd: budgetAccounts.spentCostUsd,
        })
        .from(budgetAccounts)
        .where(eq(budgetAccounts.ownerId, userId)),
    ).toEqual([{ reservedCostUsd: 0, spentCostUsd: 0.022 }]);
  });

  test("a dry run says what it would settle and writes nothing", async () => {
    const who = await owner("exited");
    const exchangeId = await opened(who);
    expect(
      await settleEndedAttemptExchanges(db, { limit: 10, dryRun: true }),
    ).toEqual([
      { exchangeId, ...who, usage: SETTLED, costUsd: 0.022, pricedBy: "table" },
    ]);
    expect(await ledgerRows()).toEqual([{ exchangeId, releasedAt: null }]);
    expect(await sessionCost(who.sessionId)).toBe(0);
  });
});

describe("settling a call cut before its answer", () => {
  function cut(exchangeId: string, who: Owner) {
    return createProviderExchangeLedger(db, {
      admits: async () => () => true,
    }).cut({ exchangeId, ...who, reserve: RESERVE });
  }

  async function usageRows(exchangeId: string) {
    return db
      .select({
        inputTokens: providerUsage.inputTokens,
        outputTokens: providerUsage.outputTokens,
        estimated: providerUsage.estimated,
        costUsd: providerUsage.costUsd,
      })
      .from(providerUsage)
      .where(eq(providerUsage.exchangeId, exchangeId));
  }

  test("a cut call of a running attempt within its lease is settled at once, as estimated: a quarter of its bytes as input, no output", async () => {
    const who = await owner("running");
    const exchangeId = await opened(who, { expired: false });
    expect(await cut(exchangeId, who)).toEqual({
      outcome: "estimated",
      costUsd: 0.022,
    });
    expect(await usageRows(exchangeId)).toEqual([
      { inputTokens: 10_000, outputTokens: 0, estimated: true, costUsd: 0.022 },
    ]);
    expect(await sessionCost(who.sessionId)).toBe(0.022);
    expect(await ledgerRows()).toEqual([]);
    // The next open holds the estimate as spend and only its own reserve.
    const judged: HeldSpend[] = [];
    await createProviderExchangeLedger(db, {
      admits: async () => (held) => {
        judged.push(held);
        return true;
      },
    }).open({ exchangeId: crypto.randomUUID(), ...who, reserve: RESERVE });
    expect(judged.map((held) => [held.costUsd, held.reserves.length])).toEqual([
      [0.022, 1],
    ]);
  });

  test("the reconciler does not settle a cut call again, and a cut after the reconciler adds nothing", async () => {
    const cutFirst = await owner("exited");
    const cutCall = await opened(cutFirst);
    expect((await cut(cutCall, cutFirst)).outcome).toBe("estimated");
    expect(await settle()).toEqual([]);
    expect(await usageRows(cutCall)).toHaveLength(1);
    expect(await sessionCost(cutFirst.sessionId)).toBe(0.022);

    const reconciledFirst = await owner("exited");
    const reconciledCall = await opened(reconciledFirst);
    expect((await settle()).map((line) => line.exchangeId)).toEqual([
      reconciledCall,
    ]);
    expect(await cut(reconciledCall, reconciledFirst)).toEqual({
      outcome: "settled",
    });
    expect(await usageRows(reconciledCall)).toHaveLength(1);
    expect(await sessionCost(reconciledFirst.sessionId)).toBe(0.022);
  });

  test("a usage report after the cut replaces its estimate", async () => {
    const who = await owner("running");
    const exchangeId = await opened(who, { expired: false });
    await cut(exchangeId, who);
    const late = await createPostgresWorkerUnitOfWork(
      db,
    ).recordProviderUsageAtomic({
      exchangeId,
      ...who,
      usage: {
        ...RESERVE,
        inputTokens: 9_000,
        outputTokens: 80,
        estimated: false,
      },
      priceFor: () => ({ costUsd: 0.5, pricedBy: "table" }),
    });
    expect(late).toMatchObject({ outcome: "recorded", costUsd: 0.5 });
    expect(await usageRows(exchangeId)).toHaveLength(1);
    expect(await sessionCost(who.sessionId)).toBe(0.5);
  });

  test("a cut of a released call charges nothing", async () => {
    const who = await owner("running");
    const exchangeId = await opened(who, { expired: false });
    await createProviderExchangeLedger(db, {
      admits: async () => () => true,
    }).release({ exchangeId, ...who, reserve: RESERVE });
    expect(await cut(exchangeId, who)).toEqual({ outcome: "released" });
    expect(await usageRows(exchangeId)).toEqual([]);
    expect(await sessionCost(who.sessionId)).toBe(0);
  });

  test("a cut naming another session or attempt charges nothing and leaves the call held", async () => {
    const who = await owner("running");
    const exchangeId = await opened(who, { expired: false });
    const other = await owner("running");
    for (const wrong of [
      other,
      { sessionId: other.sessionId, attemptId: who.attemptId },
      { sessionId: who.sessionId, attemptId: other.attemptId },
    ]) {
      expect((await cut(exchangeId, wrong)).outcome).not.toBe("estimated");
    }
    expect(await usageRows(exchangeId)).toEqual([]);
    expect(await sessionCost(who.sessionId)).toBe(0);
    expect(await sessionCost(other.sessionId)).toBe(0);
    expect(await ledgerRows()).toEqual([{ exchangeId, releasedAt: null }]);
  });

  test("a cut with no open row charges nothing", async () => {
    const who = await owner("running");
    expect(await cut(crypto.randomUUID(), who)).toEqual({ outcome: "gone" });
    expect(await sessionCost(who.sessionId)).toBe(0);
  });

  test("a cut call held on a budget account settles the account at the estimate and holds nothing more", async () => {
    const who = await owner("running");
    await db
      .update(sessions)
      .set({ workspaceId: "00000000-0000-4000-8000-0000000000b1" })
      .where(eq(sessions.id, who.sessionId));
    const userId = crypto.randomUUID();
    const exchangeId = await opened(who, {
      expired: false,
      budget: { rootKind: "user", owner: { kind: "user", userId } },
    });
    await cut(exchangeId, who);
    expect(
      await db
        .select({
          reservedCostUsd: budgetAccounts.reservedCostUsd,
          spentCostUsd: budgetAccounts.spentCostUsd,
        })
        .from(budgetAccounts)
        .where(eq(budgetAccounts.ownerId, userId)),
    ).toEqual([{ reservedCostUsd: 0, spentCostUsd: 0.022 }]);
  });
});
