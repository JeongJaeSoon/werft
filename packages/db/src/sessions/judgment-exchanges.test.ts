import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  hashJudgmentToken,
  JUDGMENT_TOKEN_PREFIX,
  type ProviderUsage,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createProviderLine } from "../conversations/provider-line-ask.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  achievementJudgmentExchanges,
  achievementJudgments,
  achievementJudgmentUsage,
  workspaces,
} from "../schema.ts";
import { createPostgresJudgmentEgress } from "./achievement-judgments.ts";
import {
  createJudgmentExchangeLedger,
  settleExpiredJudgmentExchanges,
} from "./judgment-exchanges.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // The session row is not what is under test; skip foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

// A request of 40,000 bytes, which the open counts as that many input tokens.
const RESERVE: ProviderUsage = {
  model: "gpt-6-luna",
  inputTokens: 40_000,
  outputTokens: 1_000,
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

// A quarter of the bytes at Luna's $0.10 per million input tokens.
const ESTIMATE = { inputTokens: 10_000, costUsd: 0.001 };

const ZERO = { calls: 0, inputTokens: 0, costUsd: 0, estimatedCalls: 0 };

type Judging = { judgmentId: string; workspaceId: string; token: string };

async function judging(): Promise<Judging> {
  const workspaceId = crypto.randomUUID();
  await db.insert(workspaces).values({
    id: workspaceId,
    slug: `judge-${workspaceId.slice(0, 8)}`,
    name: "judge",
    settings: { achievement_judge: { connection_id: "luna-main" } },
  });
  const judgmentId = crypto.randomUUID();
  const token = `${JUDGMENT_TOKEN_PREFIX}${crypto.randomUUID()}`;
  await db.insert(achievementJudgments).values({
    id: judgmentId,
    workspaceId,
    ownerId: "owner-judgment-exchanges",
    sessionId: crypto.randomUUID(),
    trigger: "evidence",
    status: "running",
    nextAttemptAt: new Date(),
    leaseToken: crypto.randomUUID(),
    leaseExpiresAt: new Date(Date.now() + 60_000),
    tokenHash: hashJudgmentToken(token),
  });
  return { judgmentId, workspaceId, token };
}

const ledger = () => createJudgmentExchangeLedger(db);

async function opened(
  judgmentId: string,
  options: { expired?: boolean } = {},
): Promise<string> {
  const exchangeId = crypto.randomUUID();
  expect(
    await ledger().open({ exchangeId, judgmentId, reserve: RESERVE }),
  ).toBe("created");
  if (options.expired !== false) await expire(exchangeId);
  return exchangeId;
}

async function expire(exchangeId: string): Promise<void> {
  await db
    .update(achievementJudgmentExchanges)
    .set({ leaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
    .where(eq(achievementJudgmentExchanges.exchangeId, exchangeId));
}

// What the proxy reports for a call: 600 tokens at Luna's price.
function report(exchangeId: string, judgmentId: string) {
  return createPostgresJudgmentEgress(db).recordUsage({
    exchangeId,
    judgmentId,
    inputTokens: 600,
    costUsd: 0.00006,
  });
}

function settle(dryRun = false) {
  return settleExpiredJudgmentExchanges(db, { limit: 10, dryRun });
}

async function totals(judgmentId: string) {
  const [row] = await db
    .select({
      calls: achievementJudgments.calls,
      inputTokens: achievementJudgments.inputTokens,
      costUsd: achievementJudgments.costUsd,
      estimatedCalls: achievementJudgments.estimatedCalls,
    })
    .from(achievementJudgments)
    .where(eq(achievementJudgments.id, judgmentId));
  return row;
}

async function openRows() {
  return db
    .select({
      exchangeId: achievementJudgmentExchanges.exchangeId,
      released: sql<boolean>`${achievementJudgmentExchanges.releasedAt} IS NOT NULL`,
    })
    .from(achievementJudgmentExchanges);
}

async function usageRows() {
  return db
    .select({
      exchangeId: achievementJudgmentUsage.exchangeId,
      inputTokens: achievementJudgmentUsage.inputTokens,
      costUsd: achievementJudgmentUsage.costUsd,
    })
    .from(achievementJudgmentUsage);
}

describe("a judgment call's open row", () => {
  test("the ledger the provider line hands the egress authorizer opens a row", async () => {
    const { judgmentId } = await judging();
    const exchangeId = crypto.randomUUID();
    expect(
      await createProviderLine(db).judgmentExchanges.open({
        exchangeId,
        judgmentId,
        reserve: RESERVE,
      }),
    ).toBe("created");
    expect(await openRows()).toEqual([{ exchangeId, released: false }]);
  });

  test("a report records the call once and takes its open row off, so the pass charges nothing more", async () => {
    const { judgmentId } = await judging();
    const exchangeId = await opened(judgmentId, { expired: false });

    expect(await report(exchangeId, judgmentId)).toEqual({
      outcome: "recorded",
      costUsd: 0.00006,
    });
    expect(await openRows()).toEqual([]);
    expect(await report(exchangeId, judgmentId)).toEqual({
      outcome: "replayed",
      costUsd: 0.00006,
    });
    expect(await settle()).toEqual({ settled: [], deleted: 0 });
    expect(await totals(judgmentId)).toEqual({
      calls: 1,
      inputTokens: 600,
      costUsd: 0.00006,
      estimatedCalls: 0,
    });
    expect(await usageRows()).toEqual([
      { exchangeId, inputTokens: 600, costUsd: 0.00006 },
    ]);
  });

  test("an open the lease outlived with no report is settled at a quarter of its bytes and counted as estimated", async () => {
    const { judgmentId } = await judging();
    const exchangeId = await opened(judgmentId);

    expect(await settle()).toEqual({
      settled: [
        {
          exchangeId,
          judgmentId,
          model: "gpt-6-luna",
          ...ESTIMATE,
          pricedBy: "table",
        },
      ],
      deleted: 0,
    });
    expect(await totals(judgmentId)).toEqual({
      calls: 1,
      ...ESTIMATE,
      estimatedCalls: 1,
    });
    expect(await usageRows()).toEqual([{ exchangeId, ...ESTIMATE }]);
    expect(await openRows()).toEqual([]);
    expect(await settle()).toEqual({ settled: [], deleted: 0 });
    expect(await totals(judgmentId)).toEqual({
      calls: 1,
      ...ESTIMATE,
      estimatedCalls: 1,
    });
  });

  test("an open still inside its lease is left for its report", async () => {
    const { judgmentId } = await judging();
    const exchangeId = await opened(judgmentId, { expired: false });

    expect(await settle()).toEqual({ settled: [], deleted: 0 });
    expect(await openRows()).toEqual([{ exchangeId, released: false }]);
    expect(await totals(judgmentId)).toEqual(ZERO);
  });

  test("a report after the estimate is refused as a conflict and adds nothing", async () => {
    const { judgmentId } = await judging();
    const exchangeId = await opened(judgmentId);
    await settle();

    expect(await report(exchangeId, judgmentId)).toEqual({
      outcome: "conflict",
    });
    expect(await totals(judgmentId)).toEqual({
      calls: 1,
      ...ESTIMATE,
      estimatedCalls: 1,
    });
    expect(await usageRows()).toEqual([{ exchangeId, ...ESTIMATE }]);
  });

  test("a released call is never charged, and a late open of it holds nothing", async () => {
    const { judgmentId } = await judging();
    const exchangeId = await opened(judgmentId);
    const input = { exchangeId, judgmentId, reserve: RESERVE };

    expect(await ledger().release(input)).toBe("released");
    await expire(exchangeId);
    expect(await settle()).toEqual({ settled: [], deleted: 0 });
    expect(await ledger().open(input)).toBe("released");
    expect(await ledger().cut(input)).toEqual({ outcome: "released" });
    expect(await totals(judgmentId)).toEqual(ZERO);
    expect(await usageRows()).toEqual([]);
    expect(await openRows()).toEqual([{ exchangeId, released: true }]);

    // A release that arrives before its open leaves the mark itself.
    const early = { ...input, exchangeId: crypto.randomUUID() };
    expect(await ledger().release(early)).toBe("released");
    expect(await ledger().open(early)).toBe("released");
    expect(await settle()).toEqual({ settled: [], deleted: 0 });
    expect(await totals(judgmentId)).toEqual(ZERO);
  });

  test("a cut call is settled at once at the estimate, and neither a second cut nor the pass charges it again", async () => {
    const { judgmentId } = await judging();
    const exchangeId = await opened(judgmentId, { expired: false });
    const input = { exchangeId, judgmentId, reserve: RESERVE };

    expect(await ledger().cut(input)).toEqual({
      outcome: "estimated",
      costUsd: ESTIMATE.costUsd,
    });
    expect(await openRows()).toEqual([]);
    expect(await ledger().cut(input)).toEqual({ outcome: "settled" });
    await expire(exchangeId);
    expect(await settle()).toEqual({ settled: [], deleted: 0 });
    expect(await ledger().open(input)).toBe("settled");
    expect(await totals(judgmentId)).toEqual({
      calls: 1,
      ...ESTIMATE,
      estimatedCalls: 1,
    });
    expect(await usageRows()).toEqual([{ exchangeId, ...ESTIMATE }]);
  });

  test("a dry run says what the pass would settle and changes nothing", async () => {
    const { judgmentId } = await judging();
    const exchangeId = await opened(judgmentId);

    const dry = await settle(true);
    expect(await totals(judgmentId)).toEqual(ZERO);
    expect(await openRows()).toEqual([{ exchangeId, released: false }]);
    expect(await usageRows()).toEqual([]);
    expect(await settle()).toEqual(dry);
  });

  test("the same open again extends its lease; another reserve, another judgment's or an unknown judgment's is refused", async () => {
    const { judgmentId } = await judging();
    const other = await judging();
    const exchangeId = crypto.randomUUID();
    const input = { exchangeId, judgmentId, reserve: RESERVE };

    expect(await ledger().open(input)).toBe("created");
    await expire(exchangeId);
    expect(await ledger().open(input)).toBe("open");
    expect(await settle()).toEqual({ settled: [], deleted: 0 });
    expect(
      await ledger().open({
        ...input,
        reserve: { ...RESERVE, inputTokens: 1 },
      }),
    ).toBe("conflict");
    expect(
      await ledger().open({ ...input, judgmentId: other.judgmentId }),
    ).toBe("conflict");
    expect(
      await ledger().open({ ...input, judgmentId: crypto.randomUUID() }),
    ).toBe("unknown_judgment");
    expect(await openRows()).toEqual([{ exchangeId, released: false }]);
  });

  test("an open row never adds to the workspace's spend the daily judgment budget is judged on", async () => {
    const { judgmentId, token } = await judging();
    const egress = createPostgresJudgmentEgress(db);
    const spent = async () => {
      const authorized = await egress.authorizeToken({
        tokenHash: hashJudgmentToken(token),
      });
      if (authorized.outcome !== "ok") throw new Error(authorized.outcome);
      return authorized.spentUsd;
    };
    const reported = crypto.randomUUID();
    await report(reported, judgmentId);
    expect(await spent()).toBe(0.00006);

    await opened(judgmentId, { expired: false });
    await opened(judgmentId);
    expect(await spent()).toBe(0.00006);
  });

  test("a judgment's token is taken for none while its workspace is emergency-stopped, and again once it is on", async () => {
    const { workspaceId, token } = await judging();
    const egress = createPostgresJudgmentEgress(db);
    const tokenHash = hashJudgmentToken(token);
    const stopped = (on: boolean) =>
      db
        .update(workspaces)
        .set({
          settings: sql`jsonb_set(${workspaces.settings}, '{kill_switch}', to_jsonb(${on}::boolean))`,
        })
        .where(eq(workspaces.id, workspaceId));
    expect((await egress.authorizeToken({ tokenHash })).outcome).toBe("ok");
    await stopped(true);
    expect(await egress.authorizeToken({ tokenHash })).toEqual({
      outcome: "invalid_token",
    });
    await stopped(false);
    expect((await egress.authorizeToken({ tokenHash })).outcome).toBe("ok");
  });

  test("the pass deletes release marks older than a week and keeps younger ones", async () => {
    const { judgmentId } = await judging();
    const old = {
      exchangeId: crypto.randomUUID(),
      judgmentId,
      reserve: RESERVE,
    };
    const young = { ...old, exchangeId: crypto.randomUUID() };
    await ledger().release(old);
    await ledger().release(young);
    await db
      .update(achievementJudgmentExchanges)
      .set({ releasedAt: sql`clock_timestamp() - interval '8 days'` })
      .where(eq(achievementJudgmentExchanges.exchangeId, old.exchangeId));

    expect(await settle(true)).toEqual({ settled: [], deleted: 1 });
    expect(await settle()).toEqual({ settled: [], deleted: 1 });
    expect(await openRows()).toEqual([
      { exchangeId: young.exchangeId, released: true },
    ]);
  });

  test("a row another judgment's report settled is never charged, and is deleted a week past its lease", async () => {
    const first = await judging();
    const other = await judging();
    const taken = await opened(first.judgmentId);
    expect((await report(taken, other.judgmentId)).outcome).toBe("recorded");

    expect(await settle()).toEqual({ settled: [], deleted: 0 });
    expect(await openRows()).toEqual([{ exchangeId: taken, released: false }]);

    // An unreported row of its own judgment as old is settled, not deleted.
    const own = await opened(first.judgmentId);
    await db
      .update(achievementJudgmentExchanges)
      .set({ leaseExpiresAt: sql`clock_timestamp() - interval '8 days'` });

    const dry = await settle(true);
    expect(dry.settled.map((line) => line.exchangeId)).toEqual([own]);
    expect(dry.deleted).toBe(1);
    const done = await settle();
    expect(done.settled.map((line) => line.exchangeId)).toEqual([own]);
    expect(done.deleted).toBe(1);
    expect(await openRows()).toEqual([]);
    expect(await totals(first.judgmentId)).toEqual({
      calls: 1,
      ...ESTIMATE,
      estimatedCalls: 1,
    });
  });
});
