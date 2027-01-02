import {
  type AgentStore,
  type MentionRequesterRefusal,
  type MentionTurnRetryRequest,
  OutsideError,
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
 * one. Each refused is told what a new mention of theirs would be refused with,
 * and no one of whom Slack or the place has no one to tell.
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
) => Promise<MentionRequesterRefusal | null> {
  type Refused = {
    outcome: MentionRequesterRefusal["outcome"];
    line: MentionRequesterRefusal["tell"][number]["line"] | null;
  };
  const unconfirmed: Refused = {
    outcome: "requester_unconfirmed",
    line: "author_unconfirmed",
  };
  return async (request) => {
    const { workspaceId, agentId, message, surfaceSubject } = request;
    // With no Slack account kept, there is no one to ask about.
    if (surfaceSubject === null) {
      return { outcome: "requester_not_allowed", tell: [] };
    }
    const app = await deps.apps.findForAgent(workspaceId, agentId);
    if (app === null || app.appId === null) {
      return { outcome: "channel_stopped", tell: [] };
    }
    const { appId } = app;
    const token = await deps.botToken(workspaceId, app.id);
    if (token === null) return { outcome: "channel_stopped", tell: [] };
    const detail = await deps.agentDetails.get(workspaceId, agentId);
    const releaseId = detail?.active_settings?.id;

    const dm = message.channelId.startsWith("D");
    const refusalOf = async (slackUserId: string): Promise<Refused | null> => {
      const user = await deps.slack
        .userInfo(token, slackUserId)
        .catch((error: unknown) => {
          if (error instanceof OutsideError) return null;
          throw error;
        });
      if (user === null) return unconfirmed;
      // Of the person, not of the place, which others may still ask in.
      if (user.deleted === true) {
        return { outcome: "requester_not_allowed", line: null };
      }
      const decided = await authorizeSlackInput(deps, {
        event: { appId, teamId: message.teamId, agentId },
        user,
        action: "session.submit",
        channel: { id: message.channelId, dm },
        resource: {
          kind: "surface_binding",
          ...(releaseId === undefined ? {} : { releaseId }),
        },
        requestId: crypto.randomUUID(),
        connectUrl: deps.connectUrl,
      });
      if (decided.status === "dropped") {
        return { outcome: "channel_stopped", line: null };
      }
      const { outcome, reason_code: reason } = decided.decision;
      if (outcome !== "allow") {
        if (PLACE_REASONS.includes(reason)) {
          const { surface } = decided.subject;
          const off =
            decided.pending === null && surface.binding_id === undefined;
          return {
            outcome: "channel_stopped",
            line: !off
              ? decided.notice
              : // As a new mention there tells no one of another organization.
                surface.slack_user_kind === "external"
                ? null
                : { message: dm ? "dmOff" : "channelOff" },
          };
        }
        const refusal = requesterRefusalOf(reason);
        return refusal === "requester_unconfirmed"
          ? unconfirmed
          : { outcome: refusal, line: decided.notice };
      }
      // An account linked to someone else since is not who asked: that one may
      // ask again.
      return decided.actorUserId === null ||
        (slackUserId === surfaceSubject.slackUserId &&
          decided.actorUserId !== request.requesterUserId)
        ? { outcome: "requester_not_allowed", line: "unfinished" }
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
          slackUserId === null ? unconfirmed : await refusalOf(slackUserId),
      })),
    );
    const outcome = (
      [
        "channel_stopped",
        "requester_unconfirmed",
        "requester_not_allowed",
      ] as const
    ).find((one) => people.some(({ refusal }) => refusal?.outcome === one));
    if (outcome === undefined) return null;
    return {
      outcome,
      tell: people.flatMap(({ slackUserId, refusal }) => {
        // One who may ask says theirs again.
        const line = refusal === null ? "unfinished" : refusal.line;
        return slackUserId === null || line === null
          ? []
          : [{ slackUserId, line }];
      }),
    };
  };
}
