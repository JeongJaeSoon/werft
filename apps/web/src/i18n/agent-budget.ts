/** An agent's monthly budget: its section on the agent page and the overview's share. */
export const agentBudgetKo = {
  "agentBudget.title": "월 예산",
  "agentBudget.note": "다 쓰면 다음 달 1일까지 모든 일이 멈춥니다.",
  "agentBudget.state.label": "예산 상태",
  "agentBudget.state.ok": "여유 있음",
  "agentBudget.state.near": "80% 이상 씀",
  "agentBudget.state.stop": "멈춤",
  "agentBudget.why.held":
    "쓴 금액에, 끝났지만 비용을 아직 모르는 호출이 잡아 둔 금액을 더하면 예산을 다 써서 멈췄습니다. 비용이 확인되어 금액이 돌아오면 풀립니다.",
  "agentBudget.why.held.row":
    "비용을 아직 모르는 호출이 남은 예산을 모두 잡아 두어 멈췄습니다.",
  "agentBudget.why.shortStop":
    "남은 예산이 모델을 한 번 부르기에 모자라 멈췄습니다.",
  "agentBudget.spent": "이번 달 사용한 예산",
  "agentBudget.spent.period": "{month} · {next} 00:00 ({zone})에 다시 시작",
  "agentBudget.stop.ask": "워크스페이스 오너에게 월 예산을 올려 달라고 하세요.",
  "agentBudget.spent.of": "{spent} / {limit}",
  "agentBudget.spent.meter": "이번 달 예산 사용률",
  "agentBudget.spent.reserved": "진행 중인 호출이 잡아 둔 금액 {amount}",
  "agentBudget.amount": "월 예산 (USD)",
  "agentBudget.amount.hint": "0이면 누가 불러도 움직이지 않습니다.",
  "agentBudget.amount.invalid":
    "0부터 {max}까지의 금액을 적으세요. 센트는 두 자리까지 됩니다.",
  "agentBudget.amount.small":
    "이 금액으로는 한 번도 부르지 못할 수 있습니다(한 번에 최대 약 {amount}).",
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
  "agentBudget.note":
    "Once the budget is used up, all work stops until the 1st of next month.",
  "agentBudget.state.label": "Budget",
  "agentBudget.state.ok": "Within budget",
  "agentBudget.state.near": "80% or more used",
  "agentBudget.state.stop": "Stopped",
  "agentBudget.why.held":
    "Stopped because what is spent and what calls that ended at a cost not known yet hold together use up the budget. It lifts when that cost is known and the rest comes back.",
  "agentBudget.why.held.row":
    "Stopped: calls at a cost not known yet hold the rest of the budget.",
  "agentBudget.why.shortStop":
    "Stopped: what is left of the budget is not enough for one model call.",
  "agentBudget.spent": "Used this month",
  "agentBudget.spent.period": "{month} · starts again {next}, 00:00 ({zone})",
  "agentBudget.stop.ask": "Ask a workspace owner to raise its monthly budget.",
  "agentBudget.spent.of": "{spent} / {limit}",
  "agentBudget.spent.meter": "Share of this month's budget used",
  "agentBudget.spent.reserved": "{amount} held by running calls",
  "agentBudget.amount": "Monthly budget (USD)",
  "agentBudget.amount.hint": "At 0 the agent does not run for anyone.",
  "agentBudget.amount.invalid":
    "Enter an amount from 0 to {max}, with up to two decimals.",
  "agentBudget.amount.small":
    "This may not cover even one call (up to about {amount} each).",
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
  "agentBudget.note": "使い切ると、翌月1日まですべての作業が止まります。",
  "agentBudget.state.label": "予算の状態",
  "agentBudget.state.ok": "余裕あり",
  "agentBudget.state.near": "80%以上を使用",
  "agentBudget.state.stop": "停止",
  "agentBudget.why.held":
    "使った金額に、終わったものの費用がまだ分からない呼び出しが確保した金額を加えると予算を使い切るため、停止しています。費用が確認されて金額が戻ると再開します。",
  "agentBudget.why.held.row":
    "費用がまだ分からない呼び出しが残りの予算を確保しているため、停止しています。",
  "agentBudget.why.shortStop":
    "残りの予算がモデルを1回呼び出すには足りないため、停止しています。",
  "agentBudget.spent": "今月の使用額",
  "agentBudget.spent.period": "{month} · {next} 00:00 ({zone}) に再開",
  "agentBudget.stop.ask":
    "ワークスペースオーナーに月間予算を上げてもらってください。",
  "agentBudget.spent.of": "{spent} / {limit}",
  "agentBudget.spent.meter": "今月の予算使用率",
  "agentBudget.spent.reserved": "実行中の呼び出しが確保した金額 {amount}",
  "agentBudget.amount": "月間予算 (USD)",
  "agentBudget.amount.hint": "0の間は、誰が呼び出しても動きません。",
  "agentBudget.amount.invalid":
    "0から{max}までの金額を小数点以下2桁までで入力してください。",
  "agentBudget.amount.small":
    "この金額では1回も呼び出せないことがあります(1回で最大約{amount})。",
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
