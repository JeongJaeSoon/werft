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

const LOOKED_AT: Readonly<Record<UserLocale, { at: string; day: string }>> = {
  ko: { at: "본 곳: ", day: "(지난 하루)" },
  en: { at: "Looked at: ", day: " (last day)" },
  ja: { at: "確認した場所: ", day: "(過去1日)" },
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

/** The channels a look-around's proposal rests on, as Slack's mrkdwn. */
export function slackLookedAtLine(
  channelIds: readonly string[],
  locale: UserLocale,
): string {
  const { at, day } = LOOKED_AT[locale];
  return listed(
    at,
    channelIds.map((id) => `<#${id}>${day}`),
    WORDS[locale],
  );
}

/**
 * The line under an answer made from other channels, as Slack's mrkdwn, each
 * channel its link. Made of the server's own record: what the answer says of
 * where it read is only its text.
 */
export function slackChannelsReadLine(
  { history, search }: AnswerChannelsRead,
  locale: UserLocale | undefined,
): string {
  const words = WORDS[locale ?? DEFAULT_USER_LOCALE];
  const parts: [string, string[]][] = [
    [
      words.read,
      history.map(({ id, days }) => `<#${id}>${words.period(days)}`),
    ],
    [words.found, search.map(({ id }) => `<#${id}>`)],
  ];
  return parts
    .filter(([, shown]) => shown.length > 0)
    .map(([label, shown]) => listed(label, shown, words))
    .join(" · ");
}
