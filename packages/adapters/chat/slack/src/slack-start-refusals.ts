import type { SlackNotice } from "@werft-ai/contracts";
import type { ReleaseStartRefusal } from "@werft-ai/platform";

/** The refusal's machine-readable reason, when its details carry one. */
export function reasonCodeOf(details: unknown): string | undefined {
  const reason = (details as { reason_code?: unknown } | null)?.reason_code;
  return typeof reason === "string" ? reason : undefined;
}

// The ceiling keeps the line it had; the rest get a connect card.
const GITHUB_CONNECT_CARD = {
  app_missing: "githubAppMissing",
  repository_not_chosen: "githubRepositoryNotChosen",
  unknown: "githubSetupUnknown",
} as const satisfies Record<
  Exclude<ReleaseStartRefusal, "over_ceiling">,
  SlackNotice["message"]
>;

/** Where a connect card's button goes: the workspace's GitHub page, or an agent's GitHub tab. */
export type GitHubSetupUrls = {
  app: string;
  agent: (agentId: string) => string;
};

/** A refused start's connect card: its words and where its button goes. */
export function githubConnectNotice(
  refusal: keyof typeof GITHUB_CONNECT_CARD,
  agentId: string,
  urls: GitHubSetupUrls | undefined,
): SlackNotice {
  const url = refusal === "app_missing" ? urls?.app : urls?.agent(agentId);
  return {
    message: GITHUB_CONNECT_CARD[refusal],
    ...(url ? { link_url: url } : {}),
  };
}
