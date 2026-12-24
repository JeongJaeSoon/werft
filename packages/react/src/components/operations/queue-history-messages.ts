import type { Locale } from "../../messages/index.ts";

/** How far back the seats chart draws. */
export type QueueHistorySpan = "hour" | "day";

export interface QueueHistoryMessages {
  readonly title: string;
  /** Under the seats in use now of all of them, "4 / 10". */
  readonly figure: string;
  /** Names the choice between the last hour and the last 24. */
  readonly span: string;
  readonly spans: Readonly<Record<QueueHistorySpan, string>>;
  readonly used: string;
  readonly inLine: string;
  readonly unrecorded: string;
  readonly note: string;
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
  readonly table: string;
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
    figure: "쓰는 자리 / 전체 자리",
    span: "기간",
    spans: { hour: "1시간", day: "24시간" },
    used: "쓰는 자리",
    inLine: "줄 선 세션",
    unrecorded: "빈칸: 기록 없음",
    note: "자리가 다 차면 새 일은 줄을 서고, 자리가 나는 대로 우선순위에 따라 시작합니다. 거절되지 않습니다.",
    summary: (span, used, inLine, highest) =>
      `지난 ${span}의 실행 자리. 지금 쓰는 자리 ${used}, 줄 선 세션 ${inLine}, 가장 길었던 줄 ${highest}.`,
    none: "기록 없음",
    empty: "이 기간에 기록된 실행 자리가 없습니다.",
    table: "표로 보기",
    time: "시각",
    highestUsed: "가장 많이 쓴 자리",
    highestInLine: "가장 길었던 줄",
    limit: "전체 자리",
    unrecordedMinutes: "기록 없는 분",
  },
  en: {
    title: "Execution seats",
    figure: "seats in use / all seats",
    span: "Period",
    spans: { hour: "1 hour", day: "24 hours" },
    used: "Seats in use",
    inLine: "Sessions in line",
    unrecorded: "Blank: not recorded",
    note: "When seats are full, new work lines up and starts by priority as seats free up. Nothing is refused.",
    summary: (span, used, inLine, highest) =>
      `Execution seats over the last ${span}. Seats in use now ${used}, sessions in line ${inLine}, longest line ${highest}.`,
    none: "Not recorded",
    empty: "No seat use was recorded in this period.",
    table: "Show as a table",
    time: "Time",
    highestUsed: "Most seats in use",
    highestInLine: "Longest line",
    limit: "All seats",
    unrecordedMinutes: "Minutes not recorded",
  },
  ja: {
    title: "実行枠",
    figure: "使用中の枠 / 全体の枠",
    span: "期間",
    spans: { hour: "1時間", day: "24時間" },
    used: "使用中の枠",
    inLine: "待機中のセッション",
    unrecorded: "空欄: 記録なし",
    note: "枠が埋まると新しい作業は待機し、空き次第、優先順位に従って開始します。拒否はされません。",
    summary: (span, used, inLine, highest) =>
      `直近${span}の実行枠。現在使用中の枠 ${used}、待機中のセッション ${inLine}、最長の待機列 ${highest}。`,
    none: "記録なし",
    empty: "この期間に記録された実行枠はありません。",
    table: "表で見る",
    time: "時刻",
    highestUsed: "使用中の枠の最多数",
    highestInLine: "最長の待機列",
    limit: "全体の枠",
    unrecordedMinutes: "記録のない分",
  },
};
