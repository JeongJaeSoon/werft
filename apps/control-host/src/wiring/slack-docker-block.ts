import { scopesForRole } from "@werft-ai/contracts";
import { type Database, tellDockerBlocked } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AgentService,
  callerFor,
  type LinkedAccountStore,
  SessionServiceError,
} from "@werft-ai/platform";
import type { DockerBlocker } from "./chat-slack.ts";

/**
 * What a press of [Block] does: the Slack account's linked person is judged as
 * they would be in the console, and the agent saved through its own service,
 * with its receipt.
 */
export function slackDockerBlocker(deps: {
  db: Database;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  agentSettings: Pick<AgentService, "getAgent" | "updateAgent">;
  logger: Pick<StructuredLogger, "warn">;
}): DockerBlocker {
  return {
    async block({ agentId, workspaceId, teamId, slackUserId }) {
      const linked = await deps.links.resolveLinkedSubject({
        provider: "slack",
        externalTenant: teamId,
        externalUserId: slackUserId,
      });
      if (linked.status !== "linked" || linked.workspaceId !== workspaceId) {
        return { result: "refused" };
      }
      const { userId, role } = linked;
      const caller = callerFor(
        {
          kind: "user",
          id: userId,
          workspace_id: workspaceId,
          role,
          scopes: [...scopesForRole(role)],
        },
        { kind: "web" },
        crypto.randomUUID(),
      );
      try {
        const { agent } = await deps.agentSettings.getAgent(caller, agentId);
        if (agent.docker_policy === "blocked") return { result: "already" };
        await deps.agentSettings.updateAgent(caller, agentId, {
          docker_policy: "blocked",
        });
      } catch (error) {
        if (
          error instanceof SessionServiceError &&
          (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")
        ) {
          return { result: "refused" };
        }
        throw error;
      }
      try {
        await tellDockerBlocked(deps.db, agentId, userId);
      } catch (error) {
        deps.logger.warn("Docker block's notices not written", {
          agent_id: agentId,
          error,
        });
        return { result: "blocked_untold" };
      }
      return { result: "blocked" };
    },
  };
}
