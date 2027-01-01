import type { Locale } from "../../messages/index.ts";

/** How far back the seats chart draws. */
export type QueueHistorySpan = "hour" | "day";

export interface QueueHistoryMessages {
  readonly title: string;
  /** Names the choice between the last hour and the last 24. */
  readonly span: string;
  readonly spans: Readonly<Record<QueueHistorySpan, string>>;
  readonly used: string;
  readonly inLine: string;
  readonly unrecorded: string;
  /** The chart's accessible name; `used` and `inLine` are the latest. */
  readonly summary: (
    span: string,
    used: string,
    inLine: string,
    highest: string,
  ) => string;
  /** No value for a minute or a row of minutes. */
  readonly none: string;
  readonly empty: string;
  readonly time: string;
  readonly highestUsed: string;
  readonly highestInLine: string;
  readonly limit: string;
  readonly unrecordedMinutes: string;
}

export const QUEUE_HISTORY_MESSAGES: Readonly<
  Record<Locale, QueueHistoryMessages>
> = {
  ko: {
    title: "실행 자리",
    span: "기간",
    spans: { hour: "1시간", day: "24시간" },
    used: "사용 중인 자리",
    inLine: "대기 중인 세션",
    unrecorded: "빈칸: 기록 없음",
    summary: (span, used, inLine, highest) =>
      `지난 ${span}의 실행 자리. 지금 사용 중인 자리 ${used}, 대기 중인 세션 ${inLine}, 최대 대기 수 ${highest}.`,
    none: "기록 없음",
    empty: "이 기간에 기록된 실행 자리가 없습니다.",
    time: "시각",
    highestUsed: "최대 사용 자리 수",
    highestInLine: "최대 대기 수",
    limit: "전체 자리",
    unrecordedMinutes: "기록 없는 분",
  },
  en: {
    title: "Execution slots",
    span: "Period",
    spans: { hour: "1 hour", day: "24 hours" },
    used: "Slots in use",
    inLine: "Waiting sessions",
    unrecorded: "Blank: not recorded",
    summary: (span, used, inLine, highest) =>
      `Execution slots over the last ${span}. Slots in use now ${used}, waiting sessions ${inLine}, most waiting ${highest}.`,
    none: "Not recorded",
    empty: "No slot use was recorded in this period.",
    time: "Time",
    highestUsed: "Most slots in use",
    highestInLine: "Most waiting",
    limit: "All slots",
    unrecordedMinutes: "Minutes not recorded",
  },
  ja: {
    title: "実行枠",
    span: "期間",
    spans: { hour: "1時間", day: "24時間" },
    used: "使用中の枠",
    inLine: "待機中のセッション",
    unrecorded: "空欄: 記録なし",
    summary: (span, used, inLine, highest) =>
      `直近${span}の実行枠。現在使用中の枠 ${used}、待機中のセッション ${inLine}、最大待機数 ${highest}。`,
    none: "記録なし",
    empty: "この期間に記録された実行枠はありません。",
    time: "時刻",
    highestUsed: "最大使用枠数",
    highestInLine: "最大待機数",
    limit: "全体の枠",
    unrecordedMinutes: "記録のない分",
  },
};
