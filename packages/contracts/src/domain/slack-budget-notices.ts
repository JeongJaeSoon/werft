import type {
  AgentBudgetAlertLine,
  BudgetOwnerKind,
  BudgetZeroReader,
} from "./budget.ts";
import type { SlackNotice, SlackNoticeMessage } from "./slack-notices.ts";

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
