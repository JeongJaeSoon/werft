export const sessionListKo = {
  "sessions.intro":
    "내가 만들었거나 나에게 공유된 세션입니다. 세션을 누르면 상태와 이벤트를 봅니다.",
  "sessions.empty": "아직 세션이 없습니다.",
  "sessions.more": "더 보기",
  "sessions.loadingMore": "불러오는 중…",
  "sessions.column.id": "세션",
  "sessions.column.status": "상태",
  "sessions.column.runtime": "런타임",
  "sessions.column.lastEvent": "최근 이벤트",
  "sessions.column.created": "만든 시각",
  "sessions.tableLabel": "세션 표",
  "sessions.none": "—",
  "sessions.isolationWait":
    "이 설치가 필요한 격리 수준을 갖추지 못해 기다리는 중",
  "sessions.historyFetch": "저장소에서 이력을 다시 받는 중",
  "sessions.waitPlace": "줄 {place}번째",
  "sessions.waitPlacePast": "줄 {counted}번째 뒤",
} as const;

export const sessionListEn: Record<keyof typeof sessionListKo, string> = {
  "sessions.intro":
    "Sessions you started or that are shared with you. Open one to see its status and events.",
  "sessions.empty": "No sessions yet.",
  "sessions.more": "Show more",
  "sessions.loadingMore": "Loading…",
  "sessions.column.id": "Session",
  "sessions.column.status": "Status",
  "sessions.column.runtime": "Runtime",
  "sessions.column.lastEvent": "Last event",
  "sessions.column.created": "Created",
  "sessions.tableLabel": "Sessions table",
  "sessions.none": "—",
  "sessions.isolationWait":
    "Waiting: this installation cannot run the required isolation level",
  "sessions.historyFetch": "Fetching the repository's history again",
  "sessions.waitPlace": "{place} in line",
  "sessions.waitPlacePast": "past {counted} in line",
};

export const sessionListJa: Record<keyof typeof sessionListKo, string> = {
  "sessions.intro":
    "自分が作成した、または共有されたセッションです。セッションを開くと状態とイベントを確認できます。",
  "sessions.empty": "セッションはまだありません。",
  "sessions.more": "さらに表示",
  "sessions.loadingMore": "読み込み中…",
  "sessions.column.id": "セッション",
  "sessions.column.status": "状態",
  "sessions.column.runtime": "ランタイム",
  "sessions.column.lastEvent": "最新イベント",
  "sessions.column.created": "作成日時",
  "sessions.tableLabel": "セッション一覧表",
  "sessions.none": "—",
  "sessions.isolationWait":
    "このインストールで必要な分離レベルを実行できないため待っています",
  "sessions.historyFetch": "リポジトリから履歴を取得し直しています",
  "sessions.waitPlace": "{place}番目",
  "sessions.waitPlacePast": "{counted}番目より後",
};
