import { randomUUID } from "node:crypto";
import type { SessionDetail } from "@werft-ai/contracts";
import { admissionBy, type EndingWork } from "@werft-ai/platform";
import { and, eq, gt, isNotNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  sessionEndings,
  sessions,
  turns,
  unassignedSessions,
} from "../schema.ts";
import { answeredUnsaved, turnAnsweredUnsaved } from "./answered-cut-turn.ts";
import { contextCoverage, contextGap } from "./context-gap.ts";
import { namedWork } from "./ending-rows.ts";
import type { SessionRow } from "./fence.ts";
import { messageStartsOver, openNewContext } from "./recovery-control.ts";
import {
  goOnFromSave,
  type SavedPoint,
  savedPointOf,
  type WentOnSaid,
  waitingAtSave,
  wentOnBefore,
  wentOnOfTurn,
} from "./saved-point.ts";
import { goneTurnWork } from "./session-endings.ts";
import { recordStatus } from "./session-events.ts";
import { startedOverOfTurn } from "./stopped-before-answer.ts";
import { cutTurnRetryOf } from "./turn-projections.ts";

type TurnRow = typeof turns.$inferSelect;

const leftOpen = ({ outcome }: EndingWork) =>
  outcome !== "done" && outcome !== "not_done";

/**
 * What the session's last turn was doing outside, and whether the session
 * waits before it goes on from its last save: where nobody knows how the turn
 * ended, for anything not confirmed; where its worker went and the turn
 * failed, for a push or a call that changes something. A request of the
 * agent's own to an allowed address leaves no name to look for, so that
 * alone holds up nothing but the first. Nor does a turn that had given its last
 * answer wait: every call of it had come back to the agent, whose answer says
 * what came of them.
 */
async function judgeCutTurn(
  tx: Database,
  session: SessionRow,
  turn: TurnRow,
): Promise<{ work: EndingWork[]; pushIds: string[]; waits: boolean }> {
  const { work, pushIds } = await goneTurnWork(tx, session, turn);
  const unknown = turn.status === "outcome_unknown";
  const waits = work.some(
    (item) => leftOpen(item) && (unknown || item.kind !== "other"),
  );
  return {
    work,
    pushIds,
    waits: waits && !(await turnAnsweredUnsaved(tx, turn)),
  };
}

const unsettled = (session: SessionRow, turn: TurnRow) =>
  turn.status === "outcome_unknown" &&
  turn.sequence > (session.unsavedTurnSequence ?? 0);

/**
 * Settles, as an execution is seen gone and its session row is held, a turn
 * that may have left work outside: the session waits at its last save for
 * that to be confirmed, or goes on from there at once. Null when there is
 * nothing of the kind to settle, or no save to go on from: the exit then
 * leaves the session as it judged. `cutTurn` is the turn this exit failed.
 */
export async function settleCutTurn(
  tx: Database,
  sessionId: string,
  cutTurn: number | null,
  now: Date,
): Promise<"waits" | "went_on" | null> {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  const point = session && (await savedPointOf(tx, session));
  if (!session || !point) return null;
  const { turn } = point;
  const unknown = unsettled(session, turn);
  let work: EndingWork[] = [];
  if (unknown || turn.sequence === cutTurn) {
    const judged = await judgeCutTurn(tx, session, turn);
    work = judged.work;
    if (judged.waits) {
      const { pushIds } = judged;
      await waitAtSave(tx, session, point, { work, pushIds, now });
      return "waits";
    }
  }
  // The gap may be an earlier claim's, whose launch still held the session.
  if (!unknown && !contextGap(session, await contextCoverage(tx, session))) {
    return null;
  }
  await goOnFromSave(tx, session, point, { work, now });
  return "went_on";
}

/** Out of the line, reading idle, with what is to be confirmed noted. */
async function waitAtSave(
  tx: Database,
  session: SessionRow,
  point: SavedPoint,
  input: { work: EndingWork[]; pushIds: string[]; now: Date },
): Promise<void> {
  const { work, pushIds, now } = input;
  await tx.insert(sessionEndings).values({
    receiptId: randomUUID(),
    sessionId: session.id,
    turnId: point.turn.id,
    openPushIds: pushIds,
    work,
    goneAt: now,
    savedAt: point.savedAt,
    nextLookAt: DB_NOW,
    readDueAt: work.some(({ outcome }) => outcome === "unread") ? DB_NOW : null,
    createdAt: now,
  });
  await tx
    .update(sessions)
    .set({
      ...admissionBy("recovery_required", "worker_gone"),
      status: "idle",
      updatedAt: now,
    })
    .where(eq(sessions.id, session.id));
  await tx
    .delete(unassignedSessions)
    .where(eq(unassignedSessions.sessionId, session.id));
  await recordStatus(tx, {
    sessionId: session.id,
    phase: "idle",
    extra: { admission_state: "recovery_required", reason: "unconfirmed_work" },
    turnRowId: null,
    now,
  });
}

export type GoesOnFromSave = {
  session: SessionRow;
  point: SavedPoint;
  waited: Awaited<ReturnType<typeof waitingAtSave>>;
  /** Of a session stopped before any row noted it. */
  work: EndingWork[];
};

/**
 * What a person's next message goes on from, when the session waits for a
 * person at a save it can go on from: goOnFromSave takes it. Null for any
 * other session. A session an earlier release stopped is judged here, as the
 * message comes.
 */
export async function messageGoesOnFromSave(
  tx: Database,
  sessionId: string,
): Promise<GoesOnFromSave | null> {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (session?.admissionState !== "recovery_required") return null;
  const point = await savedPointOf(tx, session);
  if (point === null) return null;
  // A resume that failed after an operator settled the wait leaves its row.
  const waited =
    session.status === "idle"
      ? await waitingAtSave(tx, sessionId, point.turn.id)
      : null;
  if (waited !== null) return { session, point, waited, work: [] };
  if (unsettled(session, point.turn)) {
    const { work } = await judgeCutTurn(tx, session, point.turn);
    return { session, point, waited, work };
  }
  return contextGap(session, await contextCoverage(tx, session))
    ? { session, point, waited, work: [] }
    : null;
}

/**
 * How the outer statement's `turns` row goes on from what stopped before it.
 * A function: these modules import each other, so none may read another's
 * value as it loads.
 */
export const turnGoesOnColumns = () => ({
  startedOver: startedOverOfTurn,
  wentOn: wentOnOfTurn,
  cutTurnRetry: cutTurnRetryOf,
  answeredUnsaved: answeredUnsaved(sql.raw('"turns"')),
});

/** A row of `turnGoesOnColumns` with what it says, and nothing for the rest. */
export function withHowItGoesOn<Rest>({
  startedOver,
  wentOn,
  cutTurnRetry,
  answeredUnsaved: answered,
  ...rest
}: Rest & {
  startedOver: boolean | null;
  wentOn: WentOnSaid | null;
  cutTurnRetry: "again" | "gave_up" | null;
  answeredUnsaved: boolean;
}) {
  const savedAt =
    wentOn === null || wentOn.savedMs === null
      ? null
      : new Date(wentOn.savedMs);
  return {
    ...rest,
    ...(startedOver !== null && {
      startedOver: { outsideUnknown: startedOver },
    }),
    ...(wentOn?.stopped
      ? { stoppedUnsaved: { savedAt } }
      : savedAt !== null && { wentOnFrom: savedAt }),
    ...(cutTurnRetry !== null && { cutTurnRetry }),
    ...(answered && { answeredUnsaved: true as const }),
  };
}

/**
 * How a person's next message takes on a session that waits for one, before
 * its first answer or at a save: called once nothing can refuse the message.
 * Null for a session that waits for no message.
 */
export async function messageTakesOn(
  tx: Database,
  sessionId: string,
): Promise<((now: Date) => Promise<void>) | null> {
  const startsOver = await messageStartsOver(tx, sessionId);
  if (startsOver !== null) {
    const { session, plan } = startsOver;
    const reason = "The next message started a new context";
    return async (now) => {
      await openNewContext(tx, session, plan, reason, now);
    };
  }
  const fromSave = await messageGoesOnFromSave(tx, sessionId);
  if (fromSave === null) return null;
  const { session, point, waited, work } = fromSave;
  return (now) => goOnFromSave(tx, session, point, { waited, work, now });
}

/**
 * The save the session goes on from with its next turn, as its people read
 * it: `waits` while only a person's message takes it on. Null once a turn
 * went out from there, and for any other session.
 */
export async function continuesFromSave(
  db: Database,
  session: SessionRow,
): Promise<Required<SessionDetail>["continues_from_save"]> {
  const waits = await messageGoesOnFromSave(db, session.id);
  if (waits !== null) {
    const work = waits.waited?.work ?? waits.work;
    return {
      saved_at: waits.point.savedAt.toISOString(),
      waits: true,
      unconfirmed_work: await namedWork(db, work.filter(leftOpen)),
    };
  }
  if (
    session.admissionState !== "active" ||
    session.contextRestartRequestedAt !== null ||
    session.unsavedTurnSequence === null
  ) {
    return null;
  }
  const next = await wentOnBefore(
    db,
    session.id,
    session.unsavedTurnSequence + 1,
  );
  if (!next?.savedAt) return null;
  const [out] = await db
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        gt(turns.sequence, session.unsavedTurnSequence),
        isNotNull(turns.deliveryStartedAt),
      ),
    )
    .limit(1);
  return out === undefined
    ? {
        saved_at: next.savedAt.toISOString(),
        waits: false,
        unconfirmed_work: await namedWork(db, next.work.filter(leftOpen)),
      }
    : null;
}
