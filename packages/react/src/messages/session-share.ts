import { SESSION_SHARE_WORDS } from "@werft-ai/contracts";

export const sessionShareKo = {
  "session.share.title": SESSION_SHARE_WORDS.ko.title,
  "session.share.private": "나만 보기",
  "session.share.privateCreator": "만든 사람만 보기",
  "session.share.privateChannel":
    "채널을 따름(이 에이전트를 쓸 수 있는 채널 멤버)",
  "session.share.publicChannel": SESSION_SHARE_WORDS.ko.publicChannel,
  "session.share.people": SESSION_SHARE_WORDS.ko.people,
  "session.share.team": SESSION_SHARE_WORDS.ko.team,
  "session.share.peopleInChannel":
    "고른 사람 {count}명 가운데 지금 비공개 채널에 있는 사람",
  "session.share.teamInChannel":
    "고른 팀 {count}개의 사람 가운데 지금 비공개 채널에 있는 사람",
  "session.share.workspace": SESSION_SHARE_WORDS.ko.workspace,
  "session.share.workspaceLimited": SESSION_SHARE_WORDS.ko.workspaceLimited,
  "session.share.failed": "공유 범위를 확인하지 못했습니다.",
  "session.share.retry": "다시 시도",
} as const;

export const sessionShareEn: Record<keyof typeof sessionShareKo, string> = {
  "session.share.title": SESSION_SHARE_WORDS.en.title,
  "session.share.private": "Only me",
  "session.share.privateCreator": "Only its creator",
  "session.share.privateChannel":
    "Follows the channel (channel members who can use this agent)",
  "session.share.publicChannel": SESSION_SHARE_WORDS.en.publicChannel,
  "session.share.people": SESSION_SHARE_WORDS.en.people,
  "session.share.team": SESSION_SHARE_WORDS.en.team,
  "session.share.peopleInChannel":
    "Chosen people: {count} (only those in the private channel now)",
  "session.share.teamInChannel":
    "Chosen teams: {count} (only their people in the private channel now)",
  "session.share.workspace": SESSION_SHARE_WORDS.en.workspace,
  "session.share.workspaceLimited": SESSION_SHARE_WORDS.en.workspaceLimited,
  "session.share.failed": "Could not read who this session is shared with.",
  "session.share.retry": "Try again",
};

export const sessionShareJa: Record<keyof typeof sessionShareKo, string> = {
  "session.share.title": SESSION_SHARE_WORDS.ja.title,
  "session.share.private": "自分だけ",
  "session.share.privateCreator": "作成者だけ",
  "session.share.privateChannel":
    "チャンネルに従う（このエージェントを使えるチャンネルメンバー）",
  "session.share.publicChannel": SESSION_SHARE_WORDS.ja.publicChannel,
  "session.share.people": SESSION_SHARE_WORDS.ja.people,
  "session.share.team": SESSION_SHARE_WORDS.ja.team,
  "session.share.peopleInChannel":
    "選んだ人: {count} 人（今その非公開チャンネルにいる人だけ）",
  "session.share.teamInChannel":
    "選んだチーム: {count}（今その非公開チャンネルにいる人だけ）",
  "session.share.workspace": SESSION_SHARE_WORDS.ja.workspace,
  "session.share.workspaceLimited": SESSION_SHARE_WORDS.ja.workspaceLimited,
  "session.share.failed": "共有範囲を確認できませんでした。",
  "session.share.retry": "再試行",
};
