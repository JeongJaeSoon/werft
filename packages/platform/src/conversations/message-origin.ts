import {
  type ConversationTopicId,
  type ConversationTurnId,
  conversationTopicIdSchema,
  type EngagementKind,
  engagementKindSchema,
  type OriginRef,
  type SlackMessageRef,
  slackMessageRefSchema,
  slackScopeSegmentSchema,
  slackTsSchema,
  type ThreadReplyRule,
} from "@werft-ai/contracts";
import { z } from "zod";
import type { SessionInputOrigin } from "../sessions/ports/session-unit-of-work.ts";
import { isStoredSourceSet, type StoredSourceSet } from "./source-sets.ts";
import {
  type AuthorStanding,
  authorStandingSchema,
  type ToldTalk,
  toldTalkSchema,
  type WrittenPost,
  writtenPostSchema,
} from "./text-authors.ts";

/**
 * The topic a Slack turn's message is taken into and how the agent took it:
 * the transaction that inserts the turn takes the message as the topic's
 * next input, so the turn and its input exist together or not at all.
 */
export type TurnInputTopic = {
  topicId: ConversationTopicId;
  engagement: EngagementKind;
  /** An unmentioned reply M1 judges too, with what the current path's rule said. */
  judgment?: { rule: ThreadReplyRule };
  /**
   * The other posts of a bound thread's replies taken together as this one
   * turn, oldest first: each its topic's input beside the turn's own, under
   * its own poster.
   */
  carried?: CarriedPost[];
  /**
   * The inbox row of the turn's own post when another event's claim made
   * the turn: it ends with the turn, as a carried post's does.
   */
  ownInboundEventId?: string;
};

/** A post a batched turn takes beside its own. */
export type CarriedPost = {
  ts: string;
  /**
   * `user`: a request, by a person the session lets submit; `slack_user`
   * (the Slack user id): context, read but not asked of.
   */
  requester: { kind: "user" | "slack_user"; id: string };
  /** Its inbox row, ended with the turn; null for the claim's own row. */
  inboundEventId: string | null;
};

/**
 * What Slack's part in the acceptance takes of an input from a Slack message,
 * beside the message.
 */
export type MessageIntake = {
  /** The topic the message is taken into, and how the agent took it. */
  topic?: TurnInputTopic;
  /** Who wrote the posts of `sources` that are kept nowhere before the turn. */
  written?: readonly WrittenPost[];
  /** The wait for an account whose work it goes on with, once connected. */
  connectionWaitId?: string;
  /** As `ReadBefore.talkBefore`. */
  talkBefore?: ToldTalk;
  /** As `ReadBefore.wordsOf`. */
  wordsOf?: ConversationTurnId;
  /** How much of the message, from its start, is its person's own: the platform added the rest. */
  ownMessageLength?: number;
} & (
  | { sources?: undefined; standings?: undefined }
  | {
      /**
       * What the input carries of what was read before it: a task's first
       * turn from the conversation turn that opened it, or an appended turn,
       * handed on by a conversation turn or not.
       */
      sources: StoredSourceSet | null;
      /** What Slack said their authors are, asked just before (`CarriedAuthors`). */
      standings: readonly AuthorStanding[];
    }
);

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
  const { sources, talkBefore } = intake as {
    sources?: unknown;
    talkBefore?: { direct: unknown };
  };
  if (sources != null && !isStoredSourceSet(sources)) return null;
  if (
    talkBefore !== undefined &&
    !isStoredSourceSet({ direct: talkBefore.direct, inherited: [] })
  ) {
    return null;
  }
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
    standings: z.array(authorStandingSchema).optional(),
    written: z.array(writtenPostSchema).optional(),
    connectionWaitId: z.uuid().optional(),
    talkBefore: toldTalkSchema.optional(),
    wordsOf: z.uuid().optional(),
    ownMessageLength: z.int().nonnegative().optional(),
  })
  .strict()
  .refine(
    ({ sources, standings }) =>
      (sources === undefined) === (standings === undefined),
  );
