/** An agent's monthly budget: its section on the agent page and the overview's share. */
export const agentBudgetKo = {
  "agentBudget.title": "월 예산",
  "agentBudget.description":
    "이 에이전트가 한 달에 쓸 돈입니다. 워크스페이스 어드민만 정합니다.",
  "agentBudget.note":
    "{percent}%를 쓰면 스스로 하는 일(루틴, 지켜보기, 끼어드는 대화)이 먼저 멈추고, 다 쓰면 다음 달 1일까지 모두 멈춥니다. 저장하면 바로 적용됩니다.",
  "agentBudget.state.label": "예산 상태",
  "agentBudget.state.ok": "여유 있음",
  "agentBudget.state.own": "스스로 하는 일 멈춤",
  "agentBudget.state.stop": "멈춤",
  "agentBudget.why.held":
    "쓴 금액에 진행 중인 호출이 잡아 둔 금액을 더하면 예산의 {percent}%에 닿아 멈췄습니다. 호출이 끝나 금액이 돌아오면 풀립니다.",
  "agentBudget.why.shortOwn":
    "남은 예산이 모델을 한 번 부르기에 모자라 스스로 하는 일을 멈췄습니다.",
  "agentBudget.why.shortStop":
    "남은 예산이 모델을 한 번 부르기에 모자라 멈췄습니다.",
  "agentBudget.spent": "이번 달 쓴 예산",
  "agentBudget.spent.period": "{month} · {next} 00:00 ({zone})에 다시 시작",
  "agentBudget.stop.ask":
    "워크스페이스 어드민에게 월 예산을 올려 달라고 하세요.",
  "agentBudget.spent.of": "{spent} / {limit}",
  "agentBudget.spent.meter": "이번 달 예산 사용률",
  "agentBudget.spent.reserved": "진행 중인 호출이 잡아 둔 금액 {amount}",
  "agentBudget.amount": "월 예산 (USD)",
  "agentBudget.amount.hint":
    "정하지 않으면 0이고, 0이면 누가 불러도 움직이지 않습니다.",
  "agentBudget.amount.invalid":
    "0부터 {max}까지의 금액을 적으세요. 센트는 두 자리까지 됩니다.",
  "agentBudget.toZero.title": "{agent}의 월 예산을 $0으로 바꿀까요?",
  "agentBudget.toZero.stops":
    "새 일을 시작하지 않습니다. 누가 불러도 같습니다.",
  "agentBudget.toZero.sessions":
    "지금 열린 세션 {count}개도 다음 모델 호출부터 멈춥니다.",
  "agentBudget.toZero.back": "예산을 올리면 다시 움직입니다.",
  "agentBudget.toZero.confirm": "$0으로 바꾸기",
  "agentBudget.saved":
    "월 예산을 저장했습니다. 변경 기록(영수증)을 남겼습니다.",
  "agentBudget.unchanged": "예산이 이미 같은 값이라 바꾸지 않았습니다.",
  "agentBudget.conflict": "다른 곳에서 바뀌었습니다. 새 값을 불러왔습니다.",
  "agentBudget.ofMonth": "이번 달 예산의 {percent}%",
} as const;

export const agentBudgetEn: Record<keyof typeof agentBudgetKo, string> = {
  "agentBudget.title": "Monthly budget",
  "agentBudget.description":
    "What this agent may spend in a month. Only workspace admins set it.",
  "agentBudget.note":
    "At {percent}% the agent's own work (routines, watched items, stepping into a conversation) stops first. Once the budget is used up, everything stops until the 1st of next month. A saved value applies at once.",
  "agentBudget.state.label": "Budget",
  "agentBudget.state.ok": "Within budget",
  "agentBudget.state.own": "Own work stopped",
  "agentBudget.state.stop": "Stopped",
  "agentBudget.why.held":
    "Stopped because what is spent and what running calls hold together reach {percent}% of the budget. It lifts when a call ends and gives back what it did not use.",
  "agentBudget.why.shortOwn":
    "The agent's own work has stopped: what is left of the budget is not enough for one model call.",
  "agentBudget.why.shortStop":
    "Stopped: what is left of the budget is not enough for one model call.",
  "agentBudget.spent": "Budget used this month",
  "agentBudget.spent.period": "{month} · starts again {next}, 00:00 ({zone})",
  "agentBudget.stop.ask": "Ask a workspace admin to raise its monthly budget.",
  "agentBudget.spent.of": "{spent} / {limit}",
  "agentBudget.spent.meter": "Share of this month's budget used",
  "agentBudget.spent.reserved": "{amount} held by running calls",
  "agentBudget.amount": "Monthly budget (USD)",
  "agentBudget.amount.hint":
    "Unless set it is 0, and at 0 the agent does not run for anyone.",
  "agentBudget.amount.invalid":
    "Enter an amount from 0 to {max}, with up to two decimals.",
  "agentBudget.toZero.title": "Set the monthly budget of {agent} to $0?",
  "agentBudget.toZero.stops": "It starts nothing new, whoever calls it.",
  "agentBudget.toZero.sessions":
    "Open sessions ({count}) also stop at their next model call.",
  "agentBudget.toZero.back": "It runs again once the budget is raised.",
  "agentBudget.toZero.confirm": "Set to $0",
  "agentBudget.saved":
    "Saved the monthly budget. The change is on record in a receipt.",
  "agentBudget.unchanged":
    "The budget already had this value. Nothing changed.",
  "agentBudget.conflict":
    "This was changed elsewhere. The new value is loaded.",
  "agentBudget.ofMonth": "{percent}% of this month's budget",
};

export const agentBudgetJa: Record<keyof typeof agentBudgetKo, string> = {
  "agentBudget.title": "月間予算",
  "agentBudget.description":
    "このエージェントが1か月に使える金額です。設定できるのはワークスペースの管理者だけです。",
  "agentBudget.note":
    "{percent}%に達すると自発的な作業（ルーティン、見守り、会話への参加）が先に止まり、使い切ると翌月1日まですべて止まります。保存するとすぐに適用されます。",
  "agentBudget.state.label": "予算の状態",
  "agentBudget.state.ok": "余裕あり",
  "agentBudget.state.own": "自発的な作業を停止",
  "agentBudget.state.stop": "停止",
  "agentBudget.why.held":
    "使った金額に実行中の呼び出しが確保した金額を加えると予算の{percent}%に達するため、停止しています。呼び出しが終わって金額が戻ると再開します。",
  "agentBudget.why.shortOwn":
    "残りの予算がモデルを1回呼び出すには足りないため、自発的な作業を停止しています。",
  "agentBudget.why.shortStop":
    "残りの予算がモデルを1回呼び出すには足りないため、停止しています。",
  "agentBudget.spent": "今月使った予算",
  "agentBudget.spent.period": "{month} · {next} 00:00 ({zone}) に再開",
  "agentBudget.stop.ask":
    "ワークスペースの管理者に月間予算を上げてもらってください。",
  "agentBudget.spent.of": "{spent} / {limit}",
  "agentBudget.spent.meter": "今月の予算使用率",
  "agentBudget.spent.reserved": "実行中の呼び出しが確保した金額 {amount}",
  "agentBudget.amount": "月間予算 (USD)",
  "agentBudget.amount.hint":
    "設定しなければ0です。0の間は、誰が呼び出しても動きません。",
  "agentBudget.amount.invalid":
    "0から{max}までの金額を小数点以下2桁までで入力してください。",
  "agentBudget.toZero.title": "{agent} の月間予算を$0にしますか？",
  "agentBudget.toZero.stops": "誰が呼び出しても、新しい作業を始めません。",
  "agentBudget.toZero.sessions":
    "開いているセッション{count}件も、次のモデル呼び出しから止まります。",
  "agentBudget.toZero.back": "予算を上げると再び動きます。",
  "agentBudget.toZero.confirm": "$0にする",
  "agentBudget.saved":
    "月間予算を保存しました。変更は記録(レシート)に残りました。",
  "agentBudget.unchanged": "予算はすでに同じ値のため、変更していません。",
  "agentBudget.conflict":
    "別の場所で変更されました。新しい値を読み込みました。",
  "agentBudget.ofMonth": "今月の予算の{percent}%",
};
