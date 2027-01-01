import { randomUUID } from "node:crypto";
import {
  type BudgetAccountId,
  type BudgetAccountKind,
  type ReceiptOperation,
  TURN_MAX_REQUEST_BYTES,
  TURN_MAX_TOKENS,
} from "@werft-ai/contracts";
import {
  type AgentBudgetRead,
  admitsBudgetReserve,
  agentBudgetOf,
  assertBudgetAmount,
  type BudgetActual,
  type BudgetAmount,
  type BudgetLimit,
  type BudgetOwner,
  type BudgetReleaseResult,
  type BudgetReserveInput,
  type BudgetReserveResult,
  type BudgetSettleResult,
  budgetAlertLines,
  budgetLeftUsd,
  budgetRefusalReason,
  type ModelRateBook,
  meteredCallReserve,
  reachesBudgetShare,
} from "@werft-ai/platform";
import {
  type AnyColumn,
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  type SQL,
  sql,
} from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import { readEach, rowsOfEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import {
  budgetAccounts,
  budgetAdjustments,
  budgetLimits,
  budgetReservations,
  conversationCalls,
  providerUsage,
} from "../schema.ts";
import { insertUnlinkedReceipt } from "../sessions/index.ts";
import {
  endAgentBudgetStopIn,
  recordAgentBudgetAlertsIn,
  stoppedShort,
} from "./budget-alerts.ts";
import { budgetDay, budgetMonthRow, budgetMonthStart } from "./budget-month.ts";

/** Whose budget a limit row is: an agent's. */
export type BudgetLimitTarget = Extract<BudgetOwner, { kind: "agent" }>;

const agentLimitIs = (workspaceId: string, target: BudgetLimitTarget) =>
  and(
    eq(budgetLimits.workspaceId, workspaceId),
    eq(budgetLimits.subject, "agent"),
    eq(budgetLimits.subjectId, target.agentId),
  );

// Never null on an agent's row (budget_limits_agent_cost_check).
const agentCostUsd = sql`${budgetLimits.costUsd}`.mapWith(budgetLimits.costUsd);

/** Sets an agent's limit row. */
export async function saveBudgetLimit(
  db: Database,
  workspaceId: string,
  target: BudgetLimitTarget,
  limit: BudgetLimit,
): Promise<void> {
  assertBudgetAmount({ costUsd: limit.costUsd, tokens: 0 });
  await db.execute(sql`
    INSERT INTO ${budgetLimits} (workspace_id, subject, subject_id, cost_usd, updated_at)
    VALUES (${workspaceId}, 'agent', ${target.agentId}, ${limit.costUsd}, ${DB_NOW})
    ON CONFLICT (workspace_id, subject, subject_id)
    DO UPDATE SET cost_usd = excluded.cost_usd, updated_at = excluded.updated_at`);
}

/**
 * An agent's limit row and its revision, null when there is none. The
 * revision is updated_at in epoch microseconds: a Date would cut it to
 * milliseconds.
 */
export const budgetLimitRowOf = readEach(
  async (
    db,
    asked: [workspaceId: string, target: BudgetLimitTarget][],
  ): Promise<({ limit: BudgetLimit; revision: string } | null)[]> => {
    const rows = await db
      .select({
        workspaceId: budgetLimits.workspaceId,
        agentId: budgetLimits.subjectId,
        costUsd: agentCostUsd,
        revision: sql<string>`(extract(epoch from ${budgetLimits.updatedAt}) * 1000000)::bigint::text`,
      })
      .from(budgetLimits)
      .where(
        and(
          inArray(
            budgetLimits.workspaceId,
            asked.map(([workspace]) => workspace),
          ),
          eq(budgetLimits.subject, "agent"),
          inArray(
            budgetLimits.subjectId,
            asked.map(([, { agentId }]) => agentId),
          ),
        ),
      );
    return asked.map(([workspaceId, { agentId }]) => {
      const row = rows.find(
        (one) =>
          one.workspaceId === workspaceId.toLowerCase() &&
          one.agentId === agentId.toLowerCase(),
      );
      return row
        ? { limit: { costUsd: row.costUsd }, revision: row.revision }
        : null;
    });
  },
);

/**
 * Whether an agent's budget is 0, so nothing of it starts for anyone. A save
 * locks the agent's row, so a caller holding that row reads the last one.
 */
export async function agentBudgetIsZero(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<boolean> {
  const limit = await budgetLimitOf(db, workspaceId, {
    kind: "agent",
    agentId,
  });
  return limit?.costUsd === 0;
}

/**
 * Whether an agent's budget is 0 or this month's charges reached it, so not
 * even a person's work goes on. What calls in flight hold is not counted:
 * they are the very turn that asks.
 */
export async function agentBudgetSpent(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<boolean> {
  const owner = { kind: "agent" as const, agentId };
  const limit = await budgetLimitOf(db, workspaceId, owner);
  const columns = ownerColumns(owner);
  const [spent] = await db
    .select({
      costUsd: budgetAccounts.spentCostUsd,
      tokens: budgetAccounts.spentTokens,
    })
    .from(budgetAccounts)
    .where(
      and(
        eq(budgetAccounts.workspaceId, workspaceId),
        eq(budgetAccounts.ownerKind, columns.ownerKind),
        eq(budgetAccounts.ownerId, columns.ownerId),
        sql`${budgetAccounts.periodStart} = ${periodStartNow}::date`,
      ),
    );
  const none = { costUsd: 0, tokens: 0 };
  return !admitsBudgetReserve({
    rootKind: "user",
    limit,
    held: { spent: spent ?? none, reserved: none },
    reserve: none,
  });
}

/**
 * The limit an owner's account is held to; null is none, which an agent's
 * never is.
 */
export async function budgetLimitOf(
  db: Database,
  workspaceId: string,
  owner: BudgetOwner,
): Promise<BudgetLimit | null> {
  switch (owner.kind) {
    // Only read back from a reservation made before agents had accounts; no
    // limit row holds it.
    case "user":
    case "team":
      return null;
    case "agent": {
      const [row] = await db
        .select({ costUsd: agentCostUsd })
        .from(budgetLimits)
        .where(agentLimitIs(workspaceId, owner));
      return agentBudgetOf(row ?? null);
    }
  }
  throw new Error(
    `budget limit of unknown subject: ${(owner as BudgetOwner).kind}`,
  );
}

// The month an account period covers, in the installation's budget zone.
const periodStartNow = budgetMonthStart(DB_NOW);

// Read once per reserve so the insert and the lock name the same month
// across a boundary.
async function currentPeriodStart(tx: Database): Promise<string> {
  const [row] = await tx
    .select({ start: periodStartNow })
    .from(sql`(SELECT 1) AS one`);
  if (!row) throw new Error("clock_timestamp() unreadable");
  return row.start;
}

// The scale of the cost columns, so a replay compares what was stored.
export const toStoredCost = (costUsd: number) =>
  Math.round(costUsd * 1e6) / 1e6;

/** An agent's limit as a store that turns one on saves it. */
export const savedBudget = { stored: toStoredCost, save: saveBudgetLimit };

/**
 * What an agent's budget read says of the model it runs on, none before it
 * has one. `rates` are the operator's on the model's connection.
 */
export function modelPriceOf(
  model: string | null,
  rates: ModelRateBook | null,
): Pick<AgentBudgetRead, "unpricedModel" | "turnCallUsd"> {
  if (model === null) return { unpricedModel: null, turnCallUsd: null };
  const { costUsd, pricedBy } = meteredCallReserve(
    {
      model,
      maxTokens: TURN_MAX_TOKENS,
      maxRequestBytes: TURN_MAX_REQUEST_BYTES,
    },
    rates ?? undefined,
  );
  return pricedBy === "unknown"
    ? { unpricedModel: model, turnCallUsd: null }
    : { unpricedModel: null, turnCallUsd: costUsd };
}

function ownerColumns(owner: BudgetOwner): {
  ownerKind: BudgetAccountKind;
  ownerId: string;
} {
  switch (owner.kind) {
    case "user":
      return { ownerKind: "user", ownerId: owner.userId };
    case "team":
      return { ownerKind: "team", ownerId: owner.teamId };
    case "agent":
      return { ownerKind: "agent", ownerId: owner.agentId };
  }
  throw new Error(
    `budget account of unknown owner kind: ${(owner as BudgetOwner).kind}`,
  );
}

/** This month's account row of an owner, made if missing, locked. */
async function lockCurrentAccount(
  tx: Database,
  workspaceId: string,
  owner: BudgetOwner,
) {
  const columns = ownerColumns(owner);
  const periodStart = await currentPeriodStart(tx);
  await tx
    .insert(budgetAccounts)
    .values({
      id: crypto.randomUUID() as BudgetAccountId,
      workspaceId,
      ...columns,
      periodStart,
    })
    .onConflictDoNothing();
  const [account] = await tx
    .select()
    .from(budgetAccounts)
    .where(
      and(
        eq(budgetAccounts.workspaceId, workspaceId),
        eq(budgetAccounts.ownerKind, columns.ownerKind),
        eq(budgetAccounts.ownerId, columns.ownerId),
        eq(budgetAccounts.periodStart, periodStart),
      ),
    )
    .for("update");
  if (!account) throw new Error("budget account row missing after insert");
  return account;
}

/**
 * The first key of the two-key advisory lock every reserve, settle and
 * release of one call takes first, before any row lock: so the three of one
 * call run one after the other, and each takes the account row after it.
 * Apart from the provider exchange ledger's spaces (provider-exchanges.ts).
 */
export const BUDGET_CALL_LOCK_SPACE = 1_380_271_444;

export async function lockBudgetCall(
  tx: Database,
  callId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(${BUDGET_CALL_LOCK_SPACE}::int, hashtext(${callId}))`,
  );
}
/** The same reserve again, or another under its id; null when none. */
async function replayOf(
  tx: Database,
  input: BudgetReserveInput,
  costUsd: number,
): Promise<BudgetReserveResult | null> {
  const [row] = await tx
    .select({
      reservation: budgetReservations,
      ownerKind: budgetAccounts.ownerKind,
      ownerId: budgetAccounts.ownerId,
    })
    .from(budgetReservations)
    .leftJoin(
      budgetAccounts,
      eq(budgetAccounts.id, budgetReservations.accountId),
    )
    .where(eq(budgetReservations.callId, input.callId));
  if (!row) return null;
  const owner = input.choice.owner;
  const sameOwner =
    owner === null
      ? row.ownerKind === null
      : row.ownerKind === ownerColumns(owner).ownerKind &&
        row.ownerId === ownerColumns(owner).ownerId;
  const same =
    sameOwner &&
    row.reservation.workspaceId === input.workspaceId &&
    row.reservation.rootKind === input.choice.rootKind &&
    row.reservation.unmetered === input.unmetered &&
    row.reservation.costUsd === costUsd &&
    row.reservation.tokens === input.reserve.tokens;
  return same
    ? { outcome: "replayed", state: row.reservation.state }
    : { outcome: "conflict" };
}

const unknownHeldOn = (accountId: SQL) =>
  and(
    eq(budgetReservations.accountId, accountId),
    eq(budgetReservations.state, "reserved"),
    isNotNull(budgetReservations.unknownAt),
  );

/** What an account's reservations of unknown end hold (budget_reservations_unknown_idx). */
async function unknownHeldIn(
  tx: Database,
  accountId: BudgetAccountId | null,
): Promise<BudgetAmount> {
  const [held] =
    accountId === null
      ? []
      : await tx
          .select({
            costUsd:
              sql`coalesce(sum(${budgetReservations.costUsd}), 0)`.mapWith(
                Number,
              ),
            tokens: sql`coalesce(sum(${budgetReservations.tokens}), 0)`.mapWith(
              Number,
            ),
          })
          .from(budgetReservations)
          .where(unknownHeldOn(sql`${accountId}::uuid`));
  return held ?? { costUsd: 0, tokens: 0 };
}

/**
 * Whether a call like one this account held before, this month, still fits in
 * `leftUsd`: a refusal of a larger one then stops only its own work.
 */
async function smallerCallFits(
  tx: Database,
  accountId: BudgetAccountId,
  leftUsd: number | null,
): Promise<boolean> {
  if (leftUsd === null) return true;
  const [held] = await tx
    .select({ callId: budgetReservations.callId })
    .from(budgetReservations)
    .where(
      and(
        eq(budgetReservations.accountId, accountId),
        sql`${budgetReservations.costUsd} < ${leftUsd}`,
      ),
    )
    .limit(1);
  return held !== undefined;
}

/**
 * The reserve in a transaction the caller holds. Takes the call's lock, then
 * the account row: a caller may hold advisory locks of its own before it,
 * but no row lock an account's holder could be waiting on.
 *
 * `admitsUnknownPrice` is asked whatever the limit says, with the account's
 * row (null: none) locked, so two reserves of one account are judged by it
 * one after the other too; false refuses it with nothing held. Asked past a
 * refusal of the limit, it decides nothing but the refusal's `alsoBy`.
 */
export async function reserveBudgetIn(
  tx: Database,
  input: BudgetReserveInput,
  admitsUnknownPrice?: (accountId: BudgetAccountId | null) => Promise<boolean>,
): Promise<BudgetReserveResult> {
  assertBudgetAmount(input.reserve);
  const costUsd = toStoredCost(input.reserve.costUsd);
  const tokens = input.reserve.tokens;
  await lockBudgetCall(tx, input.callId);
  const replay = await replayOf(tx, input, costUsd);
  if (replay) return replay;
  const owner = input.choice.owner;
  // The account row's lock is what makes two reserves of one account
  // judge one after the other.
  const account =
    owner === null
      ? null
      : await lockCurrentAccount(tx, input.workspaceId, owner);
  const limit =
    owner === null ? null : await budgetLimitOf(tx, input.workspaceId, owner);
  const judged = {
    rootKind: input.choice.rootKind,
    limit,
    held: account && {
      spent: { costUsd: account.spentCostUsd, tokens: account.spentTokens },
      reserved: {
        costUsd: account.reservedCostUsd,
        tokens: account.reservedTokens,
      },
    },
  };
  const admitted = admitsBudgetReserve({
    ...judged,
    reserve: { costUsd, tokens },
  });
  const accountId = account?.id ?? null;
  const unknownPriceAdmits =
    admitsUnknownPrice === undefined || (await admitsUnknownPrice(accountId));
  // The lines of an agent's budget this reserve reached or stopped at.
  const alert = async (
    reserved: BudgetAmount,
    stoppedBy: Parameters<typeof budgetAlertLines>[0]["stoppedBy"],
  ) => {
    if (owner?.kind !== "agent" || account === null) return;
    await recordAgentBudgetAlertsIn(tx, {
      workspaceId: input.workspaceId,
      accountId: account.id,
      limitUsd: limit?.costUsd ?? 0,
      lines: budgetAlertLines({ ...judged, reserved, stoppedBy }),
    });
  };
  if (!admitted) {
    const unknownHeld = await unknownHeldIn(tx, accountId);
    const reason = budgetRefusalReason({
      ...judged,
      unknownHeld,
      reserve: { costUsd, tokens },
    });
    // What running calls hold comes back: the budget did not run out.
    if (account !== null && (reason === "spent" || reason === "reserve")) {
      const stands =
        reason === "spent" ||
        !(await smallerCallFits(
          tx,
          account.id,
          budgetLeftUsd({
            limit,
            held: judged.held && { ...judged.held, reserved: unknownHeld },
          }),
        ));
      await alert({ costUsd: 0, tokens: 0 }, stands ? reason : null);
    }
    const amounts = {
      reserveUsd: costUsd,
      spentUsd: account?.spentCostUsd ?? 0,
      heldUsd: account?.reservedCostUsd ?? 0,
      limitUsd: limit?.costUsd ?? null,
    };
    const limitBy =
      reason === "reserve" || reason === "held"
        ? // No amount to name: a model nothing prices reserves none.
          {
            reason,
            reserveCostUsd: costUsd > 0 ? costUsd : null,
            leftUsd: budgetLeftUsd(judged),
          }
        : { reason };
    return unknownPriceAdmits
      ? { outcome: "refused", accountId, limitBy, amounts }
      : {
          outcome: "refused",
          accountId,
          alsoBy: "unknown_price_tokens",
          limitBy,
          amounts,
        };
  }
  if (!unknownPriceAdmits) {
    return { outcome: "refused", accountId, by: "unknown_price_tokens" };
  }
  const inserted = await tx
    .insert(budgetReservations)
    .values({
      callId: input.callId,
      workspaceId: input.workspaceId,
      accountId,
      rootKind: input.choice.rootKind,
      unmetered: input.unmetered,
      costUsd,
      tokens,
    })
    .onConflictDoNothing()
    .returning({ callId: budgetReservations.callId });
  // Under the call's lock no other reserve of the id gets in.
  if (inserted.length === 0) return { outcome: "conflict" };
  if (account) {
    await tx
      .update(budgetAccounts)
      .set({
        reservedCostUsd: sql`${budgetAccounts.reservedCostUsd} + ${costUsd}`,
        reservedTokens: sql`${budgetAccounts.reservedTokens} + ${tokens}`,
      })
      .where(eq(budgetAccounts.id, account.id));
    if (owner?.kind === "agent") await endAgentBudgetStopIn(tx, account.id);
  }
  await alert({ costUsd, tokens }, null);
  return { outcome: "reserved", accountId, rootKind: input.choice.rootKind };
}

/**
 * What a reservation's charge adds to its account's spent. One no one bills
 * is added to the converted part too, so the two are told apart.
 */
export function spentIncrease(
  reservation: { unmetered: boolean },
  charged: BudgetAmount,
) {
  return {
    spentCostUsd: sql`${budgetAccounts.spentCostUsd} + ${charged.costUsd}`,
    spentTokens: sql`${budgetAccounts.spentTokens} + ${charged.tokens}`,
    ...(reservation.unmetered
      ? {
          spentConvertedUsd: sql`${budgetAccounts.spentConvertedUsd} + ${charged.costUsd}`,
        }
      : {}),
  };
}

/**
 * The settle in a transaction the caller holds, locked as reserveBudgetIn.
 * `corrects`: the first settlement was the reconciler's estimate or a cut's,
 * and this is what the call really used, so it is adjusted as a resolved one.
 */
export async function settleBudgetIn(
  tx: Database,
  input: {
    callId: string;
    actual: BudgetActual;
    corrects?: boolean | undefined;
  },
): Promise<BudgetSettleResult> {
  const { callId, actual } = input;
  assertBudgetAmount(actual);
  await lockBudgetCall(tx, callId);
  const [row] = await tx
    .select()
    .from(budgetReservations)
    .where(eq(budgetReservations.callId, callId))
    .for("update");
  if (!row) return "unknown";
  if (row.state === "settled" && !input.corrects) return "already_settled";
  const costUsd = toStoredCost(
    row.unmetered ? (actual.convertedUsd ?? 0) : actual.costUsd,
  );
  if (row.state === "resolved" || row.state === "settled") {
    return adjustChargedIn(tx, row, { costUsd, tokens: actual.tokens });
  }
  // A released reserve was already taken off; a call billed after its
  // release still spent what the settlement says. A reserved one whose end
  // was unknown is held all the same: a late report takes it off.
  const held = row.state === "reserved";
  await tx
    .update(budgetReservations)
    .set({
      state: "settled",
      settledCostUsd: costUsd,
      settledTokens: actual.tokens,
      endedAt: DB_NOW,
      unknownAt: null,
    })
    .where(eq(budgetReservations.callId, callId));
  if (row.accountId !== null) {
    await tx
      .update(budgetAccounts)
      .set({
        ...spentIncrease(row, { costUsd, tokens: actual.tokens }),
        ...(held
          ? {
              reservedCostUsd: sql`${budgetAccounts.reservedCostUsd} - ${row.costUsd}`,
              reservedTokens: sql`${budgetAccounts.reservedTokens} - ${row.tokens}`,
            }
          : {}),
      })
      .where(eq(budgetAccounts.id, row.accountId));
  }
  return "settled";
}

/** The release in a transaction the caller holds, locked as reserveBudgetIn. */
export async function releaseBudgetIn(
  tx: Database,
  callId: string,
): Promise<BudgetReleaseResult> {
  await lockBudgetCall(tx, callId);
  const [row] = await tx
    .select()
    .from(budgetReservations)
    .where(eq(budgetReservations.callId, callId))
    .for("update");
  if (!row) return "unknown";
  if (row.state === "settled") return "settled";
  if (row.state === "released") return "already_released";
  if (row.state === "resolved") return "resolved";
  await tx
    .update(budgetReservations)
    .set({ state: "released", endedAt: DB_NOW, unknownAt: null })
    .where(eq(budgetReservations.callId, callId));
  if (row.accountId !== null) {
    await tx
      .update(budgetAccounts)
      .set({
        reservedCostUsd: sql`${budgetAccounts.reservedCostUsd} - ${row.costUsd}`,
        reservedTokens: sql`${budgetAccounts.reservedTokens} - ${row.tokens}`,
      })
      .where(eq(budgetAccounts.id, row.accountId));
  }
  return "released";
}

/**
 * What a conversation call whose unknown end was closed cost, for a read
 * elsewhere that counts what its calls cost, as the budget counts it: its late
 * report (budget_adjustments, one row at most), else what the close charged.
 * `join` follows the read's FROM; `costUsd` is null for any other call, and
 * so is not `known`.
 */
export function closedCallCost(call: { id: SQL; state: SQL }): {
  join: SQL;
  costUsd: SQL;
  known: SQL;
} {
  // Read only for a closed call, by its key: no join over every reservation.
  const charged = sql`CASE WHEN ${call.state} IN ('resolved', 'timed_out') THEN (
    SELECT CASE WHEN closed.unmetered THEN 0 ELSE closed.settled_cost_usd END
    FROM ${budgetReservations} AS closed
    WHERE closed.call_id = ${call.id}::text AND closed.state = 'resolved') END`;
  const costUsd = sql`coalesce(late_report.reported_cost_usd, ${charged})`;
  return {
    join: sql`LEFT JOIN ${budgetAdjustments} AS late_report ON late_report.call_id = ${call.id}::text`,
    costUsd,
    known: sql`(${costUsd}) IS NOT NULL`,
  };
}

/**
 * A late report of a call already charged without one: the row stays as the
 * charge left it, and the report's difference from it is added once, keyed by
 * the call, to the spent of the account (and so the month) the reservation
 * was held on, with an `adjust_unknown_budget` receipt. Under the call's lock
 * and the row's.
 */
async function adjustChargedIn(
  tx: Database,
  row: typeof budgetReservations.$inferSelect,
  reported: BudgetAmount,
): Promise<"adjusted" | "already_adjusted"> {
  const adjustment = {
    costUsd: toStoredCost(reported.costUsd - (row.settledCostUsd ?? 0)),
    tokens: reported.tokens - (row.settledTokens ?? 0),
  };
  const [added] = await tx
    .insert(budgetAdjustments)
    .values({
      callId: row.callId,
      workspaceId: row.workspaceId,
      accountId: row.accountId,
      // What usage reads take as billed; `costUsd` is the budget's side.
      reportedCostUsd: row.unmetered ? 0 : reported.costUsd,
      reportedTokens: reported.tokens,
      ...adjustment,
    })
    .onConflictDoNothing()
    .returning({ callId: budgetAdjustments.callId });
  if (!added) return "already_adjusted";
  if (row.accountId !== null) {
    await tx
      .update(budgetAccounts)
      .set(spentIncrease(row, adjustment))
      .where(eq(budgetAccounts.id, row.accountId));
  }
  await writeBudgetCallReceipt(tx, "adjust_unknown_budget", row, {
    charged_cost_usd: row.settledCostUsd,
    charged_tokens: row.settledTokens,
    reported_cost_usd: reported.costUsd,
    reported_tokens: reported.tokens,
    difference_cost_usd: adjustment.costUsd,
    difference_tokens: adjustment.tokens,
  });
  return "adjusted";
}

/** Which ledger a reservation's call is on; unlinked when neither row is left. */
export type UnknownBudgetCallKind = "session" | "conversation" | "unlinked";

/**
 * The receipt of a change to one call's charge that no request made, in the
 * change's transaction: whose call it was, whose account, and `result`.
 */
export async function writeBudgetCallReceipt(
  tx: Database,
  operation: Extract<
    ReceiptOperation,
    "resolve_unknown_budget" | "adjust_unknown_budget"
  >,
  row: { callId: string; workspaceId: string },
  result: Record<string, unknown>,
): Promise<{ callKind: UnknownBudgetCallKind; receiptId: string }> {
  const [call] = await tx
    .select({
      accountId: budgetReservations.accountId,
      ownerKind: budgetAccounts.ownerKind,
      ownerId: budgetAccounts.ownerId,
      periodStart: budgetAccounts.periodStart,
      sessionId: providerUsage.sessionId,
      agentId: conversationCalls.agentId,
      conversationTurnId: conversationCalls.conversationTurnId,
    })
    .from(budgetReservations)
    .leftJoin(
      budgetAccounts,
      eq(budgetAccounts.id, budgetReservations.accountId),
    )
    .leftJoin(
      providerUsage,
      eq(providerUsage.exchangeId, budgetReservations.callId),
    )
    .leftJoin(conversationCalls, conversationCallOf)
    .where(eq(budgetReservations.callId, row.callId));
  if (!call) throw new Error(`no budget reservation of call ${row.callId}`);
  const callKind =
    call.agentId !== null
      ? "conversation"
      : call.sessionId !== null
        ? "session"
        : "unlinked";
  const receiptId = randomUUID();
  await insertUnlinkedReceipt(tx, {
    id: receiptId,
    ownerId: row.workspaceId,
    requestId: null,
    operation,
    // The account's owner, or the workspace for a call no account held.
    targetRef:
      call.ownerKind === "user"
        ? { user_id: call.ownerId, workspace_id: row.workspaceId }
        : {
            resource:
              call.ownerKind === null
                ? { kind: "workspace", id: row.workspaceId }
                : { kind: call.ownerKind, id: call.ownerId },
            workspace_id: row.workspaceId,
          },
    status: "succeeded",
    result: {
      call_id: row.callId,
      call_kind: callKind,
      session_id: call.sessionId,
      agent_id: call.agentId,
      conversation_turn_id: call.conversationTurnId,
      account_id: call.accountId,
      owner_kind: call.ownerKind,
      owner_id: call.ownerId,
      period_start: call.periodStart,
      ...result,
    },
    actor: null,
  });
  return { callKind, receiptId };
}

/**
 * Marks a reserved reservation's end unknown (`unknown_at`), or clears the
 * mark, under the call's lock taken here. No amount changes: an unknown end
 * stays held. False when the reservation is not reserved or already so.
 */
export async function markBudgetUnknownIn(
  tx: Database,
  callId: string,
  unknown: boolean,
): Promise<boolean> {
  await lockBudgetCall(tx, callId);
  const moved = await tx
    .update(budgetReservations)
    .set({ unknownAt: unknown ? DB_NOW : null })
    .where(
      and(
        eq(budgetReservations.callId, callId),
        eq(budgetReservations.state, "reserved"),
        unknown
          ? isNull(budgetReservations.unknownAt)
          : isNotNull(budgetReservations.unknownAt),
      ),
    )
    .returning({ callId: budgetReservations.callId });
  return moved.length > 0;
}

/** Reserved reservations of unknown end, summed per account (null: none). */
export type UnknownBudgetHeld = {
  accountId: BudgetAccountId | null;
  ownerKind: BudgetAccountKind | null;
  ownerId: string | null;
  count: number;
  costUsd: number;
  tokens: number;
};

/**
 * What unknown ends hold, for the reconciler's log: the `limit` accounts
 * holding the most, and the total over every account, so an account they
 * pile up on can be seen. Releasing them is not a0's.
 */
export async function unknownBudgetByAccount(
  db: Database,
  limit: number,
): Promise<{
  accounts: UnknownBudgetHeld[];
  total: {
    accountCount: number;
    count: number;
    costUsd: number;
    tokens: number;
  };
}> {
  const unknown = and(
    eq(budgetReservations.state, "reserved"),
    isNotNull(budgetReservations.unknownAt),
  );
  const [total] = await db
    .select({
      accountCount: sql<number>`count(DISTINCT coalesce(${budgetReservations.accountId}::text, ''))::int`,
      count: sql<number>`count(*)::int`,
      costUsd: sql<string>`coalesce(sum(${budgetReservations.costUsd}), 0)::text`,
      tokens: sql<string>`coalesce(sum(${budgetReservations.tokens}), 0)::text`,
    })
    .from(budgetReservations)
    .where(unknown);
  const rows = await db
    .select({
      accountId: budgetReservations.accountId,
      ownerKind: budgetAccounts.ownerKind,
      ownerId: budgetAccounts.ownerId,
      count: sql<number>`count(*)::int`,
      costUsd: sql<string>`sum(${budgetReservations.costUsd})::text`,
      tokens: sql<string>`sum(${budgetReservations.tokens})::text`,
    })
    .from(budgetReservations)
    .leftJoin(
      budgetAccounts,
      eq(budgetAccounts.id, budgetReservations.accountId),
    )
    .where(unknown)
    .groupBy(
      budgetReservations.accountId,
      budgetAccounts.ownerKind,
      budgetAccounts.ownerId,
    )
    .orderBy(sql`sum(${budgetReservations.costUsd}) DESC`)
    .limit(limit);
  return {
    accounts: rows.map((row) => ({
      ...row,
      costUsd: Number(row.costUsd),
      tokens: Number(row.tokens),
    })),
    total: {
      accountCount: total?.accountCount ?? 0,
      count: total?.count ?? 0,
      costUsd: Number(total?.costUsd ?? 0),
      tokens: Number(total?.tokens ?? 0),
    },
  };
}

/** What an account's month spent and holds, in dollars or in tokens. */
type BudgetPartUsage = { spent: number; reserved: number };

/** An owner's account this month, as the reserve reads it. */
export type BudgetUsage = {
  periodStart: string;
  /** The budget time zone that cut this month. */
  timeZone: string;
  /** Charged calls whose amount is still an estimate. */
  estimatedCallCount: number;
  /** The part of the dollars spent no provider bills, at list price. */
  convertedCostUsd: number;
  /** Any agent of the workspace has such a part this month. */
  convertedInWorkspace: boolean;
  costUsd: BudgetPartUsage & {
    /** No call gets through now, nor once the running ones end. */
    stopped: boolean;
    /** Stopped with some of it left: no call fits in that. */
    short: boolean;
  };
  tokens: BudgetPartUsage;
};

const UUID =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

// A conversation call's id is a uuid and a session call's is its exchange id,
// which need not be: the cast is guarded so a text id never reaches it.
export const conversationCallOf = sql`${conversationCalls.id} = CASE WHEN ${budgetReservations.callId} ~ ${UUID} THEN ${budgetReservations.callId}::uuid END`;

// A call charged from an estimate: settled by the reconciler at what it held
// with no late report since, or recorded from a usage its answer left out.
const chargedFromEstimate = (usageEstimated: EstimatedUsageOf) => sql`(
  (${budgetReservations.resolution} = 'estimated' AND NOT EXISTS (
    SELECT 1 FROM ${budgetAdjustments}
    WHERE ${budgetAdjustments.callId} = ${budgetReservations.callId}))
  OR ${usageEstimated(budgetReservations.callId)}
  OR EXISTS (
    SELECT 1 FROM ${conversationCalls}
    WHERE ${conversationCallOf}
      AND (${conversationCalls.usage} ->> 'estimated')::boolean))`;

/**
 * Whether a session call's recorded usage was an estimate. Its table belongs
 * to sessions, which imports this folder, so the caller passes sessions'
 * entrance in.
 */
export type EstimatedUsageOf = (callId: AnyColumn) => SQL;

/**
 * What an owner's account of this month has spent and holds, read from its
 * row (none yet: nothing), the month cut as a reserve cuts it. It is the one
 * place that says whether the agent is stopped: what it spent, calls of
 * unknown end included, comes to the limit, or no call fits in what is left.
 */
export async function budgetUsageOf(
  db: Database,
  workspaceId: string,
  owner: BudgetOwner,
  limit: BudgetLimit,
  usageEstimated: EstimatedUsageOf,
): Promise<BudgetUsage> {
  const { ownerKind, ownerId } = ownerColumns(owner);
  const row = await accountNow(
    db,
    workspaceId,
    ownerKind,
    ownerId,
    usageEstimated,
  );
  if (!row) throw new Error("clock_timestamp() unreadable");
  const held = {
    spent: { costUsd: row.spentCostUsd ?? 0, tokens: row.spentTokens ?? 0 },
    reserved: {
      costUsd: row.reservedCostUsd ?? 0,
      tokens: row.reservedTokens ?? 0,
    },
  };
  const spent = reachesBudgetShare({
    limit,
    held: { ...held, reserved: { costUsd: row.unknownHeld ?? 0, tokens: 0 } },
    reserve: { costUsd: 0, tokens: 0 },
    percent: 100,
  });
  const short = !spent && row.stoppedShort === true;
  return {
    periodStart: row.periodStart,
    timeZone: row.timeZone,
    estimatedCallCount: row.estimated ?? 0,
    convertedCostUsd: row.spentConvertedUsd ?? 0,
    convertedInWorkspace: row.convertedInWorkspace,
    costUsd: {
      spent: held.spent.costUsd,
      reserved: held.reserved.costUsd,
      stopped: spent || short,
      short,
    },
    tokens: { spent: held.spent.tokens, reserved: held.reserved.tokens },
  };
}

/** This month and the owner's account in it, all by one `usageEstimated`. */
const accountNow = readEach(
  async (
    db,
    asked: [
      workspaceId: string,
      ownerKind: BudgetAccountKind,
      ownerId: string,
      usageEstimated: EstimatedUsageOf,
    ][],
  ) => {
    const [, , , usageEstimated] = asked[0] as (typeof asked)[number];
    const rows = await db
      .select({
        at: sql<number>`asked.n::int`,
        periodStart: sql<string>`now_month.start`,
        timeZone: sql<string>`now_month.time_zone`,
        spentCostUsd: budgetAccounts.spentCostUsd,
        spentTokens: budgetAccounts.spentTokens,
        spentConvertedUsd: budgetAccounts.spentConvertedUsd,
        convertedInWorkspace: sql<boolean>`EXISTS (
          SELECT 1 FROM ${budgetAccounts} AS any_agent
          WHERE any_agent.workspace_id = asked.workspace_id
            AND any_agent.owner_kind = 'agent'
            AND any_agent.period_start = now_month.start::date
            AND any_agent.spent_converted_usd > 0)`,
        reservedCostUsd: budgetAccounts.reservedCostUsd,
        reservedTokens: budgetAccounts.reservedTokens,
        unknownHeld: sql<number>`(
          SELECT coalesce(sum(${budgetReservations.costUsd}), 0)
          FROM ${budgetReservations}
          WHERE ${unknownHeldOn(sql`${budgetAccounts.id}`)})`.mapWith(Number),
        stoppedShort: stoppedShort(sql`${budgetAccounts.id}`),
        estimated: sql<number>`(
          SELECT count(*) FROM ${budgetReservations}
          WHERE ${budgetReservations.accountId} = ${budgetAccounts.id}
            AND ${chargedFromEstimate(usageEstimated)})`.mapWith(Number),
      })
      .from(sql`${budgetMonthRow(DB_NOW)} AS now_month`)
      .crossJoin(
        sql`unnest(${sql.param(asked.map(([workspace]) => workspace))}::uuid[],
          ${sql.param(asked.map(([, kind]) => kind))}::text[],
          ${sql.param(asked.map(([, , id]) => id))}::uuid[]) WITH ORDINALITY
          AS asked(workspace_id, owner_kind, owner_id, n)`,
      )
      .leftJoin(
        budgetAccounts,
        and(
          sql`${budgetAccounts.workspaceId} = asked.workspace_id`,
          sql`${budgetAccounts.ownerKind} = asked.owner_kind`,
          sql`${budgetAccounts.ownerId} = asked.owner_id`,
          sql`${budgetAccounts.periodStart} = now_month.start::date`,
        ),
      );
    return asked.map((_, i) => rows.find((row) => row.at === i + 1));
  },
);

/**
 * What an owner's account of the month starting `periodStart` was charged
 * each day, days cut in the zone that cuts its months. Three writes add to
 * an account's spent: a settle, a close of an unknown end (both on the day the
 * call ended) and a late report's adjustment (on the day it came), so the days
 * add up to spent. A charge dated before the
 * month, on a call reserved before the month turned, counts on its first day.
 */
export const budgetDaysOf = readEach(
  async (
    db,
    asked: [workspaceId: string, owner: BudgetOwner, periodStart: string][],
  ): Promise<{ date: string; costUsd: number; tokens: number }[][]> => {
    const owners = asked.map(([, owner]) => ownerColumns(owner));
    const days = await rowsOfEach<{
      date: string;
      cost_usd: string;
      tokens: string;
    }>(
      db,
      {
        workspace_id: ["uuid", asked.map(([workspace]) => workspace)],
        owner_kind: ["text", owners.map(({ ownerKind }) => ownerKind)],
        owner_id: ["uuid", owners.map(({ ownerId }) => ownerId)],
        period_start: ["date", asked.map(([, , periodStart]) => periodStart)],
      },
      sql`
    SELECT greatest(${budgetDay(sql`charge.at`)}::date, asked.period_start)::text AS date,
      sum(charge.cost_usd)::text AS cost_usd,
      sum(charge.tokens)::text AS tokens
    FROM ${budgetAccounts}
    CROSS JOIN LATERAL (
      SELECT ${budgetReservations.endedAt} AS at,
        ${budgetReservations.settledCostUsd} AS cost_usd,
        ${budgetReservations.settledTokens} AS tokens
      FROM ${budgetReservations}
      WHERE ${budgetReservations.accountId} = ${budgetAccounts.id}
        AND ${budgetReservations.state} IN ('settled', 'resolved')
      UNION ALL
      SELECT ${budgetAdjustments.createdAt}, ${budgetAdjustments.costUsd},
        ${budgetAdjustments.tokens}
      FROM ${budgetAdjustments}
      WHERE ${budgetAdjustments.accountId} = ${budgetAccounts.id}
    ) AS charge
    WHERE ${budgetAccounts.workspaceId} = asked.workspace_id
      AND ${budgetAccounts.ownerKind} = asked.owner_kind
      AND ${budgetAccounts.ownerId} = asked.owner_id
      AND ${budgetAccounts.periodStart} = asked.period_start
    GROUP BY 1
    ORDER BY 1`,
    );
    return days.map((rows) =>
      rows.map((row) => ({
        date: row.date,
        costUsd: Number(row.cost_usd),
        tokens: Number(row.tokens),
      })),
    );
  },
);
