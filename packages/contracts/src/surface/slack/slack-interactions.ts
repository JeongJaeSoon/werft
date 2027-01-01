import { z } from "zod";

import { userLocaleSchema } from "../../access-control/auth.ts";
import { agentIdSchema } from "../../shared/index.ts";
import { ADDRESS_ASK_WHY_MAX } from "../../shared/present-action.ts";
import { REARM_TYPE_VALUES } from "../../waits/wait-words.ts";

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
  /**
   * An option of the MCP server that asks about the call, numbered; the
   * value's `o` is the option. So is `permissionAllow`'s on such a card.
   */
  permissionAllowChoice: "permission.allow_choice",
  permissionDeny: "permission.deny",
  /** Opens a window with all of a request its card could not hold. */
  permissionSeeAll: "permission.see_all",
  questionOption: "question.option",
  questionOpen: "question.open",
  /** Goes on from a turn its worker's lost lease ended; `r` is the turn id. */
  turnContinue: "turn.continue",
  /**
   * Runs a turn whose outcome is unknown again in a new context, on a
   * session with no committed checkpoint (start_fresh); `r` is the turn id.
   */
  turnStartFresh: "turn.start_fresh",
  /** Stops the work of a progress message; `r` is its session link. */
  workStop: "work.stop",
  /** Moves the work of a progress message to a code channel; `r` as above. */
  codeChannelOpen: "code_channel.open",
  /**
   * Retired: closed the task of a progress message. A press on one posted
   * before still does; `r` is its session link.
   */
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
   * [Block] on the notice that a repository file turned Docker on: the
   * presser asks to block Docker for the agent. Its value is a
   * {@link slackDockerValueSchema}.
   */
  dockerBlock: "docker.block",
  /**
   * [Ask to allow] on the card about an address the session was refused: the
   * presser asks the workspace's owners for it. Its value is a
   * {@link slackAddressAskValueSchema}.
   */
  addressAsk: "address.ask",
  /**
   * [Turn back on] on the line of a routine that paused itself: the presser
   * asks to resume it. Its value is a {@link slackRoutineValueSchema}.
   */
  routineResume: "routine.resume",
  /**
   * [Stop] on the line of a look back someone else asked for: the presser asks
   * to cancel it. Its value is a {@link slackRoutineValueSchema} naming it.
   */
  followUpStop: "follow_up.stop",
  /**
   * [Ask to continue] under a routine run that left work undone: the presser
   * asks the run's session for it. Its value is a
   * {@link slackRoutineValueSchema} naming the run.
   */
  routineContinue: "routine.continue",
  /**
   * [Turn off] on the line telling a thread what its agent waits for. Its
   * value is a {@link slackWaitValueSchema}.
   */
  waitTurnOff: "wait.turn_off",
  /**
   * [Wait again] beside what a restart ended, in the thread's line of it. Its
   * value is a {@link slackRearmValueSchema}.
   */
  waitRearm: "wait.rearm",
  /**
   * The second button of a task proposal's post: the presser asks that the
   * channel answer only when mentioned. Its value is a
   * {@link slackProposalValueSchema}.
   */
  listenMentionOnly: "listen.mention_only",
  /**
   * [Undo] on the line that button leaves: the presser asks to change the
   * channel back. Its value is a {@link slackListenUndoValueSchema}.
   */
  listenUndo: "listen.undo",
  /**
   * The buttons of the card a turn's requester alone sees, asking whether
   * their own account of an MCP server is used in the thread. Their value is
   * a {@link slackMcpAskValueSchema}; the last opens the page where they
   * connect it, and its press does nothing.
   */
  mcpAskAllow: "mcp_ask.allow",
  mcpAskReview: "mcp_ask.review",
  mcpAskDecline: "mcp_ask.decline",
  mcpAskConnect: "mcp_ask.connect",
  /**
   * The one button of a routine's card: the presser asks that what it shows be
   * done. Its value is a {@link slackRoutineCardValueSchema}.
   */
  routineCardPress: "routine_card.press",
  /**
   * On the answer a personal session shows its person before the thread sees
   * it: post it, or not. Their value is a {@link slackInteractionValueSchema};
   * the third opens the session on the web, and its press does nothing.
   */
  threadPostAllow: "thread_post.allow",
  threadPostDeny: "thread_post.deny",
  threadPostOpen: "thread_post.open",
  /**
   * [Start] on a routine a person asked for in a thread: the presser turns
   * it on. Its value is a {@link slackProposalValueSchema} naming the draft.
   */
  routineProposalStart: "routine_proposal.start",
  /**
   * [View] on such a card where its words are for members alone: opens the
   * draft for the presser, with its [Start]. Its value is the same.
   */
  routineProposalView: "routine_proposal.view",
  /**
   * [View the exchange] on the line of work handed to other agents: opens
   * what was said for the presser alone, if they may read it. Its value is a
   * {@link slackHandoffValueSchema}.
   */
  handoffView: "handoff.view",
  /**
   * [Ask to hide] and [Cancel request], on the messages an earlier release
   * sent. A press is told where a conversation is hidden now.
   */
  hideRequest: "hide.request",
  hideWithdraw: "hide.withdraw",
  /**
   * An agent's name on the question whoever put an emoji on a message alone
   * sees, one button each. Its value is a `slackEmojiPickValueSchema`.
   */
  emojiPick: "emoji.pick",
  /**
   * The buttons of the Home tab and the windows it opens. A press there
   * carries no channel and no message, so none of these is a card's; each is
   * judged for the presser when it is pressed.
   */
  homeLink: "home.link",
  homeShowAll: "home.show_all",
  homeAnswer: "home.answer",
  homeStopWork: "home.stop_work",
  homeRoutinePause: "home.routine_pause",
  homeRoutineResume: "home.routine_resume",
  homeFollowUpStop: "home.follow_up_stop",
  homeAccounts: "home.accounts",
  homeUnlink: "home.unlink",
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

/** A routine's card, and which of what it has shown the presser saw. */
export const slackRoutineCardValueSchema = z
  .object({ c: z.uuid(), v: z.int().min(1) })
  .strict();

/** [View the exchange]'s value: the line it stands on. */
export const slackHandoffValueSchema = z.object({ h: z.uuid() }).strict();

/** A wait's [Turn off] value. */
export const slackWaitValueSchema = z.object({ w: z.uuid() }).strict();

/**
 * [Wait again]'s value: the session, what its restart ended there, and the
 * language the line was written in, which a press redraws it in.
 */
export const slackRearmValueSchema = z
  .object({
    s: z.uuid(),
    t: z.enum(REARM_TYPE_VALUES),
    i: z.uuid(),
    l: userLocaleSchema,
  })
  .strict();

export const slackDockerValueSchema = z.object({ a: z.uuid() }).strict();

/** [Ask to allow]'s value: the address, and the reason its card showed. */
export const slackAddressAskValueSchema = z
  .object({
    h: z.string().min(1).max(253),
    p: z.number().int().min(1).max(65_535),
    w: z.string().min(1).max(ADDRESS_ASK_WHY_MAX),
  })
  .strict();

/** [Undo]'s value: the binding it changes back, the line's own row says more. */
export const slackListenUndoValueSchema = z.object({ b: z.uuid() }).strict();

/**
 * `allow`: the requester's account, its result posted to the thread unless
 * a check holds it for them first. `review`: every result held for them.
 */
export const MCP_ASK_CHOICES = ["allow", "review", "decline"] as const;
export type McpAskChoice = (typeof MCP_ASK_CHOICES)[number];

/**
 * An MCP account question's button: the stored question and the choice.
 * Who asked, where, what was offered and until when are the row's alone.
 */
export const slackMcpAskValueSchema = z
  .object({ a: z.uuid(), c: z.enum(MCP_ASK_CHOICES) })
  .strict();

/** The window [View] opens on a routine draft; its submit is the [Start]. */
export const SLACK_ROUTINE_PROPOSAL_VIEW_CALLBACK = "routine_proposal.window";

/** What that window carries back: the proposal and its card's place. */
export const slackRoutineProposalViewMetadataSchema = z
  .object({ p: z.uuid(), c: slackId, m: slackTs, t: slackTs })
  .strict();
export type SlackRoutineProposalViewMetadata = z.infer<
  typeof slackRoutineProposalViewMetadataSchema
>;

/** What a modal carries back: its request and the card to update. */
export const slackQuestionViewMetadataSchema = z
  .object({
    s: z.uuid(),
    r: z.string().min(1).max(512),
    c: slackId,
    m: slackTs,
    t: slackTs,
    /** Opened from the Home tab, which is drawn again once it is answered. */
    h: z.literal(true).optional(),
    /** Where Slack changes the card, of one that a single person sees. */
    u: z.string().max(512).optional(),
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
  /** Where Slack takes a change to the message. */
  response_url: z.string().max(512).optional(),
  actions: z
    .array(
      z.looseObject({
        action_id: z.string().min(1).max(255),
        value: z.string().max(2000).optional(),
      }),
    )
    .min(1),
});

/**
 * A press on a message one person alone sees: Slack names it by its
 * container and may send no `message`. Slack's own fields pass as in the
 * other payloads; the value Werft wrote is checked strictly where it is read.
 */
export const slackEphemeralBlockActionsPayloadSchema = z.looseObject({
  type: z.literal("block_actions"),
  api_app_id: slackId,
  team: z.looseObject({ id: slackId }),
  user: z.looseObject({ id: slackId }),
  channel: z.looseObject({ id: slackId }),
  container: z.looseObject({
    type: z.literal("message"),
    is_ephemeral: z.literal(true),
    message_ts: slackTs,
    thread_ts: slackTs.optional(),
  }),
  actions: slackBlockActionsPayloadSchema.shape.actions,
  /** What a form is opened with. */
  trigger_id: slackBlockActionsPayloadSchema.shape.trigger_id.optional(),
  response_url: slackBlockActionsPayloadSchema.shape.response_url,
  state: z
    .looseObject({
      values: z.record(z.string(), z.record(z.string(), z.unknown())),
    })
    .optional(),
});

/** Where Werft signs a window's `private_metadata`; anything else is no seal. */
const viewSeal = z.string().max(255).catch("");

/** A press on the Home tab, or in a window opened from it. */
export const slackHomeActionsPayloadSchema = z.looseObject({
  type: z.literal("block_actions"),
  api_app_id: slackId,
  team: z.looseObject({ id: slackId }),
  user: z.looseObject({ id: slackId }),
  container: z.looseObject({ type: z.literal("view") }),
  view: z.looseObject({
    id: z.string().min(1).max(64),
    type: z.enum(["home", "modal"]),
    callback_id: z.string().max(255).default(""),
    private_metadata: z.string().max(3000).default(""),
    external_id: viewSeal,
  }),
  trigger_id: z.string().min(1).max(256),
  actions: slackBlockActionsPayloadSchema.shape.actions,
});

export const slackViewSubmissionPayloadSchema = z.looseObject({
  type: z.literal("view_submission"),
  api_app_id: slackId,
  team: z.looseObject({ id: slackId }),
  user: z.looseObject({ id: slackId }),
  trigger_id: z.string().max(256).default(""),
  view: z.looseObject({
    id: z.string().min(1).max(64),
    callback_id: z.string().max(255),
    private_metadata: z.string().max(3000),
    external_id: viewSeal,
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
 * under the named blocks. `update`: the modal stays open as this one.
 */
export const slackInteractionResponseSchema = z.union([
  z.object({ ok: z.literal(true) }).strict(),
  z.object({ response_action: z.literal("clear") }).strict(),
  z
    .object({
      response_action: z.literal("update"),
      view: z.record(z.string(), z.unknown()),
    })
    .strict(),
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
export type SlackRoutineCardValue = z.infer<typeof slackRoutineCardValueSchema>;
export type SlackHandoffValue = z.infer<typeof slackHandoffValueSchema>;
export type SlackWaitValue = z.infer<typeof slackWaitValueSchema>;
export type SlackRearmValue = z.infer<typeof slackRearmValueSchema>;
export type SlackDockerValue = z.infer<typeof slackDockerValueSchema>;
export type SlackAddressAskValue = z.infer<typeof slackAddressAskValueSchema>;
export type SlackListenUndoValue = z.infer<typeof slackListenUndoValueSchema>;
export type SlackMcpAskValue = z.infer<typeof slackMcpAskValueSchema>;
export type SlackEphemeralBlockActionsPayload = z.infer<
  typeof slackEphemeralBlockActionsPayloadSchema
>;
export type SlackQuestionViewMetadata = z.infer<
  typeof slackQuestionViewMetadataSchema
>;
export type SlackBlockActionsPayload = z.infer<
  typeof slackBlockActionsPayloadSchema
>;
export type SlackHomeActionsPayload = z.infer<
  typeof slackHomeActionsPayloadSchema
>;
export type SlackViewSubmissionPayload = z.infer<
  typeof slackViewSubmissionPayloadSchema
>;
export type SlackInteractionResponse = z.infer<
  typeof slackInteractionResponseSchema
>;
