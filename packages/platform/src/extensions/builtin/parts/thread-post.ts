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
  "A call may wait for that person's approval before anything is posted, and may be refused. Posting the same text twice posts it once. It returns whether the text was posted, and why not when it was not.",
].join("\n\n");

// What an attached session is told of itself. Never said as the person's own
// words: auto mode's classifier lets a post through that they asked for.
const DELIVERY =
  "This session is private to the person who asked. Their request came from a Slack thread, and nothing you answer here is seen there: only what you post there through this server is. Once you have the result, post it there once, written for everyone in that channel: the result alone, saying nothing of accounts or of how it got there. If the post is held back or refused, say so here in one line and put its text nowhere else. If you need to know more, or there is nothing to post, say so here, where that person alone reads it. After posting, end the turn with one short line.";

// What the model is told. Fixed sentences: nothing read for the post is in them.
const SAID: Record<ThreadPostOutcome, string> = {
  posted:
    "Accepted: the text is on its way to the thread. The requester is told if it does not get there.",
  duplicate:
    "This text was accepted for the thread before. It is not posted again.",
  undelivered:
    "Not posted: this text was accepted before and did not get to the thread. It is not sent again unless the requester is shown this text and approves it. Tell the requester it was not posted.",
  unsure:
    "This text was sent to the thread before, and Slack never confirmed it, so whether it is there is not known. It is not sent again. The requester is told to look.",
  masked:
    "Not posted: part of this text is hidden from people, as a password, key or token is. Write it again without that part and post that.",
  unseen:
    "Not posted: this text holds characters people cannot see, or that change the order they read it in, such as zero-width, direction and tag characters. Write it again without them and post that.",
  unapproved:
    "Not posted: the requester approves each post of this session, and there is no approval of this text that was not used already.",
  not_attached: "Not posted: this session is attached to no thread to post to.",
  fenced: "Not posted: this run no longer holds the session.",
  external:
    "Not posted: the thread's channel is shared with another organization, so results from the requester's own accounts are not posted there. Do not try again.",
  unconfirmed:
    "Not posted: Slack could not confirm that the thread's channel is not shared with another organization. Do not try again in this turn.",
  unreviewed:
    "Not posted: this session's posts now wait for the requester's review, and this result was not posted. The requester has been told.",
};

const said = (outcome: ThreadPostOutcome): WerftMcpToolResult => ({
  ...(outcome === "posted" || outcome === "duplicate" ? {} : { isError: true }),
  content: [{ type: "text", text: SAID[outcome] }],
});

/**
 * The tool an attached personal session posts its results to its thread
 * with. It is `judged`: the engine's permission stage decides each call (auto
 * mode's classifier, or the requester), and nothing here judges what the text
 * says. What is checked here is the place: the session is attached, its
 * thread's channel is not shared with another organization, and the same text
 * was not posted before; and that none of the text is hidden from those who
 * are shown it. And who judges: while the session posts after its requester's
 * review, the tool is listed marked so the engine asks them about every call,
 * and a call with no approval of theirs posts nothing (the store's `listed`
 * and `post`).
 */
export function threadPostPart(deps: {
  posts: ThreadPostStore;
  channels: ThreadPostChannels;
  checked?: CheckedForWorkspace;
}): WerftMcpPart {
  const { checked = checkedByWerft } = deps;
  // Guests are asked about before the way a post goes is worked out, sharing
  // only once Slack's word on it is old or never came. An answer that does
  // not come leaves what is kept, and too old a word is no word.
  const askSlack = async (target: ThreadPostTarget) => {
    const { workspaceId, agentId, channelId, place } = target;
    await Promise.allSettled([
      deps.channels.guests.guestsIn(workspaceId, agentId, channelId),
      ...(place === "unconfirmed" || place === "stale"
        ? [deps.channels.sharing.sharingOf(workspaceId, agentId, channelId)]
        : []),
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
        async asksPerson(call) {
          const target = await deps.posts.target(call.sessionId);
          if (target !== null) await askSlack(target);
          return (await deps.posts.listed(call)) === "review";
        },
      },
    ],
  };
}
