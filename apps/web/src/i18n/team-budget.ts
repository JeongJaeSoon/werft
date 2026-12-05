/** A team's monthly budget limit, on the team page of those who manage teams. */
export const teamBudgetKo = {
  "teamBudget.title": "월 예산 한도",
  "teamBudget.description":
    "이 팀 에이전트가 스스로 하는 작업(사람이나 API 키가 시키지 않은 작업)에 쓰는 한 달 한도입니다. 달은 UTC 기준으로 나눕니다. 그런 작업은 한도의 80%에 이르면 멈춥니다.",
  "teamBudget.state.label": "한도 상태",
  "teamBudget.state.none": "한도 없음",
  "teamBudget.state.cost": "비용 한도만",
  "teamBudget.state.tokens": "토큰 한도만",
  "teamBudget.state.both": "비용·토큰 한도",
  "teamBudget.noneWarning":
    "한도가 없어 이 팀 에이전트가 스스로 하는 작업은 실행되지 않습니다. 비용이나 토큰 한도를 하나 이상 정하면 실행됩니다.",
  "teamBudget.unlimited": "한도 없음",
  "teamBudget.cost.title": "월 비용 한도",
  "teamBudget.cost.hint":
    "USD로, 소수 여섯째 자리까지 적습니다. 비워 두면 비용에는 한도를 두지 않습니다.",
  "teamBudget.cost.label": "월 비용 한도 (USD)",
  "teamBudget.cost.unit": "USD",
  "teamBudget.cost.invalid":
    "0부터 {max}까지의 금액을 소수 여섯째 자리까지 적으세요.",
  "teamBudget.tokens.title": "월 토큰 한도",
  "teamBudget.tokens.hint": "비워 두면 토큰에는 한도를 두지 않습니다.",
  "teamBudget.tokens.label": "월 토큰 한도 (개)",
  "teamBudget.tokens.unit": "토큰",
  "teamBudget.tokens.invalid": "0부터 {max}까지의 정수를 적으세요.",
  "teamBudget.pending": "저장하지 않은 변경이 있습니다.",
  "teamBudget.clean": "저장하지 않은 변경이 없습니다.",
  "teamBudget.saved":
    "팀 월 예산 한도를 저장했습니다. 변경 기록(영수증)을 남겼습니다.",
  "teamBudget.unchanged": "한도가 이미 같은 값이라 바꾸지 않았습니다.",
  "teamBudget.conflict": "다른 곳에서 바뀌었습니다. 새 값을 불러왔습니다.",
} as const;

export const teamBudgetEn: Record<keyof typeof teamBudgetKo, string> = {
  "teamBudget.title": "Monthly budget limit",
  "teamBudget.description":
    "The monthly limit for the work this team's agents do on their own (work no person or API key asked for). Months are cut in UTC. Such work stops at 80% of the limit.",
  "teamBudget.state.label": "Limit",
  "teamBudget.state.none": "No limit",
  "teamBudget.state.cost": "Cost limit only",
  "teamBudget.state.tokens": "Token limit only",
  "teamBudget.state.both": "Cost and token limits",
  "teamBudget.noneWarning":
    "With no limit, the work this team's agents do on their own does not run. Set a cost or token limit and it runs.",
  "teamBudget.unlimited": "No limit",
  "teamBudget.cost.title": "Monthly cost limit",
  "teamBudget.cost.hint":
    "In USD, to six decimal places. Leave it empty for no limit on cost.",
  "teamBudget.cost.label": "Monthly cost limit (USD)",
  "teamBudget.cost.unit": "USD",
  "teamBudget.cost.invalid":
    "Enter an amount from 0 to {max}, to six decimal places.",
  "teamBudget.tokens.title": "Monthly token limit",
  "teamBudget.tokens.hint": "Leave it empty for no limit on tokens.",
  "teamBudget.tokens.label": "Monthly token limit",
  "teamBudget.tokens.unit": "tokens",
  "teamBudget.tokens.invalid": "Enter a whole number from 0 to {max}.",
  "teamBudget.pending": "You have unsaved changes.",
  "teamBudget.clean": "No unsaved changes.",
  "teamBudget.saved":
    "Saved the team's monthly budget limit. The change is on record in a receipt.",
  "teamBudget.unchanged":
    "The limit already had these values; nothing changed.",
  "teamBudget.conflict":
    "This was changed elsewhere. The new values are loaded.",
};

export const teamBudgetJa: Record<keyof typeof teamBudgetKo, string> = {
  "teamBudget.title": "月間予算上限",
  "teamBudget.description":
    "このチームのエージェントが自ら行う作業(人や API キーが頼んでいない作業)に使う月間の上限です。月は UTC で区切ります。そうした作業は上限の80%に達すると止まります。",
  "teamBudget.state.label": "上限の状態",
  "teamBudget.state.none": "上限なし",
  "teamBudget.state.cost": "費用の上限のみ",
  "teamBudget.state.tokens": "トークンの上限のみ",
  "teamBudget.state.both": "費用とトークンの上限",
  "teamBudget.noneWarning":
    "上限がないため、このチームのエージェントが自ら行う作業は実行されません。費用かトークンの上限を一つ以上決めると実行されます。",
  "teamBudget.unlimited": "上限なし",
  "teamBudget.cost.title": "月間費用上限",
  "teamBudget.cost.hint":
    "USD で、小数第6位まで入力します。空にすると費用には上限を設けません。",
  "teamBudget.cost.label": "月間費用上限 (USD)",
  "teamBudget.cost.unit": "USD",
  "teamBudget.cost.invalid":
    "0から{max}までの金額を小数第6位まで入力してください。",
  "teamBudget.tokens.title": "月間トークン上限",
  "teamBudget.tokens.hint": "空にするとトークンには上限を設けません。",
  "teamBudget.tokens.label": "月間トークン上限",
  "teamBudget.tokens.unit": "トークン",
  "teamBudget.tokens.invalid": "0から{max}までの整数を入力してください。",
  "teamBudget.pending": "保存していない変更があります。",
  "teamBudget.clean": "保存していない変更はありません。",
  "teamBudget.saved":
    "チームの月間予算上限を保存しました。変更は記録(レシート)に残りました。",
  "teamBudget.unchanged": "上限はすでに同じ値のため、変更していません。",
  "teamBudget.conflict": "別の場所で変更されました。新しい値を読み込みました。",
};
