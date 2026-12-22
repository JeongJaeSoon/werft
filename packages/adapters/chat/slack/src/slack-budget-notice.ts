import {
  AGENT_BUDGET_ALERT_NOTICE,
  type AgentBudgetAlertLine,
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type DeliveryOutcome,
  type SurfaceOutboxDue,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import type { RowDeliveryInput } from "./outbox-delivery.ts";
import type { SlackAudience } from "./slack-audience.ts";
import { slackInboundBackoffMs } from "./slack-inbox.ts";
import { SLACK_SEND_MAX_ATTEMPTS } from "./slack-send-result.ts";

/** Once per agent account month and line; the store spells it in SQL too. */
export function slackBudgetNoticeDedupeKey(target: {
  accountId: string;
  line: AgentBudgetAlertLine;
}): string {
  return `budget-alert:${target.accountId.toLowerCase()}:${target.line}`;
}

/**
 * Tells each agent's home channel of the line of its monthly budget it stands
 * at, once each. Returns how many were told.
 */
export async function enqueueSlackBudgetNotices(deps: {
  outbox: Pick<SurfaceOutboxDue, "untoldBudgetAlerts"> &
    Pick<SurfaceOutboxWriter, "enqueue">;
  limit: number;
}): Promise<number> {
  const targets = (await deps.outbox.untoldBudgetAlerts?.(deps.limit)) ?? [];
  for (const target of targets) {
    const locale = target.locale ?? DEFAULT_USER_LOCALE;
    await deps.outbox.enqueue({
      workspaceId: target.workspaceId,
      agentId: target.agentId.toLowerCase(),
      appId: target.slackAppId,
      installationId: target.installationId,
      kind: "budget_notice",
      channelId: target.channelId,
      threadTs: "",
      surfaceUserId: null,
      sessionId: null,
      sessionLinkId: null,
      body: asWerftNotice({
        text: SLACK_NOTICE_MESSAGES[locale][
          AGENT_BUDGET_ALERT_NOTICE[target.line]
        ],
        locale,
      }),
      dedupeKey: slackBudgetNoticeDedupeKey(target),
    });
  }
  return targets.length;
}

/**
 * Why a budget line is not posted now: another organization shares its
 * channel, as Slack says at the send, or Slack could not tell. Null lets it
 * go. Told nowhere else, it stays in the admins' inbox.
 */
export async function budgetNoticeWithheld(
  deps: {
    audience?: Pick<SlackAudience, "channelSharing">;
    botToken:
      | ((workspaceId: string, slackAppId: string) => Promise<string | null>)
      | null;
  },
  { row, attempts }: RowDeliveryInput,
): Promise<DeliveryOutcome | null> {
  const sharing =
    (await deps.audience?.channelSharing({
      agentId: row.agentId,
      channelId: row.channelId,
      botToken: (await deps.botToken?.(row.workspaceId, row.appId)) ?? null,
      fresh: true,
    })) ?? null;
  if (sharing === "internal") return null;
  if (sharing === "external") {
    return { kind: "failed", code: "channel_shared" };
  }
  return attempts >= SLACK_SEND_MAX_ATTEMPTS
    ? { kind: "failed", code: "sharing_unconfirmed" }
    : {
        kind: "retry",
        code: "sharing_unconfirmed",
        retryAfterMs: slackInboundBackoffMs(attempts),
      };
}
