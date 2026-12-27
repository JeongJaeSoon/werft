import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  admitsReservations,
  type BudgetChoice,
  type CallNetwork,
  chargeSettledUsage,
  type HeldSpend,
  type ModelRateBook,
  PRICE_VERSION,
  type ProviderUsage,
  reservationCostUsd,
  reservationTokens,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresWorkerUnitOfWork,
  createProviderExchangeLedger,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  budgetAccounts,
  budgetReservations,
  providerConnections,
  providerExchanges,
  providerUsage,
  sessions,
} from "../schema.ts";
import { saveBudgetLimit } from "./budget-accounts.ts";
import {
  PROVIDER_EXCHANGE_KEEP_DAYS,
  reconcileProviderExchanges,
} from "./provider-exchanges.ts";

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

const USED: ProviderUsage = {
  ...RESERVE,
  outputTokens: 80,
  estimated: false,
};

type Owner = { sessionId: string; attemptId: string };

async function owner(): Promise<Owner> {
  const sessionId = crypto.randomUUID();
  const attemptId = `att-${crypto.randomUUID()}`;
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: "owner-ledger",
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
    state: "running",
    leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
  });
  return { sessionId, attemptId };
}

function report(who: Owner, exchangeId: string, usage = USED) {
  return createPostgresWorkerUnitOfWork(db).recordProviderUsageAtomic({
    exchangeId,
    ...who,
    usage,
    priceFor: () => ({ costUsd: 0.0084, pricedBy: "table" }),
  });
}

async function rows() {
  return db.select().from(providerExchanges);
}

function ledgerOf(admits: (held: HeldSpend) => boolean = () => true) {
  return createProviderExchangeLedger(db, { admits: async () => admits });
}

async function releasedAgo(exchangeId: string, agoMs: number) {
  await db
    .update(providerExchanges)
    .set({
      releasedAt: sql`clock_timestamp() - ${agoMs}::double precision * interval '1 millisecond'`,
    })
    .where(eq(providerExchanges.exchangeId, exchangeId));
}

async function expireLease(exchangeId: string, agoMs = 1_000) {
  await db
    .update(providerExchanges)
    .set({
      leaseExpiresAt: sql`clock_timestamp() - ${agoMs}::double precision * interval '1 millisecond'`,
    })
    .where(eq(providerExchanges.exchangeId, exchangeId));
}

describe("opening and renewing a provider exchange", () => {
  test("an open makes a row with the reserve and a lease; the same open again keeps its first time", async () => {
    const who = await owner();
    const ledger = ledgerOf();
    const exchangeId = crypto.randomUUID();
    expect(await ledger.open({ exchangeId, ...who, reserve: RESERVE })).toEqual(
      { outcome: "created" },
    );
    const [first] = await rows();
    expect(first).toMatchObject({ exchangeId, ...who, reserve: RESERVE });
    expect(first?.noticedAt).toBeNull();
    const leaseMs =
      (first?.leaseExpiresAt.getTime() ?? 0) - (first?.openedAt.getTime() ?? 0);
    expect(leaseMs).toBeGreaterThan(299_000);
    expect(leaseMs).toBeLessThan(301_000);

    expect(await ledger.open({ exchangeId, ...who, reserve: RESERVE })).toEqual(
      { outcome: "open" },
    );
    const [again] = await rows();
    expect(again?.openedAt.getTime()).toBe(first?.openedAt.getTime() ?? -1);
  });

  test("another owner or another reserve under the same id is refused and changes nothing", async () => {
    const a = await owner();
    const b = await owner();
    const ledger = ledgerOf();
    const exchangeId = crypto.randomUUID();
    await ledger.open({ exchangeId, ...a, reserve: RESERVE });
    const before = await rows();
    expect(await ledger.open({ exchangeId, ...b, reserve: RESERVE })).toEqual({
      outcome: "conflict",
    });
    expect(
      await ledger.open({
        exchangeId,
        ...a,
        reserve: { ...RESERVE, outputTokens: 1 },
      }),
    ).toEqual({ outcome: "conflict" });
    expect(await rows()).toEqual(before);
  });

  test("an open for a pair that does not exist makes no row", async () => {
    const a = await owner();
    const b = await owner();
    const ledger = ledgerOf();
    expect(
      await ledger.open({
        exchangeId: crypto.randomUUID(),
        sessionId: a.sessionId,
        attemptId: b.attemptId,
        reserve: RESERVE,
      }),
    ).toEqual({ outcome: "unknown_attempt" });
    expect(await rows()).toEqual([]);
  });
});

describe("judging a session's budget at the open", () => {
  test("the judge sees the stored spend and every unreleased reserve, the new one's included", async () => {
    const who = await owner();
    const other = await owner();
    const seen: HeldSpend[] = [];
    const ledger = ledgerOf((held) => {
      seen.push(held);
      return true;
    });
    const first = crypto.randomUUID();
    await ledger.open({ exchangeId: first, ...who, reserve: RESERVE });
    // Another session's row and a released row of this one count nothing.
    await ledger.open({
      exchangeId: crypto.randomUUID(),
      ...other,
      reserve: RESERVE,
    });
    const released = crypto.randomUUID();
    await ledger.open({ exchangeId: released, ...who, reserve: RESERVE });
    await ledger.release({ exchangeId: released, ...who, reserve: RESERVE });
    const bigger = { ...RESERVE, outputTokens: 64_000 };
    await ledger.open({
      exchangeId: crypto.randomUUID(),
      ...who,
      reserve: bigger,
    });
    expect(seen[3]).toMatchObject({
      costUsd: 0,
      providerTokens: 0,
      unmetered: false,
    });
    // Each reserve with the word its call opened under.
    expect(seen[3]?.reserves).toEqual([
      { ...RESERVE, unmetered: false },
      { ...bigger, unmetered: false },
    ]);

    // Reported, the first call counts as stored spend and no longer as a
    // reserve. (Triggers are off here: the token count is the integration
    // test's.)
    await report(who, first);
    await ledger.open({
      exchangeId: crypto.randomUUID(),
      ...who,
      reserve: RESERVE,
    });
    expect(seen[4]).toMatchObject({ costUsd: 0.0084, unmetered: false });
    expect(seen[4]?.reserves).toHaveLength(2);
    expect(seen[4]?.reserves).toEqual(
      expect.arrayContaining([
        { ...bigger, unmetered: false },
        { ...RESERVE, unmetered: false },
      ]),
    );
  });

  test("a refused open makes no row; the same open again once admitted is not judged twice", async () => {
    const who = await owner();
    const exchangeId = crypto.randomUUID();
    expect(
      await ledgerOf(() => false).open({
        exchangeId,
        ...who,
        reserve: RESERVE,
      }),
    ).toEqual({
      outcome: "budget_exceeded",
      by: "session",
      limit: "spend",
      accountId: null,
      owner: null,
    });
    expect(await rows()).toEqual([]);

    await ledgerOf().open({ exchangeId, ...who, reserve: RESERVE });
    expect(
      await ledgerOf(() => false).open({
        exchangeId,
        ...who,
        reserve: RESERVE,
      }),
    ).toEqual({ outcome: "open" });
  });

  test("limits that cannot be read refuse a new open, not the same open again", async () => {
    const who = await owner();
    let reads = 0;
    const unreadable = createProviderExchangeLedger(db, {
      admits: async () => {
        reads += 1;
        throw new Error("the installation settings could not be read");
      },
    });
    const exchangeId = crypto.randomUUID();
    await expect(
      unreadable.open({ exchangeId, ...who, reserve: RESERVE }),
    ).rejects.toThrow("could not be read");
    expect(await rows()).toEqual([]);

    await ledgerOf().open({ exchangeId, ...who, reserve: RESERVE });
    expect(
      await unreadable.open({ exchangeId, ...who, reserve: RESERVE }),
    ).toEqual({ outcome: "open" });
    // Read before each open, so a saved limit applies to the next call.
    expect(reads).toBe(2);
  });

  test("an unmetered session's judge is told so", async () => {
    const who = await owner();
    await db
      .update(sessions)
      .set({ unmetered: true })
      .where(eq(sessions.id, who.sessionId));
    let unmetered: boolean | undefined;
    await ledgerOf((held) => {
      unmetered = held.unmetered;
      return true;
    }).open({ exchangeId: crypto.randomUUID(), ...who, reserve: RESERVE });
    expect(unmetered).toBe(true);
  });
});

describe("releasing a call the provider never billed", () => {
  test("a release marks the row; it no longer renews, and the same open finds it released", async () => {
    const who = await owner();
    const ledger = ledgerOf();
    const exchangeId = crypto.randomUUID();
    await ledger.open({ exchangeId, ...who, reserve: RESERVE });
    expect(await ledger.release({ exchangeId, ...who, reserve: RESERVE })).toBe(
      "released",
    );
    const [marked] = await rows();
    expect(marked?.releasedAt).not.toBeNull();
    expect(await ledger.renew(exchangeId)).toBe("gone");
    expect(await ledger.open({ exchangeId, ...who, reserve: RESERVE })).toEqual(
      { outcome: "released" },
    );
    // Released twice, the first time stands.
    await ledger.release({ exchangeId, ...who, reserve: RESERVE });
    expect((await rows())[0]?.releasedAt?.getTime()).toBe(
      marked?.releasedAt?.getTime() ?? -1,
    );
  });

  test("another owner's release, or one for no such pair, changes nothing", async () => {
    const a = await owner();
    const b = await owner();
    const ledger = ledgerOf();
    const exchangeId = crypto.randomUUID();
    await ledger.open({ exchangeId, ...a, reserve: RESERVE });
    const before = await rows();
    expect(await ledger.release({ exchangeId, ...b, reserve: RESERVE })).toBe(
      "conflict",
    );
    expect(
      await ledger.release({
        exchangeId: crypto.randomUUID(),
        sessionId: a.sessionId,
        attemptId: b.attemptId,
        reserve: RESERVE,
      }),
    ).toBe("unknown_attempt");
    expect(await rows()).toEqual(before);
  });
});

describe("a usage report and the ledger", () => {
  test("a replayed report deletes a row an open left after the first report", async () => {
    const who = await owner();
    const exchangeId = crypto.randomUUID();
    await report(who, exchangeId);
    // A row the first report could not see: as an older API replica would
    // leave, written here straight in.
    await db.insert(providerExchanges).values({
      exchangeId,
      ...who,
      reserve: RESERVE,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    expect(await report(who, exchangeId)).toMatchObject({
      outcome: "replayed",
    });
    expect(await rows()).toEqual([]);
  });

  test("a late open naming the report's session in upper case is the same owner", async () => {
    const who = await owner();
    expect(who.sessionId.toUpperCase()).not.toBe(who.sessionId);
    const exchangeId = crypto.randomUUID();
    await report(who, exchangeId);
    expect(
      await ledgerOf().open({
        exchangeId,
        sessionId: who.sessionId.toUpperCase(),
        attemptId: who.attemptId,
        reserve: RESERVE,
      }),
    ).toEqual({ outcome: "settled" });
    expect(await rows()).toEqual([]);
  });

  test("a late open naming another owner than the report is refused", async () => {
    const a = await owner();
    const b = await owner();
    const ledger = ledgerOf();
    const exchangeId = crypto.randomUUID();
    await report(a, exchangeId);
    expect(await ledger.open({ exchangeId, ...b, reserve: RESERVE })).toEqual({
      outcome: "conflict",
    });
    expect(await rows()).toEqual([]);
  });

  test("a report from another owner leaves the row and says so; a conflicting report leaves it too", async () => {
    const a = await owner();
    const b = await owner();
    const ledger = ledgerOf();
    const exchangeId = crypto.randomUUID();
    await ledger.open({ exchangeId, ...a, reserve: RESERVE });
    expect(await report(b, exchangeId)).toMatchObject({
      outcome: "recorded",
      ledgerForeignRow: true,
    });
    expect(await rows()).toHaveLength(1);

    const second = crypto.randomUUID();
    await report(a, second);
    await db.insert(providerExchanges).values({
      exchangeId: second,
      ...a,
      reserve: RESERVE,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    expect(await report(a, second, { ...USED, outputTokens: 81 })).toEqual({
      outcome: "conflict",
    });
    expect(await rows()).toHaveLength(2);
  });

  test("a report for no such attempt leaves the row", async () => {
    const who = await owner();
    const ledger = ledgerOf();
    const exchangeId = crypto.randomUUID();
    await ledger.open({ exchangeId, ...who, reserve: RESERVE });
    expect(
      await report(
        { sessionId: who.sessionId, attemptId: "att-missing" },
        exchangeId,
      ),
    ).toEqual({ outcome: "unknown_attempt" });
    expect(await rows()).toHaveLength(1);
  });
});

describe("the reconciler's pass over the ledger", () => {
  async function expiredRow(who: Owner, agoMs = 1_000): Promise<string> {
    const exchangeId = crypto.randomUUID();
    await ledgerOf().open({
      exchangeId,
      ...who,
      reserve: RESERVE,
    });
    await expireLease(exchangeId, agoMs);
    return exchangeId;
  }

  test("an expired row a report of the same owner settled is deleted without a notice", async () => {
    const who = await owner();
    const exchangeId = await expiredRow(who);
    // As an older API replica records it: the usage row, the ledger untouched.
    await db.insert(providerUsage).values({
      exchangeId,
      ...who,
      model: USED.model,
      inputTokens: USED.inputTokens,
      outputTokens: USED.outputTokens,
      cacheCreationInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      cacheReadInputTokens: 0,
      estimated: false,
      costUsd: 0.0084,
      pricedBy: "table",
    });
    expect(
      await reconcileProviderExchanges(db, { limit: 10, dryRun: false }),
    ).toEqual({ settled: 1, noticed: [], deleted: 0, unknown: 0 });
    expect(await rows()).toEqual([]);
  });

  test("a row released past the keep period is deleted; an unreleased row is kept whatever its age", async () => {
    const who = await owner();
    const day = 24 * 60 * 60 * 1_000;
    const gone = await expiredRow(who, day);
    await releasedAgo(gone, (PROVIDER_EXCHANGE_KEEP_DAYS + 1) * day);
    const recent = await expiredRow(who, day);
    await releasedAgo(recent, (PROVIDER_EXCHANGE_KEEP_DAYS - 1) * day);
    const unreleased = await expiredRow(
      who,
      (PROVIDER_EXCHANGE_KEEP_DAYS + 30) * day,
    );
    const result = await reconcileProviderExchanges(db, {
      limit: 10,
      dryRun: false,
    });
    expect(result.deleted).toBe(1);
    expect((await rows()).map((row) => row.exchangeId).sort()).toEqual(
      [recent, unreleased].sort(),
    );
  });

  test("each step takes at most the batch limit", async () => {
    const who = await owner();
    for (let n = 0; n < 3; n += 1) await expiredRow(who);
    const result = await reconcileProviderExchanges(db, {
      limit: 2,
      dryRun: false,
    });
    expect(result.noticed).toHaveLength(2);
  });

  test("a dry run counts a settled row past the keep period once, as the writes do", async () => {
    const who = await owner();
    const day = 24 * 60 * 60 * 1_000;
    const exchangeId = await expiredRow(
      who,
      (PROVIDER_EXCHANGE_KEEP_DAYS + 1) * day,
    );
    await db.insert(providerUsage).values({
      exchangeId,
      ...who,
      model: USED.model,
      inputTokens: USED.inputTokens,
      outputTokens: USED.outputTokens,
      cacheCreationInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      cacheReadInputTokens: 0,
      estimated: false,
      costUsd: 0.0084,
      pricedBy: "table",
    });
    expect(
      await reconcileProviderExchanges(db, { limit: 10, dryRun: true }),
    ).toEqual({ settled: 1, noticed: [], deleted: 0, unknown: 0 });
    expect(
      await reconcileProviderExchanges(db, { limit: 10, dryRun: false }),
    ).toEqual({ settled: 1, noticed: [], deleted: 0, unknown: 0 });
  });

  test("a dry run counts a settled row beyond the batch limit as the cleanup step does", async () => {
    const who = await owner();
    const day = 24 * 60 * 60 * 1_000;
    for (let n = 0; n < 2; n += 1) {
      const exchangeId = await expiredRow(
        who,
        (PROVIDER_EXCHANGE_KEEP_DAYS + 1 + n) * day,
      );
      await releasedAgo(exchangeId, (PROVIDER_EXCHANGE_KEEP_DAYS + 1) * day);
      await db.insert(providerUsage).values({
        exchangeId,
        ...who,
        model: USED.model,
        inputTokens: USED.inputTokens,
        outputTokens: USED.outputTokens,
        cacheCreationInputTokens: 0,
        cacheCreation1hInputTokens: 0,
        cacheReadInputTokens: 0,
        estimated: false,
        costUsd: 0.0084,
        pricedBy: "table",
      });
    }
    expect(
      await reconcileProviderExchanges(db, { limit: 1, dryRun: true }),
    ).toEqual({ settled: 1, noticed: [], deleted: 1, unknown: 0 });
    expect(
      await reconcileProviderExchanges(db, { limit: 1, dryRun: false }),
    ).toEqual({ settled: 1, noticed: [], deleted: 1, unknown: 0 });
    expect(await rows()).toEqual([]);
  });

  test("a dry run reports what it would do and writes nothing", async () => {
    const who = await owner();
    const exchangeId = await expiredRow(who);
    const before = await rows();
    const result = await reconcileProviderExchanges(db, {
      limit: 10,
      dryRun: true,
    });
    expect(result.noticed).toEqual([expect.objectContaining({ exchangeId })]);
    expect(await rows()).toEqual(before);
  });
});

describe("holding a call on a budget account beside its session", () => {
  const WORKSPACE = "00000000-0000-4000-8000-0000000000b1";
  const COST = reservationCostUsd(RESERVE);
  const TOKENS = reservationTokens(RESERVE);

  async function budgeted() {
    const who = await owner();
    await db
      .update(sessions)
      .set({ workspaceId: WORKSPACE })
      .where(eq(sessions.id, who.sessionId));
    const userId = crypto.randomUUID();
    const budget: BudgetChoice = {
      rootKind: "user",
      owner: { kind: "user", userId },
    };
    return { who, userId, budget };
  }

  async function accountOf(userId: string) {
    const [account] = await db
      .select()
      .from(budgetAccounts)
      .where(eq(budgetAccounts.ownerId, userId));
    return account;
  }

  async function reservationOf(exchangeId: string) {
    const [row] = await db
      .select()
      .from(budgetReservations)
      .where(eq(budgetReservations.callId, exchangeId));
    return row;
  }

  test("the session's limit refuses though the account has room: nothing held on either", async () => {
    const { who, userId, budget } = await budgeted();
    const exchangeId = crypto.randomUUID();
    expect(
      await ledgerOf(() => false).open({
        exchangeId,
        ...who,
        reserve: RESERVE,
        budget,
      }),
    ).toEqual({
      outcome: "budget_exceeded",
      by: "session",
      limit: "spend",
      accountId: null,
      owner: null,
    });
    expect(await rows()).toEqual([]);
    expect(await reservationOf(exchangeId)).toBeUndefined();
    expect(await accountOf(userId)).toBeUndefined();
  });

  describe("a call with no report within the lease", () => {
    test("a row noticed by an earlier build is marked on the next pass; a dry run only counts", async () => {
      const { who, budget } = await budgeted();
      const exchangeId = crypto.randomUUID();
      await ledgerOf().open({ exchangeId, ...who, reserve: RESERVE, budget });
      await expireLease(exchangeId);
      await db
        .update(providerExchanges)
        .set({ noticedAt: sql`clock_timestamp()` })
        .where(eq(providerExchanges.exchangeId, exchangeId));
      expect(
        await reconcileProviderExchanges(db, { limit: 10, dryRun: true }),
      ).toMatchObject({ noticed: [], unknown: 1 });
      expect(await reservationOf(exchangeId)).toMatchObject({
        unknownAt: null,
      });
      expect(
        await reconcileProviderExchanges(db, { limit: 10, dryRun: false }),
      ).toMatchObject({ noticed: [], unknown: 1 });
      expect(await reservationOf(exchangeId)).toMatchObject({
        state: "reserved",
        unknownAt: expect.any(Date),
      });
    });

    test("a dry run counts a call expiring in this pass as the writes mark it", async () => {
      const { who, budget } = await budgeted();
      const exchangeId = crypto.randomUUID();
      await ledgerOf().open({ exchangeId, ...who, reserve: RESERVE, budget });
      await expireLease(exchangeId);
      expect(
        await reconcileProviderExchanges(db, { limit: 10, dryRun: true }),
      ).toMatchObject({ noticed: [{ exchangeId }], unknown: 1 });
      expect(
        await reconcileProviderExchanges(db, { limit: 10, dryRun: false }),
      ).toMatchObject({ noticed: [{ exchangeId }], unknown: 1 });
    });

    test("a call held on no account is noticed and has nothing to mark", async () => {
      const { who } = await budgeted();
      const exchangeId = crypto.randomUUID();
      await ledgerOf().open({ exchangeId, ...who, reserve: RESERVE });
      await expireLease(exchangeId);
      expect(
        await reconcileProviderExchanges(db, { limit: 10, dryRun: false }),
      ).toMatchObject({ noticed: [{ exchangeId }], unknown: 0 });
      expect(await ledgerOf().renew(exchangeId)).toBe("open");
    });
  });

  describe("an agent's account between 80% and 100% of its budget", () => {
    // The account at 90%: spent directly, as earlier calls would leave it.
    async function agentAt90(rootKind: "none" | "key") {
      const { who } = await budgeted();
      const agentId = crypto.randomUUID();
      const owner = { kind: "agent" as const, agentId };
      await saveBudgetLimit(db, WORKSPACE, owner, { costUsd: COST * 100 });
      const budget: BudgetChoice = { rootKind, owner };
      const warm = crypto.randomUUID();
      await ledgerOf().open({
        exchangeId: warm,
        ...who,
        reserve: RESERVE,
        budget: { rootKind: "key", owner },
      });
      await db
        .update(budgetAccounts)
        .set({ spentCostUsd: Math.round(COST * 89 * 1e6) / 1e6 })
        .where(eq(budgetAccounts.ownerId, agentId));
      return { who, budget };
    }

    test("an open of root kind none is refused; a key's gets in", async () => {
      const none = await agentAt90("none");
      expect(
        await ledgerOf().open({
          exchangeId: crypto.randomUUID(),
          ...none.who,
          reserve: RESERVE,
          budget: none.budget,
        }),
      ).toMatchObject({ outcome: "budget_exceeded", by: "account" });
      const key = await agentAt90("key");
      expect(
        await ledgerOf().open({
          exchangeId: crypto.randomUUID(),
          ...key.who,
          reserve: RESERVE,
          budget: key.budget,
        }),
      ).toEqual({ outcome: "created" });
    });
  });

  test("an open with no account holds nothing on any account, as before accounts", async () => {
    const { who } = await budgeted();
    const exchangeId = crypto.randomUUID();
    expect(
      await ledgerOf().open({ exchangeId, ...who, reserve: RESERVE }),
    ).toEqual({ outcome: "created" });
    const [row] = await rows();
    expect(row?.budgetRootKind).toBeNull();
    expect(row?.budgetAccountId).toBeNull();
    await report(who, exchangeId);
    expect(await db.select().from(budgetReservations)).toEqual([]);
    expect(await db.select().from(budgetAccounts)).toEqual([]);
  });

  test("the same open again keeps its account; another account, or none, is a conflict", async () => {
    const { who, userId, budget } = await budgeted();
    const exchangeId = crypto.randomUUID();
    const ledger = ledgerOf();
    await ledger.open({ exchangeId, ...who, reserve: RESERVE, budget });
    expect(
      await ledger.open({ exchangeId, ...who, reserve: RESERVE, budget }),
    ).toEqual({ outcome: "open" });
    expect(
      await ledger.open({
        exchangeId,
        ...who,
        reserve: RESERVE,
        budget: {
          rootKind: "user",
          owner: { kind: "user", userId: crypto.randomUUID() },
        },
      }),
    ).toEqual({ outcome: "conflict" });
    expect(await ledger.open({ exchangeId, ...who, reserve: RESERVE })).toEqual(
      { outcome: "conflict" },
    );
    expect(await accountOf(userId)).toMatchObject({ reservedTokens: TOKENS });
  });

  test("the agent's own work with no team to charge is refused and holds nothing", async () => {
    const { who } = await budgeted();
    const exchangeId = crypto.randomUUID();
    expect(
      await ledgerOf().open({
        exchangeId,
        ...who,
        reserve: RESERVE,
        budget: { rootKind: "none", owner: null },
      }),
    ).toEqual({
      outcome: "budget_exceeded",
      by: "account",
      accountId: null,
      owner: null,
      amounts: { reserveUsd: COST, spentUsd: 0, heldUsd: 0, limitUsd: null },
    });
    expect(await rows()).toEqual([]);
    expect(await reservationOf(exchangeId)).toBeUndefined();
  });

  test("a bill after the release mark was cleaned away still settles the account, once", async () => {
    const { who, userId, budget } = await budgeted();
    const exchangeId = crypto.randomUUID();
    const ledger = ledgerOf();
    await ledger.open({ exchangeId, ...who, reserve: RESERVE, budget });
    await ledger.release({ exchangeId, ...who, reserve: RESERVE });
    await releasedAgo(
      exchangeId,
      (PROVIDER_EXCHANGE_KEEP_DAYS + 1) * 86_400_000,
    );
    expect(
      (await reconcileProviderExchanges(db, { limit: 10, dryRun: false }))
        .deleted,
    ).toBe(1);
    expect(await rows()).toEqual([]);
    // The proxy's release again leaves a fresh mark that names no account.
    expect(await ledger.release({ exchangeId, ...who, reserve: RESERVE })).toBe(
      "released",
    );
    expect((await report(who, exchangeId)).outcome).toBe("recorded");
    const billed = {
      spentCostUsd: 0.0084,
      spentTokens: reservationTokens(USED),
      reservedCostUsd: 0,
      reservedTokens: 0,
    };
    expect(await accountOf(userId)).toMatchObject(billed);
    expect((await report(who, exchangeId)).outcome).toBe("replayed");
    expect(await accountOf(userId)).toMatchObject(billed);
  });

  test("a team account with no limit lets a key's call through and refuses the agent's own", async () => {
    const { who } = await budgeted();
    const teamId = crypto.randomUUID();
    const key = crypto.randomUUID();
    expect(
      await ledgerOf().open({
        exchangeId: key,
        ...who,
        reserve: RESERVE,
        budget: { rootKind: "key", owner: { kind: "team", teamId } },
      }),
    ).toEqual({ outcome: "created" });
    expect(await reservationOf(key)).toMatchObject({
      state: "reserved",
      rootKind: "key",
    });
    // Sayings 10 and 5th round: the agent's own work runs only on a set limit.
    const own = crypto.randomUUID();
    expect(
      await ledgerOf().open({
        exchangeId: own,
        ...who,
        reserve: RESERVE,
        budget: { rootKind: "none", owner: { kind: "team", teamId } },
      }),
    ).toMatchObject({ outcome: "budget_exceeded", by: "account" });
    expect(await reservationOf(own)).toBeUndefined();
    expect((await rows()).map((row) => row.exchangeId)).toEqual([key]);
  });
});

describe("the ledger after any order of opens, renewals, releases, reports and sweeps", () => {
  const WORKSPACE = "00000000-0000-4000-8000-0000000000b2";
  // What each reserve holds and each report charges, written out: micro-USD
  // at the ledger's scale, and tokens.
  const SIZES = {
    big: { reserve: RESERVE, micros: 998_040, tokens: 33_968 },
    small: {
      reserve: { ...RESERVE, outputTokens: 8_192 },
      micros: 260_760,
      tokens: 9_392,
    },
  } as const;
  const USES = {
    a: { usage: USED, costUsd: 0.0084, micros: 8_400, tokens: 1_280 },
    b: {
      usage: { ...USED, outputTokens: 400 },
      costUsd: 0.042,
      micros: 42_000,
      tokens: 1_600,
    },
  } as const;
  type Size = keyof typeof SIZES;
  type Use = keyof typeof USES;
  type Command =
    | { op: "open" | "release"; id: number; size: Size }
    | { op: "renew" | "expire"; id: number }
    | { op: "report"; id: number; use: Use }
    | { op: "sweep" }
    | { op: "again" };
  type Amount = { micros: number; tokens: number };
  type Final = { spent: Amount; held: Amount };

  // The reference model: each id's ledger row and its reservation on the
  // account (null when it has none).
  type Call = {
    row: "open" | "released" | "reported";
    size: Size;
    held: "reserved" | "released" | "settled" | null;
    use: Use | null;
    expired: boolean;
    noticed: boolean;
    unknown: boolean;
  };
  function modelOf(limit: number) {
    const calls = new Map<number, Call>();
    const total = (pick: (call: Call) => Amount | null): Amount =>
      [...calls.values()].reduce(
        (sum, call) => {
          const amount = pick(call);
          return amount === null
            ? sum
            : {
                micros: sum.micros + amount.micros,
                tokens: sum.tokens + amount.tokens,
              };
        },
        { micros: 0, tokens: 0 },
      );
    const spent = () =>
      total((c) => (c.held === "settled" && c.use ? USES[c.use] : null));
    const held = () =>
      total((c) => (c.held === "reserved" ? SIZES[c.size] : null));
    const live = (call: Call) =>
      Object.assign(call, { expired: false, noticed: false, unknown: false });
    const fresh = (row: Call["row"], size: Size): Call => ({
      row,
      size,
      held: null,
      use: null,
      expired: false,
      noticed: false,
      unknown: false,
    });
    function step(command: Exclude<Command, { op: "again" }>): unknown {
      if (command.op === "sweep") {
        const due = [...calls].filter(([, c]) => c.row === "open" && c.expired);
        const noticed = due.filter(([, c]) => !c.noticed).map(([id]) => id);
        const marked = due.filter(
          ([, c]) => c.held === "reserved" && !c.unknown,
        );
        for (const [, call] of due) call.noticed = true;
        for (const [, call] of marked) call.unknown = true;
        return { settled: 0, noticed, deleted: 0, unknown: marked.length };
      }
      const call = calls.get(command.id);
      switch (command.op) {
        case "open": {
          if (call?.row === "reported") return { outcome: "settled" };
          if (call?.row === "released") return { outcome: "released" };
          if (call) {
            if (call.size !== command.size) return { outcome: "conflict" };
            live(call);
            return { outcome: "open" };
          }
          const sum =
            spent().micros + held().micros + SIZES[command.size].micros;
          if (sum >= limit) {
            return { outcome: "budget_exceeded", by: "account" };
          }
          calls.set(command.id, {
            ...fresh("open", command.size),
            held: "reserved",
          });
          return { outcome: "created" };
        }
        case "renew":
          if (call?.row !== "open") return "gone";
          live(call);
          return "open";
        case "release":
          if (call?.row === "reported") return "settled";
          if (!call) calls.set(command.id, fresh("released", command.size));
          else if (call.row === "open") {
            Object.assign(call, {
              row: "released",
              held: "released",
              unknown: false,
            });
          }
          return "released";
        case "report": {
          if (call?.use) {
            return {
              outcome: call.use === command.use ? "replayed" : "conflict",
            };
          }
          const reported = call ?? fresh("reported", "big");
          calls.set(command.id, reported);
          Object.assign(reported, {
            row: "reported",
            use: command.use,
            unknown: false,
          });
          if (reported.held !== null) reported.held = "settled";
          return { outcome: "recorded" };
        }
        case "expire":
          if (call?.row === "open") call.expired = true;
          return undefined;
      }
    }
    return { calls, spent, held, step };
  }

  const id = fc.integer({ min: 0, max: 2 });
  const size = fc.constantFrom<Size>("big", "small");
  const command: fc.Arbitrary<Command> = fc.oneof(
    {
      weight: 4,
      arbitrary: fc.record({ op: fc.constant("open" as const), id, size }),
    },
    {
      weight: 2,
      arbitrary: fc.record({ op: fc.constant("release" as const), id, size }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        op: fc.constantFrom("renew" as const, "expire" as const),
        id,
      }),
    },
    {
      weight: 3,
      arbitrary: fc.record({
        op: fc.constant("report" as const),
        id,
        use: fc.constantFrom<Use>("a", "b"),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        op: fc.constantFrom("sweep" as const, "again" as const),
      }),
    },
  );

  test("the account's spend is its settled calls' sum, only calls not ended hold, and a call again changes nothing", async () => {
    // Limits in micro-USD: one that is never reached, one with room for a big
    // reserve and not a small one beside it, and one with room for both.
    const [never, one, both] = [1e12, 1_150_000, 1_750_000];
    const examples: [number, Command[], Final | undefined][] = [
      [
        one,
        [
          { op: "open", id: 0, size: "big" },
          // 998,040 held and 260,760 more reach 1,150,000: refused.
          { op: "open", id: 1, size: "small" },
          { op: "report", id: 0, use: "a" },
          { op: "again" },
          { op: "open", id: 1, size: "small" },
          { op: "release", id: 1, size: "small" },
          { op: "again" },
          // Billed after its release: spent once, never held again.
          { op: "report", id: 1, use: "b" },
          { op: "open", id: 2, size: "big" },
          { op: "expire", id: 2 },
          // Its end unknown, it is still held.
          { op: "sweep" },
          { op: "renew", id: 2 },
        ],
        {
          spent: { micros: 50_400, tokens: 2_880 },
          held: { micros: 998_040, tokens: 33_968 },
        },
      ],
      [
        never,
        [
          { op: "release", id: 0, size: "big" },
          { op: "open", id: 0, size: "big" },
          { op: "report", id: 1, use: "a" },
          { op: "open", id: 1, size: "small" },
          { op: "open", id: 2, size: "small" },
          { op: "open", id: 2, size: "big" },
          { op: "report", id: 2, use: "a" },
          { op: "report", id: 2, use: "b" },
          { op: "release", id: 2, size: "small" },
          { op: "expire", id: 2 },
          { op: "sweep" },
          { op: "renew", id: 2 },
        ],
        {
          spent: { micros: 8_400, tokens: 1_280 },
          held: { micros: 0, tokens: 0 },
        },
      ],
    ];
    await assertProperty(
      fc.asyncProperty(
        fc.constantFrom(never, one, both),
        fc.array(command, { minLength: 1, maxLength: 12 }),
        fc.constant<Final | undefined>(undefined),
        async (limit, commands, final) => {
          // Rows earlier runs left past their lease are noticed and marked
          // now, so this run's sweeps count only its own.
          await reconcileProviderExchanges(db, { limit: 100, dryRun: false });
          const who = await owner();
          await db
            .update(sessions)
            .set({ workspaceId: WORKSPACE })
            .where(eq(sessions.id, who.sessionId));
          const agentId = crypto.randomUUID();
          await saveBudgetLimit(
            db,
            WORKSPACE,
            { kind: "agent", agentId },
            { costUsd: limit / 1e6 },
          );
          const budget: BudgetChoice = {
            rootKind: "user",
            owner: { kind: "agent", agentId },
          };
          const ids: string[] = [0, 1, 2].map(() => crypto.randomUUID());
          const exchangeOf = (n: number) => ids[n] as string;
          const ledger = ledgerOf();
          const model = modelOf(limit);

          async function run(c: Exclude<Command, { op: "again" }>) {
            switch (c.op) {
              case "open": {
                const opened = await ledger.open({
                  exchangeId: exchangeOf(c.id),
                  ...who,
                  reserve: SIZES[c.size].reserve,
                  budget,
                });
                return opened.outcome === "budget_exceeded"
                  ? { outcome: opened.outcome, by: opened.by }
                  : opened;
              }
              case "renew":
                return ledger.renew(exchangeOf(c.id));
              case "release":
                return ledger.release({
                  exchangeId: exchangeOf(c.id),
                  ...who,
                  reserve: SIZES[c.size].reserve,
                });
              case "report": {
                const reported = await createPostgresWorkerUnitOfWork(
                  db,
                ).recordProviderUsageAtomic({
                  exchangeId: exchangeOf(c.id),
                  ...who,
                  usage: USES[c.use].usage,
                  priceFor: () => ({
                    costUsd: USES[c.use].costUsd,
                    pricedBy: "table",
                  }),
                });
                // Its own row: never another owner's.
                expect("ledgerForeignRow" in reported).toBe(false);
                return { outcome: reported.outcome };
              }
              case "expire":
                await expireLease(exchangeOf(c.id));
                return undefined;
              case "sweep": {
                const swept = await reconcileProviderExchanges(db, {
                  limit: 10,
                  dryRun: false,
                });
                return {
                  ...swept,
                  noticed: swept.noticed.map((row) =>
                    ids.indexOf(row.exchangeId),
                  ),
                };
              }
            }
          }

          // The account and every reservation of this run's ids, as amounts.
          async function amounts() {
            const [account] = await db
              .select()
              .from(budgetAccounts)
              .where(eq(budgetAccounts.ownerId, agentId));
            const reservations = await db
              .select()
              .from(budgetReservations)
              .where(inArray(budgetReservations.callId, ids));
            const micros = (usd: number | null | undefined) =>
              Math.round((usd ?? 0) * 1e6);
            const sum = (
              state: string,
              pick: (
                row: (typeof reservations)[number],
              ) => [number | null, number | null],
            ) =>
              reservations
                .filter((row) => row.state === state)
                .reduce(
                  (total, row) => {
                    const [usd, tokens] = pick(row);
                    return {
                      micros: total.micros + micros(usd),
                      tokens: total.tokens + (tokens ?? 0),
                    };
                  },
                  { micros: 0, tokens: 0 },
                );
            return {
              accountId: account?.id ?? null,
              spent: {
                micros: micros(account?.spentCostUsd),
                tokens: account?.spentTokens ?? 0,
              },
              held: {
                micros: micros(account?.reservedCostUsd),
                tokens: account?.reservedTokens ?? 0,
              },
              settledSum: sum("settled", (row) => [
                row.settledCostUsd,
                row.settledTokens,
              ]),
              reservedSum: sum("reserved", (row) => [row.costUsd, row.tokens]),
              reservations: Object.fromEntries(
                reservations.map((row) => [
                  ids.indexOf(row.callId),
                  [row.state, row.unknownAt !== null],
                ]),
              ) as Record<string, unknown>,
            };
          }

          let last: Exclude<Command, { op: "again" }> | undefined;
          for (const next of commands) {
            const c = next.op === "again" ? last : next;
            if (c === undefined) continue;
            const before = next.op === "again" ? await amounts() : null;
            const want = model.step(c);
            const got: unknown = await run(c);
            expect({ c, got }).toEqual({ c, got: want });
            const now = await amounts();
            // (a) the account's spend is the sum its settled calls charged
            expect(now.spent).toEqual(model.spent());
            expect(now.settledSum).toEqual(now.spent);
            // (b) what it holds is the reserves of calls not ended, an
            // unknown end included; an ended call holds nothing
            expect(now.held).toEqual(model.held());
            expect(now.reservedSum).toEqual(now.held);
            expect(now.reservations).toEqual(
              Object.fromEntries(
                [...model.calls]
                  .filter(([, call]) => call.held !== null)
                  .map(([n, call]) => [n, [call.held, call.unknown]]),
              ),
            );
            const rows = await db
              .select({
                exchangeId: providerExchanges.exchangeId,
                budgetRootKind: providerExchanges.budgetRootKind,
                budgetAccountId: providerExchanges.budgetAccountId,
              })
              .from(providerExchanges)
              .where(inArray(providerExchanges.exchangeId, ids));
            // A held call's row names the account it is held on.
            expect(
              rows
                .map((row): unknown[] => [
                  ids.indexOf(row.exchangeId),
                  row.budgetRootKind,
                  row.budgetAccountId === null
                    ? null
                    : row.budgetAccountId === now.accountId,
                ])
                .sort(),
            ).toEqual(
              [...model.calls]
                .filter(([, call]) => call.row !== "reported")
                .map(([n, call]): unknown[] =>
                  call.held === null ? [n, null, null] : [n, "user", true],
                )
                .sort(),
            );
            // (c) the same call again changes no amount
            if (before !== null) expect(now).toEqual(before);
            last = c;
          }
          if (final !== undefined) {
            expect({ spent: model.spent(), held: model.held() }).toEqual(final);
          }
        },
      ),
      { runs: 30, examples },
    );
  }, 15_000);
});

describe("a model nothing prices", () => {
  // No table and no snapshot entry names it: 1,000 tokens a call.
  const UNPRICED: ProviderUsage = {
    ...RESERVE,
    model: "no-table-and-no-snapshot-names-this",
    inputTokens: 600,
    outputTokens: 400,
  };
  const used = (model = UNPRICED.model): ProviderUsage => ({
    ...UNPRICED,
    model,
    estimated: false,
  });

  // No limit in the way but a model's price.
  const metered = () =>
    createProviderExchangeLedger(db, {
      admits: async () =>
        admitsReservations({ costUsd: 1_000_000, tokens: null }),
    });
  const REFUSED = {
    outcome: "budget_exceeded",
    by: "session",
    limit: "unknown_price_tokens",
    accountId: null,
    owner: null,
  } as const;

  // A report priced as the gateway prices it, with what it was asked for.
  function settle(who: Owner, exchangeId: string, usage: ProviderUsage) {
    const asked: {
      unmetered: boolean;
      requestModel: string | null;
      network: CallNetwork;
      rates: ModelRateBook;
    }[] = [];
    return createPostgresWorkerUnitOfWork(db)
      .recordProviderUsageAtomic({
        exchangeId,
        ...who,
        usage,
        priceFor: (call) => {
          asked.push(call);
          return chargeSettledUsage(usage, call);
        },
        priceVersion: PRICE_VERSION,
      })
      .then((result) => ({ result, asked }));
  }

  const settled = (exchangeId: string) =>
    db
      .select({
        model: providerUsage.model,
        requestModel: providerUsage.requestModel,
        pricedBy: providerUsage.pricedBy,
        priceVersion: providerUsage.priceVersion,
        priceUnknown: providerUsage.priceUnknown,
      })
      .from(providerUsage)
      .where(eq(providerUsage.exchangeId, exchangeId));

  test("an open records what priced its reserve and with which price data", async () => {
    const who = await owner();
    const free = await owner();
    await db
      .update(sessions)
      .set({ unmetered: true })
      .where(eq(sessions.id, free.sessionId));
    const ledger = ledgerOf();
    const opens = [
      [who, RESERVE, "table"],
      [who, UNPRICED, "unknown"],
      // Its connection declared the calls free: not of unknown price.
      [free, UNPRICED, "unmetered"],
    ] as const;
    for (const [session, reserve, pricedBy] of opens) {
      const exchangeId = crypto.randomUUID();
      await ledger.open({ exchangeId, ...session, reserve });
      const [row] = await db
        .select({
          pricedBy: providerExchanges.pricedBy,
          priceVersion: providerExchanges.priceVersion,
        })
        .from(providerExchanges)
        .where(eq(providerExchanges.exchangeId, exchangeId));
      expect(row).toEqual({ pricedBy, priceVersion: PRICE_VERSION });
    }
  });

  test("a metered session's call to it is refused, however far under its limits, and nothing is held", async () => {
    const who = await owner();
    expect(
      await metered().open({
        exchangeId: crypto.randomUUID(),
        ...who,
        reserve: UNPRICED,
      }),
    ).toEqual(REFUSED);
    expect(await rows()).toEqual([]);
  });

  test("a session on a connection declared free (billing: none) calls it as before", async () => {
    const free = await owner();
    await db
      .update(sessions)
      .set({ unmetered: true })
      .where(eq(sessions.id, free.sessionId));
    const ledger = metered();
    for (const exchangeId of [crypto.randomUUID(), crypto.randomUUID()]) {
      expect(
        await ledger.open({ exchangeId, ...free, reserve: UNPRICED }),
      ).toEqual({ outcome: "created" });
    }
  });

  test("an answer that names an unpriced model is marked, never counted as $0 spend, and the session's next call is refused, priced or not", async () => {
    const who = await owner();
    const ledger = metered();
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    // Both open: a priced model's reserve is no refusal, so calls already
    // open can each answer with an unpriced model.
    for (const exchangeId of [first, second]) {
      expect(
        await ledger.open({ exchangeId, ...who, reserve: RESERVE }),
      ).toEqual({ outcome: "created" });
    }
    await settle(who, first, used());
    await settle(who, second, used());
    expect(await settled(second)).toEqual([
      {
        model: UNPRICED.model,
        requestModel: RESERVE.model,
        pricedBy: "unknown",
        priceVersion: PRICE_VERSION,
        priceUnknown: true,
      },
    ]);
    expect(
      await ledger.open({
        exchangeId: crypto.randomUUID(),
        ...who,
        reserve: RESERVE,
      }),
    ).toEqual(REFUSED);
    // Another session is judged on its own.
    expect(
      await ledger.open({
        exchangeId: crypto.randomUUID(),
        ...(await owner()),
        reserve: RESERVE,
      }),
    ).toEqual({ outcome: "created" });
  });

  test("an answer that names a priced model under its own provider's prefix is charged, and the session's next call opens", async () => {
    const who = await owner();
    const ledger = metered();
    const exchangeId = crypto.randomUUID();
    await ledger.open({ exchangeId, ...who, reserve: RESERVE });
    const answer = `openai/${RESERVE.model}`;
    await settle(who, exchangeId, used(answer));
    expect(await settled(exchangeId)).toEqual([
      {
        model: answer,
        requestModel: RESERVE.model,
        pricedBy: "table",
        priceVersion: PRICE_VERSION,
        priceUnknown: false,
      },
    ]);
    expect(
      await ledger.open({
        exchangeId: crypto.randomUUID(),
        ...who,
        reserve: RESERVE,
      }),
    ).toEqual({ outcome: "created" });
  });

  test("an answer that names an unpriced model and reports no tokens still refuses the session's next call", async () => {
    const who = await owner();
    const ledger = metered();
    const exchangeId = crypto.randomUUID();
    await ledger.open({ exchangeId, ...who, reserve: RESERVE });
    await settle(who, exchangeId, {
      ...used(),
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    });
    expect(await settled(exchangeId)).toMatchObject([{ priceUnknown: true }]);
    expect(
      await ledger.open({
        exchangeId: crypto.randomUUID(),
        ...who,
        reserve: RESERVE,
      }),
    ).toEqual(REFUSED);
  });

  // What the proxy reports for an answer with `usage: {}`: estimated from
  // its request, never 0 measured.
  test("a call the proxy estimated is marked too, and refuses the next", async () => {
    const who = await owner();
    const first = crypto.randomUUID();
    await ledgerOf().open({ exchangeId: first, ...who, reserve: RESERVE });
    await settle(who, first, { ...UNPRICED, estimated: true });
    const [row] = await db
      .select({
        estimated: providerUsage.estimated,
        priceUnknown: providerUsage.priceUnknown,
        costUsd: providerUsage.costUsd,
      })
      .from(providerUsage)
      .where(eq(providerUsage.exchangeId, first));
    expect(row).toEqual({ estimated: true, priceUnknown: true, costUsd: 0 });
    expect(
      await metered().open({
        exchangeId: crypto.randomUUID(),
        ...who,
        reserve: RESERVE,
      }),
    ).toEqual(REFUSED);
  });

  test("a priced call the proxy estimated is charged an amount", async () => {
    const who = await owner();
    const exchangeId = crypto.randomUUID();
    await ledgerOf().open({ exchangeId, ...who, reserve: RESERVE });
    await settle(who, exchangeId, { ...RESERVE, outputTokens: 500 });
    const [row] = await db
      .select({
        estimated: providerUsage.estimated,
        pricedBy: providerUsage.pricedBy,
        costUsd: providerUsage.costUsd,
      })
      .from(providerUsage)
      .where(eq(providerUsage.exchangeId, exchangeId));
    expect(row).toMatchObject({ estimated: true, pricedBy: "table" });
    expect(row?.costUsd).toBeGreaterThan(0);
  });

  test("a session that never named an unpriced model is never refused for one", async () => {
    const who = await owner();
    const ledger = metered();
    for (const exchangeId of [crypto.randomUUID(), crypto.randomUUID()]) {
      expect(
        await ledger.open({ exchangeId, ...who, reserve: RESERVE }),
      ).toEqual({ outcome: "created" });
    }
  });

  test("a reserve an older API opened for an unpriced model, with no price source on its row, refuses the next call", async () => {
    const who = await owner();
    const first = crypto.randomUUID();
    // An older API opened it under its allowance.
    await ledgerOf().open({ exchangeId: first, ...who, reserve: UNPRICED });
    await db
      .update(providerExchanges)
      .set({ pricedBy: null, priceVersion: null })
      .where(eq(providerExchanges.exchangeId, first));
    expect(
      await metered().open({
        exchangeId: crypto.randomUUID(),
        ...who,
        reserve: RESERVE,
      }),
    ).toEqual(REFUSED);
  });

  test("a report is priced with the model its open reserved for, and the call is marked when either model is unpriced", async () => {
    const who = await owner();
    const ledger = ledgerOf();
    // Asked for an unpriced model; the answer names a priced one.
    const spoofed = crypto.randomUUID();
    await ledger.open({ exchangeId: spoofed, ...who, reserve: UNPRICED });
    const { result, asked } = await settle(who, spoofed, used("gpt-5.5"));
    expect(asked).toEqual([
      {
        unmetered: false,
        requestModel: UNPRICED.model,
        network: "public",
        rates: {},
      },
    ]);
    expect(result).toMatchObject({ outcome: "recorded", pricedBy: "unknown" });
    expect(await settled(spoofed)).toEqual([
      {
        model: "gpt-5.5",
        requestModel: UNPRICED.model,
        pricedBy: "unknown",
        priceVersion: PRICE_VERSION,
        priceUnknown: true,
      },
    ]);
    // Asked for and answered by a priced model: not marked.
    const plain = crypto.randomUUID();
    await ledger.open({ exchangeId: plain, ...who, reserve: RESERVE });
    await settle(who, plain, USED);
    expect(await settled(plain)).toEqual([
      {
        model: "gpt-5.5",
        requestModel: "gpt-5.5",
        pricedBy: "table",
        priceVersion: PRICE_VERSION,
        priceUnknown: false,
      },
    ]);
    // The next open's judge is given the marked call, and no others.
    let seen: HeldSpend | undefined;
    await ledgerOf((held) => {
      seen = held;
      return true;
    }).open({ exchangeId: crypto.randomUUID(), ...who, reserve: RESERVE });
    expect(seen?.unknownPriceCalls).toBe(1);
  });

  test("a report after its call's release still finds the model the release named", async () => {
    const who = await owner();
    const exchangeId = crypto.randomUUID();
    await ledgerOf().release({ exchangeId, ...who, reserve: UNPRICED });
    const { asked } = await settle(who, exchangeId, used("gpt-5.5"));
    expect(asked).toEqual([
      {
        unmetered: false,
        requestModel: UNPRICED.model,
        network: "public",
        rates: {},
      },
    ]);
  });

  test("a report that finds no exchange row of its own is priced by the model that answered alone", async () => {
    const who = await owner();
    // No open at all.
    const unopened = crypto.randomUUID();
    const none = await settle(who, unopened, used("gpt-5.5"));
    expect(none.asked).toEqual([
      { unmetered: false, requestModel: null, network: "public", rates: {} },
    ]);
    expect(await settled(unopened)).toEqual([
      {
        model: "gpt-5.5",
        requestModel: null,
        pricedBy: "table",
        priceVersion: PRICE_VERSION,
        priceUnknown: false,
      },
    ]);
    // A row under the id that another owner holds is not the report's.
    const other = await owner();
    const foreign = crypto.randomUUID();
    await ledgerOf().open({ exchangeId: foreign, ...other, reserve: UNPRICED });
    const theirs = await settle(who, foreign, used("gpt-5.5"));
    expect(theirs.asked).toEqual([
      { unmetered: false, requestModel: null, network: "public", rates: {} },
    ]);
    expect(theirs.result).toMatchObject({ ledgerForeignRow: true });
  });

  test("a call opened with other price data than settles it says which", async () => {
    const who = await owner();
    const ledger = ledgerOf();
    const same = crypto.randomUUID();
    await ledger.open({ exchangeId: same, ...who, reserve: RESERVE });
    expect((await settle(who, same, USED)).result).toEqual({
      outcome: "recorded",
      costUsd: expect.any(Number),
      pricedBy: "table",
    });
    const moved = crypto.randomUUID();
    await ledger.open({ exchangeId: moved, ...who, reserve: RESERVE });
    await db
      .update(providerExchanges)
      .set({ priceVersion: "litellm@an-older-release/r1" })
      .where(eq(providerExchanges.exchangeId, moved));
    expect((await settle(who, moved, USED)).result).toMatchObject({
      outcome: "recorded",
      reservedWithPriceVersion: "litellm@an-older-release/r1",
    });
  });

  describe("by the network of the session's connection", () => {
    // A million input and a hundred thousand output tokens: $2 + $1 on
    // claude-sonnet-5, $5 + $2.50 on claude-opus-5.
    const answer = (model: string): ProviderUsage => ({
      ...RESERVE,
      model,
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      inferenceGeo: "global",
      estimated: false,
    });
    const asking = (model: string): ProviderUsage => ({ ...RESERVE, model });
    const RELAY = "http://litellm:4000";

    // A session on a connection row as the settings store keeps it.
    async function on(connection: {
      network: "public" | "private" | null;
      endpoint: string;
      billing?: "none" | "per_token";
    }): Promise<Owner> {
      const who = await owner();
      const id = `conn-${crypto.randomUUID()}`;
      await db.insert(providerConnections).values({
        id,
        definition: {
          kind: "litellm",
          endpoint: connection.endpoint,
          auth: { kind: "api_key", stored: `connection:${id}` },
          ...(connection.billing === undefined
            ? {}
            : { billing: connection.billing }),
        },
        credentialSource: "stored",
        origin: "console",
        network: connection.network,
      });
      const digest = createHash("sha256").update(id).digest("hex");
      await db
        .update(sessions)
        .set({
          runtimeSpec: { connection: { id } },
          specSource: {},
          specSourceDigest: digest,
          specDigest: digest,
          // As the session was accepted on it.
          unmetered: connection.billing === "none",
        })
        .where(eq(sessions.id, who.sessionId));
      return who;
    }
    const inside = () => on({ network: "private", endpoint: RELAY });
    const outside = () =>
      on({ network: "public", endpoint: "https://llm.example.com" });

    // Opened under a $25 limit, then reported with `used`.
    async function called(who: Owner, asked: string, used: string) {
      const exchangeId = crypto.randomUUID();
      const opened = await createProviderExchangeLedger(db, {
        admits: async () => admitsReservations({ costUsd: 25, tokens: null }),
      }).open({ exchangeId, ...who, reserve: asking(asked) });
      const [row] = await db
        .select({ pricedBy: providerExchanges.pricedBy })
        .from(providerExchanges)
        .where(eq(providerExchanges.exchangeId, exchangeId));
      const reported =
        opened.outcome === "created"
          ? (await settle(who, exchangeId, answer(used))).result
          : null;
      const [usage] = await settled(exchangeId);
      const [session] = await db
        .select({ costUsd: sessions.costUsd })
        .from(sessions)
        .where(eq(sessions.id, who.sessionId));
      return {
        opened: opened.outcome,
        reservedBy: row?.pricedBy,
        reported,
        priceUnknown: usage?.priceUnknown,
        sessionCostUsd: session?.costUsd,
      };
    }
    const nextOpen = async (who: Owner, model = "claude-sonnet-5") =>
      metered().open({
        exchangeId: crypto.randomUUID(),
        ...who,
        reserve: asking(model),
      });

    test("a priced model called through a relay inside the operator's network is charged its price", async () => {
      expect(
        await called(await inside(), "claude-sonnet-5", "claude-sonnet-5"),
      ).toEqual({
        opened: "created",
        reservedBy: "table",
        reported: { outcome: "recorded", costUsd: 3, pricedBy: "table" },
        priceUnknown: false,
        sessionCostUsd: 3,
      });
    });

    test("an alias the relay is asked for is charged as the priced model that answered", async () => {
      const who = await inside();
      expect(await called(who, "fast", "claude-sonnet-5")).toEqual({
        opened: "created",
        // Nothing prices the alias, so the open holds no amount.
        reservedBy: "unmetered",
        reported: { outcome: "recorded", costUsd: 3, pricedBy: "table" },
        priceUnknown: false,
        sessionCostUsd: 3,
      });
      expect(await nextOpen(who)).toEqual({ outcome: "created" });
    });

    test("an alias the relay answers with is charged as the priced model asked for", async () => {
      expect(
        await called(
          await inside(),
          "claude-sonnet-5",
          "sonnet-internal-build7",
        ),
      ).toEqual({
        opened: "created",
        reservedBy: "table",
        reported: { outcome: "recorded", costUsd: 3, pricedBy: "table" },
        priceUnknown: false,
        sessionCostUsd: 3,
      });
    });

    test("two priced names are charged the dearer, inside the operator's network or not", async () => {
      for (const who of [await inside(), await outside()]) {
        expect(await called(who, "claude-opus-5", "claude-sonnet-5")).toEqual({
          opened: "created",
          reservedBy: "table",
          reported: { outcome: "recorded", costUsd: 7.5, pricedBy: "table" },
          priceUnknown: false,
          sessionCostUsd: 7.5,
        });
      }
    });

    test("no priced name costs nothing inside the operator's network, and the next call opens", async () => {
      const who = await inside();
      expect(
        await called(
          who,
          "qwen3-coder-nothing-prices",
          "qwen3-coder-nothing-prices:latest",
        ),
      ).toEqual({
        opened: "created",
        reservedBy: "unmetered",
        reported: { outcome: "recorded", costUsd: 0, pricedBy: "unmetered" },
        priceUnknown: false,
        sessionCostUsd: 0,
      });
      expect(await nextOpen(who, "qwen3-coder-nothing-prices")).toEqual({
        outcome: "created",
      });
    });

    test("on a public endpoint a model nothing prices is refused before the call, and nothing is held", async () => {
      const who = await outside();
      expect(await nextOpen(who, "qwen3-coder-nothing-prices")).toEqual(
        REFUSED,
      );
      expect(await rows()).toEqual([]);
    });

    test("on a public endpoint an answer under a name nothing prices leaves the call unpriced, and the next is refused", async () => {
      const who = await outside();
      expect(
        await called(who, "claude-sonnet-5", "sonnet-internal-build7"),
      ).toEqual({
        opened: "created",
        reservedBy: "table",
        reported: { outcome: "recorded", costUsd: 0, pricedBy: "unknown" },
        priceUnknown: true,
        sessionCostUsd: 0,
      });
      expect(await nextOpen(who)).toEqual(REFUSED);
    });

    test("a connection that declared billing: none still charges nothing, a priced model included", async () => {
      const who = await on({
        network: "private",
        endpoint: RELAY,
        billing: "none",
      });
      expect(await called(who, "claude-sonnet-5", "claude-sonnet-5")).toEqual({
        opened: "created",
        reservedBy: "unmetered",
        reported: { outcome: "recorded", costUsd: 0, pricedBy: "unmetered" },
        priceUnknown: false,
        sessionCostUsd: 0,
      });
    });

    test("an older per_token connection with no network stored is inside the operator's network by its host, and a model nothing prices there costs nothing", async () => {
      const who = await on({
        network: null,
        endpoint: "http://ollama.internal:11434",
        billing: "per_token",
      });
      expect(
        await called(
          who,
          "qwen3-coder-nothing-prices",
          "qwen3-coder-nothing-prices",
        ),
      ).toEqual({
        opened: "created",
        reservedBy: "unmetered",
        reported: { outcome: "recorded", costUsd: 0, pricedBy: "unmetered" },
        priceUnknown: false,
        sessionCostUsd: 0,
      });
    });

    test("an answer an older image marked as of unknown price refuses no call inside the operator's network", async () => {
      const who = await inside();
      const exchangeId = crypto.randomUUID();
      await ledgerOf().open({ exchangeId, ...who, reserve: RESERVE });
      // Priced as an older image priced every connection.
      await createPostgresWorkerUnitOfWork(db).recordProviderUsageAtomic({
        exchangeId,
        ...who,
        usage: answer("qwen3-coder-nothing-prices"),
        priceFor: () => ({ costUsd: 0, pricedBy: "unknown" }),
      });
      expect(await settled(exchangeId)).toMatchObject([{ priceUnknown: true }]);
      expect(await nextOpen(who)).toEqual({ outcome: "created" });
    });
  });
});
