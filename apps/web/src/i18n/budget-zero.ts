/** An agent with a monthly budget of 0, wherever someone would use it, and the words a budget's spending goes by. */
export const budgetZeroKo = {
  "budgetZero.admin":
    "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 예산을 정하면 바로 움직입니다.",
  "budgetZero.agentAdmin":
    "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 워크스페이스 어드민({admins})이 예산을 정하면 움직입니다.",
  "budgetZero.member":
    "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 어드민({admins})이 예산을 정하면 쓸 수 있습니다.",
  "budgetZero.moreAdmins": "{names} 외 {count}명",
  "budgetZero.set": "월 예산 정하기",
  "budgetZero.change": "예산 바꾸기",
  "budgetZero.view": "예산 보기",
  "budgetZero.newSession": "월 예산이 없어 새 세션을 시작할 수 없습니다.",
  "budgetZero.composer": "예산이 정해지면 글을 보낼 수 있습니다.",
  "budgetZero.session":
    "이 에이전트의 월 예산이 없어 세션이 멈췄습니다. 예산이 정해지면 이어서 쓸 수 있습니다.",
  "budgetZero.state": "예산을 기다리는 중",
  "budgetZero.filter": "예산",
  "budgetZero.filterAll": "모든 예산",
  "budgetZero.filterZero": "예산 0 ({count})",
  "budgetZero.filterEmpty": "예산이 0인 에이전트가 없습니다.",
  "budgetSpend.billed": "청구된 비용",
  "budgetSpend.converted": "환산한 비용",
  "budgetSpend.convertedNote":
    "환산한 비용은 청구되지 않는 연결(구독, 사내)에서 쓴 것을 모델 정가로 셈한 값입니다. 실제로 돈이 더 나가지는 않지만 예산에서는 함께 뺍니다.",
  "budgetSpend.unpriced": "단가가 없어 예산에서 빠지지 않습니다",
  "budgetSpend.setRates": "단가 적기",
  "agents.flow.budgetZero":
    "0이면 누가 불러도 움직이지 않습니다. 나중에 설정에서 정해도 됩니다.",
  "agents.flow.budgetSome":
    "80%를 쓰면 스스로 하는 일이, 다 쓰면 모두 다음 달 1일까지 멈춥니다.",
  "agents.flow.budgetByAdmin":
    "예산은 워크스페이스 어드민만 정합니다. 만든 뒤 어드민이 예산을 정해야 움직입니다.",
} as const;

export const budgetZeroEn: Record<keyof typeof budgetZeroKo, string> = {
  "budgetZero.admin":
    "The monthly budget is $0, so this agent does not run for anyone. It runs as soon as you set one.",
  "budgetZero.agentAdmin":
    "The monthly budget is $0, so this agent does not run for anyone. It runs once a workspace admin ({admins}) sets one.",
  "budgetZero.member":
    "It has no monthly budget, so it does not run now. You can use it once a workspace admin ({admins}) sets one.",
  "budgetZero.moreAdmins": "{names} +{count}",
  "budgetZero.set": "Set a budget",
  "budgetZero.change": "Change the budget",
  "budgetZero.view": "View the budget",
  "budgetZero.newSession":
    "It has no monthly budget, so no new session can start.",
  "budgetZero.composer": "You can write once a budget is set.",
  "budgetZero.session":
    "This agent has no monthly budget, so the session stopped. You can go on once one is set.",
  "budgetZero.state": "Waiting for a budget",
  "budgetZero.filter": "Budget",
  "budgetZero.filterAll": "Any budget",
  "budgetZero.filterZero": "Budget 0 ({count})",
  "budgetZero.filterEmpty": "No agent has a budget of 0.",
  "budgetSpend.billed": "Billed",
  "budgetSpend.converted": "Converted",
  "budgetSpend.convertedNote":
    "Converted is what connections nobody is billed for (a subscription, in-house) would cost at list price. No extra money is spent, but it comes out of the same budget.",
  "budgetSpend.unpriced": "No price, so it does not come out of any budget",
  "budgetSpend.setRates": "Enter a price",
  "agents.flow.budgetZero":
    "At 0 it does not run for anyone. You can set it later in its settings.",
  "agents.flow.budgetSome":
    "At 80% its own work stops. Once used up, everything stops until the 1st of next month.",
  "agents.flow.budgetByAdmin":
    "Only workspace admins set the budget. It runs once an admin sets one after you create it.",
};

export const budgetZeroJa: Record<keyof typeof budgetZeroKo, string> = {
  "budgetZero.admin":
    "月間予算が$0のため、誰が呼び出しても動きません。予算を設定するとすぐに動きます。",
  "budgetZero.agentAdmin":
    "月間予算が$0のため、誰が呼び出しても動きません。ワークスペースの管理者（{admins}）が予算を設定すると動きます。",
  "budgetZero.member":
    "月間予算がないため、今は動きません。ワークスペースの管理者（{admins}）が予算を設定すると使えます。",
  "budgetZero.moreAdmins": "{names} ほか{count}",
  "budgetZero.set": "予算を設定",
  "budgetZero.change": "予算を変更",
  "budgetZero.view": "予算を見る",
  "budgetZero.newSession":
    "月間予算がないため、新しいセッションを開始できません。",
  "budgetZero.composer": "予算が設定されるとメッセージを送れます。",
  "budgetZero.session":
    "このエージェントに月間予算がないため、セッションが止まりました。予算が設定されると続けられます。",
  "budgetZero.state": "予算の設定待ち",
  "budgetZero.filter": "予算",
  "budgetZero.filterAll": "すべての予算",
  "budgetZero.filterZero": "予算 0（{count}）",
  "budgetZero.filterEmpty": "予算が0のエージェントはありません。",
  "budgetSpend.billed": "請求された費用",
  "budgetSpend.converted": "換算した費用",
  "budgetSpend.convertedNote":
    "換算した費用は、請求のない接続（サブスクリプション、社内）の利用をモデルの定価で計算した値です。実際に追加の支払いはありませんが、同じ予算から差し引きます。",
  "budgetSpend.unpriced": "単価がないため、予算から差し引かれません",
  "budgetSpend.setRates": "単価を入力",
  "agents.flow.budgetZero":
    "0の間は誰が呼び出しても動きません。後から設定で変更できます。",
  "agents.flow.budgetSome":
    "80%で自発的な作業が、使い切るとすべてが翌月1日まで止まります。",
  "agents.flow.budgetByAdmin":
    "予算を設定できるのはワークスペースの管理者だけです。作成後、管理者が予算を設定すると動きます。",
};
