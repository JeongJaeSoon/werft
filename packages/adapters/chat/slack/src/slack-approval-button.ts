import { slackMcpWaitText, type UserLocale } from "@werft-ai/contracts";
import type { SurfaceOutboxClaim } from "@werft-ai/platform";
import { homeLinkButton } from "./slack-home-view.ts";
import { isSafeLink } from "./slack-presentation.ts";

const OPEN_SESSION: Readonly<Record<UserLocale, string>> = {
  ko: "세션 열기",
  ja: "セッションを開く",
  en: "Open session",
};

/**
 * How a line to the one person who can do something about it leads on: a
 * button, not a link. To an approver, the session; to who can connect the
 * server their work waits for, where they do.
 */
export function slackLinkButton(
  {
    kind,
    body: { link_url: url, connects },
  }: Pick<SurfaceOutboxClaim, "kind" | "body">,
  locale: UserLocale,
): unknown[] {
  const label =
    connects !== undefined
      ? slackMcpWaitText(locale, "connect", {
          server: "",
          again: connects.again,
        })
      : kind === "approval_dm"
        ? OPEN_SESSION[locale]
        : undefined;
  return label !== undefined && url !== undefined && isSafeLink(url)
    ? [{ type: "actions", elements: [homeLinkButton(label, url)] }]
    : [];
}
