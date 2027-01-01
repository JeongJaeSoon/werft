import {
  BUDGET_ACCOUNT_NOTICE,
  BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
  BUDGET_HELD_EVENT_MESSAGE,
  BUDGET_OWNER_KIND_VALUES,
  BUDGET_SHORT_EVENT_MESSAGE,
  type BudgetAccountKind,
  type BudgetOwnerKind,
  costUsdSchema,
  INSTALLATION_HOSTS_PENDING_EVENT_CODE,
  type InstallationHostsHeldReason,
  inBudgetTimeZone,
  SESSION_REFUSED_LIMIT_VALUES,
  type SessionRefusedLimit,
  SLACK_NOTICE_MESSAGES,
  type SseEvent,
  slackNoticeText,
} from "@werft-ai/contracts";
import {
  type BudgetChoice,
  type BudgetOwner,
  type BudgetRoot,
  budgetLinePercent,
  budgetRootOfTurn,
  chooseBudgetAccount,
} from "@werft-ai/platform";
import {
  type AnyColumn,
  and,
  desc,
  eq,
  inArray,
  isNull,
  type SQL,
  sql,
} from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  budgetAccounts,
  budgetReservations,
  events,
  providerExchanges,
  sessions,
  turns,
} from "../schema.ts";
import { recordEvent } from "../sessions/index.ts";
import { budgetTimeZoneNow } from "./budget-month.ts";

/**
 * The running turn a provider call of this attempt serves (its public
 * turn_id, for the log of a refusal), and the budget account it is held on:
 * the account of the session's agent, with the root of the turn the attempt
 * is running. A session with no agent has no account: its calls are kept
 * with none, and the agent's own work is refused. A call between turns
 * continues the turn this attempt ended last (a background task of it ended,
 * and the engine answers), so it is charged as that turn; the public turn_id
 * stays null, as no turn is running. A call no turn of the attempt serves (a
 * title call, or one before its first turn ended) is the session's, charged as
 * the session's first turn, the one that created it. Undefined, the call is
 * held on the session's limit alone, as before accounts: a session with no
 * workspace, more than one running turn, or a turn whose requester says
 * nothing budgetRootOfTurn can read. An exchange already
 * opened keeps the account its first open chose, whichever turn runs now.
 * A replay read before the first open commits chooses from the turn as
 * this snapshot has it; the ledger's lock then compares, and a turn changed
 * in between is a conflict, never a second account. The proxy sends an
 * exchange's open once.
 */
export async function budgetChoiceOfCall(
  db: Database,
  call: {
    exchangeId: string;
    sessionId: string;
    attemptId: string;
    /** A session title call: the session's, whichever turn runs now. */
    title?: boolean;
  },
): Promise<{ choice: BudgetChoice | undefined; turnId: string | null }> {
  // One statement, so one snapshot: an open commits its exchange row and
  // its reservation together, and this sees both or neither.
  const id = call.exchangeId;
  const rows = await db
    .select({
      storedRootKind: sql<BudgetChoice["rootKind"] | null>`(
        SELECT ${budgetReservations.rootKind} FROM ${budgetReservations}
        WHERE ${budgetReservations.callId} = ${id})`,
      storedOwnerKind: sql<BudgetAccountKind | null>`(
        SELECT ${budgetAccounts.ownerKind} FROM ${budgetReservations}
        JOIN ${budgetAccounts} ON ${budgetAccounts.id} = ${budgetReservations.accountId}
        WHERE ${budgetReservations.callId} = ${id})`,
      storedOwnerId: sql<string | null>`(
        SELECT ${budgetAccounts.ownerId} FROM ${budgetReservations}
        JOIN ${budgetAccounts} ON ${budgetAccounts.id} = ${budgetReservations.accountId}
        WHERE ${budgetReservations.callId} = ${id})`,
      opened: sql<boolean>`EXISTS (
        SELECT 1 FROM ${providerExchanges}
        WHERE ${providerExchanges.exchangeId} = ${id})`,
      sequence: turns.sequence,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
      ...firstTurnColumns(call.sessionId),
      ...lastEndedTurnColumns(call.sessionId, call.attemptId),
      workspaceId: sessions.workspaceId,
      agentId: agentReleases.agentId,
    })
    .from(sessions)
    .leftJoin(
      turns,
      and(
        eq(turns.sessionId, sessions.id),
        eq(turns.attemptId, call.attemptId),
        eq(turns.status, "running"),
      ),
    )
    .leftJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(eq(sessions.id, call.sessionId))
    .limit(2);
  const [first] = rows;
  if (first === undefined) return { choice: undefined, turnId: null };
  const running = rows.filter((row) => row.sequence !== null);
  const [turn] = running;
  const turnId =
    running.length === 1 && turn !== undefined ? String(turn.sequence) : null;
  if (first.storedRootKind !== null) {
    const owner = storedOwner(first.storedOwnerKind, first.storedOwnerId);
    return { choice: { rootKind: first.storedRootKind, owner }, turnId };
  }
  // Opened on the session's limit alone: so its replays are too.
  if (first.opened) return { choice: undefined, turnId };
  if (first.workspaceId === null) return { choice: undefined, turnId };
  const ofRoot = (root: BudgetRoot | null) =>
    root === null ? undefined : chooseBudgetAccount(root, first.agentId);
  if (call.title !== true && running.length === 0 && first.lastEnded) {
    return {
      choice: ofRoot(
        budgetRootOfTurn({
          requesterKind: first.lastRequesterKind,
          requesterId: first.lastRequesterId,
          requesterAuth: first.lastRequesterAuth,
        }),
      ),
      turnId: null,
    };
  }
  if (call.title === true || running.length === 0) {
    return {
      choice: ofRoot(
        budgetRootOfTurn({
          requesterKind: first.firstRequesterKind,
          requesterId: first.firstRequesterId,
          requesterAuth: first.firstRequesterAuth,
        }),
      ),
      turnId: null,
    };
  }
  if (turnId === null || turn === undefined) {
    return { choice: undefined, turnId: null };
  }
  return { choice: ofRoot(budgetRootOfTurn(turn)), turnId };
}

// The account a reservation already made is held on, whichever kind it was
// made on: a replay compares it, and nothing new is held there. A kind this
// image does not know is refused, never read as another owner's account.
function storedOwner(
  kind: BudgetAccountKind | null,
  id: string | null,
): BudgetOwner | null {
  if (kind === null || id === null) return null;
  switch (kind) {
    case "user":
      return { kind, userId: id };
    case "team":
      return { kind, teamId: id };
    case "agent":
      return { kind, agentId: id };
  }
  throw new Error(`budget account of unknown owner kind: ${String(kind)}`);
}

// The requester of the session's first turn: who created it.
function firstTurnColumns(sessionId: string) {
  const first = (column: AnyColumn) => sql`(
    SELECT ${column} FROM ${turns}
    WHERE ${turns.sessionId} = ${sessionId}::uuid AND ${turns.sequence} = 1)`;
  return {
    firstRequesterKind: first(turns.requesterKind) as SQL<string | null>,
    firstRequesterId: first(turns.requesterId) as SQL<string | null>,
    firstRequesterAuth: first(turns.requesterAuth) as SQL<unknown>,
  };
}

// The requester of the turn the attempt ended last, and whether it ended one.
function lastEndedTurnColumns(sessionId: string, attemptId: string) {
  const last = (column: SQL | AnyColumn) => sql`(
    SELECT ${column} FROM ${turns}
    WHERE ${turns.sessionId} = ${sessionId}::uuid
      AND ${turns.attemptId} = ${attemptId}
      AND ${turns.endedAt} IS NOT NULL
    ORDER BY ${turns.sequence} DESC LIMIT 1)`;
  return {
    lastEnded: sql<boolean>`coalesce(${last(sql`true`)}, false)`,
    lastRequesterKind: last(turns.requesterKind) as SQL<string | null>,
    lastRequesterId: last(turns.requesterId) as SQL<string | null>,
    lastRequesterAuth: last(turns.requesterAuth) as SQL<unknown>,
  };
}

/**
 * The session's record that a budget account refused one of its provider
 * calls: an `error` event with code BUDGET_EXCEEDED and whose account it
 * was, on the turn the call was chosen for (`turnId`, the public id
 * budgetChoiceOfCall read; null for a call no single turn serves), even if
 * that turn has ended since. The session's attention reads it, and so does
 * the turn's Slack notice (unansweredTurns). Written once per turn, or, for
 * calls no turn serves, once per attempt since the session's last completed
 * turn: the engine retrying the refused call adds nothing. The agent's own
 * work with no account to charge reads as the agent's.
 */
export async function recordBudgetAccountRefusal(
  db: Database,
  input: {
    sessionId: string;
    attemptId: string;
    turnId: string | null;
    owner: BudgetOwnerKind | null;
    /** Only the call's reserve took the account over its line: its cost. */
    reserveCostUsd?: number;
    /** Beside it: what was left of the budget. */
    budgetLeftUsd?: number;
    /** The agent has no budget at all: no month lifts it, so none is kept. */
    budgetZero?: true;
    /** Other calls held what the call needed until its wait ended. */
    budgetHeld?: true;
  },
): Promise<"recorded" | "recorded_before" | "no_session"> {
  const owner = input.owner ?? "agent";
  if (input.budgetZero) {
    return recordRefusalEvent(db, input, budgetAccountRefusalEvent(), {
      message: slackNoticeText("en", { message: "agentBudgetZeroMember" }),
      budget_owner: owner,
      budget_zero: "true",
    });
  }
  const reserve = input.reserveCostUsd;
  // The month the refusal lifts at is the one under way, cut in this zone.
  const { timeZone, liftsOn } = await budgetTimeZoneNow(db);
  return recordRefusalEvent(db, input, budgetAccountRefusalEvent(), {
    message: inBudgetTimeZone(
      reserve === undefined
        ? SLACK_NOTICE_MESSAGES.en[BUDGET_ACCOUNT_NOTICE[owner]]
        : input.budgetHeld
          ? BUDGET_HELD_EVENT_MESSAGE
          : BUDGET_SHORT_EVENT_MESSAGE,
      timeZone,
      liftsOn,
    ),
    budget_owner: owner,
    budget_time_zone: timeZone,
    budget_lifts_on: liftsOn,
    // Decimal strings, as the API carries money, which a read leaves out for
    // who may not see the budget; an older image reads past what it lacks.
    ...(reserve === undefined
      ? {}
      : { budget_short: "true", reserve_cost_usd: reserve.toFixed(6) }),
    // Beside `budget_short`, which an older image reads alone.
    ...(input.budgetHeld ? { budget_held: "true" } : {}),
    ...(input.budgetLeftUsd === undefined
      ? {}
      : { budget_left_usd: input.budgetLeftUsd.toFixed(6) }),
  });
}

const SESSION_LIMIT_REFUSED_MESSAGES: Record<SessionRefusedLimit, string> = {
  spend:
    "With this call's expected usage the session would pass its cost or token limit, so the model was not called",
  unknown_price_tokens:
    "The model has no known price, or an earlier call of this session had a cost that could not be counted, so the cost cannot be counted and the model was not called",
};

/**
 * The session's record that one of its own limits refused a provider call
 * at its open, where the proxy's 403 alone would leave the session no
 * reason: an `error` event with code BUDGET_EXCEEDED and the limit
 * (`session_limit`), kept as recordBudgetAccountRefusal keeps its own. The
 * session's attention reads it, and so does a turn's Slack notice when no
 * account's refusal is on the turn.
 */
export async function recordSessionLimitRefusal(
  db: Database,
  input: {
    sessionId: string;
    attemptId: string;
    turnId: string | null;
    limit: SessionRefusedLimit;
  },
): Promise<"recorded" | "recorded_before" | "no_session"> {
  return recordRefusalEvent(db, input, sessionLimitRefusalEvent(), {
    message: SESSION_LIMIT_REFUSED_MESSAGES[input.limit],
    session_limit: input.limit,
  });
}

/**
 * The session's record that its model call was held for the installation's
 * own addresses, untold past a restart's window: an `error` event with code
 * INSTALLATION_HOSTS_PENDING, its reason (a public endpoint waiting, or a
 * private one not granted) and what the API saw as the cause,
 * kept once per attempt since its last completed turn as the budget
 * refusals are. Its grant was refused, so it is no provider's failure.
 */
export async function recordInstallationHostsHeld(
  db: Database,
  input: {
    sessionId: string;
    attemptId: string;
    cause: string | null;
    reason: InstallationHostsHeldReason;
  },
): Promise<"recorded" | "recorded_before" | "no_session"> {
  return recordRefusalEvent(
    db,
    { sessionId: input.sessionId, attemptId: input.attemptId, turnId: null },
    and(
      eq(events.type, "error"),
      sql`${events.payload}->>'code' = ${INSTALLATION_HOSTS_PENDING_EVENT_CODE}`,
    ),
    {
      message:
        "The installation's own addresses could not be told, so the model call's grant was refused; it is not the provider. The installation status says why",
      reason_code: input.reason,
      ...(input.cause === null ? {} : { cause: input.cause }),
    },
    INSTALLATION_HOSTS_PENDING_EVENT_CODE,
  );
}

async function recordRefusalEvent(
  db: Database,
  input: { sessionId: string; attemptId: string; turnId: string | null },
  kind: SQL | undefined,
  payload: Record<string, string>,
  code: string = BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
): Promise<"recorded" | "recorded_before" | "no_session"> {
  return db.transaction(async (tx) => {
    const [session] = await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, input.sessionId))
      .for("update");
    if (session === undefined) return "no_session";
    const sequence = input.turnId === null ? null : Number(input.turnId);
    const [turn] =
      sequence === null || !Number.isSafeInteger(sequence)
        ? []
        : await tx
            .select({ id: turns.id })
            .from(turns)
            .where(
              and(
                eq(turns.sessionId, input.sessionId),
                eq(turns.sequence, sequence),
              ),
            )
            .limit(1);
    const turnRowId = turn?.id ?? null;
    const [before] = await tx
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.sessionId, input.sessionId),
          kind,
          turnRowId === null
            ? and(
                isNull(events.turnId),
                eq(events.attemptId, input.attemptId),
                // A turn completed since is read as calls going through
                // again, so a refusal after it is a new one.
                sql`${events.id} > ${lastCompletedTurnEventId(input.sessionId)}`,
              )
            : eq(events.turnId, turnRowId),
        ),
      )
      .limit(1);
    if (before !== undefined) return "recorded_before";
    await recordEvent(tx, {
      sessionId: input.sessionId,
      type: "error",
      payload: { code, ...payload },
      turnRowId,
      attemptId: input.attemptId,
      now: await dbNow(tx),
    });
    return "recorded";
  });
}

/** An `error` event recordBudgetAccountRefusal wrote. */
function budgetAccountRefusalEvent(): SQL | undefined {
  return and(
    eq(events.type, "error"),
    sql`${events.payload}->>'code' = ${BUDGET_ACCOUNT_REFUSED_EVENT_CODE}`,
    sql`${events.payload} ? 'budget_owner'`,
  );
}

/** An `error` event recordSessionLimitRefusal wrote. */
function sessionLimitRefusalEvent(): SQL | undefined {
  return and(
    eq(events.type, "error"),
    sql`${events.payload}->>'code' = ${BUDGET_ACCOUNT_REFUSED_EVENT_CODE}`,
    sql`${events.payload} ? 'session_limit'`,
  );
}

/**
 * The id of the last event of the session's last completed turn, or 0. What
 * was put on the turn after it ended is left out: a refusal between turns is
 * recorded on no turn, and must still read as newer than the turn.
 */
function lastCompletedTurnEventId(sessionId: string): SQL {
  return sql`coalesce((
    SELECT max(e.id) FROM ${events} e
    WHERE e.session_id = ${sessionId}::uuid
      AND e.neutral->>'after_turn' IS NULL
      AND e.turn_id = (
      SELECT t.id FROM ${turns} t
      WHERE t.session_id = ${sessionId}::uuid AND t.status = 'completed'
      ORDER BY t.sequence DESC LIMIT 1)), 0)`;
}

const BUDGET_OWNERS: ReadonlySet<string> = new Set(BUDGET_OWNER_KIND_VALUES);

const requesterColumns = {
  requesterKind: turns.requesterKind,
  requesterId: turns.requesterId,
  requesterAuth: turns.requesterAuth,
};

/** The share of the budget a turn's calls may reach; undefined for none to tell. */
function budgetLineOf(
  turn: Parameters<typeof budgetRootOfTurn>[0],
): number | undefined {
  const root = budgetRootOfTurn(turn);
  return root === null ? undefined : budgetLinePercent(root.kind);
}

/**
 * `items` with each refusal that keeps what was left of the budget saying of
 * what share of it: read from its turn, never stored. withoutBudgetAmounts
 * leaves it out for who may not see the budget.
 */
export async function withBudgetLines(
  db: Database,
  sessionId: string,
  items: SseEvent[],
): Promise<SseEvent[]> {
  const turnOf = ({ event, data }: SseEvent) => {
    const kept = data.data as Record<string, unknown> | null;
    return event === "error" && kept?.budget_left_usd !== undefined
      ? data.turn_id
      : null;
  };
  const sequences = new Set(items.flatMap((item) => turnOf(item) ?? []));
  if (sequences.size === 0) return items;
  const rows = await db
    .select({ sequence: turns.sequence, ...requesterColumns })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        inArray(turns.sequence, [...sequences].map(Number)),
      ),
    );
  const lines = new Map(
    rows.map((row) => [String(row.sequence), budgetLineOf(row)]),
  );
  return items.map((item) => {
    const line = lines.get(turnOf(item) ?? "");
    return line === undefined
      ? item
      : ({
          ...item,
          data: {
            ...item.data,
            data: {
              ...(item.data.data as object),
              budget_line_percent: String(line),
            },
          },
        } as SseEvent);
  });
}

/**
 * Whose budget account refused the session's latest recorded call since its
 * last completed turn, or null: a completed turn shows its calls go through
 * again. Bounded by the id of that turn's last event, so the read scans
 * only the events after it.
 */
export async function budgetAccountRefused(
  tx: Database,
  sessionId: string,
): Promise<{
  owner: BudgetOwnerKind;
  reserveCostUsd: number | null;
  /** Null as `reserveCostUsd` is, and for a refusal an older image kept. */
  budgetLeftUsd: number | null;
  /** The share of the budget that was left of; absent where no turn tells it. */
  budgetLinePercent?: number;
  /** Null for a refusal an older image kept: it lifts in UTC. */
  timeZone: string | null;
  /** The day it lifts on in `timeZone`; null as the zone is. */
  liftsOn: string | null;
  /** The agent had no budget at all. */
  zero: boolean;
  /** Other calls held what the call needed until its wait ended. */
  held?: true;
} | null> {
  const [row] = await tx
    .select({
      owner: sql<string | null>`${events.payload}->>'budget_owner'`,
      reserveCost: sql<string | null>`${events.payload}->>'reserve_cost_usd'`,
      budgetLeft: sql<string | null>`${events.payload}->>'budget_left_usd'`,
      ...requesterColumns,
      timeZone: sql<string | null>`${events.payload}->>'budget_time_zone'`,
      liftsOn: sql<string | null>`${events.payload}->>'budget_lifts_on'`,
      zero: sql<boolean>`${events.payload}->>'budget_zero' IS NOT DISTINCT FROM 'true'`,
      held: sql<boolean>`${events.payload}->>'budget_held' IS NOT DISTINCT FROM 'true'`,
    })
    .from(events)
    .leftJoin(turns, eq(turns.id, events.turnId))
    .where(
      and(
        eq(events.sessionId, sessionId),
        sql`${events.id} > ${lastCompletedTurnEventId(sessionId)}`,
        budgetAccountRefusalEvent(),
      ),
    )
    .orderBy(desc(events.id))
    .limit(1);
  const owner = row?.owner ?? null;
  const budgetLeftUsd = storedUsdOf(row?.budgetLeft ?? null);
  const line = row && budgetLeftUsd !== null ? budgetLineOf(row) : undefined;
  return owner !== null && BUDGET_OWNERS.has(owner)
    ? {
        owner: owner as BudgetOwnerKind,
        reserveCostUsd: storedUsdOf(row?.reserveCost ?? null),
        budgetLeftUsd,
        timeZone: row?.timeZone ?? null,
        liftsOn: row?.liftsOn ?? null,
        zero: row?.zero ?? false,
        ...(line === undefined ? {} : { budgetLinePercent: line }),
        ...(row?.held ? { held: true } : {}),
      }
    : null;
}

/**
 * An amount a refusal's payload keeps, or null: an event an older image
 * wrote has none, and one that does not read as an amount reads so too.
 */
function storedUsdOf(stored: string | null): number | null {
  if (stored === null || !costUsdSchema.safeParse(stored).success) return null;
  const cost = Number(stored);
  return Number.isFinite(cost) ? cost : null;
}

const SESSION_LIMITS: ReadonlySet<string> = new Set(
  SESSION_REFUSED_LIMIT_VALUES,
);

/**
 * Which of the session's own limits refused its latest recorded call since
 * its last completed turn, or null, bounded as budgetAccountRefused is.
 */
export async function sessionLimitRefused(
  tx: Database,
  sessionId: string,
): Promise<SessionRefusedLimit | null> {
  const [row] = await tx
    .select({ limit: sql<string | null>`${events.payload}->>'session_limit'` })
    .from(events)
    .where(
      and(
        eq(events.sessionId, sessionId),
        sql`${events.id} > ${lastCompletedTurnEventId(sessionId)}`,
        sessionLimitRefusalEvent(),
      ),
    )
    .orderBy(desc(events.id))
    .limit(1);
  const limit = row?.limit ?? null;
  return limit !== null && SESSION_LIMITS.has(limit)
    ? (limit as SessionRefusedLimit)
    : null;
}
