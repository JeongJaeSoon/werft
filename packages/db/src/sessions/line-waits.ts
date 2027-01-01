import {
  SESSION_WAIT_PLACE_COUNTED,
  type SessionWaitReason,
} from "@werft-ai/contracts";
import {
  planLaunches,
  type SeatSettings,
  type SessionBudget,
} from "@werft-ai/platform";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  executions,
  launchPlans,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { historyFetches } from "./history-fetch.ts";
import { awaitingLaunch, lineEntries, readLineFacts } from "./line-facts.ts";

/**
 * What the scheduler judges its line by. Without them a session waiting in
 * line says nothing of it, only a worker waiting for room; without `seats`
 * its place is not counted. A reader reads them once before its transaction
 * opens: they may come through the same pool, and a transaction waiting for
 * a second connection starves the pool once as many reads as it has
 * connections hold one each.
 */
export type LineRead = {
  budget: SessionBudget;
  seats: SeatSettings | undefined;
};

type SessionWait = { reason: SessionWaitReason; since: Date };

/**
 * Why each of `ids` waits to run, if it does: a launch waiting for room on a
 * worker first, else a hold by the installation's lowest isolation level,
 * else its place in the scheduler's line; and for one whose worker is there,
 * a restore long at fetching history.
 */
export async function sessionWaits(
  db: Database,
  ids: readonly string[],
  line: LineRead | undefined,
): Promise<Map<string, SessionWait>> {
  const budget = line?.budget;
  const waits = new Map<string, SessionWait>(
    budget === undefined ? [] : await lineWaits(db, ids, budget),
  );
  // An open launch still meant to run whose resource waits for room.
  const capacityWaits = await db
    .select({
      sessionId: workerLaunches.sessionId,
      since: workerLaunches.capacityWaitSince,
    })
    .from(workerLaunches)
    .innerJoin(executions, eq(executions.id, workerLaunches.executionId))
    .where(
      and(
        inArray(workerLaunches.sessionId, [...ids]),
        isNull(workerLaunches.slotReleasedAt),
        isNotNull(workerLaunches.capacityWaitSince),
        isNull(workerLaunches.claimedAttemptId),
        eq(executions.desiredState, "running"),
      ),
    );
  for (const { sessionId, since } of capacityWaits) {
    if (sessionId !== null && since !== null) {
      waits.set(sessionId, { reason: "waiting_for_capacity", since });
    }
  }
  for (const [sessionId, since] of await historyFetches(db, ids)) {
    waits.set(sessionId, { reason: "fetching_history", since });
  }
  return waits;
}

/** Only the detail counts its place: that reads the whole head of the line. */
export async function waitPosition(
  db: Database,
  session: { id: string; wait_reason?: SessionWaitReason | null | undefined },
  line: LineRead | undefined,
) {
  if (
    session.wait_reason !== "waiting_for_slot" &&
    session.wait_reason !== "waiting_after_slot_return"
  ) {
    return null;
  }
  return line?.seats === undefined
    ? null
    : await linePlace(db, session.id, line.budget, line.seats);
}

export type LineWait = {
  reason: Extract<
    SessionWaitReason,
    "waiting_for_slot" | "waiting_after_slot_return" | "waiting_for_isolation"
  >;
  /** When its place in line counts from. */
  since: Date;
};

/**
 * Which of `ids` wait in the scheduler's line, and why. A session whose
 * last slot was given back after its first queued turn was sent gave it
 * back with that work waiting; one whose input came after its worker left
 * (an idle one let go) only waits for a slot. A hold made under a lowest
 * level above `reduced` is one no slot ends.
 */
export async function lineWaits(
  db: Database,
  ids: readonly string[],
  budget: SessionBudget,
): Promise<Map<string, LineWait>> {
  if (ids.length === 0) return new Map();
  const rows = rowsOf<{
    session_id: string;
    returned: boolean;
    since: Date | string;
  }>(
    await db.execute(sql`
      SELECT session_id,
        COALESCE(released_at > line_since, false) AS returned,
        GREATEST(line_since, released_at) AS since
      FROM (${lineEntries(
        and(
          awaitingLaunch(db, budget),
          inArray(unassignedSessions.sessionId, [...ids]),
        ) as SQL,
      )}) w_wait
    `),
  );
  const floorHeld = new Set(
    (
      await db
        .select({ sessionId: launchPlans.sessionId })
        .from(launchPlans)
        .where(
          and(
            inArray(launchPlans.sessionId, [...ids]),
            isNull(launchPlans.workerLaunchId),
            isNull(launchPlans.supersededAt),
            eq(launchPlans.outcome, "hold"),
            ne(launchPlans.installedLowest, "reduced"),
          ),
        )
    ).map((plan) => plan.sessionId),
  );
  return new Map(
    rows.map((row) => [
      row.session_id,
      {
        reason: floorHeld.has(row.session_id)
          ? "waiting_for_isolation"
          : row.returned
            ? "waiting_after_slot_return"
            : "waiting_for_slot",
        since: new Date(row.since),
      },
    ]),
  );
}

/**
 * How many sessions wait in the scheduler's line, and how many of them gave
 * a slot back with work waiting, as scalar subqueries `lineWaits` agrees
 * with.
 */
export function lineCounts(
  db: Database,
  budget: SessionBudget,
): { sessionsInLine: SQL<number>; sessionsAfterSlotReturn: SQL<number> } {
  const entries = () => lineEntries(awaitingLaunch(db, budget));
  return {
    sessionsInLine: sql`(SELECT count(*) FROM (${entries()}) w_count)`.mapWith(
      Number,
    ),
    sessionsAfterSlotReturn: sql`(SELECT count(*) FROM (${entries()}) w_count
      WHERE released_at > line_since)`.mapWith(Number),
  };
}

/**
 * The session's place in line, in the order free slots are handed out.
 * Only the first `SESSION_WAIT_PLACE_COUNTED` of each owner's source are
 * read, and that many picks are exact: every session ahead of one within
 * them is among them. Further down, the place is not counted.
 */
export async function linePlace(
  db: Database,
  sessionId: string,
  budget: SessionBudget,
  seats: SeatSettings,
): Promise<{ place: number | null; counted: number }> {
  const counted = SESSION_WAIT_PLACE_COUNTED;
  const line = await readLineFacts(db, {
    limit: counted,
    excluding: [],
    eligible: awaitingLaunch(db, budget),
    longWork: { turnSec: seats.longTurnSec },
  });
  const { launches } = planLaunches({
    seats: counted,
    slotLimit: seats.slotLimit,
    ownerSharePercent: seats.ownerSharePercent,
    owners: line.owners,
    waiting: line.waiting,
  });
  const index = launches.findIndex((pick) => pick.sessionId === sessionId);
  return { place: index === -1 ? null : index + 1, counted };
}
