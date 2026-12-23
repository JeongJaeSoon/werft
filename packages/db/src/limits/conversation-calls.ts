import type {
  BudgetAccountId,
  ConversationCallClass,
  ConversationCallId,
  ConversationCallKey,
  ConversationId,
  ConversationKind,
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import {
  type BudgetRoot,
  type CallNetwork,
  type MeteredCallPricedBy,
  type MeteredCallSettle,
  type ModelRateBook,
  type ProviderUsage,
  reservationTokens,
} from "@werft-ai/platform";
import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { PgInsertValue } from "drizzle-orm/pg-core";
import { workspaceStoppedOf } from "../access-control/index.ts";
import { DB_NOW, dbNow, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  budgetAdjustments,
  budgetReservations,
  conversationCalls,
} from "../schema.ts";
import {
  lockBudgetCall,
  markBudgetUnknownIn,
  releaseBudgetIn,
  settleBudgetIn,
} from "./budget-accounts.ts";
import { budgetMonthStartInstant } from "./budget-month.ts";
import {
  connectionNetworkColumns,
  connectionRatesColumn,
  networkOf,
  PROVIDER_EXCHANGE_LEASE_MS,
} from "./provider-exchanges.ts";

// The scale of the cost column, so a replay compares what was stored.
const toStoredCost = (costUsd: number) => Math.round(costUsd * 1e6) / 1e6;

export function requesterUserOf(root: BudgetRoot): string | null {
  if (root.kind === "user") return root.userId;
  if (root.kind === "key" && root.keyKind === "personal") {
    return root.createdByUserId;
  }
  return null;
}

/**
 * The lock of the agent a call is counted under: its channel and topic are
 * the agent's too. Anything that moves a call into or out of what a limit
 * counts by a test of the clock (a first grant before its token expires)
 * takes it too, so an issue never reads that call on the other side of the
 * change.
 */
async function lockConversationCallLimitsIn(
  tx: Database,
  call: { agentId: string },
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('conversation_call_limit'), hashtext(${`agent:${call.agentId}`}))`,
  );
}

/** What one call is counted under while in progress. */
export type ConversationCallScope = {
  agentId: string;
  conversationId: ConversationId;
  conversationKind: ConversationKind;
  topicId: ConversationTopicId | null;
  callClass: ConversationCallClass;
  /** A turn counts once under each limit, however many of its calls are open. */
  conversationTurnId?: ConversationTurnId;
};

/** The keys a call is counted under, and how many calls each may hold in progress. */
export type CallLimitKeys<L extends string> = {
  values: readonly L[];
  max: Readonly<Record<L, number>>;
  /** The one call class the channel limit counts and applies to. */
  channelClass: ConversationCallClass;
};

type LimitReached<L extends string> = {
  outcome: "concurrency_limited";
  limit: L;
  inProgress: number;
  unknown: number;
};

/**
 * Counts the calls in progress under each of the scope's keys, holding the
 * agent's lock to the end of `tx`: the first key at its limit, or null when
 * the call fits. A call written in `tx` after a null is counted by the next
 * one. Take it after the call's own locks and before any budget row.
 */
export async function holdConversationCallLimitsIn<L extends string>(
  tx: Database,
  scope: ConversationCallScope,
  limits: CallLimitKeys<L>,
): Promise<LimitReached<L> | null> {
  await lockConversationCallLimitsIn(tx, scope);
  const c = conversationCalls;
  const ofAgent = eq(c.agentId, scope.agentId);
  const scoped: Record<string, SQL | null | undefined> = {
    channel:
      scope.conversationKind === "channel" &&
      scope.callClass === limits.channelClass
        ? and(
            ofAgent,
            eq(c.conversationId, scope.conversationId),
            eq(c.callClass, limits.channelClass),
          )
        : null,
    topic:
      scope.topicId === null
        ? null
        : and(ofAgent, eq(c.topicId, scope.topicId)),
  };
  const unknown = and(eq(c.state, "in_flight"), isNotNull(c.unknownAt));
  const otherTurn =
    scope.conversationTurnId === undefined
      ? undefined
      : or(
          isNull(c.conversationTurnId),
          ne(c.conversationTurnId, scope.conversationTurnId),
        );
  const counts: Record<string, ReturnType<typeof sql<number>>> = {};
  // A turn's calls count as the turn, once; a call of no turn as itself.
  const unit = sql`COALESCE(${c.conversationTurnId}, ${c.id})`;
  for (const limit of limits.values) {
    const where = scoped[limit];
    if (!where) continue;
    counts[limit] =
      sql<number>`(count(DISTINCT ${unit}) FILTER (WHERE ${where}))::int`;
    counts[`${limit}Unknown`] =
      sql<number>`(count(DISTINCT ${unit}) FILTER (WHERE ${and(where, unknown)}))::int`;
  }
  const [row] = await tx
    .select(counts)
    .from(c)
    .where(
      and(
        or(
          and(eq(c.state, "reserved"), gt(c.expiresAt, DB_NOW)),
          eq(c.state, "in_flight"),
        ),
        ofAgent,
        otherTurn,
      ),
    );
  for (const limit of limits.values) {
    const inProgress = row?.[limit];
    if (inProgress === undefined) continue;
    if (inProgress >= limits.max[limit]) {
      return {
        outcome: "concurrency_limited",
        limit,
        inProgress,
        unknown: row?.[`${limit}Unknown`] ?? 0,
      };
    }
  }
  return null;
}

/**
 * Whether a call of the topic is in progress, as an issue counts one
 * (holdConversationCallLimitsIn), in SQL: a topic takes one call at a time,
 * so a turn of it handed out now would have its call refused.
 */
export const topicCallInProgress = (topicId: SQL) => sql`EXISTS (
  SELECT 1 FROM conversation_calls topic_call
  WHERE topic_call.topic_id = ${topicId}
    AND topic_call.state IN ('reserved', 'in_flight')
    AND (topic_call.state = 'in_flight'
      OR topic_call.expires_at > clock_timestamp()))`;

// The first instant of the budget month `at` falls in, as accounts cut it.
const monthStartOf = (at: Date) =>
  budgetMonthStartInstant(sql`${at.toISOString()}`);

/**
 * Whether a call counts as one of unknown price: what settled it, once a
 * report has; before, what priced the model it was issued for. A report an
 * older image settled writes no label: then a call issued for a priced model
 * counts when the report came to no amount, as one nothing prices does, so
 * a mixed rollout drops none of them. A row an older image issued has no
 * label at all and does not count. Unlabelled, a report of no tokens, as a
 * failed call leaves, is no sign of an unpriced answer and does not count
 * either.
 */
const UNKNOWN_PRICED = sql<boolean>`CASE
  WHEN ${conversationCalls.pricedBy} IS NOT NULL THEN ${conversationCalls.pricedBy} = 'unknown'
  WHEN ${conversationCalls.reservePricedBy} IS NULL OR ${conversationCalls.reservePricedBy} = 'unmetered' THEN false
  WHEN ${conversationCalls.reservePricedBy} = 'unknown' THEN true
  ELSE ((${conversationCalls.state} = 'settled' AND ${conversationCalls.costUsd} = 0)
    OR ${budgetAdjustments.reportedCostUsd} = 0)
    AND COALESCE(${budgetAdjustments.reportedTokens}, ${budgetReservations.settledTokens}, 0) > 0
  END`;

/**
 * How many conversation calls of unknown price (UNKNOWN_PRICED) are held on
 * the account, or with none (null) the agent's calls held on none made in
 * the month `at` falls in: held, settled or resolved, whatever tokens they
 * reported, so one that reported none counts too. A released call holds
 * nothing. An account is one month's, whenever its calls were made.
 */
export async function unknownPriceCallsIn(
  tx: Database,
  accountId: BudgetAccountId | null,
  agentId: string,
  at: Date,
): Promise<number> {
  const c = conversationCalls;
  const r = budgetReservations;
  const a = budgetAdjustments;
  const [row] = await tx
    .select({
      calls: sql<string>`count(*) FILTER (WHERE ${r.state} IN ('reserved', 'settled', 'resolved'))::text`,
    })
    .from(c)
    .innerJoin(r, eq(r.callId, sql`${c.id}::text`))
    .leftJoin(a, eq(a.callId, r.callId))
    .where(
      and(
        UNKNOWN_PRICED,
        accountId === null
          ? and(
              isNull(r.accountId),
              eq(c.agentId, agentId),
              // A released call holds nothing; the period index skips it.
              ne(c.state, "released"),
              gte(c.createdAt, monthStartOf(at)),
            )
          : eq(r.accountId, accountId),
      ),
    );
  return Number(row?.calls ?? 0);
}

/**
 * Whether a metered call may be made at all, as reserveBudgetIn asks it with
 * the account's row locked, or with no account under the agent's limit lock
 * (holdConversationCallLimitsIn): so two calls of one account, or of one
 * agent on none, are judged in turn. A call issued for a model nothing
 * prices is refused, as is every call of an account (with none, of the
 * agent) whose month already holds a call marked as of unknown price: a
 * priced model answered by one nothing prices settles with no amount, and
 * no further call goes the same way. An unmetered call is not judged.
 *
 * The clock is read once, judging, and `createdAt` is it: the call is made
 * in the month it was judged in, so a call on no account counts in the month
 * the next one sums, however midnight falls. Unjudged, it is the time of the
 * insert, after the locks.
 */
export function unknownPriceJudgeIn(
  tx: Database,
  call: {
    agentId: string;
    pricedBy: MeteredCallPricedBy;
  },
): {
  admits: ((accountId: BudgetAccountId | null) => Promise<boolean>) | undefined;
  createdAt: () => Date | typeof DB_NOW;
} {
  let judgedAt: Date | undefined;
  const createdAt = () => judgedAt ?? DB_NOW;
  if (call.pricedBy === "unmetered") return { admits: undefined, createdAt };
  return {
    admits: async (accountId) => {
      const at = await dbNow(tx);
      judgedAt = at;
      if (call.pricedBy === "unknown") return false;
      return (await unknownPriceCallsIn(tx, accountId, call.agentId, at)) === 0;
    },
    createdAt,
  };
}

/** The agent's call of one key and attempt, whatever its state. */
export function conversationCallOfKeyIn(
  tx: Database,
  input: { agentId: string; callKey: ConversationCallKey; attempt: number },
) {
  return tx
    .select({ id: conversationCalls.id })
    .from(conversationCalls)
    .where(
      and(
        eq(conversationCalls.agentId, input.agentId),
        eq(conversationCalls.callKey, input.callKey),
        eq(conversationCalls.attempt, input.attempt),
      ),
    );
}

/** The agent's last attempt of any of the keys, whatever its state; 0 for none. */
export async function lastAttemptOfKeys(
  db: Database,
  input: { agentId: string; callKeys: readonly ConversationCallKey[] },
): Promise<number> {
  const [row] = await db
    .select({ attempt: sql<number | null>`max(${conversationCalls.attempt})` })
    .from(conversationCalls)
    .where(
      and(
        eq(conversationCalls.agentId, input.agentId),
        inArray(conversationCalls.callKey, [...input.callKeys]),
      ),
    );
  return Number(row?.attempt ?? 0);
}

type NewConversationCall = PgInsertValue<typeof conversationCalls>;

/** Records an issued call, its reservation already written in `tx`. */
export async function insertIssuedCallIn(
  tx: Database,
  values: NewConversationCall,
) {
  const [row] = await tx
    .insert(conversationCalls)
    .values(values)
    .returning({ expiresAt: conversationCalls.expiresAt });
  return row;
}

// What a grant hands the proxy of a call.
const callLimits = {
  callId: conversationCalls.id,
  connectionId: conversationCalls.connectionId,
  path: conversationCalls.path,
  model: conversationCalls.model,
  maxTokens: conversationCalls.maxTokens,
  maxRequestBytes: conversationCalls.maxRequestBytes,
};

/** The turn's call the exchange already bound, while it lasts: a regrant. */
export function turnCallOfExchangeIn(
  tx: Database,
  input: { exchangeId: string; turnId: ConversationTurnId },
) {
  const c = conversationCalls;
  return tx
    .select(callLimits)
    .from(c)
    .where(
      and(
        eq(c.exchangeId, input.exchangeId),
        eq(c.conversationTurnId, input.turnId),
        eq(c.state, "in_flight"),
        gt(c.expiresAt, DB_NOW),
      ),
    )
    .limit(1);
}

/**
 * The turn of a call its provider answered an error, null for a call of
 * none. `askedAgain` marks the call as one whose 429 the proxy kept from the
 * engine and asks again; marked twice, it is marked once.
 */
export async function conversationCallTurn(
  db: Database,
  input: { callId: string; askedAgain: boolean },
): Promise<ConversationTurnId | null> {
  const c = conversationCalls;
  const of = eq(c.id, input.callId as ConversationCallId);
  const turnId = { turnId: c.conversationTurnId };
  const [call] = input.askedAgain
    ? await db.update(c).set({ askedAgain: true }).where(of).returning(turnId)
    : await db.select(turnId).from(c).where(of);
  return call?.turnId ?? null;
}

/** How many of the turn's calls the proxy asked again: its count leaves them out. */
export async function turnCallsAskedAgainIn(
  tx: Database,
  turnId: ConversationTurnId,
): Promise<number> {
  const c = conversationCalls;
  const [asked] = await tx
    .select({ calls: sql<number>`count(*)::int` })
    .from(c)
    .where(and(eq(c.conversationTurnId, turnId), eq(c.askedAgain, true)));
  return asked?.calls ?? 0;
}

/** Any call the exchange is bound to. */
export function callOfExchangeIn(tx: Database, exchangeId: string) {
  const c = conversationCalls;
  return tx
    .select({ id: c.id })
    .from(c)
    .where(eq(c.exchangeId, exchangeId))
    .limit(1);
}

/** Records a turn's call bound to its exchange, its reservation already written in `tx`. */
export async function insertTurnCallIn(
  tx: Database,
  values: NewConversationCall,
) {
  const [row] = await tx
    .insert(conversationCalls)
    .values(values)
    .returning(callLimits);
  return row;
}

/**
 * How long a call of no turn may stay in flight before the reconciler takes
 * its caller for gone. The caller waits CONVERSATION_CALL_TIMEOUT_MS (25 s)
 * and gives the call up itself. The proxy refuses a regrant once the token
 * expired (2 min from the issue); a regrant starts 30 s after the last one
 * ended and waits up to 12 s for the authorizer, so by its defaults an
 * exchange is cut by about 258 s from the issue (120 s, the last grant's
 * 12 s, three 30 + 12 s regrants of the grace). The provider exchange lease
 * (5 min) is past that, and is when markUnknown marks the end unknown too.
 */
export const CONVERSATION_CALL_STALE_MS = PROVIDER_EXCHANGE_LEASE_MS;

/**
 * An in-flight call ended with no report, under its budget lock: it leaves
 * the call limits' count, and its reservation stays held as of unknown end.
 */
async function timeOutIn(tx: Database, callId: ConversationCallId) {
  await tx
    .update(conversationCalls)
    .set({
      state: "timed_out",
      endedAt: DB_NOW,
      unknownAt: sql`COALESCE(${conversationCalls.unknownAt}, ${DB_NOW})`,
    })
    .where(
      and(
        eq(conversationCalls.id, callId),
        eq(conversationCalls.state, "in_flight"),
      ),
    );
  await markBudgetUnknownIn(tx, callId, true);
}

export type ConversationCallGrant =
  | {
      outcome: "ok";
      callId: ConversationCallId;
      connectionId: string;
      path: string;
      model: string;
      maxTokens: number;
      maxRequestBytes: number;
    }
  | { outcome: "invalid_token" };

/**
 * The ledger of conversation calls: what binds, settles, releases and times
 * out a call and its reservation. Writing a call is its caller's, in the
 * caller's transaction (insertIssuedCallIn, insertTurnCallIn).
 */
export type ConversationCallLedger = {
  peekAuthorize(input: {
    tokenHash: Uint8Array;
  }): Promise<{ connectionId: string } | null>;
  authorizeAtomic(input: {
    tokenHash: Uint8Array;
    exchangeId: string;
  }): Promise<ConversationCallGrant>;
  settleAtomic(input: {
    callId: ConversationCallId;
    exchangeId: string;
    usage: ProviderUsage;
    priceFor(call: {
      unmetered: boolean;
      requestModel: string;
      network: CallNetwork;
      rates: ModelRateBook;
    }): {
      costUsd: number;
      pricedBy: MeteredCallPricedBy;
    };
  }): Promise<MeteredCallSettle>;
  releaseExpired(input: {
    limit: number;
    dryRun: boolean;
  }): Promise<{ released: number }>;
  markUnknown(input: {
    limit: number;
    dryRun: boolean;
  }): Promise<{ unknown: number }>;
  giveUpAtomic(input: {
    callId: ConversationCallId;
  }): Promise<{ outcome: "timed_out" | "released" | "ended" }>;
  timeOutStale(input: { limit: number; dryRun: boolean }): Promise<{
    timedOut: {
      callId: ConversationCallId;
      workspaceId: string;
      agentId: string;
      startedAt: Date;
    }[];
  }>;
  unknownByAgent(input: {
    atLeast: number;
    limit: number;
  }): Promise<{ workspaceId: string; agentId: string; unknown: number }[]>;
};

export function createPostgresCallLedger(
  db: Database,
  options: {
    /**
     * Run in the transaction that settles a call in flight of unknown end:
     * it no longer holds a conversation cell.
     */
    unknownEnded?: (tx: Database) => Promise<void>;
  } = {},
): ConversationCallLedger {
  return {
    // A call a grant could still take, unbound or bound: which exchange it
    // is bound to is the grant's to judge.
    async peekAuthorize(input) {
      const [row] = await db
        .select({ connectionId: conversationCalls.connectionId })
        .from(conversationCalls)
        .where(
          and(
            eq(conversationCalls.tokenHash, input.tokenHash),
            inArray(conversationCalls.state, ["reserved", "in_flight"]),
            gt(conversationCalls.expiresAt, DB_NOW),
            // No call goes out for an emergency-stopped workspace, or for a
            // deleted agent.
            sql`NOT ${workspaceStoppedOf(
              sql`${conversationCalls.workspaceId}`,
              sql`${conversationCalls.agentId}`,
            )}`,
          ),
        )
        .limit(1);
      return row ?? null;
    },

    authorizeAtomic(input) {
      return db.transaction(async (tx) => {
        const limits = {
          callId: conversationCalls.id,
          connectionId: conversationCalls.connectionId,
          path: conversationCalls.path,
          model: conversationCalls.model,
          maxTokens: conversationCalls.maxTokens,
          maxRequestBytes: conversationCalls.maxRequestBytes,
        };
        // A first grant keeps an unexpired call counted by the limits; one
        // that expires while the grant waits for their locks is not bound,
        // as an issue under them may already have left it uncounted.
        const [unbound] = await tx
          .select({
            workspaceId: conversationCalls.workspaceId,
            agentId: conversationCalls.agentId,
            requesterUserId: conversationCalls.requesterUserId,
          })
          .from(conversationCalls)
          .where(
            and(
              eq(conversationCalls.tokenHash, input.tokenHash),
              eq(conversationCalls.state, "reserved"),
            ),
          );
        if (unbound) await lockConversationCallLimitsIn(tx, unbound);
        // The first grant binds the token. Its condition is judged again
        // on the row once a concurrent first grant commits, so of two
        // exchanges only one is bound.
        const [bound] = await tx
          .update(conversationCalls)
          .set({
            state: "in_flight",
            exchangeId: input.exchangeId,
            startedAt: DB_NOW,
          })
          .where(
            and(
              eq(conversationCalls.tokenHash, input.tokenHash),
              eq(conversationCalls.state, "reserved"),
              gt(conversationCalls.expiresAt, DB_NOW),
            ),
          )
          .returning(limits);
        if (bound) return { outcome: "ok", ...bound };
        // The proxy's regrant of the exchange already bound.
        const [again] = await tx
          .select(limits)
          .from(conversationCalls)
          .where(
            and(
              eq(conversationCalls.tokenHash, input.tokenHash),
              eq(conversationCalls.state, "in_flight"),
              eq(conversationCalls.exchangeId, input.exchangeId),
              gt(conversationCalls.expiresAt, DB_NOW),
            ),
          )
          .limit(1);
        return again
          ? { outcome: "ok", ...again }
          : { outcome: "invalid_token" };
      });
    },
    settleAtomic(input) {
      return db.transaction(async (tx) => {
        await lockBudgetCall(tx, input.callId);
        const [call] = await tx
          .select()
          .from(conversationCalls)
          .where(eq(conversationCalls.id, input.callId))
          .for("update");
        if (!call) return { outcome: "unknown_call" };
        if (call.exchangeId !== input.exchangeId)
          return { outcome: "conflict" };
        const [reservation] = await tx
          .select({
            unmetered: budgetReservations.unmetered,
            state: budgetReservations.state,
          })
          .from(budgetReservations)
          .where(eq(budgetReservations.callId, input.callId));
        const unmetered = reservation?.unmetered ?? false;
        const [connection] = await tx
          .select({
            ...connectionNetworkColumns(sql`${conversationCalls.connectionId}`),
            rates: connectionRatesColumn(
              sql`${conversationCalls.connectionId}`,
            ),
          })
          .from(conversationCalls)
          .where(eq(conversationCalls.id, input.callId));
        // A replay of a call an older image settled, which stored nothing of
        // what priced it, carries the rates the gateway reads the answer by.
        const replayRates =
          call.pricedBy === null ? { rates: connection?.rates ?? {} } : {};
        if (call.state === "settled") {
          return Bun.deepEquals(call.usage, input.usage)
            ? {
                outcome: "already_settled",
                costUsd: call.costUsd ?? 0,
                unmetered,
                model: call.model,
                pricedBy: call.pricedBy,
                ...replayRates,
              }
            : { outcome: "conflict" };
        }
        const priced = unmetered
          ? { costUsd: 0, pricedBy: "unmetered" as const }
          : input.priceFor({
              unmetered,
              requestModel: call.model,
              network:
                connection === undefined ? "public" : networkOf(connection),
              rates: connection?.rates ?? {},
            });
        const costUsd = unmetered ? 0 : toStoredCost(priced.costUsd);
        // A timed-out call an older image resolved keeps its state there.
        if (
          call.state === "resolved" ||
          (call.state === "timed_out" && reservation?.state === "resolved")
        ) {
          // An operator closed it while its end was unknown: it stays closed,
          // and the report adds the call's one adjustment to its account,
          // and says what priced it: a report again answers with that.
          const adjusted = await settleBudgetIn(tx, {
            callId: input.callId,
            actual: { costUsd, tokens: reservationTokens(input.usage) },
          });
          if (adjusted === "adjusted") {
            await tx
              .update(conversationCalls)
              .set({ pricedBy: priced.pricedBy, adminZeroed: unmetered })
              .where(eq(conversationCalls.id, input.callId));
            return {
              outcome: "settled",
              costUsd,
              unmetered,
              model: call.model,
              pricedBy: priced.pricedBy,
            };
          }
          if (adjusted !== "already_adjusted") {
            throw new Error(
              `conversation call ${input.callId}: its resolved reservation was ${adjusted}`,
            );
          }
          const [first] = await tx
            .select({ costUsd: budgetAdjustments.reportedCostUsd })
            .from(budgetAdjustments)
            .where(eq(budgetAdjustments.callId, input.callId));
          return {
            outcome: "already_settled",
            costUsd: first?.costUsd ?? 0,
            unmetered,
            model: call.model,
            pricedBy: call.pricedBy,
            ...replayRates,
          };
        }
        // Bound and not settled is in flight or timed out, its end unknown or
        // not, held either way: a release takes only an unbound row. A late
        // report settles it at what it says, once: a timed-out call becomes
        // settled, never in flight again.
        const tokens = reservationTokens(input.usage);
        const settled = await settleBudgetIn(tx, {
          callId: input.callId,
          actual: { costUsd, tokens },
        });
        if (settled !== "settled") {
          throw new Error(
            `conversation call ${input.callId}: its reservation was ${settled}`,
          );
        }
        await tx
          .update(conversationCalls)
          .set({
            state: "settled",
            usage: input.usage,
            costUsd,
            tokens,
            pricedBy: priced.pricedBy,
            // The reservation's connection declared `billing: none`: the
            // operator's choice, unlike a private model nothing prices.
            adminZeroed: unmetered,
            endedAt: DB_NOW,
            unknownAt: null,
          })
          .where(eq(conversationCalls.id, input.callId));
        if (call.state === "in_flight" && call.unknownAt !== null) {
          await options.unknownEnded?.(tx);
        }
        return {
          outcome: "settled",
          costUsd,
          unmetered,
          model: call.model,
          pricedBy: priced.pricedBy,
        };
      });
    },

    async releaseExpired({ limit, dryRun }) {
      const expired = await db
        .select({ id: conversationCalls.id })
        .from(conversationCalls)
        .where(
          and(
            eq(conversationCalls.state, "reserved"),
            lt(conversationCalls.expiresAt, DB_NOW),
          ),
        )
        .orderBy(conversationCalls.expiresAt)
        .limit(limit);
      if (dryRun) return { released: expired.length };
      let released = 0;
      for (const { id } of expired) {
        const done = await db.transaction(async (tx) => {
          await lockBudgetCall(tx, id);
          // Judged again under the row's lock: a grant that bound it since
          // keeps it.
          const [call] = await tx
            .update(conversationCalls)
            .set({ state: "released", endedAt: DB_NOW })
            .where(
              and(
                eq(conversationCalls.id, id),
                eq(conversationCalls.state, "reserved"),
                lt(conversationCalls.expiresAt, DB_NOW),
              ),
            )
            .returning({ id: conversationCalls.id });
          if (!call) return false;
          await releaseBudgetIn(tx, id);
          return true;
        });
        if (done) released++;
      }
      return { released };
    },

    async markUnknown({ limit, dryRun }) {
      const past = sql`${conversationCalls.startedAt} < ${fromDbNow(-PROVIDER_EXCHANGE_LEASE_MS)}`;
      const stale = await db
        .select({ id: conversationCalls.id })
        .from(conversationCalls)
        .where(
          and(
            eq(conversationCalls.state, "in_flight"),
            isNull(conversationCalls.unknownAt),
            past,
          ),
        )
        .orderBy(conversationCalls.startedAt)
        .limit(limit);
      if (dryRun) return { unknown: stale.length };
      let unknown = 0;
      for (const { id } of stale) {
        const done = await db.transaction(async (tx) => {
          await lockBudgetCall(tx, id);
          // Judged again under the call's lock: a report that settled it
          // since keeps it.
          const [call] = await tx
            .update(conversationCalls)
            .set({ unknownAt: DB_NOW })
            .where(
              and(
                eq(conversationCalls.id, id),
                eq(conversationCalls.state, "in_flight"),
                isNull(conversationCalls.unknownAt),
                past,
              ),
            )
            .returning({ id: conversationCalls.id });
          if (!call) return false;
          await markBudgetUnknownIn(tx, id, true);
          return true;
        });
        if (done) unknown++;
      }
      return { unknown };
    },

    giveUpAtomic({ callId }) {
      return db.transaction(async (tx) => {
        await lockBudgetCall(tx, callId);
        const [call] = await tx
          .select({ state: conversationCalls.state })
          .from(conversationCalls)
          .where(eq(conversationCalls.id, callId))
          .for("update");
        if (call?.state === "in_flight") {
          await timeOutIn(tx, callId);
          return { outcome: "timed_out" as const };
        }
        if (call?.state === "reserved") {
          // No grant binds it after this: a grant binds only a reserved row.
          await tx
            .update(conversationCalls)
            .set({ state: "released", endedAt: DB_NOW })
            .where(eq(conversationCalls.id, callId));
          await releaseBudgetIn(tx, callId);
          return { outcome: "released" as const };
        }
        return { outcome: "ended" as const };
      });
    },

    async timeOutStale({ limit, dryRun }) {
      const stale = and(
        eq(conversationCalls.state, "in_flight"),
        // A turn's call streams as long as its turn runs.
        isNull(conversationCalls.conversationTurnId),
        sql`${conversationCalls.startedAt} < ${fromDbNow(-CONVERSATION_CALL_STALE_MS)}`,
      );
      const found = await db
        .select({
          callId: conversationCalls.id,
          workspaceId: conversationCalls.workspaceId,
          agentId: conversationCalls.agentId,
          startedAt: conversationCalls.startedAt,
        })
        .from(conversationCalls)
        .where(stale)
        .orderBy(conversationCalls.startedAt)
        .limit(limit);
      const rows = found.map((row) => ({
        ...row,
        startedAt: row.startedAt as Date,
      }));
      if (dryRun) return { timedOut: rows };
      const timedOut = [];
      for (const row of rows) {
        const done = await db.transaction(async (tx) => {
          await lockBudgetCall(tx, row.callId);
          // Judged again under the call's lock: a report that settled it
          // since keeps it.
          const [call] = await tx
            .select({ id: conversationCalls.id })
            .from(conversationCalls)
            .where(and(eq(conversationCalls.id, row.callId), stale))
            .for("update");
          if (!call) return false;
          await timeOutIn(tx, row.callId);
          return true;
        });
        if (done) timedOut.push(row);
      }
      return { timedOut };
    },

    async unknownByAgent({ atLeast, limit }) {
      const unknown = sql<number>`count(*)::int`;
      return db
        .select({
          workspaceId: conversationCalls.workspaceId,
          agentId: conversationCalls.agentId,
          unknown,
        })
        .from(conversationCalls)
        .where(
          and(
            eq(conversationCalls.state, "in_flight"),
            isNotNull(conversationCalls.unknownAt),
          ),
        )
        .groupBy(conversationCalls.workspaceId, conversationCalls.agentId)
        .having(sql`count(*) >= ${atLeast}`)
        .orderBy(desc(unknown), conversationCalls.agentId)
        .limit(limit);
    },
  };
}

/**
 * How many holders of calls in flight whose end is unknown there are, a turn
 * for all its calls and a call of no turn for itself, leaving out the turns
 * `counted` is true of. Each holds a conversation cell until its calls are
 * settled by a late report, resolved by an operator, or settled by the
 * reconciler once a turn ended, or for a sized call of no turn once it is
 * past its lease and PROVIDER_CALL_MAX_MS (settleDeadUnknownBudget).
 */
export const unknownCallHolders = (counted: (turnId: SQL) => SQL) => sql`(
  SELECT count(DISTINCT COALESCE(u.conversation_turn_id, u.id))::int
  FROM conversation_calls u
  WHERE u.state = 'in_flight' AND u.unknown_at IS NOT NULL
    AND (u.conversation_turn_id IS NULL
      OR NOT ${counted(sql`u.conversation_turn_id`)}))`;

/**
 * Each call under way for one of the conversation turns is regranted no
 * more: its grant ends now.
 */
export async function expireTurnCalls(
  tx: Database,
  turnIds: readonly string[],
): Promise<void> {
  if (turnIds.length === 0) return;
  const ids = sql.join(
    turnIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  await tx.execute(sql`
    UPDATE conversation_calls
    SET expires_at = LEAST(expires_at, clock_timestamp())
    WHERE conversation_turn_id IN (${ids}) AND state = 'in_flight'`);
}

/**
 * The conversation turns' leases ended under them with no report: each takes
 * no provider call from here on, and each call it has in flight leaves flight
 * as one given up, its reservation held as of unknown end. Run in the
 * transaction that ends the leases, so the try after such a turn never finds
 * a call of it out. A call's state and end alone change, and no row goes: a
 * late report still settles the call at what it says.
 */
export async function closeLeaseEndedTurnCalls(
  tx: Database,
  turnIds: readonly ConversationTurnId[],
): Promise<void> {
  if (turnIds.length === 0) return;
  const ids = sql.join(
    turnIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  // The permits first: a call granted on one while this waited for it is in
  // flight by the read below.
  await tx.execute(sql`
    UPDATE conversation_turn_permits
    SET expires_at = LEAST(expires_at, clock_timestamp())
    WHERE turn_id IN (${ids})`);
  const open = await tx
    .select({ id: conversationCalls.id })
    .from(conversationCalls)
    .where(
      and(
        inArray(conversationCalls.conversationTurnId, [...turnIds]),
        eq(conversationCalls.state, "in_flight"),
      ),
    )
    .orderBy(conversationCalls.id);
  for (const { id } of open) {
    await lockBudgetCall(tx, id);
    await timeOutIn(tx, id);
  }
}
