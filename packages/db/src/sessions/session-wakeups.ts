import {
  ENDED_ATTEMPT_STATES,
  type SessionWakeup,
  timestampSchema,
} from "@werft-ai/contracts";
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attempts, events, sessions, turns, users } from "../schema.ts";

// Written out as events_wakeup_idx's predicate is, never as bound values, so
// the planner can use that index.
export const WAKEUP_NOTICE = sql`${events.type} = 'system' AND (${events.payload} ->> 'subtype') IN ('wakeup_set', 'wakeup_dropped', 'wakeup_fired')`;

type Notice = { subtype: string; at: string };

function noticeOf(payload: unknown): Notice | null {
  const { subtype, at } = (payload ?? {}) as Record<string, unknown>;
  const parsed = timestampSchema.safeParse(at);
  return typeof subtype === "string" && parsed.success
    ? { subtype, at: new Date(parsed.data).toISOString() }
    : null;
}

const byTime = (a: string, b: string) => Date.parse(a) - Date.parse(b);

/**
 * The wakeups an attempt's notices, in the order written, leave set: those
 * set and not yet fired, earliest first. With `dropped`, one told dropped
 * is gone too. The engine holds one wakeup and tells nothing of the one a
 * new one replaces, so a set takes the place of every one not told dropped.
 */
export function pendingWakeups(
  payloads: readonly unknown[],
  dropped: boolean,
): string[] {
  const set = new Set<string>();
  const stopped = new Set<string>();
  for (const notice of payloads.map(noticeOf)) {
    if (notice?.subtype === "wakeup_set") {
      for (const at of set) if (!stopped.has(at)) set.delete(at);
      stopped.delete(notice.at);
      set.add(notice.at);
    } else if (notice?.subtype === "wakeup_fired") set.delete(notice.at);
    else if (notice?.subtype === "wakeup_dropped") {
      if (dropped) set.delete(notice.at);
      else stopped.add(notice.at);
    }
  }
  return [...set].sort(byTime);
}

/**
 * Each listed session's wakeup, read off its latest attempt alone: the
 * engine holds a wakeup in its process, so one an earlier attempt set is
 * gone with it. A closed session has none; notices already archived are
 * not read.
 */
export async function sessionWakeups(
  executor: Database,
  ids: readonly string[],
): Promise<Map<string, SessionWakeup>> {
  const latest = await executor
    .selectDistinctOn([attempts.sessionId], {
      sessionId: attempts.sessionId,
      attemptId: attempts.id,
      state: attempts.state,
      lastDeliveredAt:
        sql<Date | null>`(SELECT max(${turns.deliveryStartedAt}) FROM ${turns} WHERE ${turns.sessionId} = ${attempts.sessionId})`.mapWith(
          turns.deliveryStartedAt,
        ),
    })
    .from(attempts)
    .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
    .where(
      and(
        inArray(attempts.sessionId, [...ids]),
        ne(sessions.admissionState, "closed"),
      ),
    )
    .orderBy(attempts.sessionId, desc(attempts.startedAt));
  const found = new Map<string, SessionWakeup>();
  if (latest.length === 0) return found;
  const notices = await executor
    .select({
      attemptId: events.attemptId,
      payload: events.payload,
      createdAt: events.createdAt,
      turnId: events.turnId,
    })
    .from(events)
    .where(
      and(
        inArray(
          events.sessionId,
          latest.map((row) => row.sessionId),
        ),
        inArray(
          events.attemptId,
          latest.map((row) => row.attemptId),
        ),
        WAKEUP_NOTICE,
      ),
    )
    .orderBy(asc(events.id));
  // The notice that set `at`: the first, when the same time was set twice.
  const setRow = (attemptId: string, at: string) =>
    notices.find((row) => {
      if (row.attemptId !== attemptId) return false;
      const notice = noticeOf(row.payload);
      return notice?.subtype === "wakeup_set" && notice.at === at;
    });
  const earliestOf = (attemptId: string) =>
    pendingWakeups(
      notices
        .filter((row) => row.attemptId === attemptId)
        .map((row) => row.payload),
      true,
    )[0];
  const askers = await askersOf(
    executor,
    latest.flatMap((attempt) => {
      const at = earliestOf(attempt.attemptId);
      const turnId =
        at === undefined ? null : setRow(attempt.attemptId, at)?.turnId;
      return turnId == null ? [] : [turnId];
    }),
  );
  const stamped = (attemptId: string, at: string) => {
    const row = setRow(attemptId, at);
    return {
      set_at: row?.createdAt.toISOString() ?? null,
      asked_by: row?.turnId == null ? null : (askers.get(row.turnId) ?? null),
    };
  };
  for (const attempt of latest) {
    const own = notices.filter((row) => row.attemptId === attempt.attemptId);
    const pending = pendingWakeups(
      own.map((row) => row.payload),
      true,
    );
    const ended = ENDED_ATTEMPT_STATES.includes(attempt.state);
    const [earliest] = pending;
    if (earliest !== undefined) {
      found.set(attempt.sessionId, {
        state: ended ? "paused" : "next",
        at: earliest,
        ...stamped(attempt.attemptId, earliest),
      });
      continue;
    }
    // A drop stays told until a turn is handed over after it: that turn's
    // input went on from it. Both times are the database's clock; a turn
    // never handed over has no delivery time and does not count.
    const last = own.at(-1);
    const dropped = last === undefined ? null : noticeOf(last.payload);
    if (
      last !== undefined &&
      dropped?.subtype === "wakeup_dropped" &&
      !(
        attempt.lastDeliveredAt !== null &&
        attempt.lastDeliveredAt > last.createdAt
      )
    ) {
      found.set(attempt.sessionId, {
        state: "paused",
        at: dropped.at,
        ...stamped(attempt.attemptId, dropped.at),
      });
    }
  }
  return found;
}

/**
 * The person each turn was asked by, by their name now. A turn a routine, an
 * agent, a key or a Slack bot opened has none.
 */
async function askersOf(
  executor: Database,
  turnIds: readonly number[],
): Promise<Map<number, { user_id: string; display_name: string }>> {
  const asked = new Map<number, { user_id: string; display_name: string }>();
  if (turnIds.length === 0) return asked;
  const rows = await executor
    .select({ id: turns.id, userId: users.id, name: users.displayName })
    .from(turns)
    .innerJoin(users, eq(users.id, turns.actorId))
    .where(
      and(
        inArray(turns.id, [...new Set(turnIds)]),
        or(isNull(turns.requesterKind), eq(turns.requesterKind, "user")),
      ),
    );
  for (const row of rows) {
    asked.set(row.id, { user_id: row.userId, display_name: row.name });
  }
  return asked;
}

/** The line before a turn's input when the wakeups the engine set are gone. */
export function lostWakeupLine(ats: readonly string[]): string {
  const many = ats.length > 1;
  return `The wakeup${many ? "s" : ""} you set for ${ats.join(", ")} did not run: this session was restored on a new worker, and wakeups do not carry over. Set ${many ? "them" : "it"} again if you still need ${many ? "them" : "it"}.`;
}
