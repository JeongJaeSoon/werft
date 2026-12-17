/**
 * Lock load of the budget accounts' rows (94S-3021). Every reserve and settle
 * takes its account's row lock, so all the calls one account counts queue on
 * one row; PR 3 makes that row an agent's, with every call of the agent on
 * it. This drives main's own paths, the exchange ledger's open and the
 * worker's usage report, from `n` workers at once, each its own session,
 * open then report back to back for `--duration` seconds:
 *
 * - one: every worker on one team account (root "key", the 100% line);
 * - spread: each worker on an account of its own, the control;
 * - limited: one account whose cost limit fits half the workers' reserves.
 *
 * The wait on an account row is timed at the driver: a reserve's from its
 * account insert to the end of its SELECT ... FOR UPDATE, a settle's its
 * UPDATE of the row. A sampler reads the limited account's spent + reserved
 * every 2 ms, and each scene ends with a ledger check of every account.
 * Each scene runs in a database of its own, dropped after.
 *
 * Every report also adds to provider_usage_totals, one row per model for the
 * whole installation, before it settles: that row orders the reports ahead
 * of the account. `--report-model per-worker` names a model of its own in
 * each worker's report, so the account row is the only one they share.
 *
 *   BENCH_ADMIN_URL=<server url> bun run scripts/budget-lock-load/run.ts \
 *     [--n 8,32,64] [--duration 10] [--scenes one,spread,limited] \
 *     [--report-model shared|per-worker]
 */
import { createLogger } from "@werft-ai/observability";
import {
  type BudgetChoice,
  type ProviderUsage,
  reservationCostUsd,
} from "@werft-ai/platform";
import { createTempDatabase } from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { API_POOL_TIMEOUTS } from "../../apps/control-host/src/api/pool.ts";
import {
  createPostgresWorkerUnitOfWork,
  createProviderExchangeLedger,
} from "../../packages/db/src/index.ts";
import {
  saveBudgetLimit,
  toStoredCost,
} from "../../packages/db/src/limits/budget-accounts.ts";
import {
  createEnforcedPool,
  EvictOnReadTimeoutClient,
} from "../../packages/db/src/pool.ts";
import type { Database } from "../../packages/db/src/queries.ts";
import * as schema from "../../packages/db/src/schema.ts";
import {
  attempts,
  sessions,
  workspaces,
} from "../../packages/db/src/schema.ts";
import { createBudgetLedger } from "../../packages/db/src/testing/budget-ledger.ts";

const args = new Map<string, string>();
for (let i = 2; i < Bun.argv.length; i += 2)
  args.set(Bun.argv[i] ?? "", Bun.argv[i + 1] ?? "");
const adminUrl = process.env.BENCH_ADMIN_URL ?? "";
if (adminUrl === "") throw new Error("usage: BENCH_ADMIN_URL=<url> run.ts ...");
const WIDTHS = (args.get("--n") ?? "8,32,64").split(",").map(Number);
const DURATION_S = Number(args.get("--duration") ?? 10);
const SCENES = (args.get("--scenes") ?? "one,spread,limited").split(",");
const MODEL_PER_WORKER = args.get("--report-model") === "per-worker";
const log = (...parts: unknown[]) => console.error("[budget-lock]", ...parts);
const logger = createLogger({ level: "error" });

// The ledger integration test's reserve: what a call opens with.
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
const REPORTED: ProviderUsage = {
  ...RESERVE,
  outputTokens: 80,
  estimated: false,
};
// One micro-dollar, the columns' scale: spent barely grows, so the limited
// account stays at its line for the whole scene.
const REPORTED_COST = 0.000001;

type Samples = { reserveWait: number[]; settleWait: number[] };
let samples: Samples | null = null;
const holding = new WeakMap<
  object,
  { insertAt: number | undefined; holds: boolean }
>();
const textOf = (query: unknown): string =>
  typeof query === "string"
    ? query
    : typeof (query as { text?: unknown } | null)?.text === "string"
      ? (query as { text: string }).text
      : "";
const TX_EDGE = /^\s*(begin|commit|rollback)\b/i;
const ACCOUNT_INSERT = /^\s*insert into "budget_accounts"/i;
const ACCOUNT_UPDATE = /^\s*update "budget_accounts"/i;
const isAccountLock = (text: string) =>
  /from "budget_accounts"/i.test(text) && /for update\s*$/i.test(text);

const query = EvictOnReadTimeoutClient.prototype.query as (
  ...args: unknown[]
) => unknown;
EvictOnReadTimeoutClient.prototype.query = function timed(
  this: EvictOnReadTimeoutClient,
  ...queryArgs: unknown[]
) {
  const started = performance.now();
  const pending = query.apply(this, queryArgs);
  const into = samples;
  if (into === null || !(pending instanceof Promise)) return pending as never;
  const text = textOf(queryArgs[0]);
  let mark = holding.get(this);
  if (!mark) {
    mark = { insertAt: undefined, holds: false };
    holding.set(this, mark);
  }
  const held = mark;
  if (TX_EDGE.test(text)) {
    held.holds = false;
    held.insertAt = undefined;
    return pending as never;
  }
  if (ACCOUNT_INSERT.test(text)) held.insertAt = started;
  return pending.then((result) => {
    const ended = performance.now();
    if (isAccountLock(text) && held.insertAt !== undefined) {
      into.reserveWait.push(ended - held.insertAt);
      held.insertAt = undefined;
      held.holds = true;
    } else if (ACCOUNT_UPDATE.test(text) && !held.holds) {
      into.settleWait.push(ended - started);
      held.holds = true;
    }
    return result;
  }) as never;
};

const percentile = (values: number[], p: number) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1,
  );
  return Math.round((sorted[Math.max(0, at)] ?? 0) * 100) / 100;
};
const spread = (values: number[]) => ({
  count: values.length,
  p50: percentile(values, 50),
  p95: percentile(values, 95),
  p99: percentile(values, 99),
  max: percentile(values, 100),
});
const codeOf = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string") return code;
  return error instanceof Error
    ? `${error.name}: ${error.message.slice(0, 80)}`
    : "unknown";
};
const bump = (counts: Record<string, number>, key: string) => {
  counts[key] = (counts[key] ?? 0) + 1;
};

async function seedSessions(db: Database, workspaceId: string, count: number) {
  const made: { sessionId: string; attemptId: string }[] = [];
  // The rows are not under test: their triggers and foreign keys are skipped,
  // as the ledger's integration test does.
  await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    for (let i = 0; i < count; i++) {
      const sessionId = crypto.randomUUID();
      const attemptId = `att-${crypto.randomUUID()}`;
      await tx.insert(sessions).values({
        id: sessionId,
        ownerId: "owner-budget-lock",
        repoUrl: "https://github.com/acme/app.git",
        branch: "main",
        repositoryId: "app",
        checkpointRevision: 1,
        workspaceId,
      });
      await tx.insert(attempts).values({
        id: attemptId,
        sessionId,
        executionId: `exec-${attemptId}`,
        leaseEpoch: 1,
        executionGeneration: 1,
        authRevision: 1,
        state: "running",
        leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
      });
      made.push({ sessionId, attemptId });
    }
  });
  return made;
}

async function runScene(scene: string, n: number) {
  const database = await createTempDatabase({ adminUrl, prefix: "budgetlock" });
  // The API's timeouts (statement 10 s), as wide as the scene.
  const pool = createEnforcedPool(
    database.url,
    logger,
    `budget-lock-${n}`,
    API_POOL_TIMEOUTS,
    { max: n },
  );
  const db = drizzle(pool, { schema }) as unknown as Database;
  const watch = new Pool({ connectionString: database.url, max: 1 });
  try {
    const workspaceId = crypto.randomUUID();
    await db.insert(workspaces).values({
      id: workspaceId,
      slug: `ws-${workspaceId}`,
      name: "Budget lock",
    });
    const teams = Array.from({ length: scene === "spread" ? n : 1 }, () =>
      crypto.randomUUID(),
    );
    const choices: BudgetChoice[] = teams.map((teamId) => ({
      rootKind: "key",
      owner: { kind: "team", teamId },
    }));
    const reserveCost = toStoredCost(reservationCostUsd(RESERVE));
    const limitCost =
      scene === "limited" ? toStoredCost((reserveCost * n) / 2) : null;
    if (limitCost !== null) {
      await saveBudgetLimit(
        db,
        workspaceId,
        { kind: "team", teamId: teams[0] ?? "" },
        { costUsd: limitCost, tokens: null },
      );
    }
    // Each month's account made first, as the ledger test's person() does.
    const accountIds: string[] = [];
    for (const choice of choices) {
      const callId = `warm-${crypto.randomUUID()}`;
      const warm = await createBudgetLedger(db).reserve({
        callId,
        workspaceId,
        choice,
        reserve: { costUsd: 0, tokens: 0 },
        unmetered: false,
      });
      if (warm.outcome !== "reserved" || warm.accountId === null)
        throw new Error(`warm reserve: ${warm.outcome}`);
      await createBudgetLedger(db).release(callId);
      accountIds.push(warm.accountId);
    }
    const workers = await seedSessions(db, workspaceId, n);
    const ledger = createProviderExchangeLedger(db, {
      admits: async () => () => true,
    });
    const report = createPostgresWorkerUnitOfWork(db);

    const counts = {
      cycles: 0,
      refused: 0,
      outcomes: {} as Record<string, number>,
      failures: {} as Record<string, number>,
    };
    const openMs: number[] = [];
    const reportMs: number[] = [];
    const sampleLimit = { polls: 0, over: 0 };
    const lockWaiters = { polls: 0, sum: 0, max: 0 };
    const waitsOn: Record<string, number> = {};
    samples = { reserveWait: [], settleWait: [] };
    let sampling = true;
    const sampler = (async () => {
      const client = await watch.connect();
      try {
        while (sampling) {
          if (limitCost !== null) {
            // Admitted only below the line (admitsBudgetReserve): reaching it
            // is already a reserve past it.
            const over = await client.query<{ over: boolean }>(
              "SELECT spent_cost_usd + reserved_cost_usd >= $2::numeric AS over FROM budget_accounts WHERE id = $1",
              [accountIds[0], limitCost],
            );
            sampleLimit.polls++;
            if (over.rows[0]?.over) sampleLimit.over++;
          }
          // By what each waits on and the statement it waits in (drizzle
          // sends values apart, so the text names no row).
          const waiting = await client.query<{
            event: string;
            statement: string;
            n: number;
          }>(
            "SELECT wait_event AS event, left(regexp_replace(query, '\\s+', ' ', 'g'), 90) AS statement, count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' GROUP BY 1, 2",
          );
          let now = 0;
          for (const row of waiting.rows) {
            now += row.n;
            const key = `${row.event} | ${row.statement}`;
            waitsOn[key] = (waitsOn[key] ?? 0) + row.n;
          }
          lockWaiters.polls++;
          lockWaiters.sum += now;
          lockWaiters.max = Math.max(lockWaiters.max, now);
          await Bun.sleep(2);
        }
      } finally {
        client.release();
      }
    })();

    const started = performance.now();
    const deadline = started + DURATION_S * 1000;
    await Promise.all(
      workers.map(async ({ sessionId, attemptId }, index) => {
        const budget = choices[scene === "spread" ? index : 0];
        if (!budget) throw new Error(`no account for worker ${index}`);
        while (performance.now() < deadline) {
          const exchangeId = crypto.randomUUID();
          try {
            const openAt = performance.now();
            const opened = await ledger.open({
              exchangeId,
              sessionId,
              attemptId,
              reserve: RESERVE,
              budget,
            });
            const openedAt = performance.now();
            openMs.push(openedAt - openAt);
            if (opened.outcome === "budget_exceeded") {
              counts.refused++;
              continue;
            }
            if (opened.outcome !== "created") {
              bump(counts.outcomes, `open:${opened.outcome}`);
              continue;
            }
            const reported = await report.recordProviderUsageAtomic({
              exchangeId,
              sessionId,
              attemptId,
              usage: MODEL_PER_WORKER
                ? { ...REPORTED, model: `${REPORTED.model}-w${index}` }
                : REPORTED,
              priceFor: () => ({ costUsd: REPORTED_COST, pricedBy: "table" }),
            });
            reportMs.push(performance.now() - openedAt);
            if (reported.outcome === "recorded") counts.cycles++;
            else bump(counts.outcomes, `report:${reported.outcome}`);
          } catch (error) {
            bump(counts.failures, codeOf(error));
          }
        }
      }),
    );
    const elapsedS = (performance.now() - started) / 1000;
    sampling = false;
    await sampler;
    const waits = samples;
    samples = null;

    const [ledgerCheck] = (
      await watch.query<{
        accounts: number;
        off: number;
        left_reserved: number;
      }>(`
        SELECT count(*)::int AS accounts,
               count(*) FILTER (WHERE NOT ok)::int AS off,
               (SELECT count(*)::int FROM budget_reservations WHERE state = 'reserved') AS left_reserved
        FROM (
          SELECT a.spent_cost_usd = coalesce(sum(r.settled_cost_usd) FILTER (WHERE r.state = 'settled'), 0)
             AND a.spent_tokens = coalesce(sum(r.settled_tokens) FILTER (WHERE r.state = 'settled'), 0)
             AND a.reserved_cost_usd = coalesce(sum(r.cost_usd) FILTER (WHERE r.state = 'reserved'), 0)
             AND a.reserved_tokens = coalesce(sum(r.tokens) FILTER (WHERE r.state = 'reserved'), 0) AS ok
          FROM budget_accounts a
          LEFT JOIN budget_reservations r ON r.account_id = a.id
          GROUP BY a.id
        ) checked`)
    ).rows;
    const [finalHeld] = (
      await watch.query<{ spent: string; reserved: string }>(
        "SELECT spent_cost_usd::text AS spent, reserved_cost_usd::text AS reserved FROM budget_accounts WHERE id = $1",
        [accountIds[0]],
      )
    ).rows;
    const failures = Object.values(counts.failures).reduce((a, b) => a + b, 0);
    return {
      scene,
      n,
      reportModel: MODEL_PER_WORKER ? "per-worker" : "shared",
      seconds: Math.round(elapsedS * 10) / 10,
      cycles: counts.cycles,
      cyclesPerSecond: Math.round(counts.cycles / elapsedS),
      refused: counts.refused,
      failures,
      failuresByCode: counts.failures,
      otherOutcomes: counts.outcomes,
      reserveLockWaitMs: spread(waits.reserveWait),
      settleLockWaitMs: spread(waits.settleWait),
      openMs: spread(openMs),
      reportMs: spread(reportMs),
      reserveCostUsd: reserveCost,
      limitCostUsd: limitCost,
      limitPolls: sampleLimit.polls,
      limitPollsAtOrOver: sampleLimit.over,
      ledgerAccounts: ledgerCheck?.accounts ?? null,
      ledgerAccountsOff: ledgerCheck?.off ?? null,
      reservationsLeftReserved: ledgerCheck?.left_reserved ?? null,
      firstAccountFinal: finalHeld ?? null,
      lockWaitingBackendsAvg:
        lockWaiters.polls === 0
          ? null
          : Math.round((lockWaiters.sum / lockWaiters.polls) * 10) / 10,
      lockWaitingBackendsMax: lockWaiters.max,
      // Share of the sampled waiters, the five most.
      lockWaitsOn: Object.entries(waitsOn)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([on, count]) => ({
          on,
          share: Math.round((count / Math.max(1, lockWaiters.sum)) * 100) / 100,
        })),
    };
  } finally {
    samples = null;
    await pool.end();
    await watch.end();
    await database.drop();
  }
}

const results = [];
for (const n of WIDTHS) {
  for (const scene of SCENES) {
    log(`scene ${scene} n=${n} for ${DURATION_S}s`);
    const result = await runScene(scene, n);
    console.log(JSON.stringify(result));
    results.push(result);
  }
}
log("done", results.length, "scenes");
process.exit(0);
