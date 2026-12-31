import type { UserLocale } from "@werft-ai/contracts";
import { homeLinkButton } from "./slack-home-view.ts";
import type { GoogleFileLink } from "./slack-mrkdwn.ts";

/** Werft's own words: a button hides its address, so no model names it. */
const OPEN: Readonly<
  Record<GoogleFileLink["kind"], Readonly<Record<UserLocale, string>>>
> = {
  spreadsheets: {
    ko: "구글 시트 열기",
    en: "Open in Google Sheets",
    ja: "Google スプレッドシートを開く",
  },
  presentation: {
    ko: "구글 슬라이드 열기",
    en: "Open in Google Slides",
    ja: "Google スライドを開く",
  },
  document: {
    ko: "구글 문서 열기",
    en: "Open in Google Docs",
    ja: "Google ドキュメントを開く",
  },
};

/** The button that opens a file of Google's an answer links to. */
export const slackGoogleFileBlock = (
  { kind, url }: GoogleFileLink,
  locale: UserLocale,
) => ({
  type: "actions",
  elements: [homeLinkButton(OPEN[kind][locale], url)],
});
