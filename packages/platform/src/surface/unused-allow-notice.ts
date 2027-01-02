import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";

export const UNUSED_ALLOW_NOTICE_KEY_PREFIX = "allow-unused:";

/** The line a thread hears when a turn ended without the call people allowed it. */
export function unusedAllowDedupeKey(
  workspaceId: string,
  sessionId: string,
  turnSequence: number,
  sessionLinkId: string,
): string {
  return `${UNUSED_ALLOW_NOTICE_KEY_PREFIX}${workspaceId}:${sessionId}:${turnSequence}:${sessionLinkId}`;
}

const COPY: Record<UserLocale, string> = {
  ko: "허용한 일이 실행되지 않은 채 작업이 끝났습니다. 아직 필요하면 다시 요청해 주세요.",
  ja: "許可された操作が実行されないまま作業が終わりました。まだ必要な場合は、もう一度依頼してください。",
  en: "The work ended without running what was allowed. If you still need it, please ask again.",
};

export function unusedAllowNoticeText(
  locale: UserLocale | null | undefined,
): string {
  return COPY[locale ?? DEFAULT_USER_LOCALE];
}
