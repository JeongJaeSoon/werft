import type { AuthorizationPolicy, Caller } from "../access-control/index.ts";
import type {
  SessionViewer,
  SessionViewerIdentity,
} from "./ports/session-share-store.ts";

export const viewerOf = (actor: Caller): SessionViewerIdentity => ({
  userId: actor.actor?.userId ?? null,
  apiKeyId: actor.actor?.apiKeyId ?? null,
  keyAgentId: actor.actor?.agentId ?? null,
});

/**
 * viewerOf with the agents the policy finds the caller may use and the private
 * channels they are in now, for a read across sessions. A read that skips this
 * hides every channel's session. A channel whose members are still being read
 * is not among them, and the answer does not say so.
 */
export async function viewerFor(
  authorization: Pick<AuthorizationPolicy, "privateChannelsOf">,
  actor: Caller,
): Promise<{ viewer: SessionViewer }> {
  const found = await authorization.privateChannelsOf?.(
    actor.subject,
    actor.ownerId,
  );
  return {
    viewer: {
      ...viewerOf(actor),
      agentIds: found?.agentIds ?? [],
      privateChannels: found?.conversationIds ?? [],
      ...(found?.guest && { guest: found.guest }),
    },
  };
}
