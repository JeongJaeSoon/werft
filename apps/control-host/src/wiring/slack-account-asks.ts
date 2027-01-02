import {
  type AuthorizationSubject,
  DEFAULT_USER_LOCALE,
  isChannelThread,
  type SlackMessageRef,
  slackNoticeSaid,
} from "@werft-ai/contracts";
import {
  agentNameOf,
  createPostgresAccountAskPassStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AccountAskChosen,
  type AccountAskPlace,
  type AnswerMembership,
  createOwnAccountWork,
  type SecretStore,
  type SessionService,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import {
  authorizeSlackInput,
  type createSlackBotApi,
  postWerftEphemeral,
  readOwnEarlierPosts,
  readOwnReply,
  type SlackChannelMembers,
  slackBotToken,
  slackWerftNoticeEphemeral,
} from "./chat-slack.ts";
import { type Param, slackConnectUrl } from "./slack-shared.ts";

type ChannelMembers = Pick<SlackChannelMembers, "answerMembership">;

/**
 * Whether a person asked about their account is in that channel; anyone counts
 * as in a public one, and in their own direct messages.
 */
export const askerInChannel =
  (deps: {
    bindings: Pick<
      Param<typeof authorizeSlackInput>["bindings"],
      "resolveSlackChannel"
    >;
    channelMembers: ChannelMembers;
  }) =>
  async (ask: AccountAskPlace): Promise<AnswerMembership> => {
    const { installationId, channelId } = ask;
    if (channelId.startsWith("D")) return "member";
    const channel = await deps.bindings.resolveSlackChannel(
      installationId,
      channelId,
    );
    if (channel?.channelKind === "public_channel") return "member";
    return deps.channelMembers.answerMembership({
      workspaceId: ask.workspaceId,
      agentId: ask.agentId,
      channelId,
      userId: ask.requesterUserId,
    });
  };

/**
 * Judges the person a turn was for as a mention of theirs in that place is,
 * at the time, for work that goes on after them. No post of theirs says they
 * are still in the channel they asked in, so one that is not public is asked
 * whether they are: work of whoever left, or cannot be told to be in it, does
 * not go on. Throws while Slack does not answer, for the next pass.
 */
export function judgesSlackRequester(deps: {
  secrets: () => SecretStore;
  botApi: Pick<ReturnType<typeof createSlackBotApi>, "userInfo">;
  authorization: Param<typeof authorizeSlackInput>["authorization"];
  agents: Param<typeof authorizeSlackInput>["agents"];
  links: Param<typeof authorizeSlackInput>["links"];
  bindings: Param<typeof authorizeSlackInput>["bindings"];
  channelMembers: ChannelMembers;
  consoleOrigin: string | null;
}) {
  const connectUrl = slackConnectUrl(deps.consoleOrigin);
  const membership = askerInChannel(deps);
  async function stillIn(
    ask: AccountAskPlace & { message: SlackMessageRef },
  ): Promise<boolean> {
    const channelId = ask.message.channel_id;
    const answer = await membership({ ...ask, channelId });
    if (answer === "unconfirmed") {
      throw new Error("Slack did not say whether the person is in the channel");
    }
    return answer === "member";
  }
  return async (
    ask: AccountAskPlace & {
      appId: string;
      releaseId: string | null;
      message: SlackMessageRef;
    },
  ): Promise<
    | { status: "allowed"; subject: AuthorizationSubject }
    | { status: "refused" | "dropped" }
  > => {
    const botToken = await slackBotToken(
      deps.secrets(),
      ask.workspaceId,
      ask.slackAppId,
    );
    if (botToken === null) return { status: "dropped" };
    const user = await deps.botApi.userInfo(botToken, ask.requesterSlackUserId);
    // An account Slack turned off writes nothing, so no work goes on as its.
    if (user.deleted === true) return { status: "dropped" };
    const judged = await authorizeSlackInput(deps, {
      event: { appId: ask.appId, teamId: ask.teamId, agentId: ask.agentId },
      user,
      action: "session.submit",
      channel: { id: ask.channelId, dm: ask.channelId.startsWith("D") },
      resource:
        ask.releaseId === null
          ? { kind: "surface_binding" }
          : { kind: "surface_binding", releaseId: ask.releaseId },
      requestId: crypto.randomUUID(),
      connectUrl,
    });
    if (judged.status === "dropped") return { status: "dropped" };
    return judged.decision.outcome === "allow" && (await stillIn(ask))
      ? { status: "allowed", subject: judged.subject }
      : { status: "refused" };
  };
}

/**
 * What a person's answer to the question about their own account sets going,
 * for the press that answers it and for the pass that takes up what a press
 * left: judged as a mention of theirs in that channel is, at the time.
 */
export function wireOwnAccountWork(deps: {
  db: Database;
  secrets: () => SecretStore;
  botApi: Pick<
    ReturnType<typeof createSlackBotApi>,
    "postEphemeral" | "threadReplies" | "userInfo"
  >;
  authorization: Param<typeof authorizeSlackInput>["authorization"];
  agents: Param<typeof authorizeSlackInput>["agents"];
  links: Param<typeof authorizeSlackInput>["links"];
  bindings: Param<typeof authorizeSlackInput>["bindings"];
  channelMembers: ChannelMembers;
  sessions: Pick<SessionService, "createSession" | "appendMessage">;
  outbox: Pick<SurfaceOutboxWriter, "readerLocale">;
  consoleOrigin: string | null;
  logger: StructuredLogger;
}): (askId: string) => Promise<void> {
  const { db, botApi } = deps;
  const token = (ask: AccountAskChosen) =>
    slackBotToken(deps.secrets(), ask.workspaceId, ask.slackAppId);
  return createOwnAccountWork({
    store: createPostgresAccountAskPassStore(db),
    sessions: deps.sessions,
    logger: deps.logger,
    async readPost(ask) {
      const botToken = await token(ask);
      if (botToken === null) return null;
      const { channel_id, thread_ts, ts } = ask.message;
      // Where the post is, which work that moved to a code channel left.
      const post = {
        channelId: channel_id,
        ts,
        slackUserId: ask.requesterSlackUserId,
      };
      const thread =
        !thread_ts || isChannelThread(thread_ts) ? null : thread_ts;
      const text = await readOwnReply(botApi, botToken, {
        ...post,
        // In a code channel its own ts finds it, in a thread of it or not.
        threadTs: thread ?? ts,
      });
      if (text === null) return null;
      return {
        text,
        earlier:
          thread === null
            ? []
            : await readOwnEarlierPosts(botApi, botToken, {
                ...post,
                threadTs: thread,
              }),
      };
    },
    judge: judgesSlackRequester(deps),
    async tell(ask, message) {
      try {
        const botToken = await token(ask);
        if (botToken === null) return;
        const locale =
          (await deps.outbox.readerLocale({
            workspaceId: ask.workspaceId,
            teamId: ask.teamId,
            surfaceUserId: ask.requesterSlackUserId,
            agentId: ask.agentId,
          })) ?? DEFAULT_USER_LOCALE;
        await postWerftEphemeral(
          { slack: botApi, agentName: (agentId) => agentNameOf(db, agentId) },
          { botToken, agentId: ask.agentId, locale },
          {
            channelId: ask.channelId,
            userId: ask.requesterSlackUserId,
            threadTs: ask.threadTs,
            ...slackWerftNoticeEphemeral(
              { ...slackNoticeSaid(locale, { message }), locale },
              ask.channelId,
            ),
          },
        );
      } catch (error) {
        deps.logger.warn("Own-account line not sent to its requester", {
          ask_id: ask.id,
          error: error instanceof Error ? error.name : "error",
        });
      }
    },
  });
}
