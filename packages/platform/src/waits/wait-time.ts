import {
  FOLLOW_UP_LATEST_MINUTES,
  followUpDueAt,
} from "@werft-ai/contracts/follow-ups";
import {
  instantOf,
  localDateTimeAt,
  resolvedTimeZone,
} from "../routines/index.ts";

/**
 * A time as a session's agent gives it: so long from now, or a day counted
 * from today and a time of it, both on the clock of the person it is for.
 */
export type WaitTimeAsked =
  | { afterMinutes: number }
  | { inDays: number; hour: number; minute: number };

/** The instant asked for at `now`, or why it is none to wait for. */
export function waitTimeAt(
  now: Date,
  asked: WaitTimeAsked,
  timeZone: string | null,
): Date | "no_time_zone" | "past_end" | "too_far" {
  const latest = now.getTime() + FOLLOW_UP_LATEST_MINUTES * 60_000;
  if ("afterMinutes" in asked) {
    const at = followUpDueAt(now.getTime(), asked.afterMinutes);
    return at === null || at.getTime() > latest ? "too_far" : at;
  }
  const zone = resolvedTimeZone(timeZone ?? "");
  if (zone === null) return "no_time_zone";
  const today = localDateTimeAt(zone, now.getTime());
  const { inDays, hour, minute } = asked;
  const at = instantOf(zone, {
    ...today,
    day: today.day + inDays,
    hour,
    minute,
  });
  if (at <= now.getTime()) return "past_end";
  return at > latest ? "too_far" : new Date(at);
}
