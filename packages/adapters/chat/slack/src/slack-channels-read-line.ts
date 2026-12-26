import {
  ANSWER_CHANNELS_NAMED,
  type AnswerChannelsRead,
  DEFAULT_USER_LOCALE,
  type UserLocale,
} from "@werft-ai/contracts";

const WORDS: Readonly<
  Record<
    UserLocale,
    {
      read: string;
      found: string;
      period: (days: number) => string;
      comma: string;
      more: (count: number) => string;
    }
  >
> = {
  ko: {
    read: "읽은 곳: ",
    found: "검색으로 찾음: ",
    period: (days) => `(지난 ${days}일)`,
    comma: ", ",
    more: (count) => ` 외 ${count}곳`,
  },
  en: {
    read: "Read: ",
    found: "Found by search: ",
    period: (days) => ` (last ${days} ${days === 1 ? "day" : "days"})`,
    comma: ", ",
    more: (count) => ` and ${count} more`,
  },
  ja: {
    read: "読んだ場所: ",
    found: "検索で見つけた場所: ",
    period: (days) => `(過去${days}日間)`,
    comma: "、",
    more: (count) => ` ほか${count}か所`,
  },
};

const LOOKED_AT: Readonly<
  Record<UserLocale, { at: string; day: string; unnamed: string }>
> = {
  ko: { at: "본 곳: ", day: "(지난 하루)", unnamed: "Slack 채널 하나" },
  en: { at: "Looked at: ", day: " (last day)", unnamed: "a Slack channel" },
  ja: {
    at: "確認した場所: ",
    day: "(過去1日)",
    unnamed: "Slack チャンネル1件",
  },
};

const listed = (
  label: string,
  shown: readonly string[],
  { comma, more }: (typeof WORDS)[UserLocale],
) =>
  label +
  shown.slice(0, ANSWER_CHANNELS_NAMED).join(comma) +
  (shown.length > ANSWER_CHANNELS_NAMED
    ? more(shown.length - ANSWER_CHANNELS_NAMED)
    : "");

/**
 * The channels a look-around's proposal rests on, as Slack's mrkdwn; an empty
 * one is told of with no name.
 */
export function slackLookedAtLine(
  channelIds: readonly string[],
  locale: UserLocale,
): string {
  const { at, day, unnamed } = LOOKED_AT[locale];
  return listed(
    at,
    channelIds.map((id) => `${id === "" ? unnamed : `<#${id}>`}${day}`),
    WORDS[locale],
  );
}

const MADE_FROM: Readonly<Record<UserLocale, string>> = {
  ko: "검색으로 찾은 글에서 만듦: ",
  en: "Made from posts found by search: ",
  ja: "検索で見つけた投稿から作成: ",
};
/** Of what was made in a later turn of a conversation that had searched. */
const MADE_IN: Readonly<Record<UserLocale, string>> = {
  ko: "검색한 대화에서 만듦, 찾은 곳: ",
  en: "Made in a conversation where search found posts in: ",
  ja: "検索した会話で作成、見つけた場所: ",
};

/** Where a search found the posts a routine was written from, as mrkdwn. */
export function slackMadeFromSearchLine(
  { search, found_at, in_conversation }: AnswerChannelsRead,
  locale: UserLocale,
): string {
  const line = listed(
    (in_conversation ? MADE_IN : MADE_FROM)[locale],
    search.map(({ id }) => `<#${id}>`),
    WORDS[locale],
  );
  return found_at === undefined ? line : line + dayOf(found_at, locale);
}

/** The day, in Slack in its reader's own time zone and language. */
function dayOf(at: string, locale: UserLocale): string {
  const day = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(at));
  return ` (<!date^${Math.floor(Date.parse(at) / 1_000)}^{date_short}|${day}>)`;
}

/**
 * The line under an answer made from other channels, as Slack's mrkdwn, each
 * channel its link, with the day a search found posts in them. Made of the
 * server's own record: what the answer says of where it read is only its text.
 */
export function slackChannelsReadLine(
  { history, search, found_at, in_conversation }: AnswerChannelsRead,
  locale: UserLocale = DEFAULT_USER_LOCALE,
): string {
  const words = WORDS[locale];
  const parts: [string, string[]][] = [
    [
      words.read,
      history.map(({ id, days }) => `<#${id}>${words.period(days)}`),
    ],
    [
      in_conversation ? MADE_IN[locale] : words.found,
      search.map(({ id }) => `<#${id}>`),
    ],
  ];
  const line = parts
    .filter(([, shown]) => shown.length > 0)
    .map(([label, shown]) => listed(label, shown, words))
    .join(" · ");
  return found_at === undefined ? line : line + dayOf(found_at, locale);
}
