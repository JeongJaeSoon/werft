import { and, desc, eq } from "drizzle-orm";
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
 * Whether the worker about to be handed this turn is asked to go instead, so
 * that a new one takes it, with none of the attempt's limits and nothing left
 * running by someone who may not ask any more. Asked once per turn and kept
 * on the attempt: a worker that polls again could not save its workspace, or
 * stops its background work for no one, and is handed the turn as it is. The
 * turn after it is asked for anew.
 */
async function asksWorkerChange(
  tx: Database,
  session: typeof sessions.$inferSelect,
  attempt: Pick<AttemptRow, "id" | "stopAskedTurnId">,
  turn: Pick<typeof turns.$inferSelect, "id" | "sessionId">,
): Promise<boolean> {
  if (attempt.stopAskedTurnId === turn.id) return false;
  if (
    !(await limitsOutlastedBy(tx, session, attempt.id, turn)) &&
    !(await askerGone(tx, session, attempt.id))
  ) {
    return false;
  }
  await askedToStop(tx, attempt, turn.id);
  return true;
}

const askedToStop = (
  tx: Database,
  attempt: Pick<AttemptRow, "id">,
  turnRowId: number,
) =>
  tx
    .update(attempts)
    .set({ stopAskedTurnId: turnRowId })
    .where(eq(attempts.id, attempt.id));

/**
 * The same for a worker with no turn in line, once per last turn: null, or
 * the stop its poll is answered with because someone who asked it for a turn
 * could not ask now.
 */
export async function leavesForAskerGone(
  tx: Database,
  session: typeof sessions.$inferSelect,
  attempt: Pick<AttemptRow, "id" | "stopAskedTurnId">,
): Promise<typeof WORKER_CHANGE | null> {
  const [last] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(eq(turns.sessionId, session.id), eq(turns.attemptId, attempt.id)),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  if (last === undefined || attempt.stopAskedTurnId === last.id) return null;
  if (!(await askerGone(tx, session, attempt.id))) return null;
  await askedToStop(tx, attempt, last.id);
  return WORKER_CHANGE;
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
