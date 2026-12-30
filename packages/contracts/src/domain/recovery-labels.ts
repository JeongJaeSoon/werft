import type { UserLocale } from "../access-control/auth.ts";

/**
 * The names of the recovery buttons on the web's session screen. Slack
 * notices tell a person to press them, so both read them from here.
 */
export const RECOVERY_LABELS: Readonly<
  Record<UserLocale, { startFresh: string; retryRestore: string }>
> = {
  ko: { startFresh: "새로 시작", retryRestore: "다시 열기" },
  en: { startFresh: "Start over", retryRestore: "Open again" },
  ja: { startFresh: "最初からやり直す", retryRestore: "もう一度開く" },
};
