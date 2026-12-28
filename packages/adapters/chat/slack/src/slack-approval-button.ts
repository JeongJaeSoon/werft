import type { UserLocale } from "@werft-ai/contracts";
import type { SurfaceOutboxClaim } from "@werft-ai/platform";
import { homeLinkButton } from "./slack-home-view.ts";
import { isSafeLink } from "./slack-presentation.ts";

const OPEN_SESSION: Readonly<Record<UserLocale, string>> = {
  ko: "세션 열기",
  ja: "セッションを開く",
  en: "Open session",
};

/** How a direct message to one approver leads on: a button, not a link. */
export function slackApprovalButton(
  { kind, body: { link_url: url } }: Pick<SurfaceOutboxClaim, "kind" | "body">,
  locale: UserLocale,
): unknown[] {
  return kind === "approval_dm" && url !== undefined && isSafeLink(url)
    ? [
        {
          type: "actions",
          elements: [homeLinkButton(OPEN_SESSION[locale], url)],
        },
      ]
    : [];
}
