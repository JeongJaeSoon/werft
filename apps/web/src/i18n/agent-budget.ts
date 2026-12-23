/** An agent's monthly budget: its section on the agent page and the overview's share. */
export const agentBudgetKo = {
  "agentBudget.title": "월 예산",
  "agentBudget.description":
    "이 에이전트가 한 달에 쓸 돈과 토큰입니다. 워크스페이스 어드민이 정하고, 에이전트 관리자는 봅니다.",
  "agentBudget.none":
    "월 예산이 없어 스스로 하는 일은 꺼져 있습니다. 워크스페이스 어드민이 정하면 켜집니다.",
  "agentBudget.note":
    "{percent}%를 쓰면 스스로 하는 일(루틴, 지켜보는 일, 끼어드는 대화)이 먼저 멈추고, 다 쓰면 사람이 시킨 일도 다음 모델 호출부터 멈춥니다. 저장한 값은 다음 모델 호출부터 쓰입니다.",
  "agentBudget.state.label": "예산 상태",
  "agentBudget.state.ok": "여유 있음",
  "agentBudget.state.own": "스스로 하는 일 멈춤",
  "agentBudget.state.stop": "멈춤",
  "agentBudget.state.none": "예산 없음",
  "agentBudget.spent.cost": "이번 달 쓴 돈",
  "agentBudget.spent.tokens": "이번 달 쓴 토큰",
  "agentBudget.spent.period": "{month} · {next} 00:00 ({zone})에 다시 시작",
  "agentBudget.spent.tokensHint":
    "과금 없는 세션은 돈을 0으로 세고 토큰만 셉니다.",
  "agentBudget.stop.ask":
    "에이전트 관리자에게 월 예산을 올려 달라고 하세요.",
  "agentBudget.stop.raise": "월 예산 올리기",
  "agentBudget.spent.of": "{spent} / {limit}",
  "agentBudget.spent.meter": "{part} 예산 사용률",
  "agentBudget.spent.reserved": "진행 중인 호출이 잡아 둔 {amount} 포함",
  "agentBudget.notSet": "정하지 않음",
  "agentBudget.tokensUnit": "토큰",
  "agentBudget.cost.title": "월 비용 예산 (USD)",
  "agentBudget.cost.hint": "비워 두면 돈으로는 막지 않습니다.",
  "agentBudget.cost.invalid":
    "0부터 {max}까지의 금액을 소수 여섯째 자리까지 적으세요.",
  "agentBudget.tokens.title": "월 토큰 예산",
  "agentBudget.tokens.hint": "비워 두면 토큰으로는 막지 않습니다.",
  "agentBudget.tokens.invalid": "0부터 {max}까지의 정수를 적으세요.",
  "agentBudget.pending": "저장하지 않은 변경이 있습니다.",
  "agentBudget.clean": "저장하지 않은 변경이 없습니다.",
  "agentBudget.saved":
    "월 예산을 저장했습니다. 변경 기록(영수증)을 남겼습니다.",
  "agentBudget.unchanged": "예산이 이미 같은 값이라 바꾸지 않았습니다.",
  "agentBudget.conflict": "다른 곳에서 바뀌었습니다. 새 값을 불러왔습니다.",
  "agentBudget.ofMonth": "이번 달 예산의 {percent}%",
} as const;

export const agentBudgetEn: Record<keyof typeof agentBudgetKo, string> = {
  "agentBudget.title": "Monthly budget",
  "agentBudget.description":
    "What this agent may spend in a month, in money and tokens. A workspace admin sets it; the agent's admins can see it.",
  "agentBudget.none":
    "With no monthly budget, this agent's own work is off. It turns on once a workspace admin sets one.",
  "agentBudget.note":
    "At {percent}% the agent's own work (routines, watched items, stepping into a conversation) stops first; once the budget is used up, work people asked for stops too, from the next model call. A saved value applies from the next model call.",
  "agentBudget.state.label": "Budget",
  "agentBudget.state.ok": "Within budget",
  "agentBudget.state.own": "Own work stopped",
  "agentBudget.state.stop": "Stopped",
  "agentBudget.state.none": "No budget",
  "agentBudget.spent.cost": "Spent this month",
  "agentBudget.spent.tokens": "Tokens this month",
  "agentBudget.spent.period": "{month} · starts again {next}, 00:00 ({zone})",
  "agentBudget.spent.tokensHint":
    "A no-charge session counts no money, only tokens.",
  "agentBudget.stop.ask": "Ask the agent's admin to raise its monthly budget.",
  "agentBudget.stop.raise": "Raise the monthly budget",
  "agentBudget.spent.of": "{spent} / {limit}",
  "agentBudget.spent.meter": "{part}: share of the budget",
  "agentBudget.spent.reserved": "Includes {amount} held by running calls",
  "agentBudget.notSet": "Not set",
  "agentBudget.tokensUnit": "tokens",
  "agentBudget.cost.title": "Monthly cost budget (USD)",
  "agentBudget.cost.hint": "Left empty, money stops nothing.",
  "agentBudget.cost.invalid":
    "Enter an amount from 0 to {max}, to six decimal places.",
  "agentBudget.tokens.title": "Monthly token budget",
  "agentBudget.tokens.hint": "Left empty, tokens stop nothing.",
  "agentBudget.tokens.invalid": "Enter a whole number from 0 to {max}.",
  "agentBudget.pending": "You have unsaved changes.",
  "agentBudget.clean": "No unsaved changes.",
  "agentBudget.saved":
    "Saved the monthly budget. The change is on record in a receipt.",
  "agentBudget.unchanged":
    "The budget already had these values; nothing changed.",
  "agentBudget.conflict":
    "This was changed elsewhere. The new values are loaded.",
  "agentBudget.ofMonth": "{percent}% of this month's budget",
};

export const agentBudgetJa: Record<keyof typeof agentBudgetKo, string> = {
  "agentBudget.title": "月間予算",
  "agentBudget.description":
    "このエージェントが1か月に使える金額とトークンです。ワークスペースの管理者が設定し、エージェント管理者は閲覧できます。",
  "agentBudget.none":
    "月間予算がないため、自発的な作業はオフです。ワークスペースの管理者が設定するとオンになります。",
  "agentBudget.note":
    "{percent}%に達すると自発的な作業(ルーティン、見守り、会話への参加)が先に止まり、使い切ると人が依頼した作業も次のモデル呼び出しから止まります。保存した値は次のモデル呼び出しから適用されます。",
  "agentBudget.state.label": "予算の状態",
  "agentBudget.state.ok": "余裕あり",
  "agentBudget.state.own": "自発的な作業を停止",
  "agentBudget.state.stop": "停止",
  "agentBudget.state.none": "予算なし",
  "agentBudget.spent.cost": "今月の使用額",
  "agentBudget.spent.tokens": "今月の使用トークン",
  "agentBudget.spent.period": "{month} · {next} 00:00 ({zone}) に再開",
  "agentBudget.spent.tokensHint":
    "課金のないセッションは金額を0として数え、トークンのみ数えます。",
  "agentBudget.stop.ask":
    "エージェントの管理者に月間予算を上げてもらってください。",
  "agentBudget.stop.raise": "月間予算を上げる",
  "agentBudget.spent.of": "{spent} / {limit}",
  "agentBudget.spent.meter": "{part}の予算使用率",
  "agentBudget.spent.reserved":
    "実行中の呼び出しが確保した {amount} を含みます",
  "agentBudget.notSet": "未設定",
  "agentBudget.tokensUnit": "トークン",
  "agentBudget.cost.title": "月間費用予算 (USD)",
  "agentBudget.cost.hint": "空欄の場合、金額では止めません。",
  "agentBudget.cost.invalid":
    "0から{max}までの金額を小数第6位まで入力してください。",
  "agentBudget.tokens.title": "月間トークン予算",
  "agentBudget.tokens.hint": "空欄の場合、トークンでは止めません。",
  "agentBudget.tokens.invalid": "0から{max}までの整数を入力してください。",
  "agentBudget.pending": "保存していない変更があります。",
  "agentBudget.clean": "保存していない変更はありません。",
  "agentBudget.saved":
    "月間予算を保存しました。変更は記録(レシート)に残りました。",
  "agentBudget.unchanged": "予算はすでに同じ値のため、変更していません。",
  "agentBudget.conflict":
    "別の場所で変更されました。新しい値を読み込みました。",
  "agentBudget.ofMonth": "今月の予算の{percent}%",
};
