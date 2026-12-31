import {
  agentError,
  type PlainAgentErrorCode,
} from "@werft-ai/contracts/agent-error";
import {
  type CheckedForWorkspace,
  checkedByWerft,
  maskForReader,
} from "@werft-ai/system";
import { z } from "zod";
import type {
  ThreadPostChannels,
  ThreadPostOutcome,
  ThreadPostStore,
  ThreadPostTarget,
} from "../../ports/thread-post-store.ts";
import {
  errorResult,
  type WerftMcpPart,
  type WerftMcpToolResult,
  werftTool,
} from "../part.ts";

export { THREAD_POST_REQUEST_TOOL } from "@werft-ai/contracts";
export const THREAD_POST_TOOL = "post_to_thread";
/** The longest text a post takes: what one Slack message holds. */
export const THREAD_POST_TEXT_MAX = 40_000;

const DESCRIPTION = [
  "Posts text to the Slack thread this session's request came from. Everyone in that channel can read the post, and it is how this session delivers a result to them.",
  "The text is posted as given, as one message, over a line that says whose accounts it was made with. It takes Markdown. There is no thread or channel to choose: the post goes only to the thread the request came from.",
  "Each call shows that person the text first, and nothing is posted unless they choose to post it. Do not ask them yourself, and do not judge whether the text is too private to call this: they decide. Posting the same text twice posts it once. It returns whether the text was posted, and why not when it was not.",
].join("\n\n");

// What an attached session is told of itself.
const DELIVERY =
  "This session is private to the person who asked. Their request came from a Slack thread, and nothing you answer here is seen there: only what you post there through this server is. Once you have the result, post it there once, written for everyone in that channel: the result alone, saying nothing of accounts or of how it got there. If the post is held back or refused, say so here in one line and put its text nowhere else. If you need to know more, or there is nothing to post, say so here, where that person alone reads it. After posting, end the turn with one short line.";

// What the model is told. Fixed sentences: nothing read for the post is in them.
const ACCEPTED = {
  posted:
    "Accepted: the text is on its way to the thread. The requester is told if it does not get there.",
  duplicate:
    "This text was accepted for the thread before. It is not posted again.",
};
const NOT_POSTED = {
  undelivered: "POST_BEFORE_UNDELIVERED",
  unsure: "POST_BEFORE_UNSURE",
  masked: "TEXT_HIDDEN",
  unseen: "TEXT_UNSEEN",
  unapproved: "POST_NOT_APPROVED",
  not_attached: "THREAD_NOT_ATTACHED",
  fenced: "TURN_OVER",
  external: "POST_PLACE_SHARED",
  unconfirmed: "AUDIENCE_UNCONFIRMED",
  unreviewed: "POST_IN_REVIEW",
} as const satisfies Record<
  Exclude<ThreadPostOutcome, keyof typeof ACCEPTED>,
  PlainAgentErrorCode
>;

const said = (outcome: ThreadPostOutcome): WerftMcpToolResult =>
  outcome === "posted" || outcome === "duplicate"
    ? { content: [{ type: "text", text: ACCEPTED[outcome] }] }
    : errorResult(agentError(NOT_POSTED[outcome]));

/**
 * The tool an attached personal session posts its results to its thread
 * with. The requester reads every post first: the tool is listed marked so the
 * engine asks them about each call, and the store posts nothing without their
 * approval of that very text, whatever the engine did. Nothing here judges
 * what the text says. What is checked besides is the place: the session is
 * attached, its thread's channel is not shared with another organization, and
 * the same text was not posted before; and that none of the text is hidden
 * from those who are shown it.
 */
export function threadPostPart(deps: {
  posts: ThreadPostStore;
  channels: ThreadPostChannels;
  checked?: CheckedForWorkspace;
}): WerftMcpPart {
  const { checked = checkedByWerft } = deps;
  // Only once Slack's word on it is old or never came. An answer that does not
  // come leaves what is kept, and too old a word is no word.
  const askSlack = async (target: ThreadPostTarget) => {
    const { workspaceId, agentId, channelId, place } = target;
    if (place !== "unconfirmed" && place !== "stale") return;
    await Promise.allSettled([
      deps.channels.sharing.sharingOf(workspaceId, agentId, channelId),
    ]);
  };
  return {
    instructions: async (call) =>
      (await deps.posts.target(call.sessionId)) === null ? null : DELIVERY,
    tools: [
      {
        ...werftTool({
          name: THREAD_POST_TOOL,
          description: DESCRIPTION,
          // Strict: a thread or channel in the arguments is refused, not ignored.
          input: z.strictObject({
            text: z
              .string()
              .max(THREAD_POST_TEXT_MAX)
              .refine((text) => text.trim() !== "", "The text is empty")
              .describe("The text to post, as Markdown."),
          }),
          async call({ text }, call) {
            const target = await deps.posts.target(call.sessionId);
            if (target === null) return said("not_attached");
            await askSlack(target);
            // What any other rule finds goes through: the post hides it.
            const shown = await checked(
              { sessionId: call.sessionId },
              () => maskForReader(text),
              { pushBlockingOnly: true },
            );
            return said(
              await deps.posts.post({ ...call, text, hidden: shown !== text }),
            );
          },
        }),
        writes: true,
        judged: true,
        availableTo: async (call) =>
          (await deps.posts.target(call.sessionId)) !== null,
        asksPerson: async () => true,
      },
    ],
  };
}
