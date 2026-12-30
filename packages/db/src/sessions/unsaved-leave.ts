import { randomUUID } from "node:crypto";
import {
  checkpointBlockReasonSchema,
  type SaveBlock,
  TURN_EMERGENCY_STOPPED_REASON,
  UNSAVED_WORK_DROPPED_SUBTYPE,
  type UnsavedLeftFor,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  budgetExceeded,
  type ClaimCatalog,
  LEAVES_UNSAVED,
  type ReleaseInput,
  type SessionBudget,
  storedPendingReasonBlocks,
  storedPendingReasonHoldsWork,
  UNSAVED_RULES,
} from "@werft-ai/platform";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  ne,
  type SQL,
  sql,
} from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { DB_NOW, dbNow, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  sessionEndingNotices,
  sessionEndings,
  sessions,
  turns,
  workerLaunches,
} from "../schema.ts";
import {
  type ContextCoverage,
  contextCoverage,
  contextGap,
} from "./context-gap.ts";
import { pushKeepsWork, savesStillFail } from "./ending-rows.ts";
import type { Fenced, SessionRow } from "./fence.ts";
import { pauseBlocker } from "./pause-control.ts";
import { hasRestorePoint } from "./pause-policy.ts";
import { saveBlockOfRow, saveCauseTold } from "./save-block-row.ts";
import {
  leaveUnknownTurns,
  savedAtOf,
  UNSAVED_TOLD_CLEARED,
} from "./saved-point.ts";
import { askersOf } from "./session-endings.ts";
import { recordEvent } from "./session-events.ts";
import {
  idleForSec,
  launchAsks,
  mayLeaveUnsaved,
  stayedSinceLastTurn,
} from "./slot-room.ts";
import { leftUnknown, notBeforeInput } from "./status-sets.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

/** What stands in the way of these does not end by itself. */
const TOLD_SOON: readonly (string | null)[] = [
  null,
  checkpointBlockReasonSchema.enum.publish_failed,
  checkpointBlockReasonSchema.enum.workspace_too_large,
];

/**
 * Whether the saves of an active session fail in a way its next worker can
 * go on from: a reason that holds work back is a person's to settle.
 */
function failsToSave(session: SessionRow): boolean {
  return (
    session.admissionState === "active" &&
    session.contextRestartRequestedAt === null &&
    !storedPendingReasonHoldsWork(session.checkpointPendingReason)
  );
}

const hasRepository = (session: SessionRow): boolean =>
  session.repositoryMode === "repository";

const toldForSec = (): SQL<number | null> =>
  sql<number | null>`extract(epoch FROM ${DB_NOW} - ${sessions.unsavedToldAt})`;

const past = (seconds: number | null | undefined, ms: number): boolean =>
  seconds != null && Number(seconds) * 1_000 >= ms;

/**
 * What a poll does about saves that keep failing, with no turn in line and
 * under the session lock its fence holds: the thread is told first, and once
 * the worker may go without them (`mayLeaveUnsaved`) it is told to, for a
 * person who waits for its seat (`asked`, a handover its poll reads) or
 * after `UNSAVED_RULES.unwaitedMs`. No sweep does this: a session
 * whose worker does not poll has no worker to send away. Unless workers are
 * sent away at all (`leaves`), the thread hears only that its work is not
 * being saved, which is no such telling and is not recorded as one.
 */
export async function unsavedAtPoll(
  tx: Database,
  notices: Pick<
    SessionThreadNotices,
    "tellNotSaved" | "tellSaveCause" | "tellSavesFailing"
  >,
  { session, attempt }: Extract<Fenced, { outcome: "ok" }>,
  {
    asked,
    leaves = LEAVES_UNSAVED,
  }: { asked: boolean; leaves: boolean | undefined },
): Promise<{ leaveUnsaved: true } | null> {
  if (!failsToSave(session)) return null;
  const pending = session.checkpointPendingReason;
  if (
    pending === null &&
    !contextGap(session, await contextCoverage(tx, session))
  ) {
    return null;
  }
  const [facts] = await tx
    .select({
      idleForSec: idleForSec(),
      stayed: sql<boolean>`${stayedSinceLastTurn()}`,
      mayGo: sql<boolean>`${mayLeaveUnsaved()}`,
    })
    .from(workerLaunches)
    .innerJoin(sessions, eq(sessions.executionId, workerLaunches.executionId))
    .where(eq(workerLaunches.executionId, attempt.executionId))
    .limit(1);
  if (facts === undefined) return null;
  const block = saveBlockOfRow(session);
  const stretch = {
    sessionId: session.id,
    pointerRevision: session.checkpointRevision,
    unsavedTurn: session.unsavedTurnSequence,
  };
  if (session.unsavedToldAt === null) {
    const tellAfterMs = TOLD_SOON.includes(pending)
      ? UNSAVED_RULES.tellAfterMs
      : UNSAVED_RULES.tellWaitingAfterMs;
    if (!facts.stayed && !past(facts.idleForSec, tellAfterMs)) return null;
    const said = { ...stretch, pushable: pushKeepsWork(session), block };
    if (!leaves) {
      await notices.tellNotSaved(tx, {
        ...said,
        tooLarge:
          pending === checkpointBlockReasonSchema.enum.workspace_too_large,
      });
      return null;
    }
    const told = await notices.tellSavesFailing(tx, said);
    if (block !== null) await causeTold(tx, session, block);
    const toldAt = told === "undelivered" ? await inInbox(tx, session) : told;
    if (toldAt !== null) {
      await tx
        .update(sessions)
        .set({ unsavedToldAt: toldAt })
        .where(eq(sessions.id, session.id));
    }
    return null;
  }
  // Told by a later release, which this one was gone back to from.
  if (!leaves) return null;
  // One nobody knows is no news to whoever was told of another.
  if (block !== null && block.kind !== "unknown" && !saveCauseTold(session)) {
    await notices.tellSaveCause(tx, { ...stretch, block });
    await causeTold(tx, session, block);
  }
  return facts.mayGo &&
    (asked || past(facts.idleForSec, UNSAVED_RULES.unwaitedMs))
    ? { leaveUnsaved: true }
    : null;
}

/** `block` is what the thread was just told of, or no thread is there to be. */
async function causeTold(
  tx: Database,
  session: SessionRow,
  block: SaveBlock,
): Promise<void> {
  if (saveCauseTold(session)) return;
  await tx
    .update(sessions)
    .set({ checkpointPendingCause: { ...block, told: true } })
    .where(eq(sessions.id, session.id));
}

/**
 * The telling no thread has, in the console's inbox of whoever the last
 * turn's work was for, once a stretch. When it counts as told: once one of
 * them has seen it, or from when it was put there after
 * `UNSAVED_RULES.unseenMs`, which is also how it ends when there is no one
 * to tell; null until then.
 */
async function inInbox(tx: Database, session: SessionRow) {
  const [told] = await tx
    .select({
      id: sessionEndings.receiptId,
      at: sql<Date | null>`COALESCE(
        (SELECT min(n.seen_at) FROM session_ending_notices n
          WHERE n.receipt_id = ${sessionEndings.receiptId}),
        CASE WHEN ${sessionEndings.createdAt} <= ${fromDbNow(-UNSAVED_RULES.unseenMs)}
          THEN ${sessionEndings.createdAt} END)`.mapWith(
        sessionEndings.createdAt,
      ),
    })
    .from(sessionEndings)
    .innerJoin(sessions, eq(sessions.id, sessionEndings.sessionId))
    .where(and(eq(sessions.id, session.id), savesStillFail()))
    .limit(1);
  if (told !== undefined) return told.at;
  const { lastRanTurn, unsavedTurn } = await contextCoverage(tx, session);
  // No turn ran since the last telling or fresh start (`savesStillFail`):
  // there is no one's work to tell of, and waiting would keep the seat.
  if (
    lastRanTurn === null ||
    lastRanTurn <=
      Math.max(unsavedTurn ?? 0, session.contextResetTurnSequence ?? 0)
  ) {
    return dbNow(tx);
  }
  const [turn] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(eq(turns.sessionId, session.id), eq(turns.sequence, lastRanTurn)),
    );
  if (turn === undefined) return null;
  const receiptId = randomUUID();
  await tx.insert(sessionEndings).values({
    receiptId,
    sessionId: session.id,
    turnId: turn.id,
    openPushIds: [],
    work: [],
    toldAt: DB_NOW,
    nextLookAt: null,
    createdAt: DB_NOW,
  });
  const people = await askersOf(tx, turn.id);
  if (people.length > 0) {
    await tx.insert(sessionEndingNotices).values(
      people.map(({ as, userId }) => ({
        receiptId,
        userId,
        askedAs: as,
        way: "inbox" as const,
      })),
    );
  }
  return null;
}

/**
 * Why the worker of an attempt went without its last save: its session is at
 * its cost or token limit, its model is no longer offered, its launch was
 * asked to drain, it was signalled to stop (`drained`, which only the worker
 * sees), or the thread was told that saves fail `UNSAVED_RULES.toldMs` ago.
 * Null for none of these. All but the last warn nobody ahead, so they count
 * only where a turn is left uncovered.
 */
async function sentAwayFor(
  tx: Database,
  { session, attempt }: Extract<Fenced, { outcome: "ok" }>,
  {
    budget,
    drained,
    modelGone,
  }: { budget: SessionBudget | null; drained: boolean; modelGone: boolean },
  coverage: ContextCoverage,
): Promise<UnsavedLeftFor | null> {
  if (contextGap(session, coverage)) {
    if (budget !== null && budgetExceeded(session, budget)) {
      return "session_limit";
    }
    if (modelGone) return "model_removed";
    if ((await launchAsks(tx, attempt)).drain) return "worker_replaced";
    if (drained) return "server_stopped";
  }
  if (session.unsavedToldAt === null) return null;
  const [told] = await tx
    .select({ forSec: toldForSec() })
    .from(sessions)
    .where(eq(sessions.id, session.id));
  return past(told?.forSec, UNSAVED_RULES.toldMs) ? "saves_failing" : null;
}

/**
 * Records, in the release of a worker that went without its last save, that
 * the session goes on from its last checkpoint, or starts over with none:
 * the session row's part, for the caller to write with the rest. The stream
 * and the thread are told here. Null, and nothing written, unless the worker
 * names the last turn that ran under a lease it still holds, none is open or
 * of unknown outcome, and it was sent away (`sentAwayFor`): the release then
 * leaves the turn uncovered, as an exit without one does.
 */
export async function leaveUnsaved(
  tx: Database,
  notices: Pick<SessionThreadNotices, "enqueueUnsavedWorkNotice">,
  fenced: Fenced,
  { fence, unsaved, pauseControlId, drained = false, now }: ReleaseInput,
  modelGone: (session: SessionRow, runnable: ClaimCatalog) => boolean,
): Promise<Partial<typeof sessions.$inferInsert> | null> {
  if (unsaved === undefined || pauseControlId !== undefined) return null;
  if (fenced.outcome !== "ok") return null;
  const { session } = fenced;
  if (!failsToSave(session)) return null;
  const coverage = await contextCoverage(tx, session);
  const { lastRanTurn } = coverage;
  if (lastRanTurn === null || String(lastRanTurn) !== unsaved.turnId) {
    return null;
  }
  const [open] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        inArray(turns.status, [...OPEN_TURN_STATUSES, "outcome_unknown"]),
        sql`NOT (${turns.status} = 'outcome_unknown' AND ${leftUnknown('"turns"')})`,
      ),
    )
    .limit(1);
  if (open !== undefined) return null;
  const leftFor = await sentAwayFor(
    tx,
    fenced,
    {
      budget: unsaved.budget,
      drained,
      modelGone: modelGone(session, unsaved.runnable),
    },
    coverage,
  );
  if (leftFor === null) return null;
  const savedAt = await savedAtOf(tx, session);
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: UNSAVED_WORK_DROPPED_SUBTYPE,
      saved_at: savedAt?.toISOString() ?? null,
      reason: unsaved.reason,
      left_for: leftFor,
      repository: hasRepository(session),
    },
    turnRowId: null,
    attemptId: fence.attemptId,
    now,
  });
  await notices.enqueueUnsavedWorkNotice(tx, {
    sessionId: session.id,
    turnSequence: lastRanTurn,
    savedAt,
    repository: hasRepository(session),
    leftFor,
  });
  return {
    unsavedTurnSequence: lastRanTurn,
    checkpointPendingReason: null,
    checkpointPendingCause: null,
    checkpointPendingAttemptId: null,
    ...UNSAVED_TOLD_CLEARED,
  };
}

/**
 * The same for a session an emergency stop cut off, which waits for no save:
 * the last turn a worker was handed is given up where the stop `cut` it, where
 * nobody knows how it ended, where a turn that ended is not in the last save,
 * and where there is no save at all. The stop's own update writes `set` with
 * the rest, and `tell` puts it on the stream after it; the thread hears of it
 * under the next answer, since no post goes out while the stop holds.
 *
 * With a save to go on from, whatever else would keep the pause from settling
 * (`pauseBlocker`, which the exit asks) or the next words from being taken is
 * given up too, whatever it is: the session is paused, and one resume takes it
 * on. What was told already, as a restore that fell back to an earlier save
 * is, is not told again. Null, and nothing written, for a session that is
 * saved, and for one whose save is not to be trusted, which a person starts
 * over. Called with the session row held, once the stop has ended its running
 * turns.
 */
export async function leaveUnsavedAtStop(
  tx: Database,
  session: SessionRow,
  cut: readonly { sequence: number }[],
  now: Date,
): Promise<{
  set: Partial<typeof sessions.$inferInsert>;
  tell(): Promise<void>;
} | null> {
  if (storedPendingReasonBlocks(session.checkpointPendingReason)) return null;
  const [last] = await tx
    .select({ id: turns.id, sequence: turns.sequence, status: turns.status })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        isNotNull(turns.deliveryStartedAt),
        ne(turns.status, "cancelled"),
        notBeforeInput,
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  const settled = Math.max(
    session.unsavedTurnSequence ?? 0,
    session.contextResetTurnSequence ?? 0,
  );
  if (last === undefined) return null;
  const saved = hasRestorePoint(session);
  const set = {
    unsavedTurnSequence: last.sequence,
    checkpointPendingReason: null,
    checkpointPendingCause: null,
    checkpointPendingAttemptId: null,
    ...UNSAVED_TOLD_CLEARED,
  };
  const gone =
    last.sequence > settled &&
    (!saved ||
      last.status === "outcome_unknown" ||
      cut.some(({ sequence }) => sequence === last.sequence) ||
      contextGap(session, await contextCoverage(tx, session)));
  if (!gone) {
    const held =
      saved &&
      (storedPendingReasonHoldsWork(session.checkpointPendingReason) ||
        (await pauseBlocker(tx, session)) !== null);
    return held ? { set, tell: async () => {} } : null;
  }
  await leaveUnknownTurns(tx, session.id, last.sequence, now);
  const savedAt = await savedAtOf(tx, session);
  await tx.insert(sessionEndings).values({
    receiptId: randomUUID(),
    sessionId: session.id,
    turnId: last.id,
    openPushIds: [],
    savedAt,
    continuedAt: now,
    nextLookAt: null,
    createdAt: now,
  });
  return {
    set,
    tell: () =>
      recordEvent(tx, {
        sessionId: session.id,
        type: "system",
        payload: {
          type: "system",
          subtype: UNSAVED_WORK_DROPPED_SUBTYPE,
          saved_at: savedAt?.toISOString() ?? null,
          left_for: TURN_EMERGENCY_STOPPED_REASON,
          repository: hasRepository(session),
        },
        turnRowId: null,
        now,
      }),
  };
}

/** Once `leaveUnsaved`'s transaction has committed. */
export function logLeftUnsaved(
  logger: StructuredLogger | undefined,
  { fence, unsaved }: ReleaseInput,
): void {
  logger?.warn("Worker went without what it could not save", {
    session_id: fence.sessionId,
    attempt_id: fence.attemptId,
    reason: unsaved?.reason,
    metric: "unsaved_releases_total",
    value: 1,
  });
}
