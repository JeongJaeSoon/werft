import type {
  AgentBudgetAlertLine,
  BudgetOwnerKind,
  BudgetZeroReader,
} from "./budget.ts";
import type { SlackNoticeMessage } from "./slack-notice-kinds.ts";
import type { SlackNotice } from "./slack-notices.ts";

/** Whose monthly limit a budget account's refusal names. */
export const BUDGET_ACCOUNT_NOTICE = {
  user: "budgetAccountUser",
  team: "budgetAccountTeam",
  agent: "budgetAccountAgent",
} as const satisfies Record<BudgetOwnerKind, SlackNoticeMessage>;

/** The home channel's line for each line of an agent's budget. */
export const AGENT_BUDGET_ALERT_NOTICE: Readonly<
  Record<
    AgentBudgetAlertLine,
    { reached: SlackNoticeMessage; short: SlackNoticeMessage }
  >
> = {
  // Nothing is short at 80: it is told of ahead.
  80: { reached: "budgetAlert80", short: "budgetAlert80" },
  100: { reached: "budgetAlert100", short: "budgetAlert100Short" },
};

/**
 * What a thread is told of a call larger than what is left of the budget, or
 * of what other calls leave of it (`held`); `insider` false is a guest, a
 * channel shared with another organization and an asker nobody knows, who are
 * told of no budget.
 */
export const budgetReserveNotice = (
  insider: boolean,
  unasked = false,
  held = false,
): SlackNoticeMessage =>
  !insider
    ? "budgetUntold"
    : held
      ? unasked
        ? "budgetHeldUnasked"
        : "budgetHeld"
      : unasked
        ? "budgetReserveUnasked"
        : "budgetReserve";

const BUDGET_ZERO_NOTICE = {
  owner: "agentBudgetZeroAdmin",
  agent_manager: "agentBudgetZeroAgentAdmin",
  member: "agentBudgetZeroMember",
} as const satisfies Record<BudgetZeroReader["role"], SlackNoticeMessage>;

/** The console page where an agent's monthly budget is set. */
export const agentBudgetUrl = (
  consoleOrigin: string | null,
  agentId: string,
): string | undefined =>
  consoleOrigin === null
    ? undefined
    : `${consoleOrigin}/agents/${agentId}?tab=budget`;

/**
 * What the person who called an agent with a budget of 0 is told; `null` is
 * anyone outside the workspace, who learns neither why nor whom to ask.
 * `budgetUrl` goes to a workspace owner only: pass it for a line they alone
 * read.
 */
export function budgetZeroNotice(
  reader: BudgetZeroReader | null,
  budgetUrl?: string,
): SlackNotice {
  if (reader === null) return { message: "agentUnavailable" };
  const { role, owners, more_owners } = reader;
  const message = BUDGET_ZERO_NOTICE[role];
  if (role !== "owner") return { message, admins: { owners, more_owners } };
  return budgetUrl === undefined
    ? { message }
    : { message, link_url: budgetUrl };
}
