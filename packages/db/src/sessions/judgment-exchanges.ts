import {
  endedAttemptSettlement,
  type JudgmentExchangeCutResult,
  type JudgmentExchangeInput,
  type JudgmentExchangeLedger,
  type JudgmentExchangeOpenResult,
  type JudgmentExchangeReleaseResult,
  type PricedBy,
  type ProviderUsage,
  priceJudgmentUsage,
} from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import { fromDbNow } from "../db-clock.ts";
import {
  lockProviderExchange,
  PROVIDER_EXCHANGE_KEEP_DAYS,
  PROVIDER_EXCHANGE_LEASE_MS,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  achievementJudgmentExchanges,
  achievementJudgments,
  achievementJudgmentUsage,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { recordJudgmentUsageIn } from "./achievement-judgments.ts";

/** One judgment call no report settled, charged at an estimate. */
export type JudgmentSettledLine = {
  exchangeId: string;
  judgmentId: string;
  model: string;
  inputTokens: number;
  costUsd: number;
  pricedBy: PricedBy;
};

/**
 * What an id says under its exchange lock: whether its judgment exists, and
 * what a report or an open row already says about it. Reads only.
 */
async function standingOf(
  tx: Database,
  input: JudgmentExchangeInput,
): Promise<
  | { kind: "unknown_judgment" | "settled" | "conflict" | "none" }
  | { kind: "row"; sameOwner: boolean; sameReserve: boolean; released: boolean }
> {
  const [judgment] = await tx
    .select({ id: achievementJudgments.id })
    .from(achievementJudgments)
    .where(eq(achievementJudgments.id, input.judgmentId))
    .limit(1);
  if (!judgment) return { kind: "unknown_judgment" };
  const [reported] = await tx
    .select({
      sameOwner: sql<boolean>`${achievementJudgmentUsage.judgmentId} = ${input.judgmentId}::uuid`,
    })
    .from(achievementJudgmentUsage)
    .where(eq(achievementJudgmentUsage.exchangeId, input.exchangeId))
    .limit(1);
  if (reported) return { kind: reported.sameOwner ? "settled" : "conflict" };
  const [row] = await tx
    .select({
      sameOwner: sql<boolean>`${achievementJudgmentExchanges.judgmentId} = ${input.judgmentId}::uuid`,
      sameReserve: sql<boolean>`${achievementJudgmentExchanges.reserve} = ${JSON.stringify(input.reserve)}::jsonb`,
      released: sql<boolean>`${achievementJudgmentExchanges.releasedAt} IS NOT NULL`,
    })
    .from(achievementJudgmentExchanges)
    .where(eq(achievementJudgmentExchanges.exchangeId, input.exchangeId))
    .limit(1);
  return row ? { kind: "row", ...row } : { kind: "none" };
}

/**
 * Every write takes the exchange's lock first, as a session's ledger and the
 * judgment's usage report do, so an open, a report, a release, a cut and
 * the reconciler's pass of one exchange are ordered.
 */
export function createJudgmentExchangeLedger(
  db: Database,
): JudgmentExchangeLedger {
  return {
    open(input): Promise<JudgmentExchangeOpenResult> {
      return db.transaction(async (tx) => {
        await lockProviderExchange(tx, input.exchangeId);
        const standing = await standingOf(tx, input);
        if (standing.kind === "row") {
          if (!standing.sameOwner) return "conflict";
          if (standing.released) return "released";
          if (!standing.sameReserve) return "conflict";
          await tx
            .update(achievementJudgmentExchanges)
            .set({ leaseExpiresAt: fromDbNow(PROVIDER_EXCHANGE_LEASE_MS) })
            .where(
              eq(achievementJudgmentExchanges.exchangeId, input.exchangeId),
            );
          return "open";
        }
        if (standing.kind !== "none") return standing.kind;
        await tx.insert(achievementJudgmentExchanges).values({
          exchangeId: input.exchangeId,
          judgmentId: input.judgmentId,
          connectionId: sql`(
            SELECT ${workspaces.settings} -> 'achievement_judge' ->> 'connection_id'
            FROM ${workspaces} JOIN ${achievementJudgments}
              ON ${achievementJudgments.workspaceId} = ${workspaces.id}
            WHERE ${achievementJudgments.id} = ${input.judgmentId}::uuid)`,
          reserve: input.reserve,
          leaseExpiresAt: fromDbNow(PROVIDER_EXCHANGE_LEASE_MS),
        });
        return "created";
      });
    },

    release(input): Promise<JudgmentExchangeReleaseResult> {
      return db.transaction(async (tx) => {
        // An open still in flight lands after the mark and holds nothing.
        await lockProviderExchange(tx, input.exchangeId);
        const standing = await standingOf(tx, input);
        if (standing.kind === "row") {
          if (!standing.sameOwner) return "conflict";
          await tx
            .update(achievementJudgmentExchanges)
            .set({
              releasedAt: sql`COALESCE(${achievementJudgmentExchanges.releasedAt}, clock_timestamp())`,
            })
            .where(
              eq(achievementJudgmentExchanges.exchangeId, input.exchangeId),
            );
          return "released";
        }
        if (standing.kind !== "none") return standing.kind;
        await tx.insert(achievementJudgmentExchanges).values({
          exchangeId: input.exchangeId,
          judgmentId: input.judgmentId,
          reserve: input.reserve,
          leaseExpiresAt: fromDbNow(0),
          releasedAt: sql`clock_timestamp()`,
        });
        return "released";
      });
    },

    cut(input): Promise<JudgmentExchangeCutResult> {
      return db.transaction(async (tx) => {
        // Judged again: a report, a release, the pass or another cut that
        // came first decides, and this one charges nothing.
        await lockProviderExchange(tx, input.exchangeId);
        const standing = await standingOf(tx, input);
        if (standing.kind === "none") return { outcome: "gone" };
        if (standing.kind !== "row") return { outcome: standing.kind };
        if (!standing.sameOwner) return { outcome: "conflict" };
        if (standing.released) return { outcome: "released" };
        const [row] = await tx
          .select({ reserve: achievementJudgmentExchanges.reserve })
          .from(achievementJudgmentExchanges)
          .where(eq(achievementJudgmentExchanges.exchangeId, input.exchangeId))
          .for("update");
        if (row === undefined) return { outcome: "gone" };
        const settled = await settleEstimatedJudgmentIn(tx, {
          exchangeId: input.exchangeId,
          judgmentId: input.judgmentId,
          reserve: row.reserve,
        });
        switch (settled.outcome) {
          case "recorded":
            return { outcome: "estimated", costUsd: settled.line.costUsd };
          case "replayed":
            return { outcome: "settled" };
          default:
            return { outcome: settled.outcome };
        }
      });
    },
  };
}

type OpenJudgmentExchange = {
  exchangeId: string;
  judgmentId: string;
  reserve: ProviderUsage;
};

/**
 * Rows no report settled, not released, past their lease: the oldest lease
 * first, at most `limit`. With `exchangeId`, that row alone, locked unless
 * another transaction holds it, for a caller that judges it again under the
 * exchange's lock.
 */
async function expiredJudgmentExchanges(
  db: Database,
  input: { limit: number; exchangeId?: string },
): Promise<OpenJudgmentExchange[]> {
  const query = db
    .select({
      exchangeId: achievementJudgmentExchanges.exchangeId,
      judgmentId: achievementJudgmentExchanges.judgmentId,
      reserve: achievementJudgmentExchanges.reserve,
    })
    .from(achievementJudgmentExchanges)
    .where(
      and(
        isNull(achievementJudgmentExchanges.releasedAt),
        sql`${achievementJudgmentExchanges.leaseExpiresAt} < clock_timestamp()`,
        sql`NOT EXISTS (
          SELECT 1 FROM ${achievementJudgmentUsage}
          WHERE ${achievementJudgmentUsage.exchangeId} = ${achievementJudgmentExchanges.exchangeId})`,
        input.exchangeId === undefined
          ? undefined
          : eq(achievementJudgmentExchanges.exchangeId, input.exchangeId),
      ),
    )
    .orderBy(achievementJudgmentExchanges.leaseExpiresAt)
    .limit(input.limit);
  return input.exchangeId === undefined
    ? query
    : query.for("update", { skipLocked: true });
}

/**
 * The reconciler's pass. Settles, at most `limit`, the judgment calls whose
 * lease ran out with no report, each in a transaction of its own and as a
 * report would be: at endedAttemptSettlement's estimate of the reserve the
 * open stored, priced as a judgment call, counted among the judgment's
 * calls and its estimated_calls. A judgment call ends within seconds and its
 * report is retried for about a minute, well inside the lease, so a row past
 * it will not be reported. Judged again under the exchange's lock, so a
 * report or another pass that came meanwhile settles it once; a report
 * after this one is refused as a conflict and adds nothing. Then deletes
 * rows released more than PROVIDER_EXCHANGE_KEEP_DAYS ago, and as long past
 * their lease those another judgment's report left. A dry run says
 * what would be settled and changes nothing.
 */
export async function settleExpiredJudgmentExchanges(
  db: Database,
  input: {
    limit: number;
    dryRun: boolean;
    /** Called for each line once its transaction committed (or would). */
    onSettled?: (line: JudgmentSettledLine) => void;
  },
): Promise<{ settled: JudgmentSettledLine[]; deleted: number }> {
  const rows = await expiredJudgmentExchanges(db, { limit: input.limit });
  const settled: JudgmentSettledLine[] = [];
  for (const row of rows) {
    const line = input.dryRun
      ? lineOf(row, estimateOf(row.reserve))
      : await db.transaction(async (tx) => {
          await lockProviderExchange(tx, row.exchangeId);
          const [still] = await expiredJudgmentExchanges(tx, {
            limit: 1,
            exchangeId: row.exchangeId,
          });
          if (still === undefined) return null;
          const recorded = await settleEstimatedJudgmentIn(tx, still);
          return recorded.outcome === "recorded" ? recorded.line : null;
        });
    if (line === null) continue;
    settled.push(line);
    input.onSettled?.(line);
  }
  // A row whose exchange another judgment's report settled is never settled:
  // the id's usage row is taken, which only a bug or a forged id brings
  // about. It is kept as long as a released row, for an operator to see.
  const keptSince = sql`clock_timestamp() - make_interval(days => ${PROVIDER_EXCHANGE_KEEP_DAYS}::int)`;
  const old = sql`(${achievementJudgmentExchanges.releasedAt} < ${keptSince}
    OR (${achievementJudgmentExchanges.leaseExpiresAt} < ${keptSince}
      AND EXISTS (
        SELECT 1 FROM ${achievementJudgmentUsage}
        WHERE ${achievementJudgmentUsage.exchangeId} = ${achievementJudgmentExchanges.exchangeId}
          AND ${achievementJudgmentUsage.judgmentId} <> ${achievementJudgmentExchanges.judgmentId})))`;
  const oldIds = sql`
    SELECT ${achievementJudgmentExchanges.exchangeId}
    FROM ${achievementJudgmentExchanges}
    WHERE ${old}
    ORDER BY COALESCE(${achievementJudgmentExchanges.releasedAt}, ${achievementJudgmentExchanges.leaseExpiresAt})
    LIMIT ${input.limit}`;
  const deleted = input.dryRun
    ? rowsOf(await db.execute(oldIds)).length
    : (
        await db
          .delete(achievementJudgmentExchanges)
          .where(
            // ARRAY() runs the pick once, as provider exchanges' pass does.
            sql`${achievementJudgmentExchanges.exchangeId} = ANY(ARRAY(${oldIds} FOR UPDATE SKIP LOCKED)) AND ${old}`,
          )
          .returning({ exchangeId: achievementJudgmentExchanges.exchangeId })
      ).length;
  return { settled, deleted };
}

function estimateOf(reserve: ProviderUsage) {
  const usage = endedAttemptSettlement(reserve);
  return { usage, priced: priceJudgmentUsage(usage) };
}

function lineOf(
  row: OpenJudgmentExchange,
  { usage, priced }: ReturnType<typeof estimateOf>,
  costUsd = priced.costUsd,
): JudgmentSettledLine {
  return {
    exchangeId: row.exchangeId,
    judgmentId: row.judgmentId,
    model: usage.model,
    inputTokens: usage.inputTokens,
    costUsd,
    pricedBy: priced.pricedBy,
  };
}

// In the caller's transaction, under the exchange's lock, once the caller
// judged the row still open and unreported.
async function settleEstimatedJudgmentIn(
  tx: Database,
  row: OpenJudgmentExchange,
): Promise<
  | { outcome: "recorded"; line: JudgmentSettledLine }
  | { outcome: "replayed" | "conflict" | "unknown_judgment" }
> {
  const estimate = estimateOf(row.reserve);
  const recorded = await recordJudgmentUsageIn(tx, {
    exchangeId: row.exchangeId,
    judgmentId: row.judgmentId,
    inputTokens: estimate.usage.inputTokens,
    costUsd: estimate.priced.costUsd,
    estimated: true,
  });
  if (recorded.outcome !== "recorded") return { outcome: recorded.outcome };
  return {
    outcome: "recorded",
    line: lineOf(row, estimate, recorded.costUsd),
  };
}
