/** Whom to talk to and how each stands: a phone's list of agents. */
export const rosterKo = {
  "roster.tabs": "에이전트 상태",
  "roster.tab.all": "전체",
  "roster.status.run": "진행 중",
  "roster.table": "에이전트 목록",
  "roster.emptyTab": "이 상태의 에이전트가 없습니다.",
  "roster.openChat": "대화 열기",
  "roster.openDetail": "상세 보기",
} as const;

export const rosterEn: Record<keyof typeof rosterKo, string> = {
  "roster.tabs": "Agent status",
  "roster.tab.all": "All",
  "roster.status.run": "In progress",
  "roster.table": "Agents",
  "roster.emptyTab": "No agents in this state.",
  "roster.openChat": "Open conversation",
  "roster.openDetail": "View details",
};

export const rosterJa: Record<keyof typeof rosterKo, string> = {
  "roster.tabs": "エージェントの状態",
  "roster.tab.all": "すべて",
  "roster.status.run": "進行中",
  "roster.table": "エージェント一覧",
  "roster.emptyTab": "この状態のエージェントはありません。",
  "roster.openChat": "会話を開く",
  "roster.openDetail": "詳細を見る",
};
