import {
  type ADMISSION_STATE_VALUES,
  parseSessionId,
  permissionWaitRequestSchema,
  type SessionId,
} from "@werft-ai/contracts";
import type { TimedParkSettings } from "@werft-ai/platform";
import { and, asc, eq, gt, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  approvalCheckpoints,
  attempts,
  pendingRequests,
  sessions,
  turns,
} from "../schema.ts";
import { attemptHolds } from "./fence.ts";
import { openSystemPark } from "./pause-control.ts";
import { turnInterruptPending } from "./turn-interrupts.ts";

/**
 * How long a request waits on its worker before it parks, and how long
 * after its registration it takes answers once parked.
 */
export type TimedParkTerms = { parkAfterMs: number; parkedTtlMs: number };

/**
 * The park time and parked lifetime a new request gets, or null for the
 * live wait alone it had before timed parks: off, a worker that cannot park
 * on a timer, or no approval-wait checkpoint to park on. A session's own
 * waits only shorten the installation's; a turn no person asked parks at
 * once. Terms where the live wait would end first, or the parked lifetime
 * before it, are none.
 */
export function timedParkTerms(input: {
  settings: TimedParkSettings | undefined;
  checkpoint: boolean;
  personAsked: boolean;
  override: unknown;
  liveTtlMs: number;
}): TimedParkTerms | null {
  const { settings } = input;
  if (settings === undefined || !input.checkpoint) return null;
  const own = permissionWaitRequestSchema.safeParse(input.override).data ?? {};
  const parkAfterMs = input.personAsked
    ? Math.min(
        settings.parkAfterMs,
        (own.park_after_seconds ?? Number.POSITIVE_INFINITY) * 1000,
      )
    : 0;
  const parkedTtlMs = Math.min(
    settings.parkedTtlMs,
    (own.expire_after_seconds ?? Number.POSITIVE_INFINITY) * 1000,
  );
  if (!(parkAfterMs < input.liveTtlMs && input.liveTtlMs <= parkedTtlMs)) {
    return null;
  }
  return { parkAfterMs, parkedTtlMs };
}

/** A turn's requester kind that is a person; an unknown one counts as one. */
export function personAsked(requesterKind: string | null): boolean {
  return requesterKind === null || requesterKind === "user";
}

export type TimedParkFacts = {
  enabled: boolean;
  admission: (typeof ADMISSION_STATE_VALUES)[number];
  pauseReason: string | null;
  // The request's turn is open on the attempt that asked, and that attempt
  // is the session's live one with its lease held.
  turnLive: boolean;
  // An answer was taken for an open request of the turn and not settled.
  answerInFlight: boolean;
  interruptPending: boolean;
  // The approval-wait checkpoint the request is bound to was not voided.
  checkpointValid: boolean;
  parkAt: "none" | "future" | "due";
};

/**
 * What the pass does with a turn's due request: `park` opens the system
 * park, `drop` takes the park time away for good (nothing left to park
 * on), `wait` leaves it for a later pass. Only an active session, paused
 * by nobody, whose live turn waits on a person alone with a checkpoint to
 * park on, parks.
 */
export function timedParkDecision(
  facts: TimedParkFacts,
): "park" | "drop" | "wait" {
  if (!facts.enabled || facts.parkAt !== "due") return "wait";
  if (!facts.checkpointValid) return "drop";
  if (
    facts.admission !== "active" ||
    facts.pauseReason !== null ||
    !facts.turnLive ||
    facts.answerInFlight ||
    facts.interruptPending
  ) {
    return "wait";
  }
  return "park";
}

const openRow = and(
  isNull(pendingRequests.parkedAt),
  isNull(pendingRequests.resolvedAt),
  isNull(pendingRequests.settledAt),
);

/**
 * The reconciler's pass over requests whose park time passed and whose live
 * wait has not: for each session, judged again under its row lock, the
 * system park opens and the worker's next poll hands it over. Returns the
 * sessions it parked (a dry run: the candidates).
 */
export async function parkDueRequests(
  db: Database,
  options: { limit: number; dryRun: boolean; enabled: boolean },
): Promise<SessionId[]> {
  if (!options.enabled) return [];
  const candidates = await db
    .selectDistinct({ sessionId: pendingRequests.sessionId })
    .from(pendingRequests)
    .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
    .where(
      and(
        isNotNull(pendingRequests.parkAt),
        lte(pendingRequests.parkAt, sql`statement_timestamp()`),
        gt(pendingRequests.expiresAt, sql`statement_timestamp()`),
        openRow,
        eq(sessions.admissionState, "active"),
        isNull(sessions.pauseReason),
      ),
    )
    .limit(options.limit);
  const ids = candidates.map((row) => parseSessionId(row.sessionId));
  if (options.dryRun) return ids;
  const parked: SessionId[] = [];
  for (const sessionId of ids) {
    const opened = await db.transaction((tx) => parkDueSession(tx, sessionId));
    if (opened) parked.push(sessionId);
  }
  return parked;
}

/**
 * Judges a session's due request again under the session's row lock and
 * opens the system park when it parks. The pass calls it, and so does the
 * registration of a request due at once, so a turn no person asked parks
 * without waiting for the pass. Whether timed parks are on is the caller's.
 */
export async function parkDueSession(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1)
    .for("update");
  if (!session) return false;
  const at = await dbNow(tx);
  // The turn whose request came due first; its siblings park with it.
  const [due] = await tx
    .select({
      attemptId: pendingRequests.attemptId,
      turnId: pendingRequests.turnId,
      checkpointRef: pendingRequests.checkpointRef,
    })
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.sessionId, sessionId),
        isNotNull(pendingRequests.parkAt),
        lte(pendingRequests.parkAt, at),
        gt(pendingRequests.expiresAt, at),
        openRow,
      ),
    )
    .orderBy(asc(pendingRequests.parkAt))
    .limit(1);
  if (!due) return false;
  const facts = await turnFacts(tx, session, due, at);
  const decision = timedParkDecision({
    enabled: true,
    admission: session.admissionState as TimedParkFacts["admission"],
    pauseReason: session.pauseReason,
    parkAt: "due",
    ...facts,
  });
  if (decision === "drop") {
    await tx
      .update(pendingRequests)
      .set({ parkAt: null, parkedExpiresAt: null })
      .where(
        and(
          eq(pendingRequests.sessionId, sessionId),
          eq(pendingRequests.turnId, due.turnId),
          openRow,
        ),
      );
    return false;
  }
  if (decision !== "park") return false;
  await openSystemPark(tx, session, at);
  return true;
}

async function turnFacts(
  tx: Database,
  session: typeof sessions.$inferSelect,
  due: { attemptId: string; turnId: number; checkpointRef: string | null },
  at: Date,
): Promise<
  Pick<
    TimedParkFacts,
    "turnLive" | "answerInFlight" | "interruptPending" | "checkpointValid"
  >
> {
  const [turn] = await tx
    .select({ status: turns.status, attemptId: turns.attemptId })
    .from(turns)
    .where(eq(turns.id, due.turnId))
    .limit(1);
  const [attempt] = await tx
    .select()
    .from(attempts)
    .where(eq(attempts.id, due.attemptId))
    .limit(1);
  const turnLive =
    turn !== undefined &&
    OPEN_TURN_STATUSES.includes(turn.status) &&
    turn.attemptId === due.attemptId &&
    attempt !== undefined &&
    attemptHolds("timedPark", session, attempt, at);
  // An answer resolves its row when taken; it is in flight until settled.
  const [answered] = await tx
    .select({ one: sql<number>`1` })
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.turnId, due.turnId),
        eq(pendingRequests.attemptId, due.attemptId),
        isNotNull(pendingRequests.answeredAt),
        isNull(pendingRequests.settledAt),
        isNull(pendingRequests.parkedAt),
      ),
    )
    .limit(1);
  const [checkpoint] =
    due.checkpointRef === null
      ? []
      : await tx
          .select({ invalidatedAt: approvalCheckpoints.invalidatedAt })
          .from(approvalCheckpoints)
          .where(eq(approvalCheckpoints.manifestRef, due.checkpointRef))
          .limit(1);
  return {
    turnLive,
    answerInFlight: answered !== undefined,
    interruptPending: await turnInterruptPending(tx, due.turnId),
    checkpointValid:
      checkpoint !== undefined && checkpoint.invalidatedAt === null,
  };
}

/**
 * A park the worker declined, for the requests of its attempt that had a
 * park time: `not_now` asks again a minute later; anything else takes the
 * park time and the parked lifetime away, leaving the live wait.
 */
export async function settleDeclinedPark(
  tx: Database,
  input: {
    sessionId: string;
    attemptId: string;
    reason: "answer_applied" | "checkpoint_unavailable" | "not_now";
    now: Date;
  },
): Promise<void> {
  const mine = and(
    eq(pendingRequests.sessionId, input.sessionId),
    eq(pendingRequests.attemptId, input.attemptId),
    isNotNull(pendingRequests.parkAt),
    openRow,
  );
  if (input.reason === "not_now") {
    await tx
      .update(pendingRequests)
      .set({ parkAt: new Date(input.now.getTime() + NOT_NOW_RETRY_MS) })
      .where(mine);
    return;
  }
  await tx
    .update(pendingRequests)
    .set({ parkAt: null, parkedExpiresAt: null })
    .where(mine);
}

/**
 * A person resumed the session out of the platform's park: its waits go on
 * live, and the clock does not park them again.
 */
export async function dropTimedParks(
  tx: Database,
  sessionId: string,
): Promise<void> {
  await tx
    .update(pendingRequests)
    .set({ parkAt: null, parkedExpiresAt: null })
    .where(
      and(
        eq(pendingRequests.sessionId, sessionId),
        isNotNull(pendingRequests.parkAt),
        openRow,
      ),
    );
}

/** How long after a `not_now` the pass may park the turn again. */
export const NOT_NOW_RETRY_MS = 60_000;
