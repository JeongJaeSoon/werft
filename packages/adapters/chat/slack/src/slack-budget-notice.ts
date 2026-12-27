import {
  AGENT_BUDGET_ALERT_NOTICE,
  type AgentBudgetAlertLine,
  DEFAULT_USER_LOCALE,
  slackNoticeSaid,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type SurfaceBudgetNoticeTarget,
  type SurfaceOutboxDue,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import {
  endedRow,
  enqueueEachOrThrow,
  type SlackEnqueueEach,
} from "./slack-enqueue-each.ts";

/**
 * Once per agent account month and line, and once more for work that stopped
 * short of the line; the store spells it in SQL too.
 */
export function slackBudgetNoticeDedupeKey(target: {
  accountId: string;
  line: AgentBudgetAlertLine;
  short: boolean;
}): string {
  return `budget-alert:${target.accountId.toLowerCase()}:${target.line}${target.short ? ":short" : ""}`;
}

/**
 * Tells each agent's home channel of the line of its monthly budget it stands
 * at, once each. Returns how many were told.
 */
export async function enqueueSlackBudgetNotices(deps: {
  outbox: Pick<SurfaceOutboxDue, "untoldBudgetAlerts"> &
    Pick<SurfaceOutboxWriter, "enqueue">;
  each?: SlackEnqueueEach;
  limit: number;
}): Promise<number> {
  const put = async (target: SurfaceBudgetNoticeTarget) => {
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
        ...slackNoticeSaid(locale, {
          message:
            AGENT_BUDGET_ALERT_NOTICE[target.line][
              target.short ? "short" : "reached"
            ],
        }),
        locale,
      }),
      dedupeKey: slackBudgetNoticeDedupeKey(target),
    });
    return true;
  };
  return (deps.each ?? enqueueEachOrThrow)({
    name: "budget_notices",
    limit: deps.limit,
    read: async (limit) =>
      (await deps.outbox.untoldBudgetAlerts?.(limit)) ?? [],
    endsAs: (target) =>
      endedRow(target, {
        kind: "budget_notice",
        dedupeKey: slackBudgetNoticeDedupeKey(target),
      }),
    put,
  });
}
