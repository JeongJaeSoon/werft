import type {
  SessionDetail,
  SessionSummary,
  SessionWaitReason,
} from "@werft-ai/contracts";
import type {
  SessionState,
  SessionStateReason,
} from "@werft-ai/contracts/session-state";
import { type JSX, useEffect, useState } from "react";

import { StatusLabel } from "../status/status-label.tsx";
import {
  type SessionStateFields,
  sessionStateReason,
} from "../status/vocabulary.ts";

/** How long a session waits before the screen says why. */
export const WAIT_SHOWN_MS = 30_000;

export type SessionWait = Pick<SessionSummary, "wait_reason" | "waiting_since">;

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

/** `sessionStateReason`, a wait for a slot only once it has lasted. */
export function useSessionStateReason(
  session: SessionStateFields & SessionWait,
): SessionStateReason | null {
  const waited = useShownWait(session) !== null;
  const reason = sessionStateReason(session);
  return reason === "waiting_for_slot" && !waited ? null : reason;
}

export interface SessionStatusLabelProps {
  readonly state: SessionState;
  /** The screen's word for the state, in its own locale. */
  readonly label: string;
  /** Why it is at that, small after the word. */
  readonly reason?: string | undefined;
  readonly axisLabel?: string | undefined;
  readonly appearance?: "pill" | "dot" | undefined;
  readonly className?: string | undefined;
}

export function SessionStatusLabel({
  state,
  label,
  reason,
  axisLabel,
  appearance,
  className,
}: SessionStatusLabelProps): JSX.Element {
  return (
    <>
      <StatusLabel
        axis="session"
        state={state}
        label={label}
        axisLabel={axisLabel}
        appearance={appearance}
        className={className}
      />
      {reason ? (
        <span className="text-caption text-muted-foreground">{reason}</span>
      ) : null}
    </>
  );
}
