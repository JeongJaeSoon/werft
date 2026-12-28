import { and, desc, eq } from "drizzle-orm";
import { DB_NOW, dbNow } from "../db-clock.ts";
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
import type { AttemptRow } from "./fence.ts";
import {
  type FollowHost,
  type FollowSources,
  leavesForRelease,
} from "./release-follow.ts";
import { attemptAskersStand } from "./revoked-turns.ts";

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
 * more, from the first time. An answer that never reached it costs it one
 * request timeout and then its budget for asking again (30 s and 60 s,
 * `WORKER_TIMEOUTS`), past which it ends by itself: one that still polls
 * after this has heard the stop, which ends its background work before it
 * saves, and stayed because it could not save.
 */
const STOP_REPEATED_MS = 120_000;

type AskedAttempt = Pick<AttemptRow, "id" | "stopAskedTurnId" | "stopAskedAt">;

/**
 * Whether the worker about to be handed this turn is asked to go instead, so
 * that a new one takes it, with none of the attempt's limits and nothing left
 * running by someone who may not ask any more. For the limits it is asked
 * once per turn: a worker that polls again could not save its workspace, or
 * stops its background work for no one, and is handed the turn as it is. For
 * that person it is asked until it has heard (`toldToGo`). The turn after it
 * is asked for anew.
 */
async function asksWorkerChange(
  tx: Database,
  session: typeof sessions.$inferSelect,
  attempt: AskedAttempt,
  turn: Pick<typeof turns.$inferSelect, "id" | "sessionId">,
): Promise<boolean> {
  const asked = attempt.stopAskedTurnId === turn.id;
  if (await askerGone(tx, session, attempt.id)) {
    if (await toldToGo(tx, attempt, turn.id)) return true;
  } else if (
    !asked &&
    (await limitsOutlastedBy(tx, session, attempt.id, turn))
  ) {
    await markAsked(tx, attempt, turn.id);
    return true;
  }
  // Handed over now: what it leaves running is asked about once it has ended.
  if (asked) await markAsked(tx, attempt, null);
  return false;
}

const markAsked = (
  tx: Database,
  attempt: AskedAttempt,
  turnRowId: number | null,
) =>
  tx
    .update(attempts)
    .set({
      stopAskedTurnId: turnRowId,
      stopAskedAt: turnRowId === null ? null : DB_NOW,
    })
    .where(eq(attempts.id, attempt.id));

/** Tells the worker to go over this turn, unless it has heard so already. */
async function toldToGo(
  tx: Database,
  attempt: AskedAttempt,
  turnRowId: number,
): Promise<boolean> {
  if (attempt.stopAskedTurnId !== turnRowId) {
    await markAsked(tx, attempt, turnRowId);
    return true;
  }
  const since = attempt.stopAskedAt;
  return (
    since !== null &&
    (await dbNow(tx)).getTime() - since.getTime() < STOP_REPEATED_MS
  );
}

/**
 * The same for a worker with no turn in line, over its last turn: null, or
 * the stop its poll is answered with because someone who asked it for a turn
 * could not ask now.
 */
export async function leavesForAskerGone(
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
  if (!(await askerGone(tx, session, attempt.id))) return null;
  return (await toldToGo(tx, attempt, last.id)) ? WORKER_CHANGE : null;
}

const WORKER_CHANGE = { stopBackground: true, workerChange: true } as const;

/**
 * How a worker goes at a turn boundary instead of being handed the turn, or
 * null when it is handed it. The turn runs the agent's settings as they are
 * now, on the worker the next claim binds. So does one after a restart: this
 * engine holds the context given up. So does one whose engine was asked to be
 * started again (`requestAttemptRelaunch`). And one with fewer limits than
 * this attempt has, whose worker first saves what it holds.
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
    (await leavesForRelease(tx, sources, session, attempt, host, now))
  ) {
    return { draining: true };
  }
  return (await asksWorkerChange(tx, session, attempt, turn))
    ? WORKER_CHANGE
    : null;
}
