import {
  PAUSE_REASON_VALUES,
  type SessionStatus,
  type SessionSummary,
  TURN_INPUT_WAIT_EXPIRED_REASON,
} from "@werft-ai/contracts";
import {
  AWAITABLE_STATUSES,
  IN_FLIGHT_STATUSES,
  publicStatus,
  REQUEST_CANCELLED_BY_TEAM_CHANGE,
} from "@werft-ai/platform";
import {
  and,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { type AnyPgColumn, alias } from "drizzle-orm/pg-core";
import type { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  pendingRequests,
  sessions,
  turnContinuations,
  turns,
} from "../schema.ts";
import { attemptHoldsConditions } from "./fence.ts";

/**
 * The attempt that asked still owns the session and is still inside the
 * turn it asked in. Anything less and its callback is gone, whatever the
 * row says: an epoch or auth rotation, an ended attempt, a lapsed lease or
 * a closed turn each mean nobody is left to hand an answer to.
 */
export function askerIsLive(at: Date | typeof DB_NOW) {
  return and(
    ...attemptHoldsConditions("asker", at),
    inArray(turns.status, IN_FLIGHT_STATUSES),
    eq(turns.attemptId, pendingRequests.attemptId),
  );
}

/** A turn already carried on is no group a late answer can still close. */
export async function groupCarriedOn(tx: Database, turnRowId: number) {
  const [carried] = await tx
    .select({ one: sql`1` })
    .from(turnContinuations)
    .where(eq(turnContinuations.parkedTurnId, turnRowId))
    .limit(1);
  return carried !== undefined;
}

// One instant for a whole statement: a status and a count read in the same
// SELECT must not straddle an expiry or a lease end.
const STATEMENT_NOW = sql<Date>`statement_timestamp()`;

// That instant as text, selected beside a status so a later read can judge
// at it: a JS Date would drop the microseconds and miss a boundary row.
export const READ_AT = sql<string>`statement_timestamp()::text`;

// A parked request outlives the attempt that asked: its turn ended with a
// checkpoint, and the answer is what resumes it. What a client can still
// act on before any deadline: `pending_request_count` counts these rows,
// which the list shows beside those held after their expiry, marked so.
export function actionable(at: Date | typeof DB_NOW) {
  return and(
    isNull(pendingRequests.resolvedAt),
    gt(pendingRequests.expiresAt, at),
    or(isNotNull(pendingRequests.parkedAt), askerIsLive(at)),
  );
}

/**
 * A parked request that lapsed unanswered while the platform's park still
 * holds its session paused on it: its group was not carried on, so an
 * answer still counts and carries the turn on. Shown apart from what is
 * open (`actionable`); a session waiting on such a request reads paused,
 * not needs_input. One a change of the agent's managing team cancelled takes
 * no answer. The statement joins the request's session.
 */
export function heldAfterExpiry(at: Date | typeof DB_NOW) {
  return and(
    isNotNull(pendingRequests.parkedAt),
    isNull(pendingRequests.answeredAt),
    or(
      isNull(pendingRequests.settledReason),
      ne(pendingRequests.settledReason, REQUEST_CANCELLED_BY_TEAM_CHANGE),
    ),
    or(
      eq(pendingRequests.settledOutcome, "expired"),
      and(
        isNull(pendingRequests.resolvedAt),
        lte(pendingRequests.expiresAt, at),
      ),
    ),
    eq(sessions.admissionState, "paused"),
    eq(sessions.pauseReason, "awaiting_input"),
    notExists(
      sql`(SELECT 1 FROM ${turnContinuations} c WHERE c.parked_turn_id = ${pendingRequests.turnId})`,
    ),
  );
}

/**
 * A request held live that ran out of its time by `at` with no answer: that
 * ends its turn (endExpiredWait), and the wait of every request beside it.
 * One closed for another reason before then ends nothing, nor does what an
 * MCP server asked: its call is given up and the turn goes on.
 */
export function ranOutLive(
  request: Record<
    "answeredAt" | "parkedAt" | "expiresAt" | "settledOutcome" | "payload",
    AnyPgColumn
  >,
  at: Date | SQL,
) {
  return and(
    sql`${request.payload} -> 'confirm' IS NULL`,
    isNull(request.answeredAt),
    isNull(request.parkedAt),
    lte(request.expiresAt, at),
    or(isNull(request.settledOutcome), eq(request.settledOutcome, "expired")),
  );
}

/**
 * A request beside one of `turnId` asked at `askedAt` that ran out by `at`.
 * One that had run out before then did not end the turn: a worker that asks
 * on after an expiry has taken it for a refusal.
 */
export function ranOutBeside(
  db: Database,
  request: { turnId: SQL | number; askedAt: SQL | Date },
  at: Date | SQL,
) {
  const beside = alias(pendingRequests, "beside");
  return db
    .select({ one: sql`1` })
    .from(beside)
    .where(
      and(
        eq(beside.turnId, request.turnId),
        gt(beside.expiresAt, request.askedAt),
        ranOutLive(beside, at),
      ),
    );
}

/**
 * Whether the outer query's request closed because one beside it ran out of
 * its time. An answer dropped unused (`cancelled`) did when its turn ended
 * on that, whatever its own time; the turn's end is written a moment after
 * the answer's, and until then the requests beside it say so. One with no
 * answer did when it closed, or is now, within its own time.
 */
export function closedWithWait(db: Database) {
  const asked = {
    turnId: sql`${pendingRequests.turnId}`,
    askedAt: sql`${pendingRequests.createdAt}`,
  };
  const closedAt = sql`coalesce(${pendingRequests.resolvedAt}, ${STATEMENT_NOW})`;
  const ofTurn = eq(turns.id, pendingRequests.turnId);
  const turnIs = (condition: SQL) =>
    exists(
      db.select({ one: sql`1` }).from(turns).where(and(ofTurn, condition)),
    );
  return sql<boolean>`coalesce(${and(
    isNull(pendingRequests.parkedAt),
    or(
      and(
        isNull(pendingRequests.answeredAt),
        gt(pendingRequests.expiresAt, closedAt),
        exists(ranOutBeside(db, asked, closedAt)),
      ),
      and(
        isNotNull(pendingRequests.answeredAt),
        eq(pendingRequests.settledOutcome, "cancelled"),
        or(
          turnIs(eq(turns.terminalReason, TURN_INPUT_WAIT_EXPIRED_REASON)),
          and(
            turnIs(inArray(turns.status, IN_FLIGHT_STATUSES)),
            exists(ranOutBeside(db, asked, sql`${pendingRequests.settledAt}`)),
          ),
        ),
      ),
    ),
  )}, false)`;
}

/** What a person can answer now: open, or held after its expiry. */
export function answerable(at: Date | typeof DB_NOW) {
  return or(actionable(at), heldAfterExpiry(at));
}

/**
 * The actionable requests of the outer query's `sessions` row, which
 * `askerIsLive` compares their attempt against. Read beside that row, in the
 * same statement, so its status and its count come from one snapshot.
 */
export function actionableOfSession(
  db: Database,
  kind?: "permission" | "question",
  also?: SQL,
) {
  return db
    .select({ one: sql`1` })
    .from(pendingRequests)
    .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(
      and(
        eq(pendingRequests.sessionId, sessions.id),
        actionable(STATEMENT_NOW),
        kind === undefined ? undefined : eq(pendingRequests.kind, kind),
        also,
      ),
    );
}

/** Whether the session `sessionId` waits on a person's approval, in any statement. */
export const sessionAwaitsApproval = (db: Database, sessionId: SQL) =>
  sql<boolean>`EXISTS (SELECT 1 FROM ${sessions}
    WHERE ${sessions.id} = ${sessionId}
      AND ${exists(actionableOfSession(db, "permission"))})`;

/** The kinds of request the outer query's `sessions` row waits on, read as `actionableOfSession` is. */
export function awaitingOfSession(db: Database) {
  const kinds = db
    .selectDistinct({ kind: pendingRequests.kind })
    .from(pendingRequests)
    .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(
      and(
        eq(pendingRequests.sessionId, sessions.id),
        actionable(STATEMENT_NOW),
      ),
    )
    .orderBy(pendingRequests.kind);
  return sql<NonNullable<SessionSummary["awaiting"]>>`ARRAY(${kinds})`;
}

/** What a session's row says it is doing, given the kinds of request it waits on. */
export function sessionStanding(
  row: Pick<typeof sessions.$inferSelect, "status" | "pauseReason">,
  awaiting: NonNullable<SessionSummary["awaiting"]>,
) {
  const status = publicStatus(row.status, awaiting.length > 0);
  return {
    status,
    awaiting: status === "needs_input" ? awaiting : [],
    pause_reason:
      PAUSE_REASON_VALUES.find((value) => value === row.pauseReason) ?? null,
  };
}

/**
 * The sessions with an actionable request, each once, and whether one asks
 * for a permission or a question: `actionableOfSession` joined to each
 * request's own session, for a read over every session to hash these few
 * rather than probe each session's requests.
 */
export function actionableKindsBySession(db: Database) {
  return db
    .select({
      sessionId: pendingRequests.sessionId,
      permission:
        sql<boolean>`bool_or(${pendingRequests.kind} = 'permission')`.as(
          "permission",
        ),
      question: sql<boolean>`bool_or(${pendingRequests.kind} = 'question')`.as(
        "question",
      ),
    })
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(actionable(STATEMENT_NOW))
    .groupBy(pendingRequests.sessionId)
    .as("actionable_kinds");
}

/**
 * Whether publicStatus reads the outer query's `sessions` row as
 * needs_input: a status it can turn, with a request a person can still
 * answer. The one test the session list's `?status=` and a progress
 * message both read.
 */
export function sessionNeedsInput(db: Database) {
  return and(
    inArray(sessions.status, AWAITABLE_STATUSES),
    exists(actionableOfSession(db)),
  );
}

/**
 * Whether the outer query's `sessions` row shows `status`: what a list's
 * `?status=` filters on and a count counts, not the stored column.
 */
export function publicStatusOfSessionIs(db: Database, status: SessionStatus) {
  if (status === "needs_input") {
    return and(
      sessionNeedsInput(db),
      // Implied by `sessionNeedsInput`, but uncorrelated: the plan can start
      // from the few open requests instead of every session of the owner.
      inArray(
        sessions.id,
        db
          .select({ id: pendingRequests.sessionId })
          .from(pendingRequests)
          .where(
            and(
              isNull(pendingRequests.resolvedAt),
              gt(pendingRequests.expiresAt, STATEMENT_NOW),
            ),
          ),
      ),
    );
  }
  const waiting = actionableOfSession(db);
  if (status === "running") {
    return and(
      inArray(sessions.status, IN_FLIGHT_STATUSES),
      notExists(waiting),
    );
  }
  if (status === "idle") {
    return and(eq(sessions.status, status), notExists(waiting));
  }
  return eq(sessions.status, status);
}

/**
 * Whether the session has a request a person can still answer at `at`: the
 * projection above, judged at one instant a writer already holds, so a
 * before and an after read in one transaction cannot straddle an expiry.
 */
export async function awaitingInputAt(
  tx: Database,
  sessionId: string,
  at: Date,
): Promise<boolean> {
  const [row] = await tx
    .select({ one: sql`1` })
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(and(eq(pendingRequests.sessionId, sessionId), actionable(at)))
    .limit(1);
  return row !== undefined;
}

// The same, for the outer query's `turns` row.
export function actionableOfTurn(db: Database) {
  return db
    .select({ one: sql`1` })
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
    .where(
      and(
        // Redundant with turn_id, but it is what the unresolved-by-session
        // index is keyed on.
        eq(pendingRequests.sessionId, turns.sessionId),
        eq(pendingRequests.turnId, turns.id),
        actionable(STATEMENT_NOW),
      ),
    );
}

/**
 * The one request the outer statement names, while a person can still
 * answer it: open, or held after its expiry. What its card's buttons stay
 * up under.
 */
export function answerableRequest(
  db: Database,
  requestId: SQL,
  sessionId: SQL,
) {
  return db
    .select({ one: sql`1` })
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(
      and(
        sql`${pendingRequests.requestId} = ${requestId}`,
        sql`${pendingRequests.sessionId} = ${sessionId}`,
        answerable(STATEMENT_NOW),
        takesAnswers(),
      ),
    );
}

/** The message that started the session still stands. */
export const sourceStands = () => isNull(sessions.sourceDeletedAt);

/** Paused, and not by the platform's own park: nothing goes on until a resume. */
export const pausedForGood = (session: {
  admissionState: string;
  pauseReason: string | null;
}) =>
  session.admissionState === "paused" &&
  session.pauseReason !== "awaiting_input";

/**
 * The session's requests take answers now: each is refused once the message
 * that started it is deleted, even while its worker stops, and while it is
 * paused otherwise than for them (`pausedForGood`), until it is resumed. The
 * statement joins the request's session.
 */
export const takesAnswers = () =>
  and(
    sourceStands(),
    sql`NOT (${sessions.admissionState} = 'paused'
      AND ${sessions.pauseReason} IS DISTINCT FROM 'awaiting_input')`,
  ) as SQL;

/**
 * The request the outer statement names waits out a pause: it takes no answer
 * until its session is resumed, and then does again.
 */
export function requestHeldByPause(
  db: Database,
  requestId: SQL,
  sessionId: SQL,
) {
  return db
    .select({ one: sql`1` })
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .where(
      and(
        sql`${pendingRequests.requestId} = ${requestId}`,
        sql`${pendingRequests.sessionId} = ${sessionId}`,
        isNotNull(pendingRequests.parkedAt),
        isNull(pendingRequests.resolvedAt),
        gt(pendingRequests.expiresAt, STATEMENT_NOW),
        sourceStands(),
        sql`NOT ${takesAnswers()}`,
      ),
    );
}

/**
 * The same, for any request of the parked turn the outer statement names. A
 * parked request outlives its asker, so no attempt is read.
 */
export function answerableInParkedTurn(
  db: Database,
  turnRowId: SQL,
  sessionId: SQL,
) {
  return db
    .select({ one: sql`1` })
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .where(
      and(
        sql`${pendingRequests.sessionId} = ${sessionId}`,
        sql`${pendingRequests.turnId} = ${turnRowId}`,
        isNotNull(pendingRequests.parkedAt),
        or(
          and(
            isNull(pendingRequests.resolvedAt),
            gt(pendingRequests.expiresAt, STATEMENT_NOW),
          ),
          heldAfterExpiry(STATEMENT_NOW),
        ),
      ),
    );
}

/**
 * The same, for any parked turn of the session. `sessionId` names no column of
 * a `sessions` row: this statement has one of its own.
 */
const answerableParked = (db: Database, sessionId: SQL) =>
  answerableInParkedTurn(db, sql`${pendingRequests.turnId}`, sessionId);

/**
 * Whether the outer query's `sessions` row stands still for what a person can
 * answer now: open, or held after its expiry (`answerable`). The session stays
 * paused on a parked request after it was refused, and after the message it
 * began with was deleted, which closes every one.
 */
export const waitsForPerson = (db: Database) =>
  sql<boolean>`(${takesAnswers()} AND (EXISTS (${actionableOfSession(db)})
    OR (${sessions.pauseReason} = 'awaiting_input' AND EXISTS (
      SELECT 1 FROM (SELECT ${sessions.id} AS id) own
      WHERE EXISTS (${answerableParked(db, sql`own.id`)})))))`;

/**
 * What a client can answer now, for a statement that joins the request's
 * session, attempt and turn itself.
 */
export function actionableNow() {
  return actionable(STATEMENT_NOW);
}
