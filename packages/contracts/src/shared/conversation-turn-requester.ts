import { z } from "zod";
import { userIdSchema } from "./ids.ts";

/** `conversation_turns.requester_kind` of a turn that ran, as this release knows it. */
export const CONVERSATION_TURN_REQUESTER_KIND_VALUES = [
  "user",
  "slack_user",
  "slack_bot",
  "operator",
  "agent",
  "routine",
] as const;
export type ConversationTurnRequesterKind =
  (typeof CONVERSATION_TURN_REQUESTER_KIND_VALUES)[number];

/** Only a Werft user is named; a Slack id never leaves Slack. */
const knownConversationTurnRequesterSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), user_id: userIdSchema }).strict(),
  z.object({ kind: z.literal("slack_user") }).strict(),
  z.object({ kind: z.literal("slack_bot") }).strict(),
  z.object({ kind: z.literal("operator") }).strict(),
  // The agent's own turn of an unasked message it stepped in for.
  z
    .object({ kind: z.literal("agent") })
    .strict(),
  // A routine's run; which routine stays with the agent's routines.
  z
    .object({ kind: z.literal("routine") })
    .strict(),
]);

const KNOWN_KINDS: readonly string[] = CONVERSATION_TURN_REQUESTER_KIND_VALUES;

/**
 * A later release may store a requester kind this one does not know: the
 * turn still lists, its kind as stored and no id with it, rather than
 * failing the whole page.
 */
export const conversationTurnRequesterSchema = z.union([
  knownConversationTurnRequesterSchema,
  z
    .object({
      kind: z.string().refine((kind) => !KNOWN_KINDS.includes(kind)),
    })
    .strict(),
]);
export type ConversationTurnRequester = z.infer<
  typeof conversationTurnRequesterSchema
>;
