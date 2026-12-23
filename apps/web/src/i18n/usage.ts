export const usageKo = {
  "operations.now.seatsLeft": "빈 자리 {count}",
  "operations.now.inLine": "줄 선 세션",
  "operations.now.lineEmpty": "자리를 기다리는 일 없음",
  "usage.duration.hours": "{h}시간 {m}분",
  "usage.duration.minutes": "{m}분",
  "usage.duration.seconds": "{s}초",
  "usage.kpi.estimated": "추정",
  "usage.kpi.costNote": "제공업체 청구액과 다를 수 있음",
  "usage.adminZeroed.title": "관리자가 0원으로 바꾼 모델",
  "usage.adminZeroed.note":
    "관리자가 0원으로 바꾼 모델을 부른 세션 호출입니다. 비용에는 들어가지 않습니다. Slack 멘션·DM 같은 대화 호출은 이 합계에 들어가지 않습니다.",
  "usage.adminZeroed.model": "요청 모델",
  "usage.adminZeroed.calls": "호출",
  "usage.adminZeroed.tokens": "토큰",
  "usage.adminZeroed.total": "합계",
};

export const usageEn: Record<keyof typeof usageKo, string> = {
  "operations.now.seatsLeft": "{count} free",
  "operations.now.inLine": "Sessions in line",
  "operations.now.lineEmpty": "Nothing waits for a seat",
  "usage.duration.hours": "{h}h {m}m",
  "usage.duration.minutes": "{m}m",
  "usage.duration.seconds": "{s}s",
  "usage.kpi.estimated": "Est.",
  "usage.kpi.costNote": "May differ from the provider's bill",
  "usage.adminZeroed.title": "Models set to no cost by an admin",
  "usage.adminZeroed.note":
    "Session calls to models an admin set to no cost. They are not in the cost. Conversation calls, such as Slack mentions and DMs, are not in this total.",
  "usage.adminZeroed.model": "Requested model",
  "usage.adminZeroed.calls": "Calls",
  "usage.adminZeroed.tokens": "Tokens",
  "usage.adminZeroed.total": "Total",
};

export const usageJa: Record<keyof typeof usageKo, string> = {
  "operations.now.seatsLeft": "空き {count}",
  "operations.now.inLine": "待機中のセッション",
  "operations.now.lineEmpty": "枠を待つ作業なし",
  "usage.duration.hours": "{h}時間{m}分",
  "usage.duration.minutes": "{m}分",
  "usage.duration.seconds": "{s}秒",
  "usage.kpi.estimated": "推定",
  "usage.kpi.costNote": "プロバイダーの請求額と異なる場合があります",
  "usage.adminZeroed.title": "管理者が0円に変更したモデル",
  "usage.adminZeroed.note":
    "管理者が0円に変更したモデルを呼び出したセッションの呼び出しです。費用には含まれません。Slack のメンションや DM などの会話の呼び出しは、この合計に含まれません。",
  "usage.adminZeroed.model": "要求したモデル",
  "usage.adminZeroed.calls": "呼び出し",
  "usage.adminZeroed.tokens": "トークン",
  "usage.adminZeroed.total": "合計",
};
