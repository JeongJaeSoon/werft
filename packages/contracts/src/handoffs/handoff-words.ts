import { z } from "zod";

// The words a handoff is written in: work one agent gives another, done in a
// session of the receiver's own, whose answer comes back to the giver.

export const handoffIdSchema = z.guid().brand<"HandoffId">();
export type HandoffId = z.infer<typeof handoffIdSchema>;

/**
 * Where a handoff is. `opening` has no session yet; `asking` waits on the
 * giver, `held` on a person.
 */
export const HANDOFF_STATE_VALUES = [
  "opening",
  "working",
  "asking",
  "held",
  "ended",
] as const;
export type HandoffState = (typeof HANDOFF_STATE_VALUES)[number];

/**
 * Why a handoff never got its session. `agent_unavailable` says no more of
 * the agent than that the person who asked cannot use it.
 */
export const HANDOFF_REFUSAL_VALUES = [
  "agent_unavailable",
  "agent_paused",
  "no_budget",
  // The person who asked may not start work any more.
  "asker_gone",
  "could_not_start",
] as const;
export type HandoffRefusal = (typeof HANDOFF_REFUSAL_VALUES)[number];

/**
 * How a budget of the receiver's ended its work. Kept beside `no_budget`, which
 * is all that a version from before them reads.
 */
export const HANDOFF_END_DETAIL_VALUES = [
  // Some of the receiver's budget is left, but less than one call costs.
  "budget_too_small",
  // Its other work held what is left till the call's wait was over.
  "budget_held",
  // The receiver's session reached a limit of its own.
  "session_limit",
  // What a call of the receiver's model costs cannot be counted.
  "unknown_price",
] as const;
export type HandoffEndDetail = (typeof HANDOFF_END_DETAIL_VALUES)[number];

/** Why a handoff ended, as it is kept. */
export const HANDOFF_KEPT_END_VALUES = [
  "done",
  // The receiver said it cannot do it.
  "declined",
  ...HANDOFF_REFUSAL_VALUES,
  // Its session asked a person to allow or answer something, and nobody did
  // while the request was open.
  "not_answered",
  // The receiver's turn failed, or its session ended with no answer.
  "failed",
  // A person stopped the receiver's session alone.
  "stopped",
  // The giver was stopped or started over, or its place is gone.
  "giver_stopped",
  "source_deleted",
] as const;
export type HandoffKeptEnd = (typeof HANDOFF_KEPT_END_VALUES)[number];

/** Why a handoff ended, as people and the agents are told. */
export const HANDOFF_END_REASON_VALUES = [
  ...HANDOFF_KEPT_END_VALUES,
  ...HANDOFF_END_DETAIL_VALUES,
] as const;
export type HandoffEndReason = (typeof HANDOFF_END_REASON_VALUES)[number];
/** An end the receiver itself said nothing of. */
export type HandoffFailure = Exclude<HandoffEndReason, "done" | "declined">;
/** Ends that tell of a budget, which nobody outside the company is told of. */
export const HANDOFF_BUDGET_ENDS: ReadonlySet<HandoffEndReason> = new Set([
  "no_budget",
  ...HANDOFF_END_DETAIL_VALUES,
]);

/**
 * What the two say to each other. The giver writes `request` and `answer`,
 * the receiver `question`, `decline` and `result`.
 */
export const HANDOFF_MESSAGE_KIND_VALUES = [
  "request",
  "question",
  "answer",
  "decline",
  "result",
] as const;
export type HandoffMessageKind = (typeof HANDOFF_MESSAGE_KIND_VALUES)[number];

/** The most characters of a handoff's title, the giver's own short name for it. */
export const HANDOFF_TITLE_MAX = 80;
/**
 * The most characters an agent writes the other in one tool call. In any
 * script it fits a session's message (`MESSAGE_MAX_BYTES`) with its frame.
 */
export const HANDOFF_WRITING_MAX = 8_000;
/** The most characters kept of one message between the two, a result's too. */
export const HANDOFF_TEXT_MAX = 20_000;

/** Why an agent may not hand work on from the turn it runs. */
export const HAND_OFF_REFUSAL_VALUES = [
  // The turn is of work no person asked for: a routine's, a bot's, a key's.
  "not_asked_by_person",
  // The person who asked has no linked Werft account: nobody's rights to use.
  "account_not_linked",
  // A wait or a follow-up woke the turn, not a person or an answer.
  "not_a_person_turn",
  // The turn does work another agent handed it.
  "handed_work",
  // The turn is of the workspace's assistant.
  "assistant",
  // Another organization shares the channel, or nobody could say.
  "shared_channel",
  "web_conversation",
  // The turn read what may not be told where the receiver would work.
  "read_elsewhere",
  // The two keep saying the same to each other: a person has to write first.
  "repeats",
] as const;
export type HandOffRefusal = (typeof HAND_OFF_REFUSAL_VALUES)[number];
