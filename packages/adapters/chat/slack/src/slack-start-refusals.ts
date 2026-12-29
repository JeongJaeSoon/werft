import {
  agentBudgetUrl,
  budgetZeroNotice,
  callerLimitedMessage,
  RESTRICTED_BY_ADMIN_REASON,
  type SlackNotice,
  type SlackUserKind,
} from "@werft-ai/contracts";
import type {
  AgentStore,
  ReleaseStartRefusal,
  SurfaceBindingLookup,
} from "@werft-ai/platform";
import { reasonCodeOf } from "./slack-decision.ts";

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

/** What a refusal over the caller's own limits says, by what it was about. */
export function callerLimitedNotice(details: unknown): SlackNotice {
  return { message: callerLimitedMessage(details) };
}

/** What one who may not send to the work now is told, and why; null for any other refusal. */
export function barredNotice(
  details: unknown,
): { reason: string; notice: SlackNotice } | null {
  const reason = reasonCodeOf(details);
  switch (reason) {
    case RESTRICTED_BY_ADMIN_REASON:
      return { reason, notice: { message: "restrictedByAdmin" } };
    case "share_view_only":
      return { reason, notice: { message: "workViewOnly" } };
    default:
      return null;
  }
}

/**
 * What a refusal with no line of its own says. A session its asker may not see
 * reads as not found, which trying again would not change.
 */
export const sessionRefusedNotice = (code: string): SlackNotice => ({
  message: code === "NOT_FOUND" ? "outOfShare" : "failed",
});

/** A release that cannot be read is told apart from a model connection off. */
export function releaseNotice(details: unknown): SlackNotice {
  const reason = (details as { reason_code?: unknown } | undefined)
    ?.reason_code;
  return {
    message:
      reason === "settings_unreadable"
        ? "releaseUnreadable"
        : "releaseUnavailable",
  };
}

/**
 * What the person who asked an agent with a budget of 0 is told. A guest, and
 * anyone in a channel shared with another organization or never heard not to
 * be, learns no more than that it cannot be used.
 */
export async function budgetZeroNoticeTo(
  deps: {
    bindings: Pick<SurfaceBindingLookup, "findLiveSlackChannel">;
    agentDetails: Pick<AgentStore, "budgetZeroReader">;
    consoleOrigin?: string | null;
  },
  agent: { workspaceId: string; agentId: string; installationId: string },
  asked: {
    channelId: string;
    userKind: SlackUserKind | undefined;
    userId: string | null | undefined;
  },
): Promise<SlackNotice> {
  if (asked.userKind !== "member" || !asked.userId) {
    return budgetZeroNotice(null);
  }
  if (!asked.channelId.startsWith("D")) {
    const channel = await deps.bindings.findLiveSlackChannel(
      agent.installationId,
      asked.channelId,
    );
    if (!channel?.sharingObservedAt || channel.externalShared !== false) {
      return budgetZeroNotice(null);
    }
  }
  return budgetZeroNotice(
    await deps.agentDetails.budgetZeroReader(
      agent.workspaceId,
      agent.agentId,
      asked.userId,
    ),
    agentBudgetUrl(deps.consoleOrigin ?? null, agent.agentId),
  );
}
