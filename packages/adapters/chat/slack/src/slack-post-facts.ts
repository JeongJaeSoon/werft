import {
  endsAsking,
  type LinkedAccountStore,
  type NamedAccount,
  namedInPost,
  namesOnlyOthers,
  type SurfaceInboundClaim,
} from "@werft-ai/platform";
import type {
  SlackBotApi,
  SlackThreadApi,
  SlackThreadMessage,
} from "./slack-config-api.ts";
import { unescapeSlackText } from "./slack-entities.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { slackTsBefore } from "./slack-stopped-work.ts";

/** Whether a post was written before its channel's approval, where it has one. */
export const beforeApproval = (
  ts: string,
  approvedAt: Date | null | undefined,
): boolean => approvedAt != null && Number(ts) * 1000 < approvedAt.getTime();

/** What Slack says an account a post names is. */
export async function slackNamedAccount(
  slack: Pick<SlackBotApi, "userInfo">,
  botToken: string,
  slackUserId: string,
): Promise<NamedAccount> {
  const user = await slack.userInfo(botToken, slackUserId);
  if (user.is_bot !== true) return "person";
  return user.deleted === true ? "gone" : "bot";
}

/** How far back the message right before a reply is looked for. */
const BEFORE_SECONDS = 7 * 24 * 60 * 60;
/** One page of a thread is read; past it, what came right before is not known. */
const BEFORE_MESSAGES = 200;
/** The web link a task's answer ends with, on lines of its own. */
const ANSWER_LINK = /\n\n<https?:\/\/[^<>|]+\|[^<>]*>\s*$/;

/** A post of the agent's as its readers see it, its answer's link left out. */
export const agentWords = (text: string) =>
  unescapeSlackText(text.replace(ANSWER_LINK, ""));

/**
 * A thread up to its reply `ts`, that one included, oldest first. The thread's
 * first message comes whatever its age, and others may be missing after it:
 * the rest are all there from `oldest` on. Null for the thread's first message
 * itself, and when one page does not hold them.
 */
export async function slackThreadUpTo(
  slack: Pick<SlackThreadApi, "threadReplies">,
  botToken: string,
  { channelId, threadTs, ts }: Record<"channelId" | "threadTs" | "ts", string>,
): Promise<{ posts: SlackThreadMessage[]; oldest: string } | null> {
  if (threadTs === ts) return null;
  const [seconds = "0", micros = "0"] = ts.split(".");
  const oldest = `${Math.max(Number(seconds) - BEFORE_SECONDS, 0)}.${micros}`;
  const { messages, nextCursor } = await slack.threadReplies(botToken, {
    channelId,
    threadTs,
    limit: BEFORE_MESSAGES,
    oldest,
    latest: ts,
  });
  if (nextCursor !== null) return null;
  const posts = messages
    .filter((message) => !slackTsBefore(ts, message.ts))
    .sort((a, b) => (a.ts === b.ts ? 0 : slackTsBefore(a.ts, b.ts) ? -1 : 1));
  return { posts, oldest };
}

/**
 * The agent's own message right before the reply `ts` in its thread, when it
 * ends as a question; null for any other, and when it cannot be told.
 */
export async function slackQuestionBefore(
  slack: Pick<SlackThreadApi, "threadReplies">,
  botToken: string,
  place: Record<"channelId" | "threadTs" | "ts", string>,
  botUserId: string,
): Promise<string | null> {
  const thread = await slackThreadUpTo(slack, botToken, place);
  const last = thread?.posts.filter((post) => post.ts !== place.ts).at(-1);
  if (
    thread === null ||
    last?.user !== botUserId ||
    slackTsBefore(last.ts, thread.oldest)
  ) {
    return null;
  }
  const text = agentWords(last.text);
  return endsAsking(text) ? text : null;
}

/**
 * The posts of one thread that call other agents or bots alone (`namedInPost`),
 * so they are theirs to answer, read with no judgment.
 */
export function leftToBots(
  deps: {
    slack: Pick<SlackBotApi, "userInfo"> &
      Pick<SlackThreadApi, "threadReplies">;
    botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
    logger: Pick<SlackInboxLogger, "info">;
  },
  claim: Pick<
    SurfaceInboundClaim,
    "id" | "eventId" | "workspaceId" | "slackAppId"
  >,
  agent: { botUserId: string; werftBotUserIds: readonly string[] },
  channelId: string,
  threadTs: string,
) {
  /** `text`: as Slack sent it, or as an edit's is held (`heldSlackText`). */
  const left = async (post: { ts: string; text: string }): Promise<boolean> => {
    if (!namesOnlyOthers(post.text, [agent.botUserId])) return false;
    const token = await deps.botToken(claim.workspaceId, claim.slackAppId);
    if (token === null) return false;
    const { names } = await namedInPost(
      { ts: post.ts, body: post.text },
      {
        own: [agent.botUserId],
        known: agent.werftBotUserIds,
        accountOf: (id) =>
          slackNamedAccount(deps.slack, token, id).catch(() => null),
        questionBefore: (ts) =>
          slackQuestionBefore(
            deps.slack,
            token,
            { channelId, threadTs, ts },
            agent.botUserId,
          ).catch(() => null),
      },
    );
    if (names !== "bots") return false;
    deps.logger.info("Slack post calls another agent; left to it", {
      id: claim.id,
      event_id: claim.eventId,
      ts: post.ts,
    });
    return true;
  };
  return {
    left,
    /** The route of a reply its work's turn takes: one left to them, quiet. */
    async route<R extends string | { edited: string }>(
      post: { ts: string; text: string },
      route: R,
    ): Promise<R | "quiet"> {
      const text = typeof route === "string" ? post.text : route.edited;
      return route !== "quiet" && (await left({ ts: post.ts, text }))
        ? "quiet"
        : route;
    },
  };
}

/** The console's agent list, for someone who can sign in to it. */
export async function agentListFor(
  deps: {
    links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
    agentsUrl: string;
  },
  { workspaceId, teamId }: { workspaceId: string; teamId: string },
  slackUserId: string,
): Promise<string | undefined> {
  if (deps.agentsUrl === "") return undefined;
  const linked = await deps.links.resolveLinkedSubject({
    provider: "slack",
    externalTenant: teamId,
    externalUserId: slackUserId,
  });
  return linked.status === "linked" && linked.workspaceId === workspaceId
    ? deps.agentsUrl
    : undefined;
}
