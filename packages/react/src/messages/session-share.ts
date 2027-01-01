export const sessionShareKo = {
  "session.share.title": "공개 범위",
  "session.share.private": "나만 보기",
  "session.share.privateCreator": "만든 사람만 보기",
  "session.share.privateChannel":
    "채널을 따름(이 에이전트를 쓸 수 있는 채널 멤버)",
  "session.share.publicChannel": "채널을 따름(이 에이전트를 쓸 수 있는 사람)",
  "session.share.people": "고른 사람 {count}명",
  "session.share.team": "고른 팀 {count}개",
  "session.share.peopleInChannel":
    "고른 사람 {count}명 가운데 지금 비공개 채널에 있는 사람",
  "session.share.teamInChannel":
    "고른 팀 {count}개의 사람 가운데 지금 비공개 채널에 있는 사람",
  "session.share.workspace": "담당 팀이 보기(워크스페이스 모두)",
  "session.share.workspaceLimited":
    "담당 팀이 보기(담당 팀, 에이전트 관리자, 오너)",
  "session.share.failed": "공유 범위를 확인하지 못했습니다.",
  "session.share.retry": "다시 시도",
} as const;

export const sessionShareEn: Record<keyof typeof sessionShareKo, string> = {
  "session.share.title": "Visibility",
  "session.share.private": "Only me",
  "session.share.privateCreator": "Only its creator",
  "session.share.privateChannel":
    "Follows the channel (channel members who can use this agent)",
  "session.share.publicChannel":
    "Follows the channel (everyone who can use this agent)",
  "session.share.people": "Chosen people: {count}",
  "session.share.team": "Chosen teams: {count}",
  "session.share.peopleInChannel":
    "Chosen people: {count} (only those in the private channel now)",
  "session.share.teamInChannel":
    "Chosen teams: {count} (only their people in the private channel now)",
  "session.share.workspace": "Responsible team (everyone in the workspace)",
  "session.share.workspaceLimited":
    "Responsible team (the team, agent managers and owners)",
  "session.share.failed": "Could not read who this session is shared with.",
  "session.share.retry": "Try again",
};

export const sessionShareJa: Record<keyof typeof sessionShareKo, string> = {
  "session.share.title": "公開範囲",
  "session.share.private": "自分だけ",
  "session.share.privateCreator": "作成者だけ",
  "session.share.privateChannel":
    "チャンネルに従う（このエージェントを使えるチャンネルメンバー）",
  "session.share.publicChannel":
    "チャンネルに従う（このエージェントを使える人）",
  "session.share.people": "選んだ人: {count} 人",
  "session.share.team": "選んだチーム: {count}",
  "session.share.peopleInChannel":
    "選んだ人: {count} 人（今その非公開チャンネルにいる人だけ）",
  "session.share.teamInChannel":
    "選んだチーム: {count}（今その非公開チャンネルにいる人だけ）",
  "session.share.workspace": "担当チーム（ワークスペースの全員）",
  "session.share.workspaceLimited":
    "担当チーム（担当チーム、エージェント管理者、オーナー）",
  "session.share.failed": "共有範囲を確認できませんでした。",
  "session.share.retry": "再試行",
};
