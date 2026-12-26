import { MESSAGE_FILES_MAX } from "@werft-ai/contracts";
import type { ThreadFile, ThreadFileReader } from "@werft-ai/platform";
import { SlackRateLimitedError } from "./slack-config-api.ts";
import {
  botUsersOnce,
  type createSlackThreadReader,
  heardPosts,
  threadPage,
} from "./slack-thread-reader.ts";

/** Pages of a thread looked through for its files, from its first message. */
const PAGES = 10;
const PAGE_POSTS = 200;

/**
 * The files of a session's thread, by the rule its posts are read with
 * (`createSlackThreadReader`): none of a channel another organization shares
 * or may, and only those of a writer whose post a model may read.
 */
export function createSlackThreadFiles(
  deps: Parameters<typeof createSlackThreadReader>[0],
): ThreadFileReader {
  const read: ThreadFileReader["read"] = async (thread) => {
    const { workspaceId, agentId, teamId, channelId, threadTs, dm } = thread;
    const botToken = await deps.botToken(workspaceId, agentId);
    if (botToken === null) return null;
    const asked = { agentId, channelId, botToken, rateLimitThrows: true };
    if (!dm && (await deps.audience.channelSharing(asked)) !== "internal") {
      return null;
    }
    const ask = {
      unheard: (slackUserId: string) =>
        deps.audience.authorUnheardReason({ ...asked, teamId, slackUserId }),
      botUserOf: botUsersOnce(deps, asked),
    };
    const files: ThreadFile[] = [];
    let closed = 0;
    let cursor: string | undefined;
    for (let pages = 0; pages < PAGES; pages += 1) {
      const page = await threadPage(deps, botToken, {
        workspaceId,
        agentId,
        thread: { teamId, channelId, ts: threadTs },
        limit: PAGE_POSTS,
        ...(cursor !== undefined && { cursor }),
      });
      if ("outcome" in page) return null;
      for (const post of page.messages) {
        if (post.files === undefined) continue;
        const [heard] = (await heardPosts([post], ask)).messages;
        const open =
          heard?.author.kind === "person"
            ? post.files.slice(0, MESSAGE_FILES_MAX)
            : [];
        closed += post.files.length - open.length;
        for (const { id, name } of open) {
          const slackUserId = heard?.author.slackUserId;
          if (slackUserId === undefined) continue;
          files.push({ id, name, post: { ts: post.ts, slackUserId } });
        }
      }
      if (page.nextCursor === null) return { files, closed, more: false };
      cursor = page.nextCursor;
    }
    return { files, closed, more: true };
  };
  return {
    read: (thread) =>
      read(thread).catch((error) => {
        if (error instanceof SlackRateLimitedError) return null;
        throw error;
      }),
  };
}
