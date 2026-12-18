import { z } from "zod";

import { agentIdSchema } from "../../shared/index.ts";

/** Slack sends a modal's whole state on submit; the same bound as events. */
export const SLACK_INTERACTIONS_BODY_MAX_BYTES = 256 * 1024;

/**
 * The buttons and the modal the platform posts for a request a session
 * waits on. Each id names what pressing it does; the value names the
 * request, and the server judges both again.
 */
export const SLACK_INTERACTION_ACTIONS = {
  permissionAllow: "permission.allow",
  permissionAllowSession: "permission.allow_session",
  /**
   * Retired: no card offers it any more. Kept so a press on a card posted
   * before only tells the presser to use Allow or Deny.
   */
  permissionAllowNote: "permission.allow_note",
  permissionDeny: "permission.deny",
  questionOption: "question.option",
  questionOpen: "question.open",
  pushApprove: "push.approve",
  pushReject: "push.reject",
  /** Goes on from a turn its worker's lost lease ended; `r` is the turn id. */
  turnContinue: "turn.continue",
  /**
   * Runs a turn whose outcome is unknown again in a new context, on a
   * session with no committed checkpoint (start_fresh); `r` is the turn id.
   */
  turnStartFresh: "turn.start_fresh",
  /** Closes the task of a progress message; `r` is its session link. */
  taskComplete: "task.complete",
  taskCancel: "task.cancel",
  /**
   * [Start] on a task an agent proposed: the presser asks for it. Its value
   * is a {@link slackProposalValueSchema}, not a session's.
   */
  proposalStart: "proposal.start",
  /**
   * [Pause] on a routine run's first line: the presser asks to pause the
   * routine. Its value is a {@link slackRoutineValueSchema}.
   */
  routinePause: "routine.pause",
  /**
   * [Start] on a routine a person asked for in a thread: the presser turns
   * it on. Its value is a {@link slackProposalValueSchema} naming the draft.
   */
  routineProposalStart: "routine_proposal.start",
} as const;
export const SLACK_QUESTION_VIEW_CALLBACK = "question.answer";
/** Retired with its button: a modal still open submits nothing. */
export const SLACK_NOTE_VIEW_CALLBACK = "permission.allow_note";

const slackId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9]+$/);
const slackTs = z
  .string()
  .min(1)
  .max(32)
  .regex(/^\d+\.\d+$/);

/** A button's value: the session, the request, and the option it picks. */
export const slackInteractionValueSchema = z
  .object({
    s: z.uuid(),
    r: z.string().min(1).max(512),
    o: z.string().min(1).max(512).optional(),
  })
  .strict();

/** A proposal's [Start] value: the proposal; no session exists before it. */
export const slackProposalValueSchema = z.object({ p: z.uuid() }).strict();

/** A routine's [Pause] value: the routine, whose runs share no one session. */
export const slackRoutineValueSchema = z.object({ t: z.uuid() }).strict();

/** What a modal carries back: its request and the card to update. */
export const slackQuestionViewMetadataSchema = z
  .object({
    s: z.uuid(),
    r: z.string().min(1).max(512),
    c: slackId,
    m: slackTs,
    t: slackTs,
  })
  .strict();

export const slackBlockActionsPayloadSchema = z.looseObject({
  type: z.literal("block_actions"),
  api_app_id: slackId,
  team: z.looseObject({ id: slackId }),
  user: z.looseObject({ id: slackId }),
  channel: z.looseObject({ id: slackId }),
  message: z.looseObject({ ts: slackTs, thread_ts: slackTs.optional() }),
  trigger_id: z.string().min(1).max(256),
  actions: z
    .array(
      z.looseObject({
        action_id: z.string().min(1).max(255),
        value: z.string().max(2000).optional(),
      }),
    )
    .min(1),
});

export const slackViewSubmissionPayloadSchema = z.looseObject({
  type: z.literal("view_submission"),
  api_app_id: slackId,
  team: z.looseObject({ id: slackId }),
  user: z.looseObject({ id: slackId }),
  view: z.looseObject({
    callback_id: z.string().max(255),
    private_metadata: z.string().max(3000),
    state: z.looseObject({
      values: z.record(z.string(), z.record(z.string(), z.unknown())),
    }),
  }),
});

/** Any other payload type is acknowledged and ignored. */
export const slackInteractionPayloadSchema = z.union([
  slackBlockActionsPayloadSchema,
  slackViewSubmissionPayloadSchema,
  z.looseObject({ type: z.string().min(1).max(64) }),
]);

/** The form Slack posts: one `payload` field holding the JSON. */
export const slackInteractionFormSchema = z
  .object({ payload: z.string().min(2) })
  .strict();

export const slackInteractionsParamsSchema = z
  .object({ agent_id: agentIdSchema })
  .strict();

/**
 * `ok`: a button press, whose answer Slack ignores. `clear`: the modal was
 * taken and closes. `errors`: the modal stays open with these messages
 * under the named blocks.
 */
export const slackInteractionResponseSchema = z.union([
  z.object({ ok: z.literal(true) }).strict(),
  z.object({ response_action: z.literal("clear") }).strict(),
  z
    .object({
      response_action: z.literal("errors"),
      errors: z.record(z.string(), z.string()),
    })
    .strict(),
]);

export type SlackInteractionValue = z.infer<typeof slackInteractionValueSchema>;
export type SlackProposalValue = z.infer<typeof slackProposalValueSchema>;
export type SlackRoutineValue = z.infer<typeof slackRoutineValueSchema>;
export type SlackQuestionViewMetadata = z.infer<
  typeof slackQuestionViewMetadataSchema
>;
export type SlackBlockActionsPayload = z.infer<
  typeof slackBlockActionsPayloadSchema
>;
export type SlackViewSubmissionPayload = z.infer<
  typeof slackViewSubmissionPayloadSchema
>;
export type SlackInteractionResponse = z.infer<
  typeof slackInteractionResponseSchema
>;
