import type { AnswerChannelsRead, SlackEmojiAsk } from "@werft-ai/contracts";
import type { SurfaceOutboxKindRows } from "./kind.ts";

export const answerKinds = {
  /**
   * An input sent from the web or the API, shown in the thread ahead of its
   * answer.
   */
  instruction: {
    send: "direct",
    aiLabelled: false,
    look: "answer",
    from: "person",
    underStop: "ends",
  },
  /** A turn's answer in its thread. */
  reply: {
    send: "direct",
    aiLabelled: true,
    look: "answer",
    from: "agent",
    underStop: "ends",
  },
  /**
   * A web input shown in Slack as an `instruction` is, with no session; its
   * post's ts becomes the input's Slack alias, and its topic's when the topic
   * had none (`threadTs` "" then).
   */
  input_mirror: {
    send: "direct",
    aiLabelled: false,
    look: "answer",
    from: "person",
    underStop: "ends",
  },
  /**
   * The one 👀 on the message `threadTs` names in `channelId` (not a post:
   * `body` is unused), keyed once per Slack team, channel and message. Slack's
   * `already_reacted` counts as sent; `slack_ts` is that message.
   */
  reaction: {
    send: "direct",
    aiLabelled: false,
    look: "answer",
    from: "agent",
    underStop: "ends",
  },
  /**
   * A conversation turn's answer, the effect of its "reply" decision, with no
   * session: its turn (`conversationTurnId`) names it, keyed once per turn. It
   * goes in the turn's topic thread, never at the top of a channel (`threadTs`
   * is never ""), and ends with the AI line.
   */
  conversation_reply: {
    send: "direct",
    aiLabelled: true,
    look: "answer",
    from: "agent",
    underStop: "ends",
  },
  /**
   * A result a personal session attached to a thread posts to that thread with
   * its post tool, as the agent's words over a line naming whose accounts it
   * was made with (`body.foot`). The session has no link: the thread is its
   * attachment's, checked again when the row is claimed.
   */
  thread_post: {
    send: "direct",
    aiLabelled: true,
    look: "answer",
    from: "agent",
    underStop: "ends",
  },
  /**
   * The files a turn's agent picked, in one post with no text right under the
   * turn's answer (`body.files`), once per link and turn. Slack holds their
   * bytes already and nobody sees them until this send, so it is judged as the
   * answer was, again, and never sent a second time. An image from before the
   * kind leaves its rows pending.
   */
  file_post: {
    send: "direct",
    aiLabelled: false,
    look: "answer",
    from: "agent",
    underStop: "ends",
  },
} as const satisfies SurfaceOutboxKindRows;

export type AnswerBody = {
  /**
   * On a `reply` or `conversation_reply`, set by the store: no person asked
   * for it (a routine's report, the agent speaking first), so a long one may
   * be folded.
   */
  unasked?: true;
  /**
   * The name an instruction is shown under, and the Slack account whose profile
   * image goes with it.
   */
  sender?: { username: string; slack_user_id?: string };
  /**
   * The person a `conversation_reply` or `routine_proposal` answers, by
   * their Werft name, for its AI line; absent when no linked person asked.
   */
  requested_by?: string;
  /** Beside `requested_by`: the emoji on a message they asked by. */
  requested_with?: SlackEmojiAsk;
  /** On a `conversation_reply`: the other channels its answer was made from. */
  channels_read?: AnswerChannelsRead;
  /** On a `file_post`: Slack's ids of the files it holds unseen, and their names. */
  files?: { id: string; title: string }[];
};
