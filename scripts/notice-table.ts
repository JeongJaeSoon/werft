import { say } from "../packages/contracts/src/notices/definition.ts";
import {
  type AnyNoticeDefinition,
  NOTICES,
  type NoticeKind,
  type NoticeText,
  type NoticeTo,
  noticeTo,
} from "../packages/contracts/src/notices/index.ts";
import { everyNotice } from "../packages/contracts/src/notices/samples.ts";

// The rows of the notice table on the documentation's Slack page, read from
// the definitions: `bun scripts/notice-table.ts <ko|en|ja>`.

export const LOCALES = ["ko", "en", "ja"] as const;
export type Locale = (typeof LOCALES)[number];

const TO: Record<NoticeTo, NoticeText> = {
  self: say("본인", "You", "本人"),
  owner: say("오너", "Owners", "オーナー"),
  primary_owner: say(
    "프라이머리 오너",
    "The primary owner",
    "プライマリーオーナー",
  ),
  approver: say(
    "앱을 승인할 수 있는 사람",
    "Whoever can approve the apps",
    "アプリを承認できる人",
  ),
  agent_manager: say(
    "에이전트 관리자",
    "The agent's managers",
    "エージェントの管理者",
  ),
};
const APP: Record<AnyNoticeDefinition["app"], NoticeText> = {
  werft: say("Werft", "Werft", "Werft"),
  agent: say("에이전트", "The agent", "エージェント"),
};
const WEB = {
  band: say(
    "**알림** 탭, 화면 맨 위",
    "**Notices** tab, top of every screen",
    "**通知**タブ、画面の一番上",
  ),
  tab: say("**알림** 탭", "**Notices** tab", "**通知**タブ"),
  inbox: say("수신함의 다른 탭", "Another inbox tab", "受信トレイのほかのタブ"),
  none: say("—", "—", "—"),
};

const SAMPLES = everyNotice();

/** The cells of every notice, in the order the definitions have them. */
export const noticeRows = (locale: Locale): string[][] =>
  (Object.keys(NOTICES) as NoticeKind[]).map((kind) => {
    const definition: AnyNoticeDefinition = NOTICES[kind];
    const to = new Set(
      SAMPLES.flatMap(({ notice }) =>
        notice.kind === kind ? [noticeTo(notice)] : [],
      ),
    );
    const place =
      definition.web === "tab" && definition.band ? "band" : definition.web;
    return [
      definition.about[locale],
      [...to].map((one) => TO[one][locale]).join(" / "),
      APP[definition.app][locale],
      WEB[place][locale],
    ];
  });

if (import.meta.main) {
  const locale = LOCALES.find((value) => value === process.argv[2]);
  if (locale === undefined) {
    throw new Error(
      `usage: bun scripts/notice-table.ts <${LOCALES.join("|")}>`,
    );
  }
  for (const row of noticeRows(locale)) console.log(`| ${row.join(" | ")} |`);
}
