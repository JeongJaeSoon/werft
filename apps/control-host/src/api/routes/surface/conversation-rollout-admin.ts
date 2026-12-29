import type {
  ConversationRolloutRefusal,
  GetSlackConversationResponse,
  SetConversationRolloutRequest,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  type ConversationRolloutStore,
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
 * An agent's conversation switch on its Slack page. Whoever reads the agent's
 * settings sees it; only workspace owners change it.
 */
export function createConversationRolloutAdmin(
  authorization: AuthorizationPolicy,
  store: ConversationRolloutStore,
) {
  async function reader(caller: Caller, agentId: string) {
    await requirePermitted(authorization, caller, "agent.settings_read", {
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
  ): Promise<GetSlackConversationResponse> {
    const [manages, rollout] = await Promise.all([
      store.manages(place.workspaceId, userId),
      store.rolloutOf(place),
    ]);
    if (rollout === null) throw NOT_FOUND();
    return { rollout, can_approve: manages };
  }

  const NOT_FOUND = () => refused("NOT_FOUND", "Resource not found");
  const NOT_ADMIN_ROLLOUT = () =>
    refused(
      "FORBIDDEN",
      "Only a workspace owner changes the agent's conversation switch",
      "owner_required",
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
      if (!(await store.manages(place.workspaceId, userId))) {
        throw NOT_ADMIN_ROLLOUT();
      }
      const result = await store.set({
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

export type ConversationRolloutAdmin = ReturnType<
  typeof createConversationRolloutAdmin
>;
