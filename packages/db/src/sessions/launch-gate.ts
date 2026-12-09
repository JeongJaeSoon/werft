import { budgetExceeded, type SessionBudget } from "@werft-ai/platform";
import { and, inArray, isNull, lt, lte, or, type SQL } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import { sessions } from "../schema.ts";

type SessionRow = typeof sessions.$inferSelect;

// What a worker may be launched for and claim: an active session, and a
// resuming one, whose new worker restores the pause's checkpoint first.
export const LAUNCHABLE_ADMISSION_STATES: Array<
  (typeof sessions.admissionState.enumValues)[number]
> = ["active", "resuming"];

// budgetExceeded's negation as a condition on `sessions`, for queries that
// pick sessions that may still run.
export function withinBudget(budget: SessionBudget): SQL {
  const cost = lt(sessions.costUsd, budget.costUsd);
  if (budget.tokens === null) return cost;
  return and(cost, lt(sessions.providerTokens, budget.tokens)) as SQL;
}

/** Nothing is launched for a session while its restore backoff runs. */
function restoreRetryDue() {
  return or(
    isNull(sessions.restoreRetryAt),
    lte(sessions.restoreRetryAt, DB_NOW),
  );
}

/** One thing a place that launches for or binds a session asks of it. */
export type LaunchCheck =
  | "unbound"
  | "admission"
  | "not_revoked"
  | "source_kept"
  | "no_takeover"
  | "within_budget"
  | "restore_due"
  | "not_reclaiming";

/**
 * Which checks each place applies. They differ, and this table is the one
 * place that says how: a check a place leaves out is left out here, not in a
 * copy of the condition. `launchRefusal` judges in the order listed, so the
 * clock is read only once every check before `restore_due` has passed.
 */
export const LAUNCH_GATES = {
  /** The scheduler's launch queue, before its LIMIT. */
  queue: [
    "admission",
    "not_revoked",
    "source_kept",
    "no_takeover",
    "within_budget",
    "restore_due",
    "not_reclaiming",
  ],
  /**
   * A reservation, under the session's row lock: the lock a workspace
   * reclaim claim takes too, so one of the two sees the other.
   */
  reserve: [
    "admission",
    "not_revoked",
    "source_kept",
    "no_takeover",
    "restore_due",
    "within_budget",
    "not_reclaiming",
  ],
  /** The session a claim picks. */
  claimCandidate: [
    "unbound",
    "admission",
    "not_revoked",
    "source_kept",
    "no_takeover",
    "within_budget",
    "restore_due",
  ],
  /** The picked session again, under its row lock. */
  claimLocked: [
    "unbound",
    "admission",
    "not_revoked",
    "source_kept",
    "no_takeover",
    "within_budget",
    "restore_due",
  ],
  /**
   * A reserved session given up on because the catalog dropped its pair.
   * A restore backoff ends on its own, so a session waiting for it stays in
   * line. A takeover waits on a person and has no end; a launch the claim
   * leaves to wait for it is counted as a failed launch and closes the input
   * as LAUNCH_FAILED, so the takeover is not read here and the session stops
   * for the model now.
   */
  catalogGiveUp: ["unbound", "admission", "within_budget", "restore_due"],
  /** A claim asked for again after its response was lost. */
  replay: ["admission", "not_revoked"],
  /** The write that binds the claimed session. */
  bind: ["unbound", "admission"],
  /** A checkpoint held as unrestorable before anything is launched for it. */
  holdIncompatible: ["admission"],
} as const satisfies Record<string, readonly LaunchCheck[]>;

export type LaunchGate = keyof typeof LAUNCH_GATES;

type ChecksOf<G extends LaunchGate> = (typeof LAUNCH_GATES)[G][number];

/** The session columns each check reads. */
type Reads = {
  unbound: "podId";
  admission: "admissionState";
  not_revoked: "executionRevokedAt";
  source_kept: "sourceDeletedAt";
  no_takeover: "takeoverRequiredAt";
  within_budget: "costUsd" | "providerTokens";
  restore_due: "restoreRetryAt";
  not_reclaiming: "workspaceReclaimId";
};

/** What a gate needs of the session row: the columns its checks read. */
export type LaunchFacts<G extends LaunchGate = LaunchGate> = Pick<
  SessionRow,
  Reads[ChecksOf<G>]
>;

type Budget = { budget: SessionBudget };
/** The database clock, asked for only when a backoff is there to judge. */
type Clock = { now: () => Promise<Date> };
type Budgeted<G extends LaunchGate> = "within_budget" extends ChecksOf<G>
  ? Budget
  : unknown;
type Clocked<G extends LaunchGate> = "restore_due" extends ChecksOf<G>
  ? Clock
  : unknown;
/** No argument at all for a gate whose checks read only the row. */
type Given<T> = unknown extends T ? [] : [at: T];

const PASSES: Record<
  LaunchCheck,
  (session: LaunchFacts, at: Budget & Clock) => boolean | Promise<boolean>
> = {
  unbound: (session) => session.podId === null,
  admission: (session) =>
    LAUNCHABLE_ADMISSION_STATES.includes(session.admissionState),
  not_revoked: (session) => session.executionRevokedAt === null,
  source_kept: (session) => session.sourceDeletedAt === null,
  no_takeover: (session) => session.takeoverRequiredAt === null,
  within_budget: (session, at) => !budgetExceeded(session, at.budget),
  restore_due: async (session, at) =>
    session.restoreRetryAt === null ||
    session.restoreRetryAt <= (await at.now()),
  not_reclaiming: (session) => session.workspaceReclaimId === null,
};

const CONDITIONS: Record<LaunchCheck, (at: Budget) => SQL | undefined> = {
  unbound: () => isNull(sessions.podId),
  admission: () =>
    inArray(sessions.admissionState, LAUNCHABLE_ADMISSION_STATES),
  not_revoked: () => isNull(sessions.executionRevokedAt),
  source_kept: () => isNull(sessions.sourceDeletedAt),
  no_takeover: () => isNull(sessions.takeoverRequiredAt),
  within_budget: (at) => withinBudget(at.budget),
  restore_due: restoreRetryDue,
  not_reclaiming: () => isNull(sessions.workspaceReclaimId),
};

/**
 * The first of the gate's checks the session fails, or null when it passes
 * them all. For a row already read, usually under its lock.
 */
export async function launchRefusal<G extends LaunchGate>(
  gate: G,
  session: LaunchFacts<G>,
  ...given: Given<Budgeted<G> & Clocked<G>>
): Promise<ChecksOf<G> | null> {
  // The gate's own types asked for every column and argument its checks read.
  const facts = session as LaunchFacts;
  const at = given[0] as Budget & Clock;
  const checks: readonly ChecksOf<G>[] = LAUNCH_GATES[gate];
  for (const check of checks) {
    if (!(await PASSES[check](facts, at))) return check;
  }
  return null;
}

/** The same gate as a condition on `sessions`, for a query that picks them. */
export function launchable<G extends LaunchGate>(
  gate: G,
  ...given: Given<Budgeted<G>>
): SQL {
  const at = given[0] as Budget;
  return and(
    ...LAUNCH_GATES[gate].map((check) => CONDITIONS[check](at)),
  ) as SQL;
}
