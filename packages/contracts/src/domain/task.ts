import { z } from "zod";

import { conversationInputIdSchema } from "./conversation.ts";

/**
 * A task session's fields. A session from before them, and a standalone one,
 * has none: every field is optional on the row.
 */

/** Why a task closed. The same four a session link closes with. */
export const TASK_CLOSED_REASONS = [
  "completed",
  "cancelled",
  "failed",
  "abandoned",
] as const;
export const taskClosedReasonSchema = z.enum(TASK_CLOSED_REASONS);
export type TaskClosedReason = z.infer<typeof taskClosedReasonSchema>;

/** Slack's own cap on a message's text. */
const REQUEST_TEXT_MAX = 40_000;
/** The longest goal or end the agent writes for a task. */
export const TASK_INTERPRETATION_TEXT_MAX = 4_000;
/** The most a proposal's card says: what is suggested and why. */
export const PROPOSAL_BODY_MAX = 300;
/** The longest name a proposed task is asked for: one line of a list. */
export const PROPOSAL_TITLE_MAX = 40;

const PROPOSAL_SENTENCES_MAX = 2;
// Where a sentence ends: never the dot inside a name or a number or after a
// short form, nor an ellipsis, nor the end of words quoted within a sentence.
const SENTENCE_END =
  /(?:(?<!\.|\b(?:e\.g|i\.e|vs|cf|No|Inc|Ltd|Corp|Co|Mr|Ms|Dr))\.(?!\.)|[!?])["'”’)\]]*(?=\s|$)|[。！？]+(?![」』])/g;

/**
 * Whether a card's words, trimmed, go past what it may say, by length or by
 * shape. A conversation's proposal and a look-around's are held to it alike:
 * refused and not cut, so the model says it shorter.
 */
export const proposalSaysTooMuch = (body: string): boolean =>
  body.length > PROPOSAL_BODY_MAX ||
  body.includes("\n") ||
  (body.match(SENTENCE_END)?.length ?? 0) > PROPOSAL_SENTENCES_MAX;

/**
 * The requester's message the task was opened from, as they wrote it, and the
 * input that names its place. Attached by the server, never taken from the
 * model. Part of the task session's record: kept and erased with it, unlike a
 * turn input that keeps only the place.
 */
export const taskRequestSchema = z.strictObject({
  inputId: conversationInputIdSchema,
  text: z.string().max(REQUEST_TEXT_MAX),
});
export type TaskRequest = z.infer<typeof taskRequestSchema>;

/**
 * What the agent made of the request: the goal, when it is done, and the
 * limits it works within. Written from the model's result; it has no place
 * for the requester's text.
 */
export const taskInterpretationSchema = z.strictObject({
  goal: z.string().trim().min(1).max(TASK_INTERPRETATION_TEXT_MAX),
  doneWhen: z.string().trim().min(1).max(TASK_INTERPRETATION_TEXT_MAX),
  limits: z.strictObject({
    turns: z.int().positive(),
    hours: z.int().positive(),
  }),
});
export type TaskInterpretation = z.infer<typeof taskInterpretationSchema>;

/**
 * The closing rules a task was opened under, fixed by the server then: a
 * later change to the defaults leaves an open task on its own. The model
 * never writes them. Its days are when its time rules set it aside, open;
 * only a task left to a recovery decision nobody made closes on them.
 */
export const taskClosingSchema = z.strictObject({
  /** Whether events close it: its pull request merged or closed. */
  eventRules: z.boolean(),
  /** Days without activity after which it is set aside. */
  idleDays: z.int().positive(),
  /** Days without an answer, once it reached its limits, after which it is set aside. */
  quietAfterLimitDays: z.int().positive(),
});
export type TaskClosing = z.infer<typeof taskClosingSchema>;

/**
 * What a spawn_task decision's effect did, once it ran: `opened` its task;
 * `refused` it (the person's right, a limit, the repository); `failed`, the
 * request gone before it could be read or an emergency stop met before it
 * started; `voided` by a delete of a message the turn read.
 */
export const CONVERSATION_TASK_EFFECT_VALUES = [
  "opened",
  "refused",
  "failed",
  "voided",
] as const;
export type ConversationTaskEffect =
  (typeof CONVERSATION_TASK_EFFECT_VALUES)[number];

/**
 * What a route_to_task decision's effect did, once it ran: `routed` the message
 * into its task; `refused` it (the person may not submit to that task);
 * `failed`, the task no longer open in the turn's conversation, the request
 * gone or an emergency stop met before it; `voided` by a delete of a message
 * the turn read.
 */
export const CONVERSATION_ROUTE_EFFECT_VALUES = [
  "routed",
  "refused",
  "failed",
  "voided",
] as const;
export type ConversationRouteEffect =
  (typeof CONVERSATION_ROUTE_EFFECT_VALUES)[number];

/**
 * What a propose_task decision's effect did, once it ran: `proposed` the task
 * in its thread, with its [Start]; nothing said because the thread has an open
 * proposal (`open_proposal`) or open work (`open_work`), or only an expired
 * proposal and no message since (`expired_without_new_signal`); the agent's
 * rollout no longer `on`, so the decision is all that is kept
 * (`rollout_not_on`); or no Slack thread to say it in (`no_thread`); or the
 * channel no longer hears every message (`channel_mention_only`); or the
 * thread was muted (`muted`).
 */
export const CONVERSATION_PROPOSAL_EFFECT_VALUES = [
  "proposed",
  "open_proposal",
  "open_work",
  "expired_without_new_signal",
  "rollout_not_on",
  "no_thread",
  "channel_mention_only",
  "muted",
] as const;
export type ConversationProposalEffect =
  (typeof CONVERSATION_PROPOSAL_EFFECT_VALUES)[number];

/**
 * What a propose_routine decision's effect did, once it ran: `proposed` the
 * routine's draft card, with its [Start]; its schedule had no run left by
 * then (`no_run_left`); it had no Slack thread to go in (`no_thread`); or the
 * thread was muted (`muted`).
 * A person asked for it, so the agent's rollout is not asked.
 */
export const CONVERSATION_ROUTINE_PROPOSAL_EFFECT_VALUES = [
  "proposed",
  "no_run_left",
  "no_thread",
  "muted",
] as const;
export type ConversationRoutineProposalEffect =
  (typeof CONVERSATION_ROUTINE_PROPOSAL_EFFECT_VALUES)[number];

/** The limits a new task works within, as the server writes them. */
export const TASK_LIMITS_DEFAULT = { turns: 40, hours: 2 } as const;

/** The closing rules a task opens under today. */
export const TASK_CLOSING_DEFAULT: TaskClosing = {
  eventRules: true,
  idleDays: 14,
  quietAfterLimitDays: 7,
};
