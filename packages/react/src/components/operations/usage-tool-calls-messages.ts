import type { Locale } from "../../messages/index.ts";

/** The tools tab's first card: every tool's calls per day. */
export interface UsageToolCallsMessages {
  readonly title: string;
  /** Beside the period's calls: "실패 536". */
  readonly failed: (failed: string) => string;
  /** A bar's calls in its tooltip. */
  readonly called: (calls: string) => string;
  /** The chart's name: per day or week, over how many days. */
  readonly chart: (days: number, week: boolean) => string;
  readonly chartHours: (hours: number) => string;
}

export const USAGE_TOOL_CALLS_MESSAGES: Readonly<
  Record<Locale, UsageToolCallsMessages>
> = {
  ko: {
    title: "도구 호출",
    failed: (failed) => `실패 ${failed}`,
    called: (calls) => `호출 ${calls}`,
    chartHours: (hours) => `시간별 도구 호출, ${hours}시간`,
    chart: (days, week) => `${week ? "주별" : "일자별"} 도구 호출, ${days}일`,
  },
  en: {
    title: "Tool calls",
    failed: (failed) => `${failed} failed`,
    called: (calls) => `Calls ${calls}`,
    chartHours: (hours) => `Tool calls per hour, ${hours} hours`,
    chart: (days, week) =>
      `Tool calls per ${week ? "week" : "day"}, ${days === 1 ? "1 day" : `${days} days`}`,
  },
  ja: {
    title: "ツール呼び出し",
    failed: (failed) => `失敗 ${failed}`,
    called: (calls) => `呼び出し ${calls}`,
    chartHours: (hours) => `時間別ツール呼び出し、${hours}時間`,
    chart: (days, week) => `${week ? "週別" : "日別"}ツール呼び出し、${days}日`,
  },
};
