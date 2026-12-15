import type { UsageDecision } from "@werft-ai/platform";
import type { Requester } from "../access-control/index.ts";

// What a turn, and the session's first one, keep of who asked and why they
// could. A key with no person is the requester itself, and so is a Slack
// bot the agent answers (its Slack user id) and a routine whose run it is.
export function usageRecord(usage: UsageDecision | null, requester: Requester) {
  const kind =
    requester.routineId !== null
      ? ("routine" as const)
      : requester.userId !== null
        ? ("user" as const)
        : requester.apiKeyId !== null
          ? ("api_key" as const)
          : requester.slackBotUserId !== null
            ? ("slack_bot" as const)
            : null;
  return {
    usageBasis: usage?.allowed ? usage.basis : null,
    usageTeamId: usage?.allowed ? usage.teamId : null,
    requesterKind: kind,
    requesterId:
      kind === "routine"
        ? requester.routineId
        : kind === "user"
          ? requester.userId
          : kind === "api_key"
            ? requester.apiKeyId
            : kind === "slack_bot"
              ? requester.slackBotUserId
              : null,
  };
}
