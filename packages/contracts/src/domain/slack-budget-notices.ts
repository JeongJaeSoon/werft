import { CONSOLE_NAMES } from "../shared/console-menu.ts";
import type {
  AgentBudgetAlertLine,
  BudgetOwnerKind,
  BudgetZeroReader,
} from "./budget.ts";
import type { SlackNoticeMessage } from "./slack-notice-kinds.ts";
import type { SlackNotice } from "./slack-notices.ts";

const LIMITS = CONSOLE_NAMES.limits;

/**
 * The part of `SLACK_NOTICE_MESSAGES` on budgets and what a session may
 * spend. `agentBudgetZero*`: the
 * agent has no budget at all, so it runs for no one, said to a workspace
 * owner, the agent's own manager and any other member, in the console's words
 * (`{admins}`: who can set one). `agentUnavailable` is all a guest or a channel
 * shared with another organization is told. `budgetAlert*`: the home channel's
 * line, once a month each, when the agent's account reaches it; `*Short`: when
 * a call was refused before it, for costing more than is left.
 * `budgetReserve*`: one call would cost more than is left of the budget. A
 * thread is read by others too, so it names no amount, whoever asked;
 * `Unasked` is the agent's own turn's, which a mention makes a person's.
 * `budgetHeld*`: other calls held what is left, until this one's wait ended
 * or with no seat to wait in, so it does not say that it waited.
 * `budgetUntold` is all that is said of a budget, short or used up, to whom
 * the reason may not be told: waiting does not lift it. `routineBudgetShort*`:
 * a routine's channel, of the first run the budget kept from going through.
 */
export const AGENT_BUDGET_NOTICE_MESSAGES = {
  ko: {
    // A budget account's refusal, never the session's own limit: whose
    // monthly limit it is, as the ledger charged the call.
    budgetAccountUser:
      "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀려요",
    budgetAccountTeam:
      "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 오너가 한도를 올리면 풀려요",
    budgetAccountAgent:
      "에이전트의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 오너가 한도를 올리면 풀려요",
    // The call's model has no known price, or a call of the account (with
    // none, the agent's) this month had a cost that could not be counted: no
    // limit lifts that.
    unknownPriceTokens:
      "비용을 셀 수 없어 모델을 부르지 않았어요. 요청한 모델의 단가를 모르거나, 이번 달 이 예산에 비용을 셀 수 없는 호출이 있었기 때문이에요. 앞의 경우는 단가를 아는 모델로 바꾸거나 워크스페이스 오너에게 문의해 주세요. 뒤의 경우는 다음 달 1일(UTC)에 풀려요",
    // The account's limit refused it too: raising the limit alone does not
    // lift it.
    budgetAccountUserAndUnknownPrice:
      "요청한 사람의 이번 달 예산 한도에 닿았고, 단가를 모르는 모델이거나 이번 달 이 예산에 비용을 셀 수 없는 호출이 있어 모델을 부르지 않았어요. 예산 한도와 뒤의 경우는 다음 달 1일(UTC)에 풀려요. 단가를 모르는 모델이면 단가를 아는 모델로 바꿔 주세요",
    budgetAccountTeamAndUnknownPrice:
      "에이전트 팀의 이번 달 예산 한도에 닿았고, 단가를 모르는 모델이거나 이번 달 이 예산에 비용을 셀 수 없는 호출이 있어 모델을 부르지 않았어요. 예산 한도와 뒤의 경우는 다음 달 1일(UTC)에 풀리고, 예산 한도는 그 전에 워크스페이스 오너가 올릴 수 있어요. 단가를 모르는 모델이면 단가를 아는 모델로 바꾸거나 워크스페이스 오너에게 문의해 주세요",
    budgetAccountAgentAndUnknownPrice:
      "에이전트의 이번 달 예산 한도에 닿았고, 단가를 모르는 모델이거나 이번 달 이 예산에 비용을 셀 수 없는 호출이 있어 모델을 부르지 않았어요. 예산 한도와 뒤의 경우는 다음 달 1일(UTC)에 풀리고, 예산 한도는 그 전에 워크스페이스 오너가 올릴 수 있어요. 단가를 모르는 모델이면 단가를 아는 모델로 바꾸거나 워크스페이스 오너에게 문의해 주세요",
    // A session calls no model of unknown price, and none after an answer
    // named one: no month ends it and no limit lifts it.
    sessionLimitUnknownPrice:
      "비용을 셀 수 없어 모델을 부르지 않았어요. 요청한 모델에 이 호출에 맞는 단가가 없거나, 이 작업의 앞선 호출 중 비용을 셀 수 없는 호출이 있었기 때문이에요(앞선 호출 때문이면 이 작업에서는 모델을 더 부르지 않아요). 단가를 아는 모델로 새 작업을 맡기거나 워크스페이스 오너에게 문의해 주세요",
    sessionLimitSpend:
      "이번 호출의 예상 사용량을 더하면 이 세션의 비용 또는 토큰 한도에 닿아 모델을 부르지 못했어요. 워크스페이스 오너가 " +
      LIMITS.ko +
      "에서 닿은 한도를 모두('세션 하나의 비용 최대치', '세션 하나의 토큰 최대치' 가운데 하나나 둘 다) 올리면 풀려요",
    budgetReserve:
      "이 에이전트의 이번 달 예산이 조금 남아 있지만 한 번 부르기에는 모자라 모델을 부르지 않았어요. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 오너가 월 예산을 올리면 풀려요",
    budgetHeld:
      "이 에이전트가 하고 있는 다른 일이 이번 달 남은 예산을 잡아 두고 있어 모델을 부르지 못했어요. 그 일이 끝난 뒤 다시 해 보세요",
    budgetReserveUnasked:
      "이 에이전트의 이번 달 예산이 조금 남아 있지만 한 번 부르기에는 모자라 답하지 않았어요. 멘션하면 사람 요청으로 처리돼요. 그래도 안 되면 워크스페이스 오너에게 월 예산을 올려 달라고 하세요",
    budgetHeldUnasked:
      "이 에이전트가 하고 있는 다른 일이 이번 달 남은 예산을 잡아 두고 있어 답하지 못했어요. 멘션하면 사람 요청으로 처리돼요. 그래도 안 되면 워크스페이스 오너에게 월 예산을 올려 달라고 하세요",
    agentBudgetZeroAdmin:
      "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 예산을 정하면 바로 움직입니다.",
    agentBudgetZeroAgentAdmin:
      "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 워크스페이스 오너({admins})가 예산을 정하면 움직입니다.",
    agentBudgetZeroMember:
      "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 오너({admins})가 예산을 정하면 쓸 수 있습니다.",
    agentUnavailable: "지금은 쓸 수 없습니다.",
    budgetUntold:
      "지금은 답할 수 없어요. 이 에이전트를 관리하는 사람에게 알려 주세요.",
    budgetAlert80:
      "이 에이전트가 이번 달 예산의 80%에 닿아 스스로 하는 일(루틴, 지켜보는 일, 끼어드는 대화)을 멈췄어요. 사람이 시킨 일은 예산에 닿을 때까지 해요. 다음 달 1일에 다시 시작하고, 그 전에는 워크스페이스 오너가 예산을 올리면 풀려요.",
    budgetAlert100:
      "이 에이전트가 이번 달 예산에 닿아 사람이 시킨 일도 멈췄어요. 다음 달 1일에 다시 시작하고, 그 전에는 워크스페이스 오너가 예산을 올리면 풀려요.",
    budgetAlert80Short:
      "이 에이전트가 스스로 하는 일(루틴, 지켜보는 일, 끼어드는 대화)에 쓸 이번 달 예산이 조금 남아 있지만 모델을 한 번 부르기에는 모자라 그 일을 멈췄어요. 사람이 시킨 일은 예산이 되는 동안 해요. 다음 달 1일에 다시 시작하고, 그 전에는 워크스페이스 오너가 예산을 올리면 풀려요.",
    budgetAlert100Short:
      "이 에이전트의 이번 달 예산이 조금 남아 있지만 모델을 한 번 부르기에는 모자라 사람이 시킨 일도 멈췄어요. 다음 달 1일에 다시 시작하고, 그 전에는 워크스페이스 오너가 예산을 올리면 풀려요.",
    routineBudgetShort:
      "예산이 모자라 '{name}' 루틴의 회차가 돌지 못했어요. 예산이 풀린 뒤의 회차부터 다시 돌고, 워크스페이스 오너가 예산을 올리면 풀려요.",
    routineBudgetShortOnce:
      "예산이 모자라 '{name}' 루틴의 회차가 돌지 못했어요. 한 번짜리 실행이라 다시 돌지 않아요.",
  },
  ja: {
    budgetAccountUser:
      "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます",
    budgetAccountTeam:
      "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください",
    budgetAccountAgent:
      "エージェントの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください",
    unknownPriceTokens:
      "費用を数えられないため、モデルを呼び出しませんでした。要求したモデルの単価が分からないか、今月この予算に費用を数えられない呼び出しがあったためです。前者の場合は、単価が分かるモデルに替えるか、ワークスペースオーナーに問い合わせてください。後者は来月1日（UTC）に解除されます",
    budgetAccountUserAndUnknownPrice:
      "依頼した人の今月の予算上限に達し、さらに単価が分からないモデルか、今月この予算に費用を数えられない呼び出しがあったため、モデルを呼び出しませんでした。予算上限と後者は来月1日（UTC）に解除されます。単価が分からないモデルなら、単価が分かるモデルに替えてください",
    budgetAccountTeamAndUnknownPrice:
      "エージェントのチームの今月の予算上限に達し、さらに単価が分からないモデルか、今月この予算に費用を数えられない呼び出しがあったため、モデルを呼び出しませんでした。予算上限と後者は来月1日（UTC）に解除され、予算上限はそれより前にワークスペースオーナーが上げられます。単価が分からないモデルなら、単価が分かるモデルに替えるか、ワークスペースオーナーに問い合わせてください",
    budgetAccountAgentAndUnknownPrice:
      "エージェントの今月の予算上限に達し、さらに単価が分からないモデルか、今月この予算に費用を数えられない呼び出しがあったため、モデルを呼び出しませんでした。予算上限と後者は来月1日（UTC）に解除され、予算上限はそれより前にワークスペースオーナーが上げられます。単価が分からないモデルなら、単価が分かるモデルに替えるか、ワークスペースオーナーに問い合わせてください",
    sessionLimitUnknownPrice:
      "費用を数えられないため、モデルを呼び出しませんでした。要求したモデルにこの呼び出しに合う単価がないか、この作業の前の呼び出しに費用を数えられないものがあったためです（後者の場合、この作業ではこれ以上モデルを呼び出しません）。単価が分かるモデルで新しい作業を依頼するか、ワークスペースオーナーに問い合わせてください",
    sessionLimitSpend:
      "この呼び出しの見込み使用量を加えると、このセッションの費用またはトークンの上限に達するため、モデルを呼び出せませんでした。ワークスペースオーナーが「" +
      LIMITS.ja +
      "」で、達した上限をすべて(「1セッションの最大コスト」「1セッションの最大トークン数」のどちらか、または両方)上げると解除されます",
    budgetReserve:
      "このエージェントの今月の予算は少し残っていますが、1回の呼び出しには足りないため、モデルを呼び出しませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースオーナーに月間予算を上げてもらってください",
    budgetHeld:
      "このエージェントが進めているほかの作業が今月の残りの予算を確保しているため、モデルを呼び出せませんでした。その作業が終わってから、もう一度お試しください",
    budgetReserveUnasked:
      "このエージェントの今月の予算は少し残っていますが、1回の呼び出しには足りないため、返信しませんでした。メンションすると人の依頼として処理されます。それでも動かない場合は、ワークスペースオーナーに月間予算を上げてもらってください",
    budgetHeldUnasked:
      "このエージェントが進めているほかの作業が今月の残りの予算を確保しているため、返信できませんでした。メンションすると人の依頼として処理されます。それでも動かない場合は、ワークスペースオーナーに月間予算を上げてもらってください",
    agentBudgetZeroAdmin:
      "月間予算が$0のため、誰が呼び出しても動きません。予算を設定するとすぐに動きます。",
    agentBudgetZeroAgentAdmin:
      "月間予算が$0のため、誰が呼び出しても動きません。ワークスペースオーナー（{admins}）が予算を設定すると動きます。",
    agentBudgetZeroMember:
      "月間予算がないため、今は動きません。ワークスペースオーナー（{admins}）が予算を設定すると使えます。",
    agentUnavailable: "現在は使えません。",
    budgetUntold:
      "今は返信できません。このエージェントを管理している人に知らせてください。",
    budgetAlert80:
      "このエージェントは今月の予算の80%に達したため、自発的な作業（ルーティン、見守り、会話への参加）を停止しました。人が依頼した作業は予算に達するまで続けます。翌月1日に再開し、それより前でもワークスペースオーナーが予算を上げると再開します。",
    budgetAlert100:
      "このエージェントは今月の予算に達したため、人が依頼した作業も停止しました。翌月1日に再開し、それより前でもワークスペースオーナーが予算を上げると再開します。",
    budgetAlert80Short:
      "このエージェントの自発的な作業（ルーティン、見守り、会話への参加）に使える今月の予算は少し残っていますが、モデルを1回呼び出すには足りないため、その作業を停止しました。人が依頼した作業は予算が足りる間は続けます。翌月1日に再開し、それより前でもワークスペースオーナーが予算を上げると再開します。",
    budgetAlert100Short:
      "このエージェントの今月の予算は少し残っていますが、モデルを1回呼び出すには足りないため、人が依頼した作業も停止しました。翌月1日に再開し、それより前でもワークスペースオーナーが予算を上げると再開します。",
    routineBudgetShort:
      "予算が足りず、ルーティン「{name}」を実行できませんでした。予算が使えるようになった後の回から再び実行します。ワークスペースオーナーが予算を上げると使えるようになります。",
    routineBudgetShortOnce:
      "予算が足りず、ルーティン「{name}」を実行できませんでした。1回だけの実行なので、もう実行されません。",
  },
  en: {
    budgetAccountUser:
      "The requester's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC)",
    budgetAccountTeam:
      "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the limit",
    budgetAccountAgent:
      "The agent's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the limit",
    unknownPriceTokens:
      "The cost can't be counted, so the model was not called: the requested model has no known price, or this budget had a call this month whose cost could not be counted. In the first case, switch to a model with a known price or ask a workspace owner. The second case lifts on the 1st of next month (UTC)",
    budgetAccountUserAndUnknownPrice:
      "The requester's monthly budget limit was reached, and either the model has no known price or this budget had a call this month whose cost could not be counted, so the model was not called. The budget limit and the second case lift on the 1st of next month (UTC). If the model has no known price, switch to one with a known price",
    budgetAccountTeamAndUnknownPrice:
      "The agent team's monthly budget limit was reached, and either the model has no known price or this budget had a call this month whose cost could not be counted, so the model was not called. The budget limit and the second case lift on the 1st of next month (UTC); a workspace owner can raise the budget limit sooner. If the model has no known price, switch to one with a known price or ask a workspace owner",
    budgetAccountAgentAndUnknownPrice:
      "The agent's monthly budget limit was reached, and either the model has no known price or this budget had a call this month whose cost could not be counted, so the model was not called. The budget limit and the second case lift on the 1st of next month (UTC); a workspace owner can raise the budget limit sooner. If the model has no known price, switch to one with a known price or ask a workspace owner",
    sessionLimitUnknownPrice:
      "The cost can't be counted, so the model was not called: the requested model has no known price for this call, or an earlier call in this task had a cost that could not be counted (in that case this task calls no further model). Start a new task on a model with a known price or ask a workspace owner",
    sessionLimitSpend:
      "With this call's expected usage, this session would reach its cost or token limit, so the model could not be called. It lifts when a workspace owner raises every limit reached (“Most one session may cost”, “Most tokens one session may use”, or both) under " +
      LIMITS.en,
    budgetReserve:
      "This agent has a little of this month's budget left, but too little for one call, so the model was not called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the monthly budget",
    budgetHeld:
      "Other work this agent is doing is holding what is left of its budget for this month, so the model could not be called. Try again once that work ends",
    budgetReserveUnasked:
      "This agent has a little of this month's budget left, but too little for one call, so I did not answer. Mention me and it is handled as a person's request. If that doesn't work either, ask a workspace owner to raise its monthly budget",
    budgetHeldUnasked:
      "Other work this agent is doing is holding what is left of its budget for this month, so I could not answer. Mention me and it is handled as a person's request. If that doesn't work either, ask a workspace owner to raise its monthly budget",
    agentBudgetZeroAdmin:
      "The monthly budget is $0, so this agent does not run for anyone. It runs as soon as you set one.",
    agentBudgetZeroAgentAdmin:
      "The monthly budget is $0, so this agent does not run for anyone. It runs once a workspace owner ({admins}) sets one.",
    agentBudgetZeroMember:
      "It has no monthly budget, so it does not run now. You can use it once a workspace owner ({admins}) sets one.",
    agentUnavailable: "Not available right now.",
    budgetUntold:
      "I can't answer right now. Please tell whoever manages this agent.",
    budgetAlert80:
      "This agent reached 80% of this month's budget, so its own work (routines, watched items, stepping into conversations) has stopped. Work people ask for goes on until it reaches the whole budget. Its own work starts again on the 1st of next month, or sooner if a workspace owner raises the budget.",
    budgetAlert100:
      "This agent reached this month's budget, so work people ask for has stopped too. It starts again on the 1st of next month, or sooner if a workspace owner raises the budget.",
    budgetAlert80Short:
      "This agent has a little of this month's budget left for its own work (routines, watched items, stepping into conversations), but too little for one model call, so that work has stopped. Work people ask for goes on while the budget allows it. Its own work starts again on the 1st of next month, or sooner if a workspace owner raises the budget.",
    budgetAlert100Short:
      "This agent has a little of this month's budget left, but too little for one model call, so work people ask for has stopped too. It starts again on the 1st of next month, or sooner if a workspace owner raises the budget.",
    routineBudgetShort:
      "The budget ran short, so a run of the routine '{name}' did not go through. It runs again once the budget has room, which it does when a workspace owner raises it.",
    routineBudgetShortOnce:
      "The budget ran short, so the routine '{name}' did not run. It was a one-time run, so it will not run again.",
  },
} as const;

/** What a session's record of such a call says to who may not see amounts. */
export const BUDGET_SHORT_EVENT_MESSAGE =
  AGENT_BUDGET_NOTICE_MESSAGES.en.budgetReserve;
/** And of one other calls held the budget from. */
export const BUDGET_HELD_EVENT_MESSAGE =
  AGENT_BUDGET_NOTICE_MESSAGES.en.budgetHeld;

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
  Record<
    AgentBudgetAlertLine,
    { reached: SlackNoticeMessage; short: SlackNoticeMessage }
  >
> = {
  80: { reached: "budgetAlert80", short: "budgetAlert80Short" },
  100: { reached: "budgetAlert100", short: "budgetAlert100Short" },
};

/**
 * What a thread is told of a call larger than what is left of the budget, or
 * of what other calls leave of it (`held`); `insider` false is a guest, a
 * channel shared with another organization and an asker nobody knows.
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
