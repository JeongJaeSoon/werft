import type {
  SessionDetail,
  SessionStatus,
  SessionSummary,
  SessionWaitReason,
} from "@werft-ai/contracts";
import { type JSX, useEffect, useState } from "react";

import type { sessionsKo } from "../../messages/sessions.ts";
import { StatusLabel } from "../status/status-label.tsx";

/** How long a session waits before the screen says why. */
export const WAIT_SHOWN_MS = 30_000;

export type SessionWait = Pick<SessionSummary, "wait_reason" | "waiting_since">;

/** The words for each wait reason; one a screen has none for reads as its status. */
export type SessionWaitLabel = (
  reason: SessionWaitReason,
) => string | undefined;

const WAIT_MESSAGES = {
  waiting_for_capacity: "sessions.capacityWait",
  waiting_for_slot: "sessions.slotWait",
  waiting_after_slot_return: "sessions.slotReturnWait",
} as const satisfies Record<SessionWaitReason, keyof typeof sessionsKo>;

/**
 * The message a wait reason reads as; undefined for one a newer server sends
 * that this build does not know.
 */
export function sessionWaitMessage(
  reason: SessionWaitReason,
): (typeof WAIT_MESSAGES)[SessionWaitReason] | undefined {
  return Object.hasOwn(WAIT_MESSAGES, reason)
    ? WAIT_MESSAGES[reason]
    : undefined;
}

/**
 * A wait's words with the session's place in line after them; past the
 * counted head of the line, that it is further down, never a made-up place.
 */
export function withWaitPlace(
  words: string,
  line: SessionDetail["wait_position"],
  place: {
    readonly at: (place: number) => string;
    readonly past: (counted: number) => string;
  },
): string {
  if (!line) return words;
  return `${words} · ${line.place === null ? place.past(line.counted) : place.at(line.place)}`;
}

/**
 * The reason the session waits once it has waited WAIT_SHOWN_MS, else null,
 * re-rendering when that moment comes: a poll that returns the same data
 * does not.
 */
export function useShownWait(
  wait: SessionWait | undefined,
): SessionWaitReason | null {
  const reason = wait?.wait_reason ?? null;
  const since =
    reason !== null && wait?.waiting_since
      ? Date.parse(wait.waiting_since)
      : Number.NaN;
  const [, rerender] = useState(0);
  const shownAt = since + WAIT_SHOWN_MS;
  useEffect(() => {
    const remaining = shownAt - Date.now();
    if (!(remaining > 0)) return;
    const id = setTimeout(() => rerender((n) => n + 1), remaining);
    return () => clearTimeout(id);
  }, [shownAt]);
  return shownAt <= Date.now() ? reason : null;
}

export interface SessionStatusLabelProps {
  readonly status: SessionStatus;
  /** The screen's word for the status, in its own locale. */
  readonly label: string;
  /** Read in place of `label` once the session has waited long. */
  readonly wait?: SessionWait | undefined;
  readonly waitLabel?: SessionWaitLabel | undefined;
  readonly axisLabel?: string | undefined;
  readonly appearance?: "pill" | "dot" | undefined;
  readonly className?: string | undefined;
}

export function SessionStatusLabel({
  status,
  label,
  wait,
  waitLabel,
  axisLabel,
  appearance,
  className,
}: SessionStatusLabelProps): JSX.Element {
  const shown = useShownWait(wait);
  return (
    <StatusLabel
      axis="session"
      state={status}
      label={(shown && waitLabel?.(shown)) || label}
      axisLabel={axisLabel}
      appearance={appearance}
      className={className}
    />
  );
}

/**
 * An idle session whose last turn its worker's lost lease cut off: it shows
 * as "중단됨" in the failed colour, as the session's own screen does.
 */
export function isSessionCutOff(
  session: Pick<SessionSummary, "status" | "last_turn_cut_off">,
): boolean {
  return session.status === "idle" && session.last_turn_cut_off;
}
