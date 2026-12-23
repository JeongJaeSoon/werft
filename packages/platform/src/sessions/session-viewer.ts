import type { AuthorizationPolicy, Caller } from "../access-control/index.ts";
import type { SessionViewer } from "./ports/session-share-store.ts";

export const viewerOf = (actor: Caller): SessionViewer => ({
  userId: actor.actor?.userId ?? null,
  apiKeyId: actor.actor?.apiKeyId ?? null,
  keyAgentId: actor.actor?.agentId ?? null,
});

/**
 * viewerOf with the agents the policy finds the caller may use and the private
 * channels they are in now, for a read across sessions. A read that skips this
 * hides every channel's session. `pending`: some channel's members are still
 * being read, so the read may show more soon (`private_channels_pending`).
 */
export async function viewerFor(
  authorization: Pick<AuthorizationPolicy, "privateChannelsOf">,
  actor: Caller,
): Promise<{ viewer: SessionViewer; pending: boolean }> {
  const found = await authorization.privateChannelsOf?.(
    actor.subject,
    actor.ownerId,
  );
  return {
    viewer: {
      ...viewerOf(actor),
      agentIds: found?.agentIds ?? [],
      privateChannels: found?.conversationIds ?? [],
    },
    pending: found?.pending ?? false,
  };
}

/** The response field a read across sessions adds while `pending`. */
export const pendingField = (pending: boolean) =>
  pending ? { private_channels_pending: true as const } : {};
