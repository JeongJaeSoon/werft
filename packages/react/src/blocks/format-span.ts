import type { useBlockText } from "./text.ts";

type Locale = ReturnType<typeof useBlockText>["locale"];

const SPAN_WORDS: Record<
  Locale,
  {
    readonly underOne: string;
    readonly seconds: (s: number) => string;
    readonly minutes: (m: number, s: number) => string;
    readonly hours: (h: number, m: number, s: number) => string;
  }
> = {
  ko: {
    underOne: "1초 미만",
    seconds: (s) => `${s}초`,
    minutes: (m, s) => (s === 0 ? `${m}분` : `${m}분 ${s}초`),
    hours: (h, m, s) =>
      [`${h}시간`, m === 0 ? null : `${m}분`, s === 0 ? null : `${s}초`]
        .filter((part) => part !== null)
        .join(" "),
  },
  en: {
    underOne: "<1 s",
    seconds: (s) => `${s} s`,
    minutes: (m, s) => (s === 0 ? `${m} min` : `${m} min ${s} s`),
    hours: (h, m, s) =>
      [`${h} h`, m === 0 ? null : `${m} min`, s === 0 ? null : `${s} s`]
        .filter((part) => part !== null)
        .join(" "),
  },
  ja: {
    underOne: "1秒未満",
    seconds: (s) => `${s}秒`,
    minutes: (m, s) => (s === 0 ? `${m}分` : `${m}分${s}秒`),
    hours: (h, m, s) =>
      [`${h}時間`, m === 0 ? null : `${m}分`, s === 0 ? null : `${s}秒`]
        .filter((part) => part !== null)
        .join(""),
  },
};

/**
 * Whole seconds in words: "14초", "2분 14초", "1시간 5분 3초". Time that
 * rounds to nothing reads "1초 미만", so it is not taken for none.
 */
export function formatSpan(seconds: number, locale: Locale): string {
  const words = SPAN_WORDS[locale];
  if (seconds === 0) return words.underOne;
  if (seconds < 60) return words.seconds(seconds);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return words.minutes(minutes, seconds % 60);
  return words.hours(Math.floor(minutes / 60), minutes % 60, seconds % 60);
}
