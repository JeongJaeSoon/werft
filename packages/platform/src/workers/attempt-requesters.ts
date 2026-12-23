import type { SlackUserKind } from "@werft-ai/contracts";

/**
 * Who asked for the turns an attempt has run, all together: `none` before it
 * ran one, `outside` once a guest, a person of another organization or one
 * nobody could confirm asked for any of them.
 */
export type AttemptRequesters = "none" | "inside" | "outside";

/** Why a credential is not lent to an attempt for who asked for its turns. */
export type AttemptRequesterRefusal =
  // A guest or a person of another organization asked for the running turn.
  | "mcp_place_external"
  // The running turn did not keep who its Slack requester is.
  | "mcp_place_unconfirmed"
  // Such a person asked for another turn the attempt ran.
  | "attempt_outside_requester"
  // No turn has run, so nobody has asked for the call.
  | "attempt_no_turn";

/** Which of them a turn's answer tells its readers of: a new one is said here. */
const TOLD_IN_ANSWER: Record<AttemptRequesterRefusal, boolean> = {
  mcp_place_external: true,
  mcp_place_unconfirmed: true,
  attempt_outside_requester: true,
  attempt_no_turn: false,
};
export const REQUESTER_REFUSALS_TOLD = Object.entries(TOLD_IN_ANSWER).flatMap(
  ([reason, told]) => (told ? [reason] : []),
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
  return asked.attemptRequesters === "none" && !call.connecting
    ? "attempt_no_turn"
    : null;
}

/**
 * Who a refused call is recorded as made by: `actor`, whom the running turn
 * acts as, or nobody where the call may be work an earlier turn left. The
 * record then names no person, but the agent in its result.
 */
export function refusedCallActor<Actor>(
  reason: string,
  actor: Actor,
): Actor | null {
  return reason === "attempt_outside_requester" ? null : actor;
}
