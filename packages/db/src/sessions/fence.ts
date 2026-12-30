import { ENDED_ATTEMPT_STATES } from "@werft-ai/contracts";
import type { FenceRejection, WorkerFence } from "@werft-ai/platform";
import {
  and,
  eq,
  getTableColumns,
  gt,
  notInArray,
  type SQL,
  sql,
} from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { DB_NOW_EPOCH_MS, dbNow, parseDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { attempts, sessions } from "../schema.ts";

export type SessionRow = typeof sessions.$inferSelect;
export type AttemptRow = typeof attempts.$inferSelect;

export type Fenced =
  // `at` is the database clock once the row lock was granted.
  | { outcome: "ok"; session: SessionRow; attempt: AttemptRow; at: Date }
  | FenceRejection;

// The fence is taken once, but the checks that follow it are several round
// trips and any of them can block on a lock. The lease is therefore judged
// again just before the first write, so nothing commits — and no work is
// handed out — under a lease that ended mid-transaction.
export function leaseHeld(
  attempt: Pick<AttemptRow, "leaseExpiresAt">,
  at: Date,
): boolean {
  return attempt.leaseExpiresAt.getTime() > at.getTime();
}

// Why the fence does not hold, or null when it does: an expired lease on
// the current epoch is LEASE_EXPIRED, anything else (bumped epoch, ended
// attempt) is STALE_EPOCH. `leaseHeld` is judged on the database clock.
export function fenceRejection(
  row: {
    session: Pick<
      SessionRow,
      "leaseEpoch" | "executionGeneration" | "authRevision"
    >;
    attempt: Pick<
      AttemptRow,
      "leaseEpoch" | "executionGeneration" | "authRevision" | "state"
    >;
  },
  fence: WorkerFence,
  leaseHeld: boolean,
): FenceRejection | null {
  const { session, attempt } = row;
  const epochMatches =
    session.leaseEpoch === fence.leaseEpoch &&
    session.executionGeneration === fence.executionGeneration &&
    session.authRevision === fence.authRevision &&
    attempt.leaseEpoch === fence.leaseEpoch &&
    attempt.executionGeneration === fence.executionGeneration &&
    attempt.authRevision === fence.authRevision &&
    !ENDED_ATTEMPT_STATES.includes(attempt.state);
  if (!epochMatches) return { outcome: "stale_epoch" };
  if (!leaseHeld) return { outcome: "lease_expired" };
  return null;
}

// Every fenced write repeats these predicates so a row the lock did not
// cover (or a concurrent epoch bump) can never be written by a stale
// attempt, independently of the application-level check. Together they are
// the conditions fenceRejection judges on rows already read.
export function fencedSession(fence: WorkerFence) {
  return and(
    eq(sessions.id, fence.sessionId),
    eq(sessions.leaseEpoch, fence.leaseEpoch),
    eq(sessions.executionGeneration, fence.executionGeneration),
    eq(sessions.authRevision, fence.authRevision),
  );
}

export function ownedAttempt(fence: WorkerFence) {
  return and(
    eq(attempts.id, fence.attemptId),
    eq(attempts.sessionId, fence.sessionId),
    eq(attempts.leaseEpoch, fence.leaseEpoch),
    eq(attempts.executionGeneration, fence.executionGeneration),
    eq(attempts.authRevision, fence.authRevision),
    notInArray(attempts.state, ENDED_ATTEMPT_STATES),
  );
}

// `at` is the database time the lease was last judged held at. Re-reading
// the clock inside the write would let the lease end between the check and
// the write, turning an ordinary expiry into a zero-row internal error.
export function fencedAttempt(fence: WorkerFence, at: Date) {
  return and(ownedAttempt(fence), gt(attempts.leaseExpiresAt, at));
}

/** One thing a place asks before it takes an attempt to still hold its session. */
export type HoldCheck =
  | "execution"
  | "epoch"
  | "generation"
  | "auth"
  | "not_ended"
  | "lease";

/**
 * Which checks each place applies when it compares an attempt with its
 * session's binding as the rows hold it now, with no fence a worker
 * presented. They differ, and this table is the one place that says how: a
 * check a place leaves out is left out here, not in a copy of the comparison.
 */
export const HOLD_GATES = {
  /** The attempt a pending request's answer still goes back to. */
  asker: ["epoch", "generation", "auth", "not_ended", "lease"],
  /** The attempt an egress refusal is recorded for. */
  egressDenial: ["not_ended", "lease", "epoch", "generation", "auth"],
  /** The attempt whose open turn a timed park takes over. */
  timedPark: ["not_ended", "epoch", "generation", "auth", "lease"],
  /** The attempt whose turn an exit parks on its approval checkpoint. */
  approvalPark: ["epoch", "generation", "auth"],
  /** An attempt whose checkpoint directory collection still keeps. */
  collection: ["not_ended", "epoch", "generation", "auth"],
  /** The attempt a telemetry credential still speaks for. */
  telemetry: ["epoch", "generation", "auth"],
  /** The binding a claim asked for again is handed back. */
  replay: ["epoch", "generation", "auth"],
  /** The attempt the lease and interrupt sweeps fence, not merely end. */
  reconcile: ["execution", "epoch"],
  /**
   * The attempt draining for a pause that a resume lets carry on. Its lease
   * is judged after, on a clock read only once this has passed.
   */
  pauseDrainer: ["epoch"],
} as const satisfies Record<string, readonly HoldCheck[]>;

export type HoldGate = keyof typeof HOLD_GATES;

type HoldChecksOf<G extends HoldGate> = (typeof HOLD_GATES)[G][number];

/** The columns each check reads, of the session and of the attempt. */
type SessionReads = {
  execution: "executionId";
  epoch: "leaseEpoch";
  generation: "executionGeneration";
  auth: "authRevision";
  not_ended: never;
  lease: never;
};
type AttemptReads = {
  execution: "executionId";
  epoch: "leaseEpoch";
  generation: "executionGeneration";
  auth: "authRevision";
  not_ended: "state";
  lease: "leaseExpiresAt";
};

export type HoldSession<G extends HoldGate = HoldGate> = Pick<
  SessionRow,
  SessionReads[HoldChecksOf<G>]
>;
export type HoldAttempt<G extends HoldGate = HoldGate> = Pick<
  AttemptRow,
  AttemptReads[HoldChecksOf<G>]
>;
/** The instant the lease is judged at, for a gate that judges it. */
type LeaseAt<G extends HoldGate, At> = "lease" extends HoldChecksOf<G>
  ? [at: At]
  : [];

const HOLDS: Record<
  HoldCheck,
  (session: HoldSession, attempt: HoldAttempt, at: Date) => boolean
> = {
  execution: (session, attempt) => session.executionId === attempt.executionId,
  epoch: (session, attempt) => session.leaseEpoch === attempt.leaseEpoch,
  generation: (session, attempt) =>
    session.executionGeneration === attempt.executionGeneration,
  auth: (session, attempt) => session.authRevision === attempt.authRevision,
  not_ended: (_session, attempt) =>
    !ENDED_ATTEMPT_STATES.includes(attempt.state),
  lease: (_session, attempt, at) => leaseHeld(attempt, at),
};

const HOLD_CONDITIONS: Record<HoldCheck, (at: Date | SQL) => SQL> = {
  execution: () => eq(attempts.executionId, sessions.executionId),
  epoch: () => eq(attempts.leaseEpoch, sessions.leaseEpoch),
  generation: () =>
    eq(attempts.executionGeneration, sessions.executionGeneration),
  auth: () => eq(attempts.authRevision, sessions.authRevision),
  not_ended: () => notInArray(attempts.state, ENDED_ATTEMPT_STATES),
  lease: (at) => gt(attempts.leaseExpiresAt, at),
};

/** Whether the attempt passes every check of the gate, on rows already read. */
export function attemptHolds<G extends HoldGate>(
  gate: G,
  session: HoldSession<G>,
  attempt: HoldAttempt<G>,
  ...given: LeaseAt<G, Date>
): boolean {
  // The gate's own types asked for every column and argument its checks read.
  const facts = {
    session: session as HoldSession,
    attempt: attempt as HoldAttempt,
  };
  const at = given[0] as Date;
  return HOLD_GATES[gate].every((check) =>
    HOLDS[check](facts.session, facts.attempt, at),
  );
}

/**
 * The same gate as conditions on `attempts` joined to its `sessions` row, to
 * spread into the query's own `and`: a statement keeps the text it had when
 * the comparisons were written out in it.
 */
export function attemptHoldsConditions<G extends HoldGate>(
  gate: G,
  ...given: LeaseAt<G, Date | SQL>
): SQL[] {
  const at = given[0] as Date | SQL;
  return HOLD_GATES[gate].map((check) => HOLD_CONDITIONS[check](at));
}

// Both tables have an `id`; the CTE's output columns need unique names.
function prefixed<T extends Record<string, PgColumn>>(
  columns: T,
  prefix: string,
) {
  return Object.fromEntries(
    Object.entries(columns).map(([key, column]) => [
      key,
      sql`${column}`.mapWith(column).as(`${prefix}${column.name}`),
    ]),
  ) as { [K in keyof T]: SQL.Aliased<T[K]["_"]["data"]> };
}

/**
 * Holds the session and attempt rows shared until the transaction ends, in
 * the order acquireFence takes them, and judges the attempt's own fence on
 * them: a write recorded under it lands before any epoch bump, or not at all.
 * Null while the attempt is current and its lease held.
 */
/** When the attempt started; null for one this database does not hold. */
export async function attemptStartedAt(
  tx: Database,
  attemptId: string,
): Promise<Date | null> {
  const [row] = await tx
    .select({ startedAt: attempts.startedAt })
    .from(attempts)
    .where(eq(attempts.id, attemptId))
    .limit(1);
  return row?.startedAt ?? null;
}

export async function holdAttemptFence(
  tx: Database,
  input: { sessionId: string; attemptId: string },
): Promise<FenceRejection | null> {
  const [row] = await tx
    .select({
      session: {
        leaseEpoch: sessions.leaseEpoch,
        executionGeneration: sessions.executionGeneration,
        authRevision: sessions.authRevision,
      },
      attempt: {
        leaseEpoch: attempts.leaseEpoch,
        executionGeneration: attempts.executionGeneration,
        authRevision: attempts.authRevision,
        state: attempts.state,
        leaseExpiresAt: attempts.leaseExpiresAt,
      },
    })
    .from(sessions)
    .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
    .where(
      and(eq(sessions.id, input.sessionId), eq(attempts.id, input.attemptId)),
    )
    .limit(1)
    .for("share");
  if (!row) return { outcome: "stale_epoch" };
  const at = await dbNow(tx);
  const { attempt } = row;
  return fenceRejection(row, { ...input, ...attempt }, leaseHeld(attempt, at));
}

// The session row, then the attempt row: every fenced write takes them in this
// order. Not the full update lock, which a row that only references the two
// would wait on. A stop takes the full one and still waits for this. Nothing
// under a fence may raise it: a holder of such a reference can be waiting for
// another row of this transaction. Columns come out as s_<column> and
// a_<column>.
export function lockFenceRows(tx: Database, fence: WorkerFence) {
  return tx
    .select({
      session: prefixed(getTableColumns(sessions), "s_"),
      attempt: prefixed(getTableColumns(attempts), "a_"),
    })
    .from(sessions)
    .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
    .where(
      and(eq(sessions.id, fence.sessionId), eq(attempts.id, fence.attemptId)),
    )
    .limit(1)
    .for("no key update");
}

/**
 * fenceRejection as SQL over a row of lockFenceRows, its columns named as
 * they come out, with the lease judged at `at`: 'stale_epoch',
 * 'lease_expired' or 'ok'.
 */
export function lockedFenceVerdict(fence: WorkerFence, at: SQL): SQL {
  const ended = sql.join(
    ENDED_ATTEMPT_STATES.map((state) => sql`${state}`),
    sql`, `,
  );
  return sql`CASE
    WHEN NOT ("s_lease_epoch" = ${fence.leaseEpoch}
      AND "a_lease_epoch" = ${fence.leaseEpoch}
      AND "s_execution_generation" = ${fence.executionGeneration}
      AND "a_execution_generation" = ${fence.executionGeneration}
      AND "s_auth_revision" = ${fence.authRevision}
      AND "a_auth_revision" = ${fence.authRevision}
      AND "a_state" NOT IN (${ended}))
    THEN 'stale_epoch'
    WHEN NOT ("a_lease_expires_at" > ${at})
    THEN 'lease_expired'
    ELSE 'ok' END`;
}

// Locks the session and attempt rows and judges the fence on them; an
// unknown binding is STALE_EPOCH. One statement: the clock is read in the
// outer SELECT, above the CTE's row lock, so it is taken after any lock wait
// and judges the rows the lock returned.
export async function acquireFence(
  tx: Database,
  fence: WorkerFence,
): Promise<Fenced> {
  const locked = tx.$with("fence_locked").as(lockFenceRows(tx, fence));
  const [row] = await tx
    .with(locked)
    .select({
      session: locked.session,
      attempt: locked.attempt,
      epochMs: DB_NOW_EPOCH_MS,
    })
    .from(locked);
  if (!row) return { outcome: "stale_epoch" };
  const at = parseDbNow(row.epochMs);
  const { session, attempt } = row;
  const rejected = fenceRejection(row, fence, leaseHeld(attempt, at));
  if (rejected) return rejected;
  // The token has now been accepted for something, whatever that was: an
  // event on no turn, a poll that found nothing. That closes the one-shot
  // bootstrap replay, which would otherwise hand this binding to whoever
  // still holds the nonce and fence the working worker out.
  if (attempt.state === "allocated") {
    await tx
      .update(attempts)
      .set({ state: "starting" })
      .where(eq(attempts.id, attempt.id));
    return {
      outcome: "ok",
      session,
      attempt: { ...attempt, state: "starting" },
      at,
    };
  }
  return { outcome: "ok", session, attempt, at };
}
