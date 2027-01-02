import type { UserLocale } from "../access-control/auth.ts";
import { type NoticeText, say } from "../notices/definition.ts";
import {
  filledIn,
  linkedWords,
  type SlackSaidOf,
  type SlackWordedName,
  slackLineLink,
  slackLineSentences,
  slackLineWords,
} from "../notices/slack-lines.ts";
import type { SlackSaid } from "./slack-notice-kinds.ts";

/** A code channel has no thread, so what names the place calls it a channel. */
const PLACE = {
  thread: say("스레드", "thread", "スレッド"),
  channel: say("채널", "channel", "チャンネル"),
} as const;
type Place = keyof typeof PLACE;

const MORE = say("자세히", "Learn more", "詳しく");

const each = (of: (locale: UserLocale) => string): NoticeText => ({
  ko: of("ko"),
  en: of("en"),
  ja: of("ja"),
});
const at = (place: Place, text: NoticeText) =>
  each((locale) => filledIn(text[locale], { place: PLACE[place][locale] }));

const placed = (place: Place) => {
  const ask = slackLineSentences("account.ask");
  const connect = slackLineSentences("account.connect");
  const hold = slackLineSentences("account.hold");
  const [head, how] = ask as [NoticeText, NoticeText];
  return {
    // The question, to its person alone.
    head: at(place, head),
    how: each(
      (locale) =>
        `${how[locale]}${locale === "ja" ? "" : " "}<{docs}|${MORE[locale]}>`,
    ),
    // The same place, for a person who has not connected the server.
    needs: connect[0] as NoticeText,
    needsHow: at(place, connect[1] as NoticeText),
    // An answer shown to its person before the thread sees it.
    holdQ: at(place, hold[0] as NoticeText),
    seen: hold[1] as NoticeText,
    post: at(
      place,
      say("{place}에 올리기", "Post to {place}", "{place}に投稿"),
    ),
  };
};

const WORDS = {
  used: slackLineWords("account.used", "named"),
  usedUnnamed: slackLineWords("account.used", "unnamed"),
  // What [Use it] starts: work from before, where the talk went on since.
  asked: say("부탁한 일: {asked}", "Task: {asked}", "依頼した作業: {asked}"),
  earlier: say(
    "앞에 부탁한 일을 이어서 합니다.",
    "This goes on with what was asked earlier.",
    "前に依頼した作業の続きをします。",
  ),
  use: say("쓰기", "Use it", "使う"),
  decline: say("하지 않기", "Don't use it", "使わない"),
  connect: say("{server} 연결하기", "Connect {server}", "{server}を連携する"),
  holdLong: say(
    "답이 길어 여기에 다 보이지 않으니, 웹에서 읽고 정해 주세요.",
    "This answer is too long to show here, so read it on the web, then decide.",
    "回答が長く、ここにはすべて表示できないため、Webで読んでから決めてください。",
  ),
  drop: say("올리지 않기", "Don't post", "投稿しない"),
  reopen: say("웹에서 열기", "Open on the web", "Webで開く"),
  ...placed("thread"),
} as const;

export type SlackOwnAccountWord = keyof typeof WORDS;
const IN_CHANNEL: Partial<Record<SlackOwnAccountWord, NoticeText>> =
  placed("channel");

/** The docs' section on that question and what each of its buttons means. */
export const slackAccountDocsUrl = (locale: UserLocale): string =>
  `https://jeongjaesoon.github.io/werft/${locale}/agents/mcp-servers/#slack-account-card`;

/**
 * What the cards say where a person asks in a channel's thread and the work
 * needs an account of their own. `name` is their mention, `server` the MCP
 * server's name and `asked` what was asked, all as Slack text already; `docs`
 * is a link. The values are read once, as they are.
 */
export const slackOwnAccountText = (
  locale: UserLocale,
  word: SlackOwnAccountWord,
  values: Partial<Record<"name" | "server" | "docs" | "asked", string>> = {},
  /** The thread is a code channel's. */
  inChannel = false,
): string =>
  filledIn(((inChannel && IN_CHANNEL[word]) || WORDS[word])[locale], values);

/**
 * One of the lines on how that work goes or came out, its `[bracketed]` words
 * open at `url`; with none, the line that is its link is left out. `name` and
 * `server` are Slack text already.
 */
export function slackAccountSaid<N extends SlackWordedName>(
  locale: UserLocale,
  tells: N,
  given: {
    /** The thread is a code channel's. */
    inChannel?: boolean;
    name?: string;
    server?: string;
    url?: string | null;
  },
  ...of: SlackSaidOf<N>
): SlackSaid {
  const { inChannel = false, url = null, ...values } = given;
  const place = PLACE[inChannel ? "channel" : "thread"][locale];
  const link = url === null ? null : slackLineLink(tells, of[0]);
  return {
    tells,
    text: [slackLineWords(tells, ...of), ...(link ? [link] : [])]
      .map((line) =>
        filledIn(linkedWords(line[locale], url), { ...values, place }),
      )
      .join("\n"),
  };
}

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * Under a result posted to the thread: whose account of which servers it was
 * made with. Names in the order given, each once; with none given, no service
 * is named, as where someone from outside reads it.
 */
export const slackAccountUsedLine = (
  locale: UserLocale,
  used: { slackUserId: string; servers?: readonly string[] },
): string =>
  slackOwnAccountText(locale, used.servers ? "used" : "usedUnnamed", {
    name: `<@${used.slackUserId}>`,
    server: [...new Set(used.servers)].map(escaped).join(", "),
  });
