import { z } from "zod";
import { ciReadRepositorySchema } from "../action/github-mcp.ts";
import { pullRequestNumberSchema } from "../github/github-repository.ts";
import { SLACK_UNHEARD_REASON_VALUES } from "../surface/slack/slack-audience.ts";
import { TASK_INTERPRETATION_TEXT_MAX } from "./task.ts";

// A wait armed in a conversation: the turn a person called in a channel's
// thread hangs on something outside, and the agent goes on in that thread
// once it happens.

/** The tool a session and a conversation turn wait with. */
export const CONVERSATION_WAIT_TOOL = "wait_for";

/** What the tool says of itself wherever it is; each place adds its own. */
export const WAIT_TOOL_WORDS =
  "Waits for something outside, so that you go on here later without being asked again: Werft watches for it and starts a new turn of yours here once it happens. Asking again for the same thing replaces the wait; `take_back` stops it. When it answers that the thing has already happened, go on in this turn.";

const WAITED_FOR = {
  pr_checks:
    "every check of the commit, or of a pull request's newest, finishing, passed or failed",
  pr_review:
    "a new review by a person who may write to the repository, never a bot's",
  pr_merged: "the pull request being merged or closed",
  slack_reply:
    "the next post in this thread by a person of this organization, never a bot's or a guest's",
} as const;
type WaitedFor = keyof typeof WAITED_FOR;

/** The fields the tool takes wherever it is, for the things named. */
export const waitToolFields = <const Things extends readonly WaitedFor[]>(
  things: Things,
) => ({
  for: z
    .enum(things)
    .describe(
      things.map((thing) => `\`${thing}\`: ${WAITED_FOR[thing]}.`).join(" "),
    ),
  pull_request_number: pullRequestNumberSchema.optional(),
  repository: ciReadRepositorySchema
    .optional()
    .describe("owner/name; left out when you work in only one."),
  note: z
    .string()
    .trim()
    .min(1)
    .max(TASK_INTERPRETATION_TEXT_MAX)
    .optional()
    .describe(
      "What to do once it happens, in your own words: you read it again then. Required unless `take_back`.",
    ),
  until: z.iso
    .datetime({ offset: true })
    .optional()
    .describe(
      "When to stop waiting, only when the person named a time; left out, after seven days.",
    ),
  take_back: z
    .boolean()
    .default(false)
    .describe("True to stop waiting for this instead."),
});

export const NOTE_MISSING = {
  path: ["note"],
  message: "Say what to do once it happens",
};
export const PULL_REQUEST_MISSING = {
  path: ["pull_request_number"],
  message: "Give the pull request's number",
};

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
  pull_request_number: pullRequestNumberSchema,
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

const fields = z.strictObject({
  ...waitToolFields(["pr_checks", "pr_review", "pr_merged", "slack_reply"]),
  thread: z
    .string()
    .min(1)
    .max(2_000)
    .optional()
    .describe(
      "Only with `slack_reply`, when the person named another thread: it is refused with the reason to give them.",
    ),
});
const { $schema: _, ...schema } = z.toJSONSchema(fields, { io: "input" });
/** What a conversation turn's wait tool takes, as its model is told. */
export const CONVERSATION_WAIT_INPUT_SCHEMA = schema;

const given = fields
  .refine((args) => args.take_back || args.note !== undefined, NOTE_MISSING)
  .refine(
    (args) =>
      args.for === "slack_reply" || args.pull_request_number !== undefined,
    PULL_REQUEST_MISSING,
  );

/** What the model gave, as the control host is asked for it. */
export function readConversationWaitInput(input: unknown) {
  const read = given.safeParse(input);
  if (!read.success) return read;
  const { take_back, note, until, ...what } = read.data;
  return conversationWaitToolArgsSchema.safeParse(
    take_back
      ? { action: "cancel", ...what }
      : {
          action: "wait",
          note,
          ...(until === undefined ? {} : { until }),
          ...what,
        },
  );
}
