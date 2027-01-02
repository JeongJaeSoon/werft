import {
  type BudgetAccountId,
  conversationCallIdSchema,
} from "@werft-ai/contracts";
import {
  chargeSettledUsage,
  endedAttemptSettlement,
  meteredCallUsage,
  reservationTokens,
} from "@werft-ai/platform";
import { and, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  budgetAccounts,
  budgetReservations,
  conversationCalls,
  providerExchanges,
  sessions,
  turns,
} from "../schema.ts";
import { leftUnknown, UNSETTLED_TURN_STATUSES } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  conversationCallOf,
  lockBudgetCall,
  spentIncrease,
  toStoredCost,
  type UnknownBudgetCallKind,
  writeBudgetCallReceipt,
} from "./budget-accounts.ts";
import { connectionRatesColumn } from "./budget-turn-call.ts";
import {
  connectionNetworkColumns,
  lockProviderExchange,
  networkOf,
  PROVIDER_EXCHANGE_LEASE_MS,
} from "./provider-exchanges.ts";

const unknownHeld = and(
  eq(budgetReservations.state, "reserved"),
  isNotNull(budgetReservations.unknownAt),
);

/**
 * The longest a provider call can run, from its open (a session's) or its
 * start (a conversation call's). Past it, a call whose turn ended cannot still
 * be streaming: nothing the reconciler waits for can come but a late report.
 */
export const PROVIDER_CALL_MAX_MS = 3_600_000;

/**
 * How long a call's end may stay unknown. Past it the call is settled whatever
 * its turn says, so no hold waits for a person.
 */
export const BUDGET_UNKNOWN_MAX_MS = 86_400_000;

// A session turn that ended without completing.
const ENDED_SESSION_TURN = ["cancelled", "failed"] as const;

/**
 * How far a turn's times (the API's clock) may be from a call's open (the
 * database's) and still be taken for the call's turn.
 */
export const TURN_CLOCK_MARGIN_MS = 300_000;

/** What the settle takes from the domains above the budget's. */
export type DeadUnknownBudgetParts = {
  conversationTurnEnded: (turnId: SQL) => SQL;
  /**
   * Settles a session's call at `costUsd` as a report would, its usage row
   * marked estimated; false when no open row of the call is left.
   */
  settleSessionCall: (
    tx: Database,
    call: { exchangeId: string; costUsd: number },
  ) => Promise<boolean>;
};

const listOf = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  );

// The classes whose issue sized the call to its one request: max_request_bytes
// are the bytes the proxy let through. Only an m2 call can name a turn
// (conversation_calls_conversation_turn_check), so these name none.
const sizedCall = sql`${conversationCalls.callClass} IN (${listOf(["m1", "summary"])})`;

// Reservations of unknown end whose call can no longer run: any of them once
// its end has been unknown for BUDGET_UNKNOWN_MAX_MS; sooner, one whose turn
// ended (cancelled or failed for a session's, or of unknown outcome once the
// session is closed; any end for a conversation turn's), whose lease ran out,
// and PROVIDER_CALL_MAX_MS passed. A session call names no turn, and its turns'
// times are the API's clock: so no turn of its attempt may be open or of
// unknown outcome, and every turn of the attempt within TURN_CLOCK_MARGIN_MS of
// the call's open must be cancelled or failed. A conversation call of no turn ends with its caller's wait; one of a sized
// class is settled as a turn's is, once lease and PROVIDER_CALL_MAX_MS passed.
function deadUnknownCandidates(
  parts: DeadUnknownBudgetParts,
  limit: number,
  callId?: string,
) {
  const callMaxPast = fromDbNow(-PROVIDER_CALL_MAX_MS);
  const ofAttempt = sql`${turns.sessionId} = ${providerExchanges.sessionId} AND ${turns.attemptId} = ${providerExchanges.attemptId}`;
  const margin = sql`${TURN_CLOCK_MARGIN_MS}::double precision * interval '1 millisecond'`;
  const aroundOpen = sql`${turns.startedAt} <= ${providerExchanges.openedAt} + ${margin} AND (${turns.endedAt} IS NULL OR ${turns.endedAt} >= ${providerExchanges.openedAt} - ${margin})`;
  // Of unknown outcome on a closed session, or one that went on without it:
  // no one decides it any more.
  const cutByClose = sql`(${turns.status} = 'outcome_unknown' AND (${leftUnknown('"turns"')} OR EXISTS (
    SELECT 1 FROM ${sessions}
    WHERE ${sessions.id} = ${turns.sessionId} AND ${sessions.admissionState} = 'closed')))`;
  const sessionCallDead = sql`EXISTS (
    SELECT 1 FROM ${providerExchanges}
    WHERE ${providerExchanges.exchangeId} = ${budgetReservations.callId}
      AND ${providerExchanges.releasedAt} IS NULL
      AND ${providerExchanges.leaseExpiresAt} < clock_timestamp()
      AND ${providerExchanges.openedAt} < ${callMaxPast}
      AND NOT EXISTS (
        SELECT 1 FROM ${turns}
        WHERE ${ofAttempt} AND NOT ${cutByClose}
          AND ${turns.status} IN (${listOf(UNSETTLED_TURN_STATUSES)}))
      AND EXISTS (SELECT 1 FROM ${turns} WHERE ${ofAttempt} AND ${aroundOpen})
      AND NOT EXISTS (
        SELECT 1 FROM ${turns}
        WHERE ${ofAttempt} AND ${aroundOpen} AND NOT ${cutByClose}
          AND ${turns.status} NOT IN (${listOf(ENDED_SESSION_TURN)})))`;
  const conversationCallDead = sql`EXISTS (
    SELECT 1 FROM ${conversationCalls}
    WHERE ${conversationCallOf}
      -- Timed out: a turn's call its lease's end took out of flight.
      AND ${conversationCalls.state} IN ('in_flight', 'timed_out')
      AND ${conversationCalls.unknownAt} IS NOT NULL
      AND ${conversationCalls.startedAt} < ${fromDbNow(-PROVIDER_EXCHANGE_LEASE_MS)}
      AND ${conversationCalls.startedAt} < ${callMaxPast}
      AND (${parts.conversationTurnEnded(sql`${conversationCalls.conversationTurnId}`)}
        OR ${sizedCall}))`;
  return sql`
    SELECT ${budgetReservations.callId} AS call_id FROM ${budgetReservations}
    WHERE ${unknownHeld}
      AND (${budgetReservations.unknownAt} < ${fromDbNow(-BUDGET_UNKNOWN_MAX_MS)}
        OR ${sessionCallDead} OR ${conversationCallDead})
      ${callId === undefined ? sql`` : sql`AND ${budgetReservations.callId} = ${callId}`}
    ORDER BY ${budgetReservations.unknownAt}, ${budgetReservations.callId}
    LIMIT ${limit}`;
}

/** One reservation the reconciler settled as estimated. */
export type EstimatedBudgetLine = {
  callId: string;
  callKind: UnknownBudgetCallKind;
  accountId: BudgetAccountId | null;
  charged: { costUsd: number; tokens: number };
  receiptId: string | null;
};

/**
 * Settles each reservation of unknown end whose call can no longer run
 * (deadUnknownCandidates), at most `limit`, each in a transaction of its own:
 * charged at deadChargeOf's amount, with a `resolve_unknown_budget` receipt. A
 * late report then adds its difference as an adjustment. A dry run says what
 * would be settled and changes nothing.
 */
export async function settleDeadUnknownBudgetWith(
  db: Database,
  parts: DeadUnknownBudgetParts,
  input: {
    limit: number;
    dryRun: boolean;
    /** Called for each line once its transaction committed (or would). */
    onSettled?: (line: EstimatedBudgetLine) => void;
    /** Runs in the transaction of each call it takes out of flight. */
    unknownEnded?: (tx: Database) => Promise<void>;
  },
): Promise<EstimatedBudgetLine[]> {
  const ids = rowsOf<{ call_id: string }>(
    await db.execute(deadUnknownCandidates(parts, input.limit)),
  ).map((row) => row.call_id);
  if (input.dryRun) {
    const held =
      ids.length === 0
        ? []
        : await db
            .select({
              callId: budgetReservations.callId,
              accountId: budgetReservations.accountId,
              costUsd: budgetReservations.costUsd,
              tokens: budgetReservations.tokens,
              unmetered: budgetReservations.unmetered,
              callKind: sql<UnknownBudgetCallKind>`CASE
                WHEN ${conversationCalls.id} IS NOT NULL THEN 'conversation'
                WHEN ${providerExchanges.exchangeId} IS NOT NULL THEN 'session'
                ELSE 'unlinked' END`,
            })
            .from(budgetReservations)
            .leftJoin(conversationCalls, conversationCallOf)
            .leftJoin(
              providerExchanges,
              eq(providerExchanges.exchangeId, budgetReservations.callId),
            )
            .where(inArray(budgetReservations.callId, ids));
    const lines: EstimatedBudgetLine[] = [];
    for (const row of held) {
      lines.push({
        callId: row.callId,
        callKind: row.callKind,
        accountId: row.accountId,
        charged: await deadChargeOf(db, row),
        receiptId: null,
      });
    }
    for (const line of lines) input.onSettled?.(line);
    return lines;
  }
  const lines: EstimatedBudgetLine[] = [];
  for (const callId of ids) {
    const line = await db.transaction((tx) =>
      settleDeadOneIn(tx, parts, callId, input.unknownEnded),
    );
    if (!line) continue;
    lines.push(line);
    input.onSettled?.(line);
  }
  return lines;
}

/**
 * What the reconciler charges a reservation it settles: what it held; or, for
 * a sized call, what its request alone used, as for a call cut before its
 * answer (endedAttemptSettlement: a quarter of its bytes in, nothing out),
 * priced as its report would be.
 */
async function deadChargeOf(
  db: Database,
  row: { callId: string; costUsd: number; tokens: number; unmetered: boolean },
): Promise<{ costUsd: number; tokens: number }> {
  const connectionId = sql`${conversationCalls.connectionId}`;
  const [sized] = await db
    .select({
      model: conversationCalls.model,
      maxTokens: conversationCalls.maxTokens,
      maxRequestBytes: conversationCalls.maxRequestBytes,
      ...connectionNetworkColumns(connectionId),
      rates: connectionRatesColumn(connectionId),
    })
    .from(budgetReservations)
    .innerJoin(conversationCalls, conversationCallOf)
    .where(and(eq(budgetReservations.callId, row.callId), sizedCall));
  if (!sized) return { costUsd: row.costUsd, tokens: row.tokens };
  const usage = endedAttemptSettlement(meteredCallUsage(sized));
  const priced = chargeSettledUsage(usage, {
    unmetered: row.unmetered,
    network: networkOf(sized),
    requestModel: sized.model,
    rates: sized.rates,
  });
  return {
    costUsd: toStoredCost(priced.convertedUsd ?? priced.costUsd),
    tokens: reservationTokens(usage),
  };
}

// Judged again under the exchange's lock, which every report takes first, so
// a report that came meanwhile settles the call once. Then, as every writer of
// a budgeted call: the session's rows or the conversation call's, the
// reservation, the account last.
async function settleDeadOneIn(
  tx: Database,
  parts: DeadUnknownBudgetParts,
  callId: string,
  unknownEnded: ((tx: Database) => Promise<void>) | undefined,
): Promise<EstimatedBudgetLine | null> {
  await lockProviderExchange(tx, callId);
  const [row] = await tx
    .select()
    .from(budgetReservations)
    .where(
      sql`${budgetReservations.callId} IN (${deadUnknownCandidates(parts, 1, callId)})`,
    );
  if (!row) return null;
  const charged = await deadChargeOf(tx, row);
  const settled = await parts.settleSessionCall(tx, {
    exchangeId: callId,
    costUsd: charged.costUsd,
  });
  if (!settled && !(await closeUnknownIn(tx, callId, charged, unknownEnded))) {
    return null;
  }
  const { callKind, receiptId } = await writeBudgetCallReceipt(
    tx,
    "resolve_unknown_budget",
    row,
    {
      resolution: "estimated",
      reason: null,
      held_cost_usd: row.costUsd,
      held_tokens: row.tokens,
      charged_cost_usd: charged.costUsd,
      charged_tokens: charged.tokens,
      unknown_at: row.unknownAt?.toISOString() ?? null,
      run_id: null,
      by: "reconciler",
    },
  );
  return { callId, callKind, accountId: row.accountId, charged, receiptId };
}

/**
 * Closes a reservation no usage row can carry the charge of: a conversation
 * call in flight or timed out becomes `resolved` with it, the hold comes off
 * its account and `charged` goes on. False when it ended meanwhile.
 */
async function closeUnknownIn(
  tx: Database,
  callId: string,
  charged: { costUsd: number; tokens: number },
  unknownEnded: ((tx: Database) => Promise<void>) | undefined,
): Promise<boolean> {
  await lockBudgetCall(tx, callId);
  const conversationCallId = conversationCallIdSchema.safeParse(callId);
  const [call] = conversationCallId.success
    ? await tx
        .select({ id: conversationCalls.id, state: conversationCalls.state })
        .from(conversationCalls)
        .where(eq(conversationCalls.id, conversationCallId.data))
        .for("update")
    : [];
  const [row] = await tx
    .update(budgetReservations)
    .set({
      state: "resolved",
      resolution: "estimated",
      settledCostUsd: charged.costUsd,
      settledTokens: charged.tokens,
      endedAt: DB_NOW,
    })
    .where(and(eq(budgetReservations.callId, callId), unknownHeld))
    .returning();
  if (!row) return false;
  if (call?.state === "in_flight" || call?.state === "timed_out") {
    await tx
      .update(conversationCalls)
      .set({ state: "resolved", endedAt: DB_NOW })
      .where(eq(conversationCalls.id, call.id));
    if (call.state === "in_flight") await unknownEnded?.(tx);
  }
  if (row.accountId !== null) {
    await tx
      .update(budgetAccounts)
      .set({
        reservedCostUsd: sql`${budgetAccounts.reservedCostUsd} - ${row.costUsd}`,
        reservedTokens: sql`${budgetAccounts.reservedTokens} - ${row.tokens}`,
        ...spentIncrease(row, charged),
      })
      .where(eq(budgetAccounts.id, row.accountId));
  }
  return true;
}
