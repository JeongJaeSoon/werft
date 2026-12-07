import type { Locale } from "../../messages/index.ts";

export interface QueueHistoryMessages {
  readonly title: string;
  readonly description: string;
  readonly inLine: string;
  readonly slots: string;
  readonly unrecorded: string;
  /** The chart's accessible name: the span, the latest and the highest. */
  readonly summary: (latest: string, highest: number, slots: string) => string;
  /** No value for a minute or an hour. */
  readonly none: string;
  readonly empty: string;
  readonly hoursAgo: (hours: number) => string;
  readonly now: string;
  readonly table: string;
  readonly hour: string;
  readonly highestInLine: string;
  readonly unrecordedMinutes: string;
}

export const QUEUE_HISTORY_MESSAGES: Readonly<
  Record<Locale, QueueHistoryMessages>
> = {
  ko: {
    title: "시간별 실행 대기열",
    description:
      "최근 24시간 동안 분마다 기록한, 슬롯을 기다리는 세션 수와 동시 실행 슬롯 수입니다. 일정 짜기가 돌지 않은 분은 빈칸으로 남습니다.",
    inLine: "슬롯을 기다리는 세션",
    slots: "동시 실행 슬롯",
    unrecorded: "빈칸: 기록 없음",
    summary: (latest, highest, slots) =>
      `최근 24시간 슬롯을 기다리는 세션 수. 지금 ${latest}, 가장 많을 때 ${highest}, 동시 실행 슬롯 ${slots}.`,
    none: "기록 없음",
    empty: "아직 기록된 대기열이 없습니다.",
    hoursAgo: (hours) => `${hours}시간 전`,
    now: "지금",
    table: "시간별 표로 보기",
    hour: "시각",
    highestInLine: "가장 많이 기다린 세션 수",
    unrecordedMinutes: "기록 없는 분",
  },
  en: {
    title: "Execution queue over time",
    description:
      "Sessions waiting for a slot and the concurrent slots, recorded each minute over the last 24 hours. A minute the scheduler did not run is left blank.",
    inLine: "Sessions waiting for a slot",
    slots: "Concurrent slots",
    unrecorded: "Blank: not recorded",
    summary: (latest, highest, slots) =>
      `Sessions waiting for a slot over the last 24 hours. Now ${latest}, most ${highest}, concurrent slots ${slots}.`,
    none: "Not recorded",
    empty: "Nothing has been recorded for the queue yet.",
    hoursAgo: (hours) => `${hours}h ago`,
    now: "Now",
    table: "Show as an hourly table",
    hour: "Time",
    highestInLine: "Most sessions waiting",
    unrecordedMinutes: "Minutes not recorded",
  },
  ja: {
    title: "時間ごとの実行キュー",
    description:
      "直近24時間、1分ごとに記録した、スロットを待つセッション数と同時実行スロット数です。スケジューラーが動かなかった分は空欄のままです。",
    inLine: "スロットを待つセッション",
    slots: "同時実行スロット",
    unrecorded: "空欄: 記録なし",
    summary: (latest, highest, slots) =>
      `直近24時間のスロットを待つセッション数。現在 ${latest}、最多 ${highest}、同時実行スロット ${slots}。`,
    none: "記録なし",
    empty: "まだキューの記録がありません。",
    hoursAgo: (hours) => `${hours}時間前`,
    now: "現在",
    table: "時間ごとの表で見る",
    hour: "時刻",
    highestInLine: "待ったセッションの最多数",
    unrecordedMinutes: "記録のない分",
  },
};
