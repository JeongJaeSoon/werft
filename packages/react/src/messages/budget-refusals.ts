/** A budget account refusal's words in a session's events, per owner. */
export const budgetRefusalsKo = {
  "session.event.error.agentBudgetZero":
    "에이전트에 월 예산이 없어 모델을 부르지 않았습니다. 워크스페이스 오너가 예산을 정하면 바로 쓸 수 있습니다.",
  "session.event.error.budgetAccountUser":
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(UTC)에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountTeam":
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(UTC)에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountAgent":
    "에이전트의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(UTC)에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountUserZoned":
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일({zone})에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountTeamZoned":
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일({zone})에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountAgentZoned":
    "에이전트의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일({zone})에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountUserDated":
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. {date}({zone})에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountTeamDated":
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. {date}({zone})에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountAgentDated":
    "에이전트의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. {date}({zone})에 풀리며, 그 전에는 워크스페이스 오너가 한도를 올리면 풀립니다.",
  "session.event.error.budgetShort":
    "이 에이전트의 이번 달 예산이 조금 남아 있지만 한 번 부르기에는 모자라 모델을 부르지 않았습니다. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 오너가 월 예산을 올리면 풀립니다.",
  "session.event.error.budgetShortZoned":
    "이 에이전트의 이번 달 예산이 조금 남아 있지만 한 번 부르기에는 모자라 모델을 부르지 않았습니다. 다음 달 1일({zone})에 풀리고, 그 전에는 워크스페이스 오너가 월 예산을 올리면 풀립니다.",
  "session.event.error.budgetShortDated":
    "이 에이전트의 이번 달 예산이 조금 남아 있지만 한 번 부르기에는 모자라 모델을 부르지 않았습니다. {date}({zone})에 풀리고, 그 전에는 워크스페이스 오너가 월 예산을 올리면 풀립니다.",
  "session.event.error.budgetHeld":
    "이 에이전트가 하고 있는 다른 일이 이번 달 남은 예산을 잡아 두고 있어 모델을 부르지 못했습니다. 그 일이 끝난 뒤 다시 시도하세요.",
  "session.event.error.budgetReserve":
    "이번 달 예산에서 쓴 금액과 진행 중인 호출이 잡아 둔 금액을 빼면 {left} 남았습니다. 이번 호출의 최대 예상 비용({cost})이 그보다 커서 모델을 부르지 않았습니다. 이 에이전트의 월 예산을 올리면 이어서 쓸 수 있습니다.",
  "session.usage.budgetReserveAsk":
    "이번 달 예산에서 쓴 금액과 진행 중인 호출이 잡아 둔 금액을 빼면 {left} 남았습니다. 이번 호출의 최대 예상 비용({cost})이 그보다 커서 모델을 부르지 않았습니다. 워크스페이스 오너에게 월 예산을 올려 달라고 하세요.",
} as const;

export const budgetRefusalsEn: Record<keyof typeof budgetRefusalsKo, string> = {
  "session.event.error.agentBudgetZero":
    "The agent has no monthly budget, so the model was not called. It works as soon as a workspace owner sets one.",
  "session.event.error.budgetAccountUser":
    "The requester's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the limit.",
  "session.event.error.budgetAccountTeam":
    "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the limit.",
  "session.event.error.budgetAccountAgent":
    "The agent's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the limit.",
  "session.event.error.budgetAccountUserZoned":
    "The requester's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month ({zone}), or sooner when a workspace owner raises the limit.",
  "session.event.error.budgetAccountTeamZoned":
    "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month ({zone}), or sooner when a workspace owner raises the limit.",
  "session.event.error.budgetAccountAgentZoned":
    "The agent's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month ({zone}), or sooner when a workspace owner raises the limit.",
  "session.event.error.budgetAccountUserDated":
    "The requester's monthly budget limit was reached, so the model could not be called. It lifts on {date} ({zone}), or sooner when a workspace owner raises the limit.",
  "session.event.error.budgetAccountTeamDated":
    "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on {date} ({zone}), or sooner when a workspace owner raises the limit.",
  "session.event.error.budgetAccountAgentDated":
    "The agent's monthly budget limit was reached, so the model could not be called. It lifts on {date} ({zone}), or sooner when a workspace owner raises the limit.",
  "session.event.error.budgetShort":
    "This agent has a little of this month's budget left, but too little for one call, so the model was not called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the monthly budget.",
  "session.event.error.budgetShortZoned":
    "This agent has a little of this month's budget left, but too little for one call, so the model was not called. It lifts on the 1st of next month ({zone}), or sooner when a workspace owner raises the monthly budget.",
  "session.event.error.budgetShortDated":
    "This agent has a little of this month's budget left, but too little for one call, so the model was not called. It lifts on {date} ({zone}), or sooner when a workspace owner raises the monthly budget.",
  "session.event.error.budgetHeld":
    "Other work this agent is doing is holding what is left of its budget for this month, so the model could not be called. Try again once that work ends.",
  "session.event.error.budgetReserve":
    "After what is spent and what running calls hold, {left} of this month's budget is left. This call's highest expected cost ({cost}) is more than that, so the model was not called. Once this agent's monthly budget is raised, you can keep using it.",
  "session.usage.budgetReserveAsk":
    "After what is spent and what running calls hold, {left} of this month's budget is left. This call's highest expected cost ({cost}) is more than that, so the model was not called. Ask a workspace owner to raise its monthly budget.",
};

export const budgetRefusalsJa: Record<keyof typeof budgetRefusalsKo, string> = {
  "session.event.error.agentBudgetZero":
    "エージェントに月間予算がないため、モデルを呼び出しませんでした。ワークスペースオーナーが予算を設定すると、すぐに使えます。",
  "session.event.error.budgetAccountUser":
    "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
  "session.event.error.budgetAccountTeam":
    "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
  "session.event.error.budgetAccountAgent":
    "エージェントの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
  "session.event.error.budgetAccountUserZoned":
    "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（{zone}）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
  "session.event.error.budgetAccountTeamZoned":
    "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（{zone}）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
  "session.event.error.budgetAccountAgentZoned":
    "エージェントの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（{zone}）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
  "session.event.error.budgetAccountUserDated":
    "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。{date}（{zone}）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
  "session.event.error.budgetAccountTeamDated":
    "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。{date}（{zone}）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
  "session.event.error.budgetAccountAgentDated":
    "エージェントの今月の予算上限に達したため、モデルを呼び出せませんでした。{date}（{zone}）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください。",
  "session.event.error.budgetShort":
    "このエージェントの今月の予算は少し残っていますが、1回の呼び出しには足りないため、モデルを呼び出しませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースオーナーに月間予算を上げてもらってください。",
  "session.event.error.budgetShortZoned":
    "このエージェントの今月の予算は少し残っていますが、1回の呼び出しには足りないため、モデルを呼び出しませんでした。来月1日（{zone}）に解除されます。それより前に使うには、ワークスペースオーナーに月間予算を上げてもらってください。",
  "session.event.error.budgetShortDated":
    "このエージェントの今月の予算は少し残っていますが、1回の呼び出しには足りないため、モデルを呼び出しませんでした。{date}（{zone}）に解除されます。それより前に使うには、ワークスペースオーナーに月間予算を上げてもらってください。",
  "session.event.error.budgetHeld":
    "このエージェントが進めているほかの作業が今月の残りの予算を確保しているため、モデルを呼び出せませんでした。その作業が終わってから、もう一度お試しください。",
  "session.event.error.budgetReserve":
    "今月の予算から、使った金額と実行中の呼び出しが確保した金額を引くと、残りは{left}です。この呼び出しの最大見込み費用（{cost}）のほうが大きいため、モデルを呼び出しませんでした。このエージェントの月間予算を上げると、続けて使えます。",
  "session.usage.budgetReserveAsk":
    "今月の予算から、使った金額と実行中の呼び出しが確保した金額を引くと、残りは{left}です。この呼び出しの最大見込み費用（{cost}）のほうが大きいため、モデルを呼び出しませんでした。ワークスペースオーナーに月間予算を上げてもらってください。",
};
