import { createPostgresAgentGitHubStore } from "@werft-ai/db";
import type {
  AgentGitHubStore,
  AgentStore,
  GitHubAgentContextReader,
  GitHubSettingsStore,
} from "@werft-ai/platform";

/** The agent's GitHub context over PostgreSQL. */
export function githubAgentContextOn(
  db: Parameters<typeof createPostgresAgentGitHubStore>[0],
  agents: Pick<AgentStore, "get">,
  githubSettings: Pick<GitHubSettingsStore, "get">,
): GitHubAgentContextReader {
  return wireGitHubAgentContext({
    agents,
    store: createPostgresAgentGitHubStore(db),
    githubSettings,
  });
}

/**
 * An agent's GitHub context with no session, from the stores its GitHub tab
 * reads. Unlike a session's, these are several reads, not one statement: a
 * switch and a ceiling changed between them can pair for that one read only.
 * Its token reads and nothing more, and the next read is judged again.
 */
export function wireGitHubAgentContext(deps: {
  agents: Pick<AgentStore, "get">;
  store: Pick<AgentGitHubStore, "enabled" | "settings" | "repositoryCeiling">;
  githubSettings: Pick<GitHubSettingsStore, "get">;
}): GitHubAgentContextReader {
  return {
    async agentContext(workspaceId, agentId) {
      const [enabled, agent, settings, repositoryCeiling, workspace] =
        await Promise.all([
          deps.store.enabled(workspaceId, agentId),
          deps.agents.get(workspaceId, agentId),
          deps.store.settings(agentId),
          deps.store.repositoryCeiling(workspaceId),
          deps.githubSettings.get(workspaceId),
        ]);
      if (enabled === null || agent === null) return null;
      return {
        githubEnabled: enabled,
        settings,
        releasePin: agent.active_release?.policy_pins.github,
        ceiling: workspace.ceiling,
        ceilingRevision: workspace.revision,
        repositoryCeiling,
      };
    },
  };
}
