import {
  conversationTopicIdSchema,
  engagementKindSchema,
  type OriginRef,
  type SlackMessageRef,
  slackMessageRefSchema,
  slackScopeSegmentSchema,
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
   * What the input carries of what was read before it: a task's first turn
   * from the conversation turn that opened it, or an appended turn, handed
   * on by a conversation turn or not.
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
 * The reference a turn from the Slack message at `place` holds the place
 * of: its team, channel and ts, the fields that name one message. A turn's
 * reference holds more (its thread, its permalink); this one is matched
 * inside it.
 */
export function messagePlaceRef(place: {
  teamId: string;
  channelId: string;
  ts: string;
}): OriginRef {
  const ref: Pick<SlackMessageRef, "team_id" | "channel_id" | "ts"> = {
    team_id: place.teamId,
    channel_id: place.channelId,
    ts: place.ts,
  };
  return ref as unknown as OriginRef;
}

/**
 * A Slack origin read back: null when it is another surface's, or its
 * message or intake cannot be read.
 */
export function readMessageOrigin(
  origin: SessionInputOrigin,
): { message: SlackMessageRef; intake: MessageIntake } | null {
  if (origin.surface !== "slack") return null;
  if (!refSchema.safeParse(origin.ref).success) return null;
  const intake = origin.intake === undefined ? {} : origin.intake;
  if (!intakeSchema.safeParse(intake).success) return null;
  const { sources } = intake as { sources?: unknown };
  if (sources != null && !isStoredSourceSet(sources)) return null;
  return {
    message: origin.ref as unknown as SlackMessageRef,
    intake: intake as MessageIntake,
  };
}

// The message's place in the formats the conversation tables keep it in,
// and nothing more.
const refSchema = slackMessageRefSchema
  .extend({
    team_id: slackScopeSegmentSchema,
    channel_id: slackScopeSegmentSchema,
    ts: slackTsSchema,
    thread_ts: slackTsSchema.nullable(),
  })
  .strict();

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
                inboundEventId: z.uuid().nullable(),
              })
              .strict(),
          )
          .optional(),
        ownInboundEventId: z.uuid().optional(),
      })
      .strict()
      .optional(),
    // Read by isStoredSourceSet.
    sources: z.unknown().optional(),
  })
  .strict();
