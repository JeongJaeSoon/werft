import type {
  ConversationRolloutRefusal,
  GetSlackNoticeResponse,
  SetConversationRolloutRequest,
} from "@werft-ai/contracts";
import {
  type Database,
  managesWorkspace,
  rolloutOf,
  setConversationRollout,
} from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  requirePermitted,
  SessionServiceError,
} from "@werft-ai/platform";

type Place = { workspaceId: string; agentId: string };

const refused = (
  code: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND",
  message: string,
  reasonCode?: string,
) =>
  new SessionServiceError(
    code,
    message,
    undefined,
    reasonCode === undefined ? undefined : { reason_code: reasonCode },
  );

/**
 * An agent's conversation switch on its Slack tab. Whoever reads the agent's
 * settings sees it; only workspace admins change it. The Slack
 * notice approval that once came before it is retired, with its response
 * fields and its approve and revoke routes.
 */
export function createSlackNoticeService(deps: {
  authorization: AuthorizationPolicy;
  db: Database;
}) {
  async function reader(caller: Caller, agentId: string) {
    await requirePermitted(deps.authorization, caller, "agent.settings_read", {
      kind: "agent",
      id: agentId,
    });
    const principal = consoleUserOf(caller);
    if (principal === null) {
      throw consoleSessionRequired(
        "The conversation switch is read and changed from a signed-in console session, not with an API key",
      );
    }
    return {
      place: { workspaceId: caller.ownerId, agentId } satisfies Place,
      userId: principal.id,
    };
  }

  async function view(
    place: Place,
    userId: string,
  ): Promise<GetSlackNoticeResponse> {
    const [manages, rollout] = await Promise.all([
      managesWorkspace(deps.db, place.workspaceId, userId),
      rolloutOf(deps.db, place),
    ]);
    if (rollout === null) throw NOT_FOUND();
    return { rollout, can_approve: manages };
  }

  const NOT_FOUND = () => refused("NOT_FOUND", "Resource not found");
  const NOT_ADMIN_ROLLOUT = () =>
    refused(
      "FORBIDDEN",
      "Only a workspace admin changes the agent's conversation switch",
      "workspace_admin_required",
    );

  return {
    async read(caller: Caller, agentId: string) {
      const { place, userId } = await reader(caller, agentId);
      return view(place, userId);
    },

    async setRollout(
      caller: Caller,
      agentId: string,
      body: SetConversationRolloutRequest,
    ) {
      const { place, userId } = await reader(caller, agentId);
      if (!(await managesWorkspace(deps.db, place.workspaceId, userId))) {
        throw NOT_ADMIN_ROLLOUT();
      }
      const result = await setConversationRollout(deps.db, {
        ...place,
        rollout: body.rollout,
        by: { userId },
        requestId: caller.requestId,
      });
      if (result.outcome === "not_found") throw NOT_FOUND();
      if (result.outcome === "not_admin") throw NOT_ADMIN_ROLLOUT();
      if (result.outcome === "on_requires_shadow") {
        throw refused(
          "BAD_REQUEST",
          "The conversation switch goes to on from shadow only",
          "rollout_on_requires_shadow" satisfies ConversationRolloutRefusal,
        );
      }
      return view(place, userId);
    },
  };
}

export type SlackNoticeService = ReturnType<typeof createSlackNoticeService>;
