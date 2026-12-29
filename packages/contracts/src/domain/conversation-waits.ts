import { z } from "zod";
import { ciReadRepositorySchema } from "../action/github-mcp.ts";
import { SLACK_UNHEARD_REASON_VALUES } from "../surface/slack/slack-audience.ts";
import { TASK_INTERPRETATION_TEXT_MAX } from "./task.ts";

// A wait armed in a conversation: the turn a person called in a channel's
// thread hangs on something outside, and the agent goes on in that thread
// once it happens.

/** The tool a conversation turn waits with; a session's has the same name. */
export const CONVERSATION_WAIT_TOOL = "wait_for";

/** Why a turn may not wait where it is, or for what it named. */
export const CONVERSATION_WAIT_REFUSAL_VALUES = [
  // Not a person's call nor a turn a wait woke.
  "tool_not_allowed",
  // A DM: a task's own session can wait.
  "dm_not_supported",
  // The person has no linked Werft account.
  "account_not_linked",
  ...SLACK_UNHEARD_REASON_VALUES,
  "budget_refused",
  // The agent has more than one repository, or none, and none was named.
  "repository_unclear",
  // The repository or the pull request is not one the agent may read, or
  // there is none: never told apart.
  "not_readable",
  // A reply is waited for in the turn's own thread alone, and one was named.
  "other_thread",
  "ci_read_disabled",
  // A task of the thread goes on with the pull request's reviews already.
  "task_follows_reviews",
  // GitHub gave no answer just now.
  "unavailable",
  // A person turned off the wait that woke the turn.
  "cancelled_by_person",
  // The end date has come.
  "past_end",
] as const;
export type ConversationWaitRefusal =
  (typeof CONVERSATION_WAIT_REFUSAL_VALUES)[number];

const pullRequest = {
  for: z.enum(["pr_checks", "pr_review", "pr_merged"]),
  // The column's width; no pull request is numbered past it.
  pull_request_number: z.number().int().positive().max(2_147_483_647),
  /** `owner/name`; the agent's only repository when left out. */
  repository: ciReadRepositorySchema.optional(),
};

/** A person's reply in the thread the turn is in, and in no other. */
const reply = {
  for: z.literal("slack_reply"),
  /** Taken only to be refused with the reason: no thread is chosen. */
  thread: z.string().min(1).max(2_000).optional(),
};

const wait = {
  action: z.literal("wait"),
  /** What to do once it happens, in the agent's own words. */
  note: z.string().trim().min(1).max(TASK_INTERPRETATION_TEXT_MAX),
  until: z.iso.datetime({ offset: true }).optional(),
};
const cancel = { action: z.literal("cancel") };

export const conversationWaitToolArgsSchema = z.discriminatedUnion("action", [
  z.discriminatedUnion("for", [
    z.strictObject({ ...wait, ...pullRequest }),
    z.strictObject({ ...wait, ...reply }),
  ]),
  z.discriminatedUnion("for", [
    z.strictObject({ ...cancel, ...pullRequest }),
    z.strictObject({ ...cancel, ...reply }),
  ]),
]);
export type ConversationWaitToolArgs = z.infer<
  typeof conversationWaitToolArgsSchema
>;
