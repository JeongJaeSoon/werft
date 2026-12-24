import type { Locale } from "../../../messages/index.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTHS_EN = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

const two = (value: number) => String(value).padStart(2, "0");
const dayOf = (at: number) => Math.floor(at / DAY);

/** Every time of the calls is UTC, as the usage screen's days are. */
export const clock = (at: number) => new Date(at).toISOString().slice(11, 16);
export const clockSeconds = (at: number) =>
  new Date(at).toISOString().slice(11, 19);
export const shortDate = (at: number) => {
  const date = new Date(at);
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()}`;
};

export function dateWords(at: number, locale: Locale): string {
  const date = new Date(at);
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  if (locale === "en") return `${MONTHS_EN[month]} ${day}`;
  return locale === "ja" ? `${month + 1}月${day}日` : `${month + 1}월 ${day}일`;
}

/** A time, with its day unless it is `now`'s. */
export const whenWords = (at: number, now: number, locale: Locale) =>
  dayOf(at) === dayOf(now)
    ? clock(at)
    : `${dateWords(at, locale)} ${clock(at)}`;

/** From `from` up to `to`: whole days by their dates, up to `now` at most. */
export function intervalWords(
  from: number,
  to: number,
  now: number,
  locale: Locale,
): string {
  const end = Math.min(to, now);
  if (
    from % DAY === 0 &&
    (to % DAY === 0 || to >= now) &&
    to - from >= DAY / 2
  ) {
    const last = end - 1;
    return dayOf(from) === dayOf(last)
      ? dateWords(from, locale)
      : `${dateWords(from, locale)}–${dateWords(last, locale)}`;
  }
  const oneDay = dayOf(from) === dayOf(end - 1);
  const start = whenWords(from, now, locale);
  if (oneDay) return `${start}–${end % DAY === 0 ? "24:00" : clock(end)}`;
  return `${start}–${dateWords(end, locale)} ${clock(end)}`;
}

export const wholeNumber = (value: number) =>
  Math.round(value).toLocaleString("en-US");

export function shortNumber(value: number): string {
  const of = (scaled: number, unit: string) =>
    `${scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 10) / 10}${unit}`;
  if (value >= 999_500_000) return of(value / 1e9, "B");
  if (value >= 999_500) return of(value / 1e6, "M");
  return value >= 1_000 ? of(value / 1e3, "K") : String(Math.round(value));
}

export const percent = (share: number | null) =>
  share === null ? "—" : `${(share * 100).toFixed(1)}%`;
export const wholePercent = (share: number | null) =>
  share === null ? "—" : `${Math.round(share * 100)}%`;

const SECONDS: Readonly<Record<Locale, string>> = {
  ko: "초",
  en: "s",
  ja: "秒",
};
export const secondsUnit = (locale: Locale) => SECONDS[locale];
export const seconds = (ms: number | null, locale: Locale) =>
  ms === null ? "—" : `${(ms / 1_000).toFixed(1)}${SECONDS[locale]}`;
