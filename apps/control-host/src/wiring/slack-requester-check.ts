import {
  type AgentStore,
  type MentionTurnRetryRequest,
  OutsideError,
  type RequesterRefusal,
  requesterRefusalOf,
  type SurfaceAppLookup,
} from "@werft-ai/platform";
import {
  authorizeSlackInput,
  type createSlackBotApi,
  type setMentionThreadStatus,
} from "./chat-slack.ts";

/**
 * Why who mentioned the agent may not ask it now, decided as a new mention of
 * theirs there would be; null when they may. `channel_stopped` when the app or
 * its bot is not there to take a mention from anyone.
 */
export function createMentionRequesterCheck(
  deps: Parameters<typeof authorizeSlackInput>[0] & {
    agentDetails: Pick<AgentStore, "get">;
    apps: Pick<SurfaceAppLookup, "findForAgent">;
    slack: Pick<ReturnType<typeof createSlackBotApi>, "userInfo">;
    botToken: Parameters<typeof setMentionThreadStatus>[0]["botToken"];
    connectUrl: string;
  },
): (
  request: MentionTurnRetryRequest,
) => Promise<RequesterRefusal | "channel_stopped" | null> {
  return async (request) => {
    const { workspaceId, agentId, message, surfaceSubject } = request;
    // With no Slack account kept, there is no one to ask about.
    if (surfaceSubject === null) return "requester_not_allowed";
    const app = await deps.apps.findForAgent(workspaceId, agentId);
    if (app === null || app.appId === null) return "channel_stopped";
    const token = await deps.botToken(workspaceId, app.id);
    if (token === null) return "channel_stopped";
    const user = await deps.slack
      .userInfo(token, surfaceSubject.slackUserId)
      .catch((error: unknown) => {
        if (error instanceof OutsideError) return null;
        throw error;
      });
    if (user === null) return "requester_unconfirmed";
    const detail = await deps.agentDetails.get(workspaceId, agentId);
    const releaseId = detail?.active_release?.id;
    const decided = await authorizeSlackInput(deps, {
      event: { appId: app.appId, teamId: message.teamId, agentId },
      user,
      action: "session.submit",
      channel: {
        id: message.channelId,
        dm: message.channelId.startsWith("D"),
      },
      resource: {
        kind: "surface_binding",
        ...(releaseId === undefined ? {} : { releaseId }),
      },
      requestId: crypto.randomUUID(),
      connectUrl: deps.connectUrl,
    });
    if (decided.status === "dropped") return "channel_stopped";
    if (decided.decision.outcome !== "allow") {
      return requesterRefusalOf(decided.decision.reason_code);
    }
    // An account linked to someone else since is not who asked.
    return decided.actorUserId === request.requesterUserId
      ? null
      : "requester_not_allowed";
  };
}
