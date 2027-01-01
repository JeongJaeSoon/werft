import { useQuery } from "@tanstack/react-query";
import type { AuthorizationAction } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { assignedAgentsQuery } from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";

/** contracts TEAM_LIST_LIMIT: a list this long may have left agents out. */
export const ADMINISTERED_LIST_LIMIT = 200;

/**
 * The agents the server lets the viewer take `action` on. Whoever may take it
 * in the whole workspace (`everywhere`) asks for no list: every agent is
 * theirs. A list that may have left agents out says so (`more`).
 */
export function useAgentsAllowing(action: AuthorizationAction, enabled = true) {
  const { client } = useWerft();
  const everywhere = useHasPermission(action);
  // Until the viewer is read, nobody knows whether to ask.
  const known = useMe() !== undefined;
  const read = useQuery({
    ...assignedAgentsQuery(client),
    enabled: enabled && known && !everywhere,
  });
  // Another screen may have left the list in the cache.
  const agents = everywhere
    ? undefined
    : read.data?.items.filter((agent) => agent.actions?.includes(action));
  return {
    everywhere,
    read,
    /** Undefined until read, and where every agent is theirs. */
    agents,
    more: (read.data?.items.length ?? 0) >= ADMINISTERED_LIST_LIMIT,
    /** Whether there is any agent to take it on. */
    any: everywhere || (agents?.length ?? 0) > 0,
    on: (agentId: string) =>
      everywhere || (agents?.some((agent) => agent.id === agentId) ?? false),
  };
}
