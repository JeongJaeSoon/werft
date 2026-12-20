import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";

/**
 * One direct message to an admin of the agent per run of lowered launches:
 * `anchor` is the last plan the agent launched at the highest level, or
 * "none" when it never did. A session, or several, launched lowered after the
 * same anchor tell the person once; the highest level coming back and going
 * again moves the anchor, and tells them again.
 */
export function isolationLoweredDmKey(
  agentId: string,
  userId: string,
  anchor: string,
): string {
  return `isolation-lowered:${agentId}:${userId}:${anchor}`;
}

const COPY: Record<UserLocale, (agent: string) => string> = {
  ko: (agent) =>
    `에이전트 ${agent}의 보안 수준은 '최고'인데 이 설치에 '최고'가 준비되어 있지 않아 '표준'으로 실행했습니다. 설치 운영자에게 확인을 요청하거나 에이전트 설정에서 수준을 바꿔 주세요.`,
  ja: (agent) =>
    `エージェント ${agent} のセキュリティレベルは「最高」ですが、この環境には「最高」が用意されていないため、「標準」で実行しました。環境の運用者に確認を依頼するか、エージェントの設定でレベルを変更してください。`,
  en: (agent) =>
    `Agent ${agent} is set to the Highest security level, but this installation has no Highest level set up, so its session ran at Standard. Ask the installation's operator to check, or change the level in the agent's settings.`,
};

/** The session link goes in the row's `link_url`; the outbox escapes the name. */
export function isolationLoweredDmText(
  locale: UserLocale | null | undefined,
  agent: string,
): string {
  return COPY[locale ?? DEFAULT_USER_LOCALE](agent);
}
