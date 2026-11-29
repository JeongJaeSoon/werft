import {
  conversationTopicIdSchema,
  engagementKindSchema,
  type OriginRef,
  type SlackMessageRef,
  slackMessageRefSchema,
  slackTsSchema,
} from "@werft-ai/contracts";
import { z } from "zod";
import type {
  SessionInputOrigin,
  TurnInputTopic,
} from "../sessions/ports/session-unit-of-work.ts";
import { isStoredSourceSet, type StoredSourceSet } from "./source-sets.ts";

/**
 * What Slack's part in the acceptance takes of an input from a Slack message,
 * beside the message.
 */
export type MessageIntake = {
  /** The topic the message is taken into, and how the agent took it. */
  topic?: TurnInputTopic;
  /**
   * What the conversation turn that handed the input on read: a task's
   * first turn, or a turn handed to a session.
   */
  sources?: StoredSourceSet | null;
};

/** The origin of an input from the Slack message `message`. */
export function messageOrigin(
  message: SlackMessageRef,
  intake: MessageIntake = {},
): SessionInputOrigin {
  return { surface: "slack", ref: message as unknown as OriginRef, intake };
}

/**
 * A Slack origin read back: null when it is another surface's, or its
 * message or intake cannot be read.
 */
export function readMessageOrigin(
  origin: SessionInputOrigin,
): { message: SlackMessageRef; intake: MessageIntake } | null {
  if (origin.surface !== "slack") return null;
  // Strict: a ref that holds more than the message's place is none.
  if (!slackMessageRefSchema.strict().safeParse(origin.ref).success) {
    return null;
  }
  const intake = origin.intake === undefined ? {} : origin.intake;
  if (!intakeSchema.safeParse(intake).success) return null;
  const { sources } = intake as { sources?: unknown };
  if (sources != null && !isStoredSourceSet(sources)) return null;
  return {
    message: origin.ref as unknown as SlackMessageRef,
    intake: intake as MessageIntake,
  };
}

const intakeSchema = z
  .object({
    topic: z
      .object({
        topicId: conversationTopicIdSchema,
        engagement: engagementKindSchema,
        judgment: z
          .object({
            rule: z
              .object({
                decision: z.enum(["reply", "skip"]),
                reason: z.enum(["addressed_to_other_user", "default_reply"]),
              })
              .strict(),
          })
          .strict()
          .optional(),
        carried: z
          .array(
            z
              .object({
                ts: slackTsSchema,
                requester: z
                  .object({
                    kind: z.enum(["user", "slack_user"]),
                    id: z.string().min(1),
                  })
                  .strict(),
                inboundEventId: z.string().min(1).nullable(),
              })
              .strict(),
          )
          .optional(),
        ownInboundEventId: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
    // Read by isStoredSourceSet.
    sources: z.unknown().optional(),
  })
  .strict();
