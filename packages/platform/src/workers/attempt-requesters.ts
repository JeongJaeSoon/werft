import type { SlackUserKind } from "@werft-ai/contracts";

/**
 * Who asked for the turns an attempt has run, all together: `none` before it
 * ran one, `outside` once a guest, a person of another organization or one
 * nobody could confirm asked for any of them, and `session_outside` while the
 * attempt is on a turn no person started and such a person asked for a turn
 * of the session before it, in whichever attempt.
 */
export type AttemptRequesters =
  | "none"
  | "inside"
  | "outside"
  | "session_outside";

/** Why a credential is not lent to an attempt for who asked for its turns. */
export type AttemptRequesterRefusal =
  // A guest or a person of another organization asked for the running turn.
  | "mcp_place_external"
  // The running turn did not keep who its Slack requester is.
  | "mcp_place_unconfirmed"
  // Such a person asked for another turn the attempt ran.
  | "attempt_outside_requester"
  // Such a person asked for a turn of the session, and no person started this.
  | "session_outside_requester"
  // No turn has run, so nobody has asked for the call.
  | "attempt_no_turn";

/**
 * What becomes of a call refused so. `toldInAnswer`: a turn's answer tells its
 * readers of it. `ofAsker`: it is recorded as made by whom the running turn
 * acts as; it is not where the call may be work an earlier turn left, or no
 * person asked for the turn.
 */
const REFUSED_CALLS: Record<
  AttemptRequesterRefusal,
  { toldInAnswer: boolean; ofAsker: boolean }
> = {
  mcp_place_external: { toldInAnswer: true, ofAsker: true },
  mcp_place_unconfirmed: { toldInAnswer: true, ofAsker: true },
  attempt_outside_requester: { toldInAnswer: true, ofAsker: false },
  session_outside_requester: { toldInAnswer: true, ofAsker: false },
  attempt_no_turn: { toldInAnswer: false, ofAsker: true },
};
export const REQUESTER_REFUSALS_TOLD = Object.entries(REFUSED_CALLS).flatMap(
  ([reason, { toldInAnswer }]) => (toldInAnswer ? [reason] : []),
);

/**
 * Whether a call of an attempt may carry a credential, by who asked for its
 * turns: null when it may. Every path that lends one asks this, with what
 * `attemptRequestersOf` read. `connecting` is an exchange that acts on
 * nothing, as an engine starts with before its first turn.
 */
export function attemptRequesterRefusal(
  asked: {
    requesterSlackKind: SlackUserKind | "unknown" | null;
    attemptRequesters: AttemptRequesters;
  },
  call: { connecting: boolean },
): AttemptRequesterRefusal | null {
  if (
    asked.requesterSlackKind === "guest" ||
    asked.requesterSlackKind === "external"
  ) {
    return "mcp_place_external";
  }
  if (asked.requesterSlackKind === "unknown") return "mcp_place_unconfirmed";
  if (asked.attemptRequesters === "outside") return "attempt_outside_requester";
  if (asked.attemptRequesters === "session_outside") {
    return "session_outside_requester";
  }
  return asked.attemptRequesters === "none" && !call.connecting
    ? "attempt_no_turn"
    : null;
}

/**
 * Who a refused call is recorded as made by: `actor`, whom the running turn
 * acts as, or nobody where the reason is not `ofAsker`. The record then names
 * no person, but the agent in its result. A reason of another kind, as a
 * connection that failed, keeps the actor.
 */
export function refusedCallActor<Actor>(
  reason: string,
  actor: Actor,
): Actor | null {
  const refused: Record<string, { ofAsker: boolean } | undefined> =
    REFUSED_CALLS;
  return refused[reason]?.ofAsker === false ? null : actor;
}
