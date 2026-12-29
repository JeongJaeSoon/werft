import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import type { SurfaceOutboxBody } from "@werft-ai/platform";
import { isSafeLink } from "./slack-presentation.ts";
import { slackDate } from "./slack-prompt-expiry.ts";

const VIEW: Readonly<Record<UserLocale, string>> = {
  ko: "메시지 보기",
  ja: "メッセージを見る",
  en: "View message",
};

/** A line for each ask the body names, as mrkdwn: its time, then its post. */
export const slackNotStarted = ({
  not_started = [],
  locale = DEFAULT_USER_LOCALE,
}: SurfaceOutboxBody): string =>
  not_started
    .map(({ at, url }) =>
      isSafeLink(url)
        ? `• ${slackDate(at)} <${url}|${VIEW[locale]}>`
        : `• ${slackDate(at)}`,
    )
    .join("\n");
