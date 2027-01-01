import {
  type SessionSummary,
  type SessionWakeup,
  sessionWakeupSchema,
} from "@werft-ai/contracts";

/** The id a person can tell rows apart by; the full id stays in the title. */
export function shortSessionId(id: string): string {
  return id.slice(0, 8);
}

export function sessionReminderOf(
  session: SessionSummary,
): SessionWakeup | null {
  return sessionWakeupSchema.safeParse(session.wakeup).data ?? null;
}
