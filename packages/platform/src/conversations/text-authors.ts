import {
  type ConversationInputId,
  type ConversationTopicId,
  SLACK_USER_KIND_VALUES,
  slackScopeSegmentSchema,
  slackTsSchema,
  TURN_FILE_HELD_VALUES,
  turnFileIdSchema,
} from "@werft-ai/contracts";
import { z } from "zod";
import type { ToldThread } from "../sessions/index.ts";
import type { StoredSourceSet } from "./source-sets.ts";

const id = z.string().min(1);

const postWriterSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("slack_user"), id }).strict(),
  z
    .object({
      kind: z.literal("bot"),
      id: id.nullable(),
      userId: id.optional(),
    })
    .strict(),
  z.object({ kind: z.literal("unknown") }).strict(),
]);

/**
 * Who wrote a Slack post, as whoever read it from Slack knew: a person by
 * their Slack user id, a bot by its Slack bot id, or nobody that could be
 * told. Never the post's text or a person's name. `userId` is the bot's own user, when
 * Slack gave it with the post: it says which are Werft's agents.
 */
export type PostWriter = z.infer<typeof postWriterSchema>;

export const writtenPostSchema = z
  .object({
    place: z
      .object({
        teamId: slackScopeSegmentSchema,
        channelId: slackScopeSegmentSchema,
        ts: slackTsSchema,
      })
      .strict(),
    writer: postWriterSchema,
    /**
     * What was attached to a post the input asks with: a session that takes
     * the post may read them, but for one `held`, which it only names. Left
     * out for a post that is only read.
     */
    files: z
      .array(
        z
          .object({
            id: turnFileIdSchema,
            name: z.string().min(1).max(255).nullable(),
            held: z.enum(TURN_FILE_HELD_VALUES).optional(),
          })
          .strict(),
      )
      .min(1)
      .optional(),
  })
  .strict();

/** A post read, with who wrote it. */
export type WrittenPost = z.infer<typeof writtenPostSchema>;

export const authorStandingSchema = z
  .object({
    kind: z.enum(["slack_user", "bot"]),
    teamId: slackScopeSegmentSchema,
    id: id.nullable(),
    standing: z.enum([...SLACK_USER_KIND_VALUES, "unknown"]),
  })
  .strict();

/** What Slack said an author of a team is, asked just before a turn takes their post. */
export type AuthorStanding = z.infer<typeof authorStandingSchema>;

/**
 * What other turns read before an input that was made from it, when the input
 * itself does not carry it: who wrote it counts for the input's turn.
 */
export type ReadBefore = {
  sources: StoredSourceSet;
  /** The posts among them the input's words rest on: its turn's sources. */
  restsOn?: StoredSourceSet;
  /** As an input's own: asked of Slack just before. */
  standings: readonly AuthorStanding[];
  /** The web message it answers, for work that came of one, and its topic. */
  asked?: { inputId: ConversationInputId; topicId: ConversationTopicId };
  /** The talk before the message, which its turn is told with it. */
  talkBefore?: ToldTalk;
};

export const toldTalkSchema = z
  .object({
    // Empty for one of earlier threads alone.
    text: z.string(),
    // Read by isStoredSourceSet.
    direct: z.array(z.unknown()),
    folders: z.array(z.uuid()).optional(),
    earlier: z
      .array(
        z
          .object({
            session_id: z.uuid(),
            text: z.string().min(1),
            files: z
              .array(
                z
                  .object({
                    name: z.string().min(1),
                    from_session_ids: z.array(z.uuid()).min(1),
                  })
                  .strict(),
              )
              .min(1)
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .optional(),
    heard_until: z.iso.datetime().optional(),
  })
  .strict()
  .refine(
    ({ text, earlier, heard_until }) =>
      text !== "" || earlier !== undefined || heard_until !== undefined,
  );

/**
 * What was said in a DM's talk before a message, word for word, and in
 * `earlier` what each of its earlier threads came to, apart so that it goes
 * with that thread; `direct`, the messages and answers those words are of: kept beside the turn's own message, and told and shown no more once one
 * of them is deleted. `folders`: the thread was given no more than this and
 * its person's words, and these are the folders of memory it is made of.
 * `heard_until`: when the last was given of what the agent had said in the
 * talk, of which the thread was told some.
 */
export type ToldTalk = {
  text: string;
  direct: StoredSourceSet["direct"];
  folders?: string[];
  earlier?: ToldThread[];
  heard_until?: string;
};

/** An author Slack is asked about, and the channels their posts are in. */
export type AskedAuthor = Omit<AuthorStanding, "standing"> & {
  channelIds: string[];
};

/**
 * Asks Slack, before an input is accepted, what each author of the posts it
 * carries is now. An author missing from the answer is taken as unknown.
 */
export type CarriedAuthors = (
  agent: { workspaceId: string; agentId: string },
  sources: StoredSourceSet | null,
) => Promise<AuthorStanding[]>;
