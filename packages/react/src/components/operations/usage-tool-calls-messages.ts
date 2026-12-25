import type { Locale } from "../../messages/index.ts";

/** The tools tab's first card: every tool's calls per day. */
export interface UsageToolCallsMessages {
  readonly title: string;
  /** Beside the period's calls: "실패 536". */
  readonly failed: (failed: string) => string;
  /** Names the chart and table switch. */
  readonly view: string;
  readonly chartView: string;
  readonly tableView: string;
  readonly day: string;
  /** The table's first column when its rows are hours. */
  readonly hour: string;
  /** The table's first column when its rows are weeks. */
  readonly week: string;
  /** The table's column of the days in each week. */
  readonly days: string;
  readonly dayCount: (days: number) => string;
  readonly calls: string;
  /** The chart's name: per day or week, over how many days. */
  readonly chart: (days: number, week: boolean) => string;
  readonly chartHours: (hours: number) => string;
  readonly tip: (day: string, calls: string, failed: string) => string;
}

export const USAGE_TOOL_CALLS_MESSAGES: Readonly<
  Record<Locale, UsageToolCallsMessages>
> = {
  ko: {
    title: "도구 호출",
    failed: (failed) => `실패 ${failed}`,
    view: "보기",
    chartView: "그래프와 숫자",
    tableView: "표",
    day: "날짜",
    hour: "시각 (UTC)",
    chartHours: (hours) => `시간별 도구 호출, ${hours}시간`,
    week: "기간",
    days: "일수",
    dayCount: (days) => `${days}일`,
    calls: "도구 호출",
    chart: (days, week) => `${week ? "주별" : "일자별"} 도구 호출, ${days}일`,
    tip: (day, calls, failed) => `${day} · 호출 ${calls} · 실패 ${failed}`,
  },
  en: {
    title: "Tool calls",
    failed: (failed) => `${failed} failed`,
    view: "View",
    chartView: "Chart and figure",
    tableView: "Table",
    day: "Date",
    hour: "Time (UTC)",
    chartHours: (hours) => `Tool calls per hour, ${hours} hours`,
    week: "Period",
    days: "Days",
    dayCount: (days) => (days === 1 ? "1 day" : `${days} days`),
    calls: "Tool calls",
    chart: (days, week) =>
      `Tool calls per ${week ? "week" : "day"}, ${days === 1 ? "1 day" : `${days} days`}`,
    tip: (day, calls, failed) => `${day} · Calls ${calls} · Failed ${failed}`,
  },
  ja: {
    title: "ツール呼び出し",
    failed: (failed) => `失敗 ${failed}`,
    view: "表示",
    chartView: "グラフと数値",
    tableView: "表",
    day: "日付",
    hour: "時刻 (UTC)",
    chartHours: (hours) => `時間別ツール呼び出し、${hours}時間`,
    week: "期間",
    days: "日数",
    dayCount: (days) => `${days}日間`,
    calls: "ツール呼び出し",
    chart: (days, week) => `${week ? "週別" : "日別"}ツール呼び出し、${days}日`,
    tip: (day, calls, failed) => `${day} · 呼び出し ${calls} · 失敗 ${failed}`,
  },
};
