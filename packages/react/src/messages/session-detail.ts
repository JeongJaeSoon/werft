export const sessionDetailKo = {
  "session.id.copy": "세션 ID 복사",
  "session.id.copied": "세션 ID를 복사했습니다.",
  "session.agent.none": "에이전트 없음",
  "session.agent.hidden": "볼 수 없는 에이전트",
  "session.agent.archived": "보관됨",
  "session.channel.web": "웹 콘솔",
  "session.channel.api": "API",
  "session.channel.slack": "Slack",
  "session.channel.slackNamed": "Slack #{name}",
  "session.slackLink": "Slack에서 보기",
  "session.slackLink.newTab": "(새 탭에서 열림)",
  "session.notFound":
    "이 세션을 찾을 수 없습니다. 삭제되었거나 볼 권한이 없는 세션입니다.",
  "session.cleanedUp": "이 세션은 {at}부터 볼 수 없습니다.",
  "session.queuedTurns": "대기 중인 작업",
} as const;

export const sessionDetailEn: Record<keyof typeof sessionDetailKo, string> = {
  "session.id.copy": "Copy session ID",
  "session.id.copied": "Copied the session ID.",
  "session.agent.none": "No agent",
  "session.agent.hidden": "Agent you can't view",
  "session.agent.archived": "Archived",
  "session.channel.web": "Web console",
  "session.channel.api": "API",
  "session.channel.slack": "Slack",
  "session.channel.slackNamed": "Slack #{name}",
  "session.slackLink": "View in Slack",
  "session.slackLink.newTab": "(opens in a new tab)",
  "session.notFound":
    "This session cannot be found. It was removed, or you may not see it.",
  "session.cleanedUp": "This session has been out of sight since {at}.",
  "session.queuedTurns": "Queued turns",
};

export const sessionDetailJa: Record<keyof typeof sessionDetailKo, string> = {
  "session.id.copy": "セッションIDをコピー",
  "session.id.copied": "セッションIDをコピーしました。",
  "session.agent.none": "エージェントなし",
  "session.agent.hidden": "表示できないエージェント",
  "session.agent.archived": "アーカイブ済み",
  "session.channel.web": "Webコンソール",
  "session.channel.api": "API",
  "session.channel.slack": "Slack",
  "session.channel.slackNamed": "Slack #{name}",
  "session.slackLink": "Slack で表示",
  "session.slackLink.newTab": "(新しいタブで開きます)",
  "session.notFound":
    "このセッションは見つかりません。削除されたか、閲覧権限がありません。",
  "session.cleanedUp": "このセッションは{at}から表示されません。",
  "session.queuedTurns": "待機中の作業",
};
