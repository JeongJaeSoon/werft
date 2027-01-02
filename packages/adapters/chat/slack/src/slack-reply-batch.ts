import type { SlackUserKind } from "@werft-ai/contracts";
import {
  type AskedPart,
  type CarriedPost,
  type MentionTurnRequest,
  placeSource,
  type StoredSourceSet,
  storedSourceSet,
  type TurnInputTopic,
} from "@werft-ai/platform";
import type { SlackPostFile } from "./slack-post-files.ts";

/** At most this many posts behind a reply are read for its work's one turn. */
export const SLACK_TASK_REPLY_BATCH_MAX = 20;

/** A post of a bound thread's replies taken as one turn of its work. */
export type BatchPost = {
  ts: string;
  slackUserId: string;
  /** As the turn reads it: decoded, the agent's mention taken out. */
  text: string;
  /** `request`: M1 sent it to the work, by a person who may submit. */
  role: "request" | "context";
  requester: CarriedPost["requester"];
  /** Its inbox row; null for the claim's own. */
  inboundEventId: string | null;
  /** Who its author is to the workspace, a reply M1 kept quiet's too. */
  kind?: SlackUserKind;
  /** What was attached to it, when its author is of the workspace. */
  files?: SlackPostFile[];
};

/** The replies one turn takes: the lead's is the turn's own post. */
export type CarriedBatch = { posts: BatchPost[]; lead: BatchPost };

/** What the turn's input takes of its replies beside its own post. */
export function carriedInput(
  batch: CarriedBatch,
): Pick<TurnInputTopic, "carried" | "ownInboundEventId"> {
  return {
    carried: batch.posts
      .filter((post) => post !== batch.lead)
      .map((post) => ({
        ts: post.ts,
        requester: post.requester,
        inboundEventId: post.inboundEventId,
      })),
    ...(batch.lead.inboundEventId === null
      ? {}
      : { ownInboundEventId: batch.lead.inboundEventId }),
  };
}

/**
 * The posts the turn carries beside its own, as direct sources of the turn:
 * one deleted in Slack stops the work and hides the turn's text, as its own
 * post's delete does. They are the replies taken together with it and the
 * replies a stop left unheard (`attached`), each once.
 */
export function carriedSourcesOf(
  batch: CarriedBatch | undefined,
  attached: readonly string[],
  place: { teamId: string; channelId: string },
): StoredSourceSet | null {
  const together = (batch?.posts ?? [])
    .filter((post) => post !== batch?.lead)
    .map((post) => post.ts);
  return storedSourceSet({
    direct: [...new Set([...together, ...attached])].map((ts) =>
      placeSource({ ...place, ts }),
    ),
    inherited: [],
    overflow: false,
  });
}

/**
 * The one message of a bound thread's replies taken together:
 * each post in order under its poster, the requests apart from the context.
 */
export function slackBatchMessage(
  posts: { slackUserId: string; text: string; role: "request" | "context" }[],
  of: "replies" | "mentions" = "replies",
): string {
  return [
    of === "replies"
      ? "Replies in this thread, oldest first. Act on the requests; the context is there to read."
      : "Messages in this thread, oldest first. Answer every request in one reply, saying whose request each part answers; the context is there to read.",
    ...posts.map(
      (post) => `${headingOf(post.role, post.slackUserId)}\n${post.text}`,
    ),
  ].join("\n\n");
}

/** Mentions taken together, as one turn's message. */
export type MentionsTaken = ReturnType<typeof slackMentionsMessage> & {
  carried: NonNullable<MentionTurnRequest["carried"]>;
  written: MentionTurnRequest["written"];
};

/** Mentions taken together as one message, and where each request is in it. */
export function slackMentionsMessage(
  posts: Pick<BatchPost, "ts" | "slackUserId" | "text" | "role">[],
): { text: string; asks: AskedPart[] } {
  const text = slackBatchMessage(posts, "mentions");
  const asks: AskedPart[] = [];
  let end = text.length;
  for (const { ts, slackUserId, text: said, role } of [...posts].reverse()) {
    const at = end - said.length;
    if (role === "request") asks.unshift({ ts, at, end });
    end = at - `\n\n${headingOf(role, slackUserId)}\n`.length;
  }
  return { text, asks };
}

const headingOf = (role: "request" | "context", slackUserId: string) =>
  `${role === "request" ? "Request" : "Context"} from <@${slackUserId}>:`;

/** Whether a batch's message holds a request of the person. */
export const batchAsksFor = (message: string, slackUserId: string) =>
  message.includes(`\n\n${headingOf("request", slackUserId)}\n`);
