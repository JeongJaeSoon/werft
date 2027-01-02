import type { UserLocale } from "../access-control/auth.ts";

/** Who sees a shared session, as its share line says it. */
export const SESSION_SHARE_WORDS = {
  ko: {
    title: "공개 범위",
    publicChannel: "채널을 따름(이 에이전트를 쓸 수 있는 사람)",
    people: "고른 사람 {count}명",
    team: "고른 팀 {count}개",
    workspace: "담당 팀이 보기(워크스페이스 모두)",
    workspaceLimited: "담당 팀이 보기(담당 팀, 에이전트 관리자, 오너)",
  },
  en: {
    title: "Visibility",
    publicChannel: "Follows the channel (everyone who can use this agent)",
    people: "Chosen people: {count}",
    team: "Chosen teams: {count}",
    workspace: "Responsible team (everyone in the workspace)",
    workspaceLimited: "Responsible team (the team, agent managers and owners)",
  },
  ja: {
    title: "公開範囲",
    publicChannel: "チャンネルに従う（このエージェントを使える人）",
    people: "選んだ人: {count} 人",
    team: "選んだチーム: {count}",
    workspace: "担当チーム（ワークスペースの全員）",
    workspaceLimited: "担当チーム（担当チーム、エージェント管理者、オーナー）",
  },
} as const satisfies Record<UserLocale, Record<string, string>>;
