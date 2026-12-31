export const agentMenuKo = {
  "agent.menu.label": "{agent} 메뉴",
  "agent.menu.note.conversations": "누가 무엇을 묻고 어떻게 답했는지",
  "agent.menu.note.general": "이름, 설명, 개인 대화, 삭제",
  "agent.menu.note.instructions": "답변 언어, 판단 모델",
  "agent.menu.note.routines": "정해 둔 시각에 하는 일, 지켜보는 일",
  "agent.menu.note.slack": "채널, 먼저 제안하기, 판단 기록",
  "agent.menu.note.github": "저장소, 할 수 있는 일",
  "agent.menu.note.secrets": "외부 API의 키, 키를 쓴 요청 기록",
  "agent.menu.note.network": "허용 주소, 접속 기록, 웹 검색",
  "agent.menu.note.permissions": "담당 팀, 에이전트 멤버, 에이전트 관리자",
  "agent.menu.note.history": "설정을 바꾼 사람, 되돌리기",
  "agent.model.title": "모델과 언어",
  "agent.onlyManagers": "에이전트 관리자와 오너만 볼 수 있습니다.",
} as const;

export const agentMenuEn: Record<keyof typeof agentMenuKo, string> = {
  "agent.menu.label": "{agent} menu",
  "agent.menu.note.conversations": "Who asked what and how it was answered",
  "agent.menu.note.general": "Name, description, direct messages, deletion",
  "agent.menu.note.instructions": "Answer language, judgment model",
  "agent.menu.note.routines": "Work at set times, things it watches",
  "agent.menu.note.slack": "Channels, first proposals, judgment log",
  "agent.menu.note.github": "Repositories, what it may do",
  "agent.menu.note.secrets": "Keys of outside APIs, requests that used them",
  "agent.menu.note.network": "Allowed addresses, access log, web search",
  "agent.menu.note.permissions":
    "Responsible team, agent members, agent managers",
  "agent.menu.note.history": "Who changed the settings, rolling back",
  "agent.model.title": "Model and language",
  "agent.onlyManagers": "Only the agent's managers and owners can see this.",
};

export const agentMenuJa: Record<keyof typeof agentMenuKo, string> = {
  "agent.menu.label": "{agent} のメニュー",
  "agent.menu.note.conversations": "だれが何を聞き、どう答えたか",
  "agent.menu.note.general": "名前、説明、個人の会話、削除",
  "agent.menu.note.instructions": "回答の言語、判断モデル",
  "agent.menu.note.routines": "決めた時刻の作業、見守っていること",
  "agent.menu.note.slack": "チャンネル、先に提案、判断の記録",
  "agent.menu.note.github": "リポジトリ、できること",
  "agent.menu.note.secrets": "外部 API のキー、キーを使ったリクエスト",
  "agent.menu.note.network": "許可アドレス、アクセス記録、Web 検索",
  "agent.menu.note.permissions":
    "担当チーム、エージェントメンバー、エージェント管理者",
  "agent.menu.note.history": "設定を変えた人、元に戻す",
  "agent.model.title": "モデルと言語",
  "agent.onlyManagers":
    "エージェントの管理者とワークスペースオーナーだけが見られます。",
};
