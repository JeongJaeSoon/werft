import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";

/**
 * The one line a muted thread hears of a turn that a server shutdown cut and
 * could not save; other threads have the cut turn's own line.
 */
export const UNSAVED_DRAIN_NOTICE_KEY_PREFIX = "unsaved-drain:";

export function unsavedDrainDedupeKey(
  workspaceId: string,
  sessionId: string,
  turnSequence: number,
  sessionLinkId: string,
): string {
  return `${UNSAVED_DRAIN_NOTICE_KEY_PREFIX}${workspaceId}:${sessionId}:${turnSequence}:${sessionLinkId}`;
}

const COPY: Record<UserLocale, string> = {
  ko: "서버가 내려가면서 하던 작업을 저장하지 못했어요. 마지막으로 저장한 뒤의 변경은 남지 않았을 수 있어요.",
  ja: "サーバーの停止にともない、実行中の作業を保存できませんでした。最後に保存した後の変更は残っていない可能性があります。",
  en: "The server shut down and the work in progress could not be saved. Changes made after the last save may be gone.",
};

export function unsavedDrainNoticeText(
  locale: UserLocale | null | undefined,
): string {
  return COPY[locale ?? DEFAULT_USER_LOCALE];
}
