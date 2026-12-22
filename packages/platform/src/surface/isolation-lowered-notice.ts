import type { UserLocale } from "@werft-ai/contracts";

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
    `에이전트 ${agent}의 실행 격리 수준은 '전용 VM · Kata'인데 전용 VM을 쓸 수 없어 표준으로 띄웠습니다. 설치 운영자에게 확인을 요청하거나 에이전트 설정에서 수준을 바꿔 주세요.`,
  ja: (agent) =>
    `エージェント ${agent} の実行の分離レベルは「専用VM · Kata」ですが、専用VMを使えないため、標準で起動しました。環境の運用者に確認を依頼するか、エージェントの設定でレベルを変更してください。`,
  en: (agent) =>
    `Agent ${agent} has its execution isolation level set to Dedicated VM · Kata, but a dedicated VM was not available, so its session started at Standard. Ask the installation's operator to check, or change the level in the agent's settings.`,
};

/** The session link goes in the row's `link_url`; the outbox escapes the name. */
export function isolationLoweredDmText(
  locale: UserLocale,
  agent: string,
): string {
  return COPY[locale](agent);
}
