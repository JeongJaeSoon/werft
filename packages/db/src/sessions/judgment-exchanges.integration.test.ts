import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { hashJudgmentToken, type ProviderUsage } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import {
  LOCK_SPACE,
  lockProviderExchange,
} from "../limits/provider-exchanges.ts";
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

const integration = testDatabaseUrl() ? describe : describe.skip;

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

/** Long enough for a statement that does not wait to have finished. */
const SETTLE_MS = 400;

async function waits(work: Promise<unknown>): Promise<"waited" | "done"> {
  return Promise.race([
    work.then(() => "done" as const),
    Bun.sleep(SETTLE_MS).then(() => "waited" as const),
  ]);
}

// The orders the unit tests take one at a time, with real connections: a
// release or a report holding the exchange's lock while the reconciler's
// pass has already read the row as open and unreported.
integration("a judgment exchange under concurrent writers", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  const asDb = () => db as unknown as Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "judgment_exchanges_it" });
    pool = new Pool({ connectionString: database.url, max: 6 });
    db = drizzle(pool, { schema });
  });

  afterAll(async () => {
    await pool.end();
    await database.drop();
  });

  async function judging(): Promise<string> {
    const workspaceId = crypto.randomUUID();
    const judgmentId = crypto.randomUUID();
    // The session row is not under test: skip foreign keys.
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.insert(workspaces).values({
        id: workspaceId,
        slug: `judge-${workspaceId.slice(0, 8)}`,
        name: "judge",
      });
      await tx.insert(achievementJudgments).values({
        id: judgmentId,
        workspaceId,
        ownerId: "owner-judgment-exchanges-it",
        sessionId: crypto.randomUUID(),
        trigger: "evidence",
        status: "running",
        nextAttemptAt: new Date(),
        leaseToken: crypto.randomUUID(),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        tokenHash: hashJudgmentToken(crypto.randomUUID()),
      });
    });
    return judgmentId;
  }

  /** An open row past its lease, which the pass reads as a candidate. */
  async function expiredOpen(judgmentId: string): Promise<string> {
    const exchangeId = crypto.randomUUID();
    expect(
      await createJudgmentExchangeLedger(asDb()).open({
        exchangeId,
        judgmentId,
        reserve: RESERVE,
      }),
    ).toBe("created");
    await db
      .update(achievementJudgmentExchanges)
      .set({ leaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(achievementJudgmentExchanges.exchangeId, exchangeId));
    return exchangeId;
  }

  /** A transaction held open on its own connection until `end` is called. */
  async function held(): Promise<{
    run(statement: string, values?: unknown[]): Promise<void>;
    asDb: Database;
    end(): Promise<void>;
  }> {
    const connection: PoolClient = await pool.connect();
    await connection.query("BEGIN");
    return {
      async run(statement, values = []) {
        await connection.query(statement, values);
      },
      asDb: drizzle(connection, { schema }) as unknown as Database,
      async end() {
        await connection.query("COMMIT");
        connection.release();
      },
    };
  }

  async function waitingOnLock(
    exchangeId: string,
    expected: number,
  ): Promise<number> {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const result = await pool.query<{ waiting: string }>(
        `SELECT count(*) AS waiting FROM pg_locks
         WHERE locktype = 'advisory' AND NOT granted
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
           AND classid = $1::int4::oid AND objid = hashtext($2)::oid AND objsubid = 2`,
        [LOCK_SPACE, exchangeId],
      );
      const waiting = Number(result.rows[0]?.waiting ?? 0);
      if (waiting === expected || Date.now() > deadline) return waiting;
      await Bun.sleep(25);
    }
  }

  async function totals(judgmentId: string) {
    const [row] = await db
      .select({
        calls: achievementJudgments.calls,
        estimatedCalls: achievementJudgments.estimatedCalls,
      })
      .from(achievementJudgments)
      .where(eq(achievementJudgments.id, judgmentId));
    return row;
  }

  async function charged(exchangeId: string) {
    return db
      .select({ inputTokens: achievementJudgmentUsage.inputTokens })
      .from(achievementJudgmentUsage)
      .where(eq(achievementJudgmentUsage.exchangeId, exchangeId));
  }

  test("a release committed while the pass waits on the exchange's lock leaves the call uncharged", async () => {
    const judgmentId = await judging();
    const exchangeId = await expiredOpen(judgmentId);
    const holder = await held();
    let passing: ReturnType<typeof settleExpiredJudgmentExchanges> | undefined;
    try {
      // The release's own write, under the lock it takes first.
      await lockProviderExchange(holder.asDb, exchangeId);
      await holder.run(
        "UPDATE achievement_judgment_exchanges SET released_at = clock_timestamp() WHERE exchange_id = $1",
        [exchangeId],
      );
      // The release is not committed: the pass reads the row as a candidate.
      passing = settleExpiredJudgmentExchanges(asDb(), {
        limit: 100,
        dryRun: false,
      });
      expect(await waits(passing)).toBe("waited");
      expect(await waitingOnLock(exchangeId, 1)).toBe(1);
    } finally {
      await holder.end();
    }
    const passed = await passing;
    expect(
      passed?.settled.filter((line) => line.exchangeId === exchangeId),
    ).toEqual([]);
    expect(await charged(exchangeId)).toEqual([]);
    expect(await totals(judgmentId)).toEqual({ calls: 0, estimatedCalls: 0 });
  }, 20_000);

  test("a report and the pass queued on one exchange's lock charge the call once, and the report waits on that lock", async () => {
    const judgmentId = await judging();
    const exchangeId = await expiredOpen(judgmentId);
    const holder = await held();
    let passing: ReturnType<typeof settleExpiredJudgmentExchanges> | undefined;
    let reporting:
      | ReturnType<
          ReturnType<typeof createPostgresJudgmentEgress>["recordUsage"]
        >
      | undefined;
    try {
      await lockProviderExchange(holder.asDb, exchangeId);
      passing = settleExpiredJudgmentExchanges(asDb(), {
        limit: 100,
        dryRun: false,
      });
      expect(await waitingOnLock(exchangeId, 1)).toBe(1);
      reporting = createPostgresJudgmentEgress(asDb()).recordUsage({
        exchangeId,
        judgmentId,
        inputTokens: 600,
        costUsd: 0.00006,
      });
      expect(await waits(reporting)).toBe("waited");
      expect(await waitingOnLock(exchangeId, 2)).toBe(2);
    } finally {
      await holder.end();
    }
    const [passed, reported] = await Promise.all([passing, reporting]);
    const settledHere =
      passed?.settled.filter((line) => line.exchangeId === exchangeId) ?? [];
    // Whichever got the lock first decides; the other adds nothing.
    if (settledHere.length === 1) {
      expect(reported?.outcome).toBe("conflict");
      expect(await totals(judgmentId)).toEqual({ calls: 1, estimatedCalls: 1 });
      expect(await charged(exchangeId)).toEqual([{ inputTokens: 10_000 }]);
    } else {
      expect(settledHere).toEqual([]);
      expect(reported?.outcome).toBe("recorded");
      expect(await totals(judgmentId)).toEqual({ calls: 1, estimatedCalls: 0 });
      expect(await charged(exchangeId)).toEqual([{ inputTokens: 600 }]);
    }
    expect(
      (await db.select().from(achievementJudgmentExchanges)).filter(
        (row) => row.exchangeId === exchangeId,
      ),
    ).toEqual([]);
  }, 20_000);
});
