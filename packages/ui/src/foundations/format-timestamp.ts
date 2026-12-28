/*
 * Times read in the reader's own zone, the one the browser reports; only
 * formatTableDateTime takes another.
 *
 * The *pattern* is assembled by hand rather than left to `dateStyle: "short"`,
 * which is not stable across platforms: the same instant rendered
 * "26. 9. 21." on macOS and "2026. 9. 21." on the CI runner, and the snapshot
 * caught it. Only the field values come from Intl, so the zone conversion is
 * still the library's job.
 */
const OPTIONS = {
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  // h23, not `hour12: false`: some ICU builds render midnight as 24 otherwise.
  hourCycle: "h23",
} as const satisfies Intl.DateTimeFormatOptions;

export type TimestampLocale = "ko" | "ja" | "en";

const CLOCK: Record<TimestampLocale, string> = {
  ko: "ko-KR",
  ja: "ja-JP",
  en: "en-US",
};

/** The zone the browser runs in, read on every call so a changed one is seen. */
export function readerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

const FORMATS = new Map<string, Intl.DateTimeFormat>();

/** One formatter per locale, zone and options, built on first use. */
export function cachedFormat(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const id = `${locale} ${JSON.stringify(options)}`;
  let format = FORMATS.get(id);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, options);
    FORMATS.set(id, format);
  }
  return format;
}

const DATE_FIELDS: Record<TimestampLocale, Intl.DateTimeFormatOptions> = {
  ko: { month: "2-digit", day: "2-digit" },
  ja: { month: "2-digit", day: "2-digit" },
  en: { month: "short", day: "numeric" },
};

export function formatTimestamp(
  iso: string,
  locale: TimestampLocale = "ko",
): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;

  const parts = new Map(
    cachedFormat(CLOCK[locale], {
      ...OPTIONS,
      ...DATE_FIELDS[locale],
      timeZone: readerTimeZone(),
    })
      .formatToParts(parsed)
      .map((part) => [part.type, part.value] as const),
  );
  const at = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.get(type) ?? "";

  const time = `${at("hour")}:${at("minute")}`;
  switch (locale) {
    case "en":
      return `${at("month")} ${at("day")}, ${at("year")}, ${time}`;
    case "ja":
      return `${at("year")}/${at("month")}/${at("day")} ${time}`;
    default:
      return `${at("year")}. ${at("month")}. ${at("day")}. ${time}`;
  }
}

/**
 * A chat line's time of day: "09:42". `withDate` puts the month and day
 * first, "11월 11일 09:42", for a value read away from its day.
 */
export function formatClockTime(
  iso: string,
  locale: TimestampLocale = "ko",
  withDate = false,
): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return cachedFormat(CLOCK[locale], {
    timeZone: readerTimeZone(),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(withDate ? { month: "long", day: "numeric" } : {}),
  }).format(parsed);
}

const DAY_MS = 86_400_000;

/**
 * Where `at` falls on the wall clock of `timeZone`: its calendar day (days
 * since 1970-01-01 there) and how far into that day it is.
 */
export function zonedDay(
  at: number | Date,
  timeZone: string,
): { readonly day: number; readonly msIntoDay: number } {
  const date = new Date(at);
  const field = new Map(
    cachedFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((part) => [part.type, Number(part.value)]),
  );
  const of = (type: Intl.DateTimeFormatPartTypes): number =>
    field.get(type) ?? 0;
  return {
    day: Date.UTC(of("year"), of("month") - 1, of("day")) / DAY_MS,
    msIntoDay:
      ((of("hour") * 60 + of("minute")) * 60 + of("second")) * 1000 +
      date.getUTCMilliseconds(),
  };
}

/*
 * A table's time column: the year left out, the clock on 24 hours.
 * "12월 9일 09:02", "Dec 9, 09:02", "12月9日 9:02"; with `now`, a time on that
 * day or the one before reads "오늘 13:52" or "어제 17:31". The pattern is
 * assembled by hand like formatTimestamp's, for the same reason.
 */
const TABLE_OPTIONS: Record<TimestampLocale, Intl.DateTimeFormatOptions> = {
  ko: { month: "numeric", hour: "2-digit" },
  ja: { month: "numeric", hour: "numeric" },
  en: { month: "short", hour: "2-digit" },
};

const TABLE_DAY_WORDS: Record<
  TimestampLocale,
  { readonly today: string; readonly yesterday: string }
> = {
  ko: { today: "오늘", yesterday: "어제" },
  ja: { today: "今日", yesterday: "昨日" },
  en: { today: "Today", yesterday: "Yesterday" },
};

export function formatTableDateTime(
  value: string | Date,
  locale: TimestampLocale = "ko",
  options: {
    /** Names this day and the one before; without it every time has a date. */
    readonly now?: number | Date | undefined;
    readonly timeZone?: string | undefined;
    /** English names the day lower-case, "Answer by today 20:30". */
    readonly inSentence?: boolean | undefined;
    /** Leaves the clock off a time that is given by its date: "12월 9일". */
    readonly dateAlone?: boolean | undefined;
  } = {},
): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  const timeZone = options.timeZone ?? readerTimeZone();
  const parts = new Map(
    cachedFormat(CLOCK[locale], {
      ...TABLE_OPTIONS[locale],
      timeZone,
      day: "numeric",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(parsed)
      .map((part) => [part.type, part.value] as const),
  );
  const at = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.get(type) ?? "";
  const time = `${at("hour")}:${at("minute")}`;

  if (options.now !== undefined) {
    const daysAgo =
      zonedDay(options.now, timeZone).day - zonedDay(parsed, timeZone).day;
    const word =
      daysAgo === 0
        ? TABLE_DAY_WORDS[locale].today
        : daysAgo === 1
          ? TABLE_DAY_WORDS[locale].yesterday
          : undefined;
    if (word !== undefined)
      return `${options.inSentence ? word.toLowerCase() : word} ${time}`;
  }
  const date = {
    ko: `${at("month")}월 ${at("day")}일`,
    ja: `${at("month")}月${at("day")}日`,
    en: `${at("month")} ${at("day")}`,
  }[locale];
  if (options.dateAlone) return date;
  return `${date}${locale === "en" ? "," : ""} ${time}`;
}

/** The day alone, as a chat says it: "오늘", "어제", "12월 9일". */
export function formatDay(
  value: string | Date,
  locale: TimestampLocale = "ko",
  now: number | Date = Date.now(),
): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  const timeZone = readerTimeZone();
  const daysAgo = zonedDay(now, timeZone).day - zonedDay(parsed, timeZone).day;
  if (daysAgo === 0) return TABLE_DAY_WORDS[locale].today;
  if (daysAgo === 1) return TABLE_DAY_WORDS[locale].yesterday;
  return formatTableDateTime(parsed, locale, { dateAlone: true });
}

// The server names a saved setting by its Seoul second, `-2` and on for a tie.
const SETTING_LABEL = /^(\d{4}-\d{2}-\d{2})_(\d{2}:\d{2}:\d{2})(?:-(\d+))?$/;

/**
 * The server's name for a saved setting, read as when it was saved. `others`
 * are names shown beside it: one saved in the same minute at another second
 * makes it say the second.
 */
export function formatSettingLabel(
  label: string,
  locale: TimestampLocale = "ko",
  others: readonly string[] = [],
): string {
  const [, day, time = "", tie] = SETTING_LABEL.exec(label) ?? [];
  if (day === undefined) return label;
  let at = formatTableDateTime(`${day}T${time}+09:00`, locale);
  const second = `${day}_${time}`;
  const minute = second.slice(0, -2);
  if (
    others.some(
      (other) => other.startsWith(minute) && !other.startsWith(second),
    )
  )
    at = at.replace(/:\d{2}/, `$&:${time.slice(-2)}`);
  return tie === undefined ? at : `${at} (${tie})`;
}

const DURATION_WORDS: Record<
  TimestampLocale,
  {
    readonly under: string;
    readonly minutes: (m: number) => string;
    readonly hours: (h: number, m: number) => string;
  }
> = {
  ko: {
    under: "1분 미만",
    minutes: (m) => `${m}분`,
    hours: (h, m) => (m === 0 ? `${h}시간` : `${h}시간 ${m}분`),
  },
  en: {
    under: "<1 min",
    minutes: (m) => `${m} min`,
    hours: (h, m) => (m === 0 ? `${h} h` : `${h} h ${m} min`),
  },
  ja: {
    under: "1分未満",
    minutes: (m) => `${m}分`,
    hours: (h, m) => (m === 0 ? `${h}時間` : `${h}時間${m}分`),
  },
};

/**
 * How long something took between the two times, in whole minutes: "18분",
 * "1시간 5분", "1분 미만". Null when either end is not a time or `to` comes
 * first.
 */
export function formatDuration(
  ms: number,
  locale: TimestampLocale = "ko",
): string | null {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const minutes = Math.floor(ms / 60_000);
  const words = DURATION_WORDS[locale];
  if (minutes < 1) return words.under;
  if (minutes < 60) return words.minutes(minutes);
  return words.hours(Math.floor(minutes / 60), minutes % 60);
}
