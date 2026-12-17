export type Param<F extends (...args: never[]) => unknown> = Parameters<F>[0];

/** The console's agent list, which names no agent; empty with no console. */
export function slackAgentsUrl(consoleOrigin: string | null): string {
  return consoleOrigin === null
    ? ""
    : new URL("/agents", consoleOrigin).toString();
}

/**
 * Where a refused start's missing GitHub piece is set up: the workspace's
 * GitHub page for an App, the agent's GitHub tab for its repositories; empty
 * with no console.
 */
export function slackGitHubSetupUrls(consoleOrigin: string | null) {
  const at = (path: string) =>
    consoleOrigin === null ? "" : new URL(path, consoleOrigin).toString();
  return {
    app: at("/settings/workspace/integrations/github"),
    agent: (agentId: string) =>
      at(`/agents/${encodeURIComponent(agentId)}?tab=github`),
  };
}

export function slackConnectUrl(consoleOrigin: string | null): string {
  return consoleOrigin === null
    ? ""
    : new URL("/settings/linked-accounts", consoleOrigin).toString();
}
