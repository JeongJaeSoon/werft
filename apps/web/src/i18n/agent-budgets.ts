/** Every agent's monthly budget: the usage screen's last tab. */
export const agentBudgetsKo = {
  "agentBudgets.intro":
    "예산은 에이전트마다 달러로 정합니다. 정하지 않으면 0이고, 0이면 누가 불러도 움직이지 않습니다. {percent}%를 쓰면 스스로 하는 일이 먼저 멈추고, 다 쓰면 모두 멈췄다가 다음 달 1일에 다시 시작합니다.",
  "agentBudgets.title": "에이전트의 월 예산",
  "agentBudgets.month": "{month} · {day}일째",
  "agentBudgets.agent": "에이전트",
  "agentBudgets.team": "팀",
  "agentBudgets.budget": "예산",
  "agentBudgets.spent": "쓴 예산",
  "agentBudgets.share": "쓴 정도",
  "agentBudgets.state": "상태",
  "agentBudgets.runsOut": "이 속도면 다 쓰는 날",
  "agentBudgets.runsOut.short": "다 쓰는 날 {date}",
  "agentBudgets.runsOut.never": "이번 달 안에는 다 쓰지 않음",
  "agentBudgets.runsOut.spent": "다 씀",
  "agentBudgets.empty": "에이전트가 없습니다.",
  "agentBudgets.showAll": "모두 보기 ({count})",
  "agentBudgets.note":
    "예산은 워크스페이스 어드민이 에이전트의 예산에서 정합니다. 팀에는 예산이 없습니다.",
} as const;

export const agentBudgetsEn: Record<keyof typeof agentBudgetsKo, string> = {
  "agentBudgets.intro":
    "A budget is set per agent, in US dollars. Unless set it is 0, and at 0 the agent does not run for anyone. At {percent}% its own work stops first; once used up, everything stops until the 1st of next month.",
  "agentBudgets.title": "Monthly agent budgets",
  "agentBudgets.month": "{month} · day {day}",
  "agentBudgets.agent": "Agent",
  "agentBudgets.team": "Team",
  "agentBudgets.budget": "Budget",
  "agentBudgets.spent": "Used",
  "agentBudgets.share": "Share used",
  "agentBudgets.state": "Status",
  "agentBudgets.runsOut": "Runs out at this pace",
  "agentBudgets.runsOut.short": "Runs out {date}",
  "agentBudgets.runsOut.never": "Not within this month",
  "agentBudgets.runsOut.spent": "Used up",
  "agentBudgets.empty": "There are no agents.",
  "agentBudgets.showAll": "Show all ({count})",
  "agentBudgets.note":
    "A workspace admin sets the budget on the agent's Budget page. Teams have no budget.",
};

export const agentBudgetsJa: Record<keyof typeof agentBudgetsKo, string> = {
  "agentBudgets.intro":
    "予算はエージェントごとに米ドルで設定します。設定しなければ0で、0の間は誰が呼び出しても動きません。{percent}%に達すると自発的な作業が先に止まり、使い切るとすべて止まって翌月1日に再開します。",
  "agentBudgets.title": "エージェントの月間予算",
  "agentBudgets.month": "{month} · {day}日目",
  "agentBudgets.agent": "エージェント",
  "agentBudgets.team": "チーム",
  "agentBudgets.budget": "予算",
  "agentBudgets.spent": "使った予算",
  "agentBudgets.share": "使用率",
  "agentBudgets.state": "状態",
  "agentBudgets.runsOut": "このペースで使い切る日",
  "agentBudgets.runsOut.short": "使い切る日 {date}",
  "agentBudgets.runsOut.never": "今月中は使い切らない",
  "agentBudgets.runsOut.spent": "使い切り",
  "agentBudgets.empty": "エージェントはありません。",
  "agentBudgets.showAll": "すべて表示（{count}）",
  "agentBudgets.note":
    "予算はワークスペースの管理者がエージェントの予算で決めます。チームには予算がありません。",
};
