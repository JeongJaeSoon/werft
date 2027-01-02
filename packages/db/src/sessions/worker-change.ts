import { and, desc, eq, type SQL } from "drizzle-orm";
import { DB_NOW, dbNow, fromDbNow } from "../db-clock.ts";
import {
  attemptReadsOnly,
  causeIsLookAround,
  causeOfTurn,
} from "../github/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, attempts, type sessions, turns } from "../schema.ts";
import {
  attemptRequestersOf,
  turnAskedFromOutside,
} from "./attempt-requesters.ts";
import { builtinToolsMoved } from "./builtin-tools.ts";
import type { AttemptRow, Fenced, SessionRow } from "./fence.ts";
import {
  type FollowHost,
  type FollowSources,
  leavesForRelease,
} from "./release-follow.ts";
import { attemptAskersStand } from "./revoked-turns.ts";
import { saveBlockOfRow } from "./save-block-row.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

type SessionAgent = Pick<typeof sessions.$inferSelect, "agentReleaseId">;

async function agentOf(
  tx: Database,
  { agentReleaseId }: SessionAgent,
): Promise<string | null> {
  if (agentReleaseId === null) return null;
  const [release] = await tx
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, agentReleaseId))
    .limit(1);
  return release?.agentId ?? null;
}

/**
 * Whether someone who asked this attempt for a turn could not ask now. What
 * their turn left running goes with the worker.
 */
async function askerGone(
  tx: Database,
  session: SessionAgent &
    Pick<typeof sessions.$inferSelect, "id" | "workspaceId">,
  attemptId: string,
): Promise<boolean> {
  if (session.workspaceId === null) return false;
  return !(await attemptAskersStand(tx, {
    sessionId: session.id,
    attemptId,
    workspaceId: session.workspaceId,
    agentId: await agentOf(tx, session),
  }));
}

/**
 * Whether the attempt keeps a limit that the turn does not have. A limit
 * stays with the attempt that ran the turn it came from: lent no credential
 * for who asked, or only reading for a look-around run.
 */
async function limitsOutlastedBy(
  tx: Database,
  session: Pick<typeof sessions.$inferSelect, "id" | "agentReleaseId">,
  attemptId: string,
  turn: Pick<typeof turns.$inferSelect, "id" | "sessionId">,
): Promise<boolean> {
  const at = { sessionId: session.id, attemptId };
  const { attemptRequesters } = await attemptRequestersOf(tx, at);
  if (attemptRequesters === "none") return false;
  if (
    attemptRequesters !== "inside" &&
    !(await turnAskedFromOutside(tx, turn))
  ) {
    return true;
  }
  const agentId = await agentOf(tx, session);
  if (agentId === null) return false;
  if (!(await attemptReadsOnly(tx, { ...at, agentId }))) return false;
  const cause = await causeOfTurn(tx, {
    sessionId: session.id,
    turn: { id: turn.id },
  });
  return !(await causeIsLookAround(tx, cause, agentId));
}

/**
 * How long a worker is told the same stop for someone who may not ask any
 * more, from the first time, unless it is seen to act on it (`stopHeard`).
 * An answer that never reached it costs it one request timeout and then its
 * budget for asking again (30 s and 60 s, `WORKER_TIMEOUTS`), past which it
 * ends by itself: one that still polls after this has heard the stop, which
 * ends its background work before it saves, and stayed because it could not
 * save.
 */
const STOP_REPEATED_MS = 120_000;

type AskedAttempt = Pick<AttemptRow, "id" | "stopAskedTurnId" | "stopAskedAt">;

/**
 * Whether the worker about to be handed this turn is asked to go instead, so
 * that a new one takes it with none of the attempt's limits. It is asked once
 * per turn: a worker that polls again could not save its workspace, or stops
 * its background work for no one, and is handed the turn as it is. Once it
 * was handed a turn, it is asked anew.
 */
async function asksWorkerChange(
  tx: Database,
  session: typeof sessions.$inferSelect,
  attempt: AskedAttempt,
  turn: Pick<typeof turns.$inferSelect, "id" | "sessionId">,
): Promise<boolean> {
  if (
    attempt.stopAskedTurnId !== turn.id &&
    (await limitsOutlastedBy(tx, session, attempt.id, turn))
  ) {
    await markAsked(tx, attempt, turn.id, null);
    return true;
  }
  // Handed over now: what it leaves running is asked about once it has ended.
  if (attempt.stopAskedTurnId !== null || attempt.stopAskedAt !== null) {
    await forgetAsked(tx, attempt);
  }
  return false;
}

/**
 * The stop for a worker with a turn in line that someone who may not ask any
 * more has asked for a turn, or null when there is no such person. It is
 * never handed the turn, which waits for its save or for the next worker, and
 * the thread is told so. Once the worker has heard and its save failed, it is
 * told why, and that a person may start over without it: a restart asked for
 * is that choice, and the worker then drains (`leavesAtBoundary`).
 */
export async function savesBeforeTurn(
  tx: Database,
  notices: Pick<
    SessionThreadNotices,
    "tellTurnAfterSave" | "tellTurnWaitsForSave"
  >,
  { session, attempt }: Extract<Fenced, { outcome: "ok" }>,
  turn: Pick<typeof turns.$inferSelect, "id" | "sequence">,
): Promise<typeof WORKER_CHANGE | null> {
  if (
    session.contextRestartRequestedAt !== null ||
    !(await askerGone(tx, session, attempt.id))
  ) {
    return null;
  }
  const waits = { sessionId: session.id, turnSequence: turn.sequence };
  if (
    !(await toldToGo(tx, attempt, turn.id)) &&
    session.checkpointPendingReason !== null
  ) {
    await notices.tellTurnWaitsForSave(tx, {
      ...waits,
      block: saveBlockOfRow(session),
      // The mark of a worker on a volume that goes with it.
      files: session.workspaceAwayAttemptId === attempt.id ? "lost" : "kept",
    });
  } else {
    await notices.tellTurnAfterSave(tx, waits);
  }
  return WORKER_CHANGE;
}

/**
 * Whether a turn in line of the session waits until the work before it is
 * saved (`savesBeforeTurn`), by its row and its newest attempt. Not while
 * something else holds it, which that save does not end.
 */
export const turnWaitsForSave = (
  session: SessionRow,
  attempt: Pick<AttemptRow, "stopAskedAt"> | undefined,
): boolean =>
  session.admissionState === "active" &&
  session.executionId !== null &&
  session.takeoverRequiredAt === null &&
  (session.checkpointPendingReason === null ||
    saveBlockOfRow(session) !== null) &&
  session.contextRestartRequestedAt === null &&
  attempt?.stopAskedAt != null;

/**
 * `at` is set only for a stop over someone who may not ask any more. With no
 * turn beside it, the worker was marked but not told yet (`markAskersGone`).
 */
const markAsked = (
  tx: Database,
  attempt: AskedAttempt,
  turnRowId: number | null,
  at: SQL<Date> | null,
) =>
  tx
    .update(attempts)
    .set({ stopAskedTurnId: turnRowId, stopAskedAt: at })
    .where(eq(attempts.id, attempt.id));

const forgetAsked = (tx: Database, attempt: AskedAttempt) =>
  markAsked(tx, attempt, null, null);

/**
 * The attempt asked where its next checkpoint goes, or said why it takes
 * none. Its worker does one thing at a time, so it is past the poll that was
 * answered with the stop: told again, it would only save again ahead of the
 * time it keeps for a save that failed.
 */
export async function stopHeard(
  tx: Database,
  attempt: AskedAttempt,
): Promise<void> {
  if (attempt.stopAskedAt === null || attempt.stopAskedTurnId === null) return;
  await markAsked(
    tx,
    attempt,
    attempt.stopAskedTurnId,
    fromDbNow(-STOP_REPEATED_MS),
  );
}

/**
 * Tells the worker to go, unless it has heard so since a poll last found that
 * everyone who asked it still may, and since the last turn it was handed.
 */
async function toldToGo(
  tx: Database,
  attempt: AskedAttempt,
  turnRowId: number,
): Promise<boolean> {
  const since = attempt.stopAskedAt;
  if (since === null || attempt.stopAskedTurnId === null) {
    await markAsked(tx, attempt, turnRowId, DB_NOW);
    return true;
  }
  return (await dbNow(tx)).getTime() - since.getTime() < STOP_REPEATED_MS;
}

/**
 * The same for a worker with no turn in line, over its last turn: null, or
 * the stop its poll is answered with because someone who asked it for a turn
 * could not ask now.
 */
export async function leavesIdle(
  tx: Database,
  session: typeof sessions.$inferSelect,
  attempt: AskedAttempt,
): Promise<typeof WORKER_CHANGE | null> {
  const [last] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(eq(turns.sessionId, session.id), eq(turns.attemptId, attempt.id)),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  if (last === undefined) return null;
  if (!(await askerGone(tx, session, attempt.id))) {
    // Whoever is gone after this poll is told of anew.
    if (attempt.stopAskedAt !== null) await forgetAsked(tx, attempt);
    return null;
  }
  return (await toldToGo(tx, attempt, last.id)) ? WORKER_CHANGE : null;
}

const WORKER_CHANGE = { stopBackground: true, workerChange: true } as const;

/**
 * How a worker goes at a turn boundary instead of being handed the turn, or
 * null when it is handed it. The turn runs the agent's settings as they are
 * now, on the worker the next claim binds; its values of the engine's own
 * tools even where the session is kept from the active release. So does one
 * after a restart: this engine holds the context given up. So does one whose engine was asked to be
 * started again (`requestAttemptRelaunch`). And one with fewer limits than
 * this attempt has, whose worker first saves what it holds. Judged after
 * `savesBeforeTurn`.
 */
export async function leavesAtBoundary(
  tx: Database,
  sources: FollowSources,
  input: {
    session: typeof sessions.$inferSelect;
    attempt: AttemptRow;
    turn: Pick<typeof turns.$inferSelect, "id" | "sessionId">;
    host: Partial<FollowHost>;
    now: Date;
  },
): Promise<{ draining: true } | typeof WORKER_CHANGE | null> {
  const { session, attempt, turn, host, now } = input;
  if (
    session.contextRestartRequestedAt !== null ||
    attempt.relaunchRequestedAt !== null ||
    (await leavesForRelease(tx, sources, session, attempt, host, now)) ||
    (await builtinToolsMoved(tx, session, attempt))
  ) {
    return { draining: true };
  }
  return (await asksWorkerChange(tx, session, attempt, turn))
    ? WORKER_CHANGE
    : null;
}
