import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import type { SurfaceOutboxBody } from "@werft-ai/platform";
import { isSafeLink } from "./slack-presentation.ts";
import { slackDate } from "./slack-prompt-expiry.ts";

const MESSAGES: Readonly<Record<UserLocale, { view: string; more: string }>> = {
  ko: { view: "메시지 보기", more: "이 밖에 {count}개가 더 있습니다." },
  ja: { view: "メッセージを見る", more: "ほかに{count}件あります。" },
  en: { view: "View message", more: "And {count} more." },
};

/** How many asks one post names; it says how many more there are. */
const NAMED = 20;

/** A line for each ask the body names, as mrkdwn: its time, then its post. */
export function slackNotStarted({
  not_started: asks = [],
  locale = DEFAULT_USER_LOCALE,
}: SurfaceOutboxBody): string {
  const { view, more } = MESSAGES[locale];
  const lines = asks
    .slice(0, NAMED)
    .map(({ at, url }) =>
      isSafeLink(url)
        ? `• ${slackDate(at)} <${url}|${view}>`
        : `• ${slackDate(at)}`,
    );
  if (asks.length > NAMED) {
    lines.push(more.replace("{count}", String(asks.length - NAMED)));
  }
  return lines.join("\n");
}
