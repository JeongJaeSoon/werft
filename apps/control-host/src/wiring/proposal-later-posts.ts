import { CONVERSATION_THREAD_READ_MESSAGE_LIMIT } from "@werft-ai/contracts";
import {
  createPostgresBoundReplyStore,
  createPostgresSurfaceBindingStore,
  type Database,
  taskProposalCardTs,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import type {
  LaterPost,
  LaterPosts,
  StartableTaskProposal,
} from "@werft-ai/platform";
import { createSlackAudience, createSlackThreadReader } from "./chat-slack.ts";
import type { Param } from "./slack-shared.ts";

/** The pages read of what follows a card; a longer thread counts as unread. */
const LATER_POST_PAGES = 10;

/**
 * What people said in a proposal's thread after its card, by the rule a
 * turn's thread read goes by: nothing of a channel another organization
 * shares, no guest's or stranger's post, none with a delete mark. The posts
 * of bots, the agent among them, are left out too.
 */
export async function slackLaterPosts(
  deps: {
    db: Database;
    slack: Param<typeof createSlackThreadReader>["slack"] &
      Param<typeof createSlackAudience>["slack"];
    botToken: () => Promise<string | null>;
    logger: Pick<StructuredLogger, "warn">;
  },
  proposal: Pick<
    StartableTaskProposal,
    "proposalId" | "turnId" | "agentId" | "workspaceId" | "thread"
  >,
): Promise<LaterPosts> {
  const { workspaceId, agentId } = proposal;
  const { teamId, channelId, threadTs } = proposal.thread;
  const reader = createSlackThreadReader({
    slack: deps.slack,
    audience: createSlackAudience({
      slack: deps.slack,
      bindings: createPostgresSurfaceBindingStore(deps.db),
      logger: deps.logger,
    }),
    botToken: () => deps.botToken(),
    logger: deps.logger,
  });
  try {
    const cardTs = await taskProposalCardTs(deps.db, proposal);
    if (cardTs === null) return { outcome: "read", posts: [] };
    const said: LaterPost[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < LATER_POST_PAGES; page += 1) {
      const read = await reader.read({
        workspaceId,
        agentId,
        thread: { teamId, channelId, ts: threadTs },
        limit: CONVERSATION_THREAD_READ_MESSAGE_LIMIT,
        oldest: cardTs,
        dm: channelId.startsWith("D"),
        ...(cursor === undefined ? {} : { cursor, continued: true }),
      });
      if (read.outcome === "external_shared") return read;
      if (read.outcome !== "read") return { outcome: "unread" };
      for (const { ts, author, text } of read.messages) {
        // The thread's first post comes with each page.
        if (author.kind !== "person" || Number(ts) <= Number(cardTs)) continue;
        if (text.trim() === "") continue;
        said.push({ ts, slackUserId: author.slackUserId, text });
      }
      cursor = read.next;
      if (cursor === undefined) {
        const deleted = new Set(
          await createPostgresBoundReplyStore(deps.db).deletedPosts(
            { workspaceId, teamId, channelId },
            said.map(({ ts }) => ts),
          ),
        );
        return {
          outcome: "read",
          posts: said.filter(({ ts }) => !deleted.has(ts)),
        };
      }
    }
    return { outcome: "unread" };
  } catch (error) {
    deps.logger.warn("Posts since a proposal's card not read", {
      proposal_id: proposal.proposalId,
      error: error instanceof Error ? error.name : "error",
    });
    return { outcome: "unread" };
  }
}
