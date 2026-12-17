export type Param<F extends (...args: never[]) => unknown> = Parameters<F>[0];

/** The console's agent list, which names no agent; empty with no console. */
export function slackAgentsUrl(consoleOrigin: string | null): string {
  return consoleOrigin === null
    ? ""
    : new URL("/agents", consoleOrigin).toString();
}

/** The console's Slack tab of one agent; null with no console. */
export function slackAgentSettingsUrl(
  consoleOrigin: string | null,
  agentId: string,
): string | null {
  if (consoleOrigin === null) return null;
  const url = new URL(`/agents/${encodeURIComponent(agentId)}`, consoleOrigin);
  url.searchParams.set("tab", "slack");
  return url.toString();
}

export function slackConnectUrl(consoleOrigin: string | null): string {
  return consoleOrigin === null
    ? ""
    : new URL("/settings/linked-accounts", consoleOrigin).toString();
}
