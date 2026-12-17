import {
  AGENT_BUDGET_ALERT_NOTICE,
  type AgentBudgetAlertLine,
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type SurfaceOutboxDue,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";

/** Once per agent account month and line; the store spells it in SQL too. */
export function slackBudgetNoticeDedupeKey(target: {
  accountId: string;
  line: AgentBudgetAlertLine;
}): string {
  return `budget-alert:${target.accountId.toLowerCase()}:${target.line}`;
}

/**
 * Tells each agent's home channel of the budget lines its account reached
 * this month, once each. Returns the lines told.
 */
export async function enqueueSlackBudgetNotices(deps: {
  outbox: Pick<SurfaceOutboxDue, "unnoticedBudgetAlerts"> &
    Pick<SurfaceOutboxWriter, "enqueue">;
  limit: number;
}): Promise<number> {
  const unnoticed = deps.outbox.unnoticedBudgetAlerts;
  if (unnoticed === undefined) return 0;
  const targets = await unnoticed.call(deps.outbox, deps.limit);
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
