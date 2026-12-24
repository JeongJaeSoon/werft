import type { UserLocale } from "../access-control/auth.ts";

/**
 * The names of the recovery buttons on the web's session screen. Slack
 * notices tell a person to press them, so both read them from here.
 */
export const RECOVERY_LABELS: Readonly<
  Record<UserLocale, { startFresh: string; retryRestore: string }>
> = {
  ko: { startFresh: "새로 시작", retryRestore: "되살리기 다시 시도" },
  en: { startFresh: "Start over", retryRestore: "Retry the restore" },
  ja: { startFresh: "最初からやり直す", retryRestore: "復元を再試行" },
};
