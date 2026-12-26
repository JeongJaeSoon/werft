import { eq } from "drizzle-orm";
import {
  attemptReadsOnly,
  causeIsLookAround,
  causeOfTurn,
} from "../github/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  attempts,
  type sessions,
  type turns,
} from "../schema.ts";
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
  if (session.agentReleaseId === null) return false;
  const [release] = await tx
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, session.agentReleaseId))
    .limit(1);
  if (release === undefined) return false;
  const { agentId } = release;
  if (!(await attemptReadsOnly(tx, { ...at, agentId }))) return false;
  const cause = await causeOfTurn(tx, {
    sessionId: session.id,
    turn: { id: turn.id },
  });
  return !(await causeIsLookAround(tx, cause, agentId));
}

/**
 * Whether the worker about to be handed this turn is asked to go instead, so
 * that a new one, with none of the attempt's limits, takes it. Asked once per
 * turn and kept on the attempt: a worker that polls again could not save its
 * workspace, or stops its background work for no one, and is handed the turn
 * with the limits still on. The turn after it is asked for anew.
 */
async function asksWorkerChange(
  tx: Database,
  session: Pick<typeof sessions.$inferSelect, "id" | "agentReleaseId">,
  attempt: Pick<AttemptRow, "id" | "stopAskedTurnId">,
  turn: Pick<typeof turns.$inferSelect, "id" | "sessionId">,
): Promise<boolean> {
  if (attempt.stopAskedTurnId === turn.id) return false;
  if (!(await limitsOutlastedBy(tx, session, attempt.id, turn))) return false;
  await tx
    .update(attempts)
    .set({ stopAskedTurnId: turn.id })
    .where(eq(attempts.id, attempt.id));
  return true;
}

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
): Promise<
  { draining: true } | { stopBackground: true; workerChange: true } | null
> {
  const { session, attempt, turn, host, now } = input;
  if (
    session.contextRestartRequestedAt !== null ||
    attempt.relaunchRequestedAt !== null ||
    (await leavesForRelease(tx, sources, session, attempt, host, now))
  ) {
    return { draining: true };
  }
  return (await asksWorkerChange(tx, session, attempt, turn))
    ? { stopBackground: true, workerChange: true }
    : null;
}
