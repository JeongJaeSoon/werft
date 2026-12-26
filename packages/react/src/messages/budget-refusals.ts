/** A budget account refusal's words in a session's events, per owner. */
export const budgetRefusalsKo = {
  "session.event.error.agentBudgetZero":
    "에이전트에 월 예산이 없어 모델을 부르지 않았습니다. 워크스페이스 어드민이 예산을 정하면 바로 쓸 수 있습니다.",
  "session.event.error.budgetAccountUser":
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(UTC)에 풀리며, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountTeam":
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(UTC)에 풀리며, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountAgent":
    "에이전트의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(UTC)에 풀리며, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountUserZoned":
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일({zone})에 풀리며, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountTeamZoned":
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일({zone})에 풀리며, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountAgentZoned":
    "에이전트의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일({zone})에 풀리며, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountUserDated":
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. {date}({zone})에 풀리며, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountTeamDated":
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. {date}({zone})에 풀리며, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountAgentDated":
    "에이전트의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. {date}({zone})에 풀리며, 그 전에는 워크스페이스 어드민이 한도를 올리면 풀립니다.",
  "session.event.error.budgetReserve":
    "이번 호출의 최대 예상 비용({cost})이 남은 예산({left})보다 커서 모델을 부르지 않았습니다. 이 에이전트의 월 예산을 올리면 이어서 쓸 수 있습니다.",
  "session.event.error.budgetShort":
    "이 에이전트의 이번 달 예산이 남아 있지만 한 번 부르기에는 모자라 모델을 부르지 않았습니다. 워크스페이스 어드민에게 월 예산을 올려 달라고 하세요.",
  "session.event.error.budgetHeld":
    "다른 작업이 이 에이전트의 이번 달 예산을 잡고 있어 모델을 부르지 못했습니다. 그 작업이 끝나면 다시 해 보세요.",
  "session.usage.budgetReserveAsk":
    "이번 호출의 최대 예상 비용({cost})이 남은 예산({left})보다 커서 모델을 부르지 않았습니다. 워크스페이스 어드민에게 월 예산을 올려 달라고 하세요.",
} as const;

export const budgetRefusalsEn: Record<keyof typeof budgetRefusalsKo, string> = {
  "session.event.error.agentBudgetZero":
    "The agent has no monthly budget, so the model was not called. It works as soon as a workspace admin sets one.",
  "session.event.error.budgetAccountUser":
    "The requester's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetAccountTeam":
    "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetAccountAgent":
    "The agent's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetAccountUserZoned":
    "The requester's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month ({zone}), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetAccountTeamZoned":
    "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month ({zone}), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetAccountAgentZoned":
    "The agent's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month ({zone}), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetAccountUserDated":
    "The requester's monthly budget limit was reached, so the model could not be called. It lifts on {date} ({zone}), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetAccountTeamDated":
    "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on {date} ({zone}), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetAccountAgentDated":
    "The agent's monthly budget limit was reached, so the model could not be called. It lifts on {date} ({zone}), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetReserve":
    "This call's highest expected cost ({cost}) is more than what is left of the budget ({left}), so the model was not called. Once this agent's monthly budget is raised, you can keep using it.",
  "session.event.error.budgetShort":
    "This agent has some of this month's budget left, but too little for one call, so the model was not called. Ask a workspace admin to raise its monthly budget.",
  "session.event.error.budgetHeld":
    "Other work is holding this agent's budget for this month, so the model could not be called. Try again once that work ends.",
  "session.usage.budgetReserveAsk":
    "This call's highest expected cost ({cost}) is more than what is left of the budget ({left}), so the model was not called. Ask a workspace admin to raise its monthly budget.",
};

export const budgetRefusalsJa: Record<keyof typeof budgetRefusalsKo, string> = {
  "session.event.error.agentBudgetZero":
    "エージェントに月間予算がないため、モデルを呼び出しませんでした。ワークスペースの管理者が予算を設定すると、すぐに使えます。",
  "session.event.error.budgetAccountUser":
    "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetAccountTeam":
    "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetAccountAgent":
    "エージェントの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetAccountUserZoned":
    "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（{zone}）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetAccountTeamZoned":
    "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（{zone}）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetAccountAgentZoned":
    "エージェントの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（{zone}）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetAccountUserDated":
    "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。{date}（{zone}）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetAccountTeamDated":
    "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。{date}（{zone}）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetAccountAgentDated":
    "エージェントの今月の予算上限に達したため、モデルを呼び出せませんでした。{date}（{zone}）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetReserve":
    "この呼び出しの最大見込み費用（{cost}）が予算の残り（{left}）より大きいため、モデルを呼び出しませんでした。このエージェントの月間予算を上げると、続けて使えます。",
  "session.event.error.budgetShort":
    "このエージェントの今月の予算は残っていますが、1回の呼び出しには足りないため、モデルを呼び出しませんでした。ワークスペースの管理者に月間予算を上げてもらってください。",
  "session.event.error.budgetHeld":
    "ほかの作業がこのエージェントの今月の予算を確保しているため、モデルを呼び出せませんでした。その作業が終わったら、もう一度お試しください。",
  "session.usage.budgetReserveAsk":
    "この呼び出しの最大見込み費用（{cost}）が予算の残り（{left}）より大きいため、モデルを呼び出しませんでした。ワークスペースの管理者に月間予算を上げてもらってください。",
};
