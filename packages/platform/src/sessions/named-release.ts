import type { CreateSessionRequest } from "@werft-ai/contracts";

export type AgentReleaseLookup = {
  // The agent's active release, or null for an agent not in the workspace.
  activeReleaseOfAgent(
    workspaceId: string,
    agentId: string,
  ): Promise<string | null>;
};

/**
 * The release a start names: the one sent, or the active release of the
 * agent sent, so a start by agent is judged and hidden exactly as a start by
 * that release. Absent, the start names nothing there and answers 404.
 */
export async function namedRelease(
  releases: AgentReleaseLookup,
  workspaceId: string,
  body: Pick<CreateSessionRequest, "agent_id" | "agent_release_id">,
): Promise<string | null | undefined> {
  if (body.agent_id === undefined) return body.agent_release_id;
  return releases.activeReleaseOfAgent(workspaceId, body.agent_id);
}
