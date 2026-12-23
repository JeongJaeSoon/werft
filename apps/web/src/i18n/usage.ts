export const usageKo = {
  "operations.now.seatsLeft": "빈 자리 {count}",
  "operations.now.inLine": "줄 선 세션",
  "operations.now.lineEmpty": "자리를 기다리는 일 없음",
  "usage.duration.hours": "{h}시간 {m}분",
  "usage.duration.minutes": "{m}분",
  "usage.duration.seconds": "{s}초",
  "usage.kpi.estimated": "추정",
  "usage.kpi.costNote": "제공업체 청구액과 다를 수 있음",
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
};
