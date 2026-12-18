import {
  ENDED_ATTEMPT_STATES,
  type SessionWakeup,
  timestampSchema,
} from "@werft-ai/contracts";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attempts, events, sessions, turns } from "../schema.ts";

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
 * is gone too.
 */
export function pendingWakeups(
  payloads: readonly unknown[],
  dropped: boolean,
): string[] {
  const set = new Set<string>();
  for (const notice of payloads.map(noticeOf)) {
    if (notice?.subtype === "wakeup_set") set.add(notice.at);
    else if (notice?.subtype === "wakeup_fired") set.delete(notice.at);
    else if (dropped && notice?.subtype === "wakeup_dropped") {
      set.delete(notice.at);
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
      found.set(attempt.sessionId, { state: "paused", at: dropped.at });
    }
  }
  return found;
}

/** The line before a turn's input when the wakeups the engine set are gone. */
export function lostWakeupLine(ats: readonly string[]): string {
  const many = ats.length > 1;
  return `The wakeup${many ? "s" : ""} you set for ${ats.join(", ")} did not run: this session was restored on a new worker, and wakeups do not carry over. Set ${many ? "them" : "it"} again if you still need ${many ? "them" : "it"}.`;
}
