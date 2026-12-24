import { hashToken } from "@werft-ai/platform";
import { SlackApiError, type SlackBotSender } from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

// Whether Slack lets an app that Werft makes open a code channel is not
// known until one tries. One agent's app asks for what code channels need and
// tries on request; no other agent's app does either.

export const CODE_CHANNEL_SCOPE = "code_channels:manage";
const TRIAL_REQUEST = "코드 채널 열기";

/** The trial's one agent, as `agentDigest` of its id. */
export const codeChannelTrial = { agent: "8d59aefa2e55e9a4" };

export const agentDigest = (agentId: string): string =>
  Buffer.from(hashToken(agentId.toLowerCase())).toString("hex").slice(0, 16);

export const isCodeChannelTrial = (
  agentId: string | null | undefined,
): boolean =>
  typeof agentId === "string" &&
  agentDigest(agentId) === codeChannelTrial.agent;

/** `agents.conversations.*` (`code_channels:manage`). */
export interface SlackCodeChannelApi {
  /**
   * Opens the code channel of `sessionId`, or answers the one it already has.
   * Slack invites the author of the origin message and, `is_private` being
   * left out, makes the channel private when the origin's is.
   */
  createCodeChannel(
    botToken: string,
    input: {
      name: string;
      sessionId: string;
      originChannelId: string;
      originMessageTs: string;
    },
  ): Promise<{ channelId: string }>;
}

/**
 * Opens a code channel from the mention that asked for one, and says in its
 * thread what Slack answered: the channel, or its error code as it came. A
 * thread has one channel however often it is asked. False when the post is no
 * such request, which then goes on as any other.
 */
export async function tryCodeChannel(
  deps: {
    slack: Partial<SlackCodeChannelApi & Pick<SlackBotSender, "postMessage">>;
    logger: SlackInboxLogger;
  },
  asked: {
    agentId: string;
    teamId: string;
    channelId: string;
    threadTs: string;
    event: { type: string; ts: string };
    mentioned: boolean;
    fromBot: boolean;
    message: string;
    botToken: string;
  },
): Promise<boolean> {
  if (
    !isCodeChannelTrial(asked.agentId) ||
    asked.message.trim() !== TRIAL_REQUEST ||
    asked.fromBot ||
    !asked.mentioned
  ) {
    return false;
  }
  // A mention comes as two events; the other is the same request.
  if (asked.event.type !== "app_mention") return true;
  const { channelId, threadTs, botToken } = asked;
  let text: string;
  try {
    const opened = await deps.slack.createCodeChannel?.(botToken, {
      name: "werft-code-channel-trial",
      sessionId: `${asked.teamId}:${channelId}:${threadTs}`,
      originChannelId: channelId,
      originMessageTs: asked.event.ts,
    });
    deps.logger.info("Slack code channel trial opened", {
      channel_id: opened?.channelId,
    });
    text = `코드 채널을 열었어요: <#${opened?.channelId}>`;
  } catch (error) {
    if (!(error instanceof SlackApiError)) throw error;
    const { method, code, httpStatus, details } = error;
    deps.logger.warn("Slack code channel trial refused", {
      method,
      code,
      http_status: httpStatus,
      details,
    });
    text = `코드 채널을 열지 못했어요. ${[`${method}: ${code}`, ...details].join("\n")}`;
  }
  await deps.slack.postMessage?.(botToken, { channelId, threadTs, text });
  return true;
}
