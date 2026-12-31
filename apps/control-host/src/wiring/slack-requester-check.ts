import {
  type AgentStore,
  type MentionRequesterRefusal,
  type MentionTurnRetryRequest,
  OutsideError,
  type RequesterRefusal,
  requesterRefusalOf,
  type SurfaceAppLookup,
} from "@werft-ai/platform";
import {
  authorizeSlackInput,
  batchAsksFor,
  type createSlackBotApi,
  type setMentionThreadStatus,
} from "./chat-slack.ts";

/** The policy's reasons that are of the place or the agent, no one's own. */
const PLACE_REASONS: readonly string[] = ["surface_ceiling", "agent_ceiling"];

/**
 * Why those who asked in a mention's turn may not ask it now, each decided as a
 * new mention of theirs there would be; null when all may. The turn goes on
 * whole or not at all: its kept text, and the thread's live session, hold what
 * each of them wrote. `channel_stopped` when the place takes a mention from no
 * one.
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
) => Promise<MentionRequesterRefusal | { outcome: "channel_stopped" } | null> {
  return async (request) => {
    const { workspaceId, agentId, message, surfaceSubject } = request;
    // With no Slack account kept, there is no one to ask about.
    if (surfaceSubject === null) {
      return { outcome: "requester_not_allowed", tell: [] };
    }
    const app = await deps.apps.findForAgent(workspaceId, agentId);
    if (app === null || app.appId === null) {
      return { outcome: "channel_stopped" };
    }
    const { appId } = app;
    const token = await deps.botToken(workspaceId, app.id);
    if (token === null) return { outcome: "channel_stopped" };
    const detail = await deps.agentDetails.get(workspaceId, agentId);
    const releaseId = detail?.active_settings?.id;

    const refusalOf = async (
      slackUserId: string,
    ): Promise<RequesterRefusal | "channel_stopped" | null> => {
      const user = await deps.slack
        .userInfo(token, slackUserId)
        .catch((error: unknown) => {
          if (error instanceof OutsideError) return null;
          throw error;
        });
      if (user === null) return "requester_unconfirmed";
      // Of the person, not of the place, which others may still ask in.
      if (user.deleted === true) return "requester_not_allowed";
      const decided = await authorizeSlackInput(deps, {
        event: { appId, teamId: message.teamId, agentId },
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
      const { outcome, reason_code: reason } = decided.decision;
      if (outcome !== "allow") {
        return PLACE_REASONS.includes(reason)
          ? "channel_stopped"
          : requesterRefusalOf(reason);
      }
      // An account linked to someone else since is not who asked.
      return decided.actorUserId === null ||
        (slackUserId === surfaceSubject.slackUserId &&
          decided.actorUserId !== request.requesterUserId)
        ? "requester_not_allowed"
        : null;
    };

    // Of the mentions it carries, one that was no request when it came is
    // context still, whoever wrote it.
    const asked = new Set([
      surfaceSubject.slackUserId,
      ...request.carriedAuthors.filter(
        (author) => author === null || batchAsksFor(request.text, author),
      ),
    ]);
    const people = await Promise.all(
      [...asked].map(async (slackUserId) => ({
        slackUserId,
        refusal:
          slackUserId === null
            ? ("requester_unconfirmed" as const)
            : await refusalOf(slackUserId),
      })),
    );
    if (people.some(({ refusal }) => refusal === "channel_stopped")) {
      return { outcome: "channel_stopped" };
    }
    if (people.every(({ refusal }) => refusal === null)) return null;
    return {
      outcome: people.some(({ refusal }) => refusal === "requester_unconfirmed")
        ? "requester_unconfirmed"
        : "requester_not_allowed",
      tell: people.flatMap(({ slackUserId, refusal }) =>
        slackUserId === null || refusal === "requester_not_allowed"
          ? []
          : [
              {
                slackUserId,
                line:
                  refusal === null
                    ? ("unfinished" as const)
                    : ("author_unconfirmed" as const),
              },
            ],
      ),
    };
  };
}
