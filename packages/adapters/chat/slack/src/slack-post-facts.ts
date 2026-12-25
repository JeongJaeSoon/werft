import { type LinkedAccountStore, namedInPost } from "@werft-ai/platform";
import type { SlackBotApi } from "./slack-config-api.ts";

/** Whether a post was written before its channel's approval, where it has one. */
export const beforeApproval = (
  ts: string,
  approvedAt: Date | null | undefined,
): boolean => approvedAt != null && Number(ts) * 1000 < approvedAt.getTime();

/**
 * Whether a post calls other agents or bots alone, so it is theirs to answer.
 * An account Slack cannot tell of is a person.
 */
export async function callsBotsAlone(
  slack: Pick<SlackBotApi, "userInfo">,
  botToken: string,
  agent: { botUserId: string; werftBotUserIds: readonly string[] },
  body: string,
): Promise<boolean> {
  const named = await namedInPost(body, {
    own: [agent.botUserId],
    known: agent.werftBotUserIds,
    isBot: (id) =>
      slack.userInfo(botToken, id).then(
        (user) => user.is_bot === true,
        () => false,
      ),
  });
  return named === "bots";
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
