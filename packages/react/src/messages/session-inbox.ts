export const sessionInboxKo = {
  "inbox.title": "답변 대기",
  "inbox.count": "답을 기다리는 세션 {count}개",
  "inbox.countMore": "답을 기다리는 세션 {count}개 이상",
  "inbox.empty": "답을 기다리는 세션이 없습니다.",
  "inbox.loading": "답을 기다리는 세션을 불러오는 중",
  "inbox.open": "세션 열기",
  "inbox.waited": "{minutes}분째 대기",
  "inbox.parked": "일시 정지",
  "inbox.answerBy": "{at}까지 답할 수 있음",
  "inbox.why.started": "내가 시작한 세션",
  "inbox.why.shared": "공유받은 세션",
  "inbox.why.assigned": "내 담당 에이전트",
} as const;

export const sessionInboxEn: Record<keyof typeof sessionInboxKo, string> = {
  "inbox.title": "Waiting for an answer",
  "inbox.count": "{count} sessions waiting for an answer",
  "inbox.countMore": "{count}+ sessions waiting for an answer",
  "inbox.empty": "No session is waiting for an answer.",
  "inbox.loading": "Loading sessions waiting for an answer",
  "inbox.open": "Open session",
  "inbox.waited": "Waiting {minutes} min",
  "inbox.parked": "Paused",
  "inbox.answerBy": "answer by {at}",
  "inbox.why.started": "Session you started",
  "inbox.why.shared": "Shared with you",
  "inbox.why.assigned": "My agent",
};

export const sessionInboxJa: Record<keyof typeof sessionInboxKo, string> = {
  "inbox.title": "回答待ち",
  "inbox.count": "回答待ちのセッション {count}件",
  "inbox.countMore": "回答待ちのセッション {count}件以上",
  "inbox.empty": "回答を待っているセッションはありません。",
  "inbox.loading": "回答待ちのセッションを読み込み中",
  "inbox.open": "セッションを開く",
  "inbox.waited": "{minutes} 分待機中",
  "inbox.parked": "一時停止中",
  "inbox.answerBy": "{at}まで回答できます",
  "inbox.why.started": "自分が開始したセッション",
  "inbox.why.shared": "共有されたセッション",
  "inbox.why.assigned": "自分の担当エージェント",
};
