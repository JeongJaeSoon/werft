export const sessionUsageKo = {
  "session.usage.unmetered": "과금 없음",
  "session.usage.unknownPrice": "금액 미상 (단가 미상 {count}건)",
  "session.usage.knownAndUnknownPrice": "{amount} + 단가 미상 {count}건",
  "session.usage.adminZeroed":
    "오너가 0원으로 바꿈: {models} 호출 {count}건, 토큰 {tokens}개는 비용에 들어가지 않습니다",
  "session.usage.unknownPriceNote":
    "단가 미상 호출은 금액을 알 수 없어 비용과 비용 한도에 들어가지 않습니다. 이런 호출이 생기면 이 세션은 모델을 더 부르지 않습니다",
  "session.usage.estimatedCalls":
    "추정 {count}건: 응답이 사용량을 알리지 않아 추정으로 센 호출입니다",
  "session.usage.estimatedCalls.one":
    "추정 {count}건: 응답이 사용량을 알리지 않아 추정으로 센 호출입니다",
  "session.usage.incomplete": "진행 중인 턴이 있어 아직 확정되지 않았습니다",
  "session.usage.unreported":
    "비용을 보고하지 않고 끝난 턴이 있어 실제보다 적을 수 있습니다",
  "session.usage.budgetExceeded": "한도에 도달해 새 턴을 시작하지 않습니다.",
  "session.info.tokens": "토큰",
} as const;

export const sessionUsageEn: Record<keyof typeof sessionUsageKo, string> = {
  "session.usage.unmetered": "Not billed",
  "session.usage.unknownPrice":
    "Cost unknown (calls of unknown price: {count})",
  "session.usage.knownAndUnknownPrice":
    "{amount} + calls of unknown price: {count}",
  "session.usage.adminZeroed":
    "Set to no cost by an owner: {count} calls to {models}, {tokens} tokens, not in the cost",
  "session.usage.unknownPriceNote":
    "The cost of calls of unknown price is not known, so it is in neither the cost nor the cost limit. Once there is one, this session calls no further model",
  "session.usage.estimatedCalls":
    "Estimated: {count} calls whose answer did not say what they used",
  "session.usage.estimatedCalls.one":
    "Estimated: {count} call whose answer did not say what it used",
  "session.usage.incomplete": "Not final while a turn is still running",
  "session.usage.unreported":
    "A turn ended without reporting its cost, so the real total may be higher",
  "session.usage.budgetExceeded": "A limit was reached, so no new turn starts.",
  "session.info.tokens": "Tokens",
};

export const sessionUsageJa: Record<keyof typeof sessionUsageKo, string> = {
  "session.usage.unmetered": "課金なし",
  "session.usage.unknownPrice": "金額不明（単価不明 {count}件）",
  "session.usage.knownAndUnknownPrice": "{amount} + 単価不明 {count}件",
  "session.usage.adminZeroed":
    "オーナーが0円に変更: {models} の呼び出し {count} 件、トークン {tokens} は費用に含まれません",
  "session.usage.unknownPriceNote":
    "単価不明の呼び出しは金額が分からないため、コストにもコストの上限にも含まれません。このような呼び出しがあると、このセッションはこれ以上モデルを呼び出しません",
  "session.usage.estimatedCalls":
    "推定 {count}件: 応答が使用量を示さなかったため推定で数えた呼び出しです",
  "session.usage.estimatedCalls.one":
    "推定 {count}件: 応答が使用量を示さなかったため推定で数えた呼び出しです",
  "session.usage.incomplete": "実行中のターンがあるため、まだ確定していません",
  "session.usage.unreported":
    "コストを報告せずに終了したターンがあるため、実際より少なく表示されている可能性があります",
  "session.usage.budgetExceeded":
    "上限に達したため、新しいターンは開始しません。",
  "session.info.tokens": "トークン",
};
