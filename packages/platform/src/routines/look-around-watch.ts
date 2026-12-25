import {
  githubEffectiveFeatures,
  type LookAroundSource,
  newSessionGitHubPolicy,
} from "@werft-ai/contracts";
import {
  type SessionCatalogView,
  usableRepositories,
} from "../catalog/index.ts";
import type { AgentWorkspaceMcpStore } from "../extensions/ports/agent-workspace-mcp-store.ts";
import type { GitHubAgentContextReader } from "../github/ports/github-gate.ts";
import type { LookAroundSourceMark } from "./look-around-rules.ts";
import type { RoutineRecord } from "./ports/routine-store.ts";

/**
 * Whether a look-around routine's places are still ones its agent may read,
 * judged from the stored settings as a conversation read judges them:
 * "unreadable" when one is not (GitHub turned off, a repository taken off
 * the agent's list or out of the workspace's, CI reads turned off, a
 * connector turned off). Every mark is null, so every run that may read
 * opens: the role that runs routines holds no GitHub credential to read a
 * commit or a CI result with.
 */
export function lookAroundWatch(deps: {
  agents: GitHubAgentContextReader;
  catalog: Pick<SessionCatalogView, "repositories">;
  workspaceMcp: Pick<AgentWorkspaceMcpStore, "list">;
}) {
  return async (
    routine: Pick<RoutineRecord, "workspaceId" | "agentId" | "sources">,
  ): Promise<"unreadable" | LookAroundSourceMark[]> => {
    const sources = routine.sources ?? [];
    const { workspaceId, agentId } = routine;

    let github: { repositories: Set<string>; ci: boolean } | null = null;
    if (sources.some((source) => "repositoryId" in source)) {
      const agent = await deps.agents.agentContext(workspaceId, agentId);
      if (agent === null || !agent.githubEnabled) return "unreadable";
      const { settings } = newSessionGitHubPolicy(
        agent.settings,
        agent.releasePin,
      );
      if (settings === null || settings === "invalid") return "unreadable";
      github = {
        repositories: new Set(
          usableRepositories(
            deps.catalog,
            settings,
            agent.repositoryCeiling,
          ).map((repository) => repository.id),
        ),
        ci:
          settings.features.workflows &&
          githubEffectiveFeatures(settings.features, agent.ceiling).workflows,
      };
    }
    let serversOn: Set<string> | null = null;
    if (sources.some((source) => source.kind === "connector")) {
      const rows = await deps.workspaceMcp.list(workspaceId, agentId);
      if (rows === null) return "unreadable";
      serversOn = new Set(
        rows
          .filter((row) => row.on && !row.unchecked)
          .map((row) => row.serverId.toLowerCase()),
      );
    }

    const readable = (source: LookAroundSource): boolean => {
      if (source.kind === "connector") {
        return serversOn?.has(source.serverId.toLowerCase()) === true;
      }
      // A channel is judged as it is read, and skipped alone.
      if (source.kind === "past_tasks" || source.kind === "channel") {
        return true;
      }
      if (github === null) return false;
      if (source.kind === "ci" && !github.ci) return false;
      return github.repositories.has(source.repositoryId);
    };
    if (!sources.every(readable)) return "unreadable";
    return sources.map((source) => ({
      sourceId: source.id,
      kind: source.kind,
      mark: null,
    }));
  };
}
