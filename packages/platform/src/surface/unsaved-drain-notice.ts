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

/**
 * The line a thread hears, whatever it reports, when server shutdowns kept
 * cutting a turn before any tool finished and it waits for a person.
 */
export const DRAIN_HELD_NOTICE_KEY_PREFIX = "drain-held:";

export function drainHeldDedupeKey(
  workspaceId: string,
  sessionId: string,
  turnSequence: number,
  sessionLinkId: string,
): string {
  return `${DRAIN_HELD_NOTICE_KEY_PREFIX}${workspaceId}:${sessionId}:${turnSequence}:${sessionLinkId}`;
}

const HELD_COPY: Record<UserLocale, string> = {
  ko: "서버가 거듭 내려가 일이 나아가지 않아 이어 가기를 멈췄어요. 답하면 하던 곳에서 이어 갑니다.",
  ja: "サーバーの停止が続いて作業が進まないため、自動の再開を止めました。返信すると中断したところから続けます。",
  en: "Servers kept shutting down before any step finished, so I stopped carrying on by myself. Reply and I'll go on from where I was.",
};

export function drainHeldNoticeText(
  locale: UserLocale | null | undefined,
): string {
  return HELD_COPY[locale ?? DEFAULT_USER_LOCALE];
}
