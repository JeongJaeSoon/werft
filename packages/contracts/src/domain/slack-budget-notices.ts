import type {
  AgentBudgetAlertLine,
  BudgetOwnerKind,
  BudgetZeroReader,
} from "./budget.ts";
import type { SlackNotice, SlackNoticeMessage } from "./slack-notices.ts";

/**
 * The agent budget's part of `SLACK_NOTICE_MESSAGES`. `agentBudgetZero*`: the
 * agent has no budget at all, so it runs for no one, said to a workspace
 * admin, the agent's own admin and any other member, in the console's words
 * (`{admins}`: who can set one). `agentUnavailable` is all a guest or a channel
 * shared with another organization is told. `budgetAlert*`: the home channel's
 * line, once a month each, when the agent's account reaches it.
 */
export const AGENT_BUDGET_NOTICE_MESSAGES = {
  ko: {
    agentBudgetZeroAdmin:
      "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 예산을 정하면 바로 움직입니다.",
    agentBudgetZeroAgentAdmin:
      "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 워크스페이스 어드민({admins})이 예산을 정하면 움직입니다.",
    agentBudgetZeroMember:
      "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 어드민({admins})이 예산을 정하면 쓸 수 있습니다.",
    agentUnavailable: "지금은 쓸 수 없습니다.",
    budgetAlert80:
      "이 에이전트가 이번 달 예산의 80%에 닿아 스스로 하는 일(루틴, 지켜보는 일, 끼어드는 대화)을 멈췄어요. 사람이 시킨 일은 예산에 닿을 때까지 해요. 다음 달 1일에 다시 시작하고, 그 전에는 워크스페이스 어드민이 예산을 올리면 풀려요.",
    budgetAlert100:
      "이 에이전트가 이번 달 예산에 닿아 사람이 시킨 일도 멈췄어요. 다음 달 1일에 다시 시작하고, 그 전에는 워크스페이스 어드민이 예산을 올리면 풀려요.",
  },
  ja: {
    agentBudgetZeroAdmin:
      "月間予算が$0のため、誰が呼び出しても動きません。予算を設定するとすぐに動きます。",
    agentBudgetZeroAgentAdmin:
      "月間予算が$0のため、誰が呼び出しても動きません。ワークスペースの管理者（{admins}）が予算を設定すると動きます。",
    agentBudgetZeroMember:
      "月間予算がないため、今は動きません。ワークスペースの管理者（{admins}）が予算を設定すると使えます。",
    agentUnavailable: "現在は使えません。",
    budgetAlert80:
      "このエージェントは今月の予算の80%に達したため、自発的な作業（ルーティン、見守り、会話への参加）を停止しました。人が依頼した作業は予算に達するまで続けます。翌月1日に再開し、それより前でもワークスペース管理者が予算を上げると再開します。",
    budgetAlert100:
      "このエージェントは今月の予算に達したため、人が依頼した作業も停止しました。翌月1日に再開し、それより前でもワークスペース管理者が予算を上げると再開します。",
  },
  en: {
    agentBudgetZeroAdmin:
      "The monthly budget is $0, so this agent does not run for anyone. It runs as soon as you set one.",
    agentBudgetZeroAgentAdmin:
      "The monthly budget is $0, so this agent does not run for anyone. It runs once a workspace admin ({admins}) sets one.",
    agentBudgetZeroMember:
      "It has no monthly budget, so it does not run now. You can use it once a workspace admin ({admins}) sets one.",
    agentUnavailable: "Not available right now.",
    budgetAlert80:
      "This agent reached 80% of this month's budget, so its own work (routines, watched items, stepping into conversations) has stopped. Work people ask for goes on until it reaches the whole budget. Its own work starts again on the 1st of next month, or sooner if a workspace admin raises the budget.",
    budgetAlert100:
      "This agent reached this month's budget, so work people ask for has stopped too. It starts again on the 1st of next month, or sooner if a workspace admin raises the budget.",
  },
} as const;

/** Whose monthly limit a budget account's refusal names. */
export const BUDGET_ACCOUNT_NOTICE: Readonly<
  Record<BudgetOwnerKind, SlackNoticeMessage>
> = {
  user: "budgetAccountUser",
  team: "budgetAccountTeam",
  agent: "budgetAccountAgent",
};

/** The home channel's line for each line of an agent's budget. */
export const AGENT_BUDGET_ALERT_NOTICE: Readonly<
  Record<AgentBudgetAlertLine, SlackNoticeMessage>
> = {
  80: "budgetAlert80",
  100: "budgetAlert100",
};

const BUDGET_ZERO_NOTICE = {
  admin: "agentBudgetZeroAdmin",
  agent_admin: "agentBudgetZeroAgentAdmin",
  member: "agentBudgetZeroMember",
} as const satisfies Record<BudgetZeroReader["role"], SlackNoticeMessage>;

/**
 * What the person who called an agent with a budget of 0 is told; `null` is
 * anyone outside the workspace, who learns neither why nor whom to ask.
 */
export function budgetZeroNotice(reader: BudgetZeroReader | null): SlackNotice {
  if (reader === null) return { message: "agentUnavailable" };
  const { role, admins, more_admins } = reader;
  return {
    message: BUDGET_ZERO_NOTICE[role],
    ...(role === "admin" ? {} : { admins: { admins, more_admins } }),
  };
}
