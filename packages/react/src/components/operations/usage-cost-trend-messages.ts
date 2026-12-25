import type { Locale } from "../../messages/index.ts";

export interface UsageCostTrendMessages {
  readonly title: string;
  readonly view: string;
  readonly chartView: string;
  readonly tableView: string;
  /** Names the chart and the table: what splits it and over which period. */
  readonly chart: (split: string, period: string) => string;
  /** The period picker's 24 hours. */
  readonly hours24: string;
  readonly when: string;
  readonly total: string;
  /** The grey part: every name past the four, `count` of them when known. */
  readonly rest: (count: number | undefined) => string;
  /** A share with no name: no agent, person or team, or no model metered. */
  readonly noName: string;
  readonly deletedAgent: string;
  readonly partial: string;
  /** A table row's day with cost not reported. */
  readonly notReported: string;
  readonly dayCount: (days: number) => string;
  readonly weekNote: string;
  readonly note: string;
}

export const USAGE_COST_TREND_MESSAGES: Readonly<
  Record<Locale, UsageCostTrendMessages>
> = {
  ko: {
    title: "비용 추이",
    view: "보기",
    chartView: "그래프",
    tableView: "표",
    chart: (split, period) => `비용 추이 · ${split}별, ${period}`,
    hours24: "24시간",
    when: "때",
    total: "합계",
    rest: (count) => (count === undefined ? "나머지" : `나머지 ${count}개`),
    noName: "이름 없음",
    deletedAgent: "삭제된 에이전트",
    partial: "보고 안 된 비용 있음",
    notReported: "보고 안 됨",
    dayCount: (days) => `${days}일`,
    weekNote:
      "7일씩 묶었습니다. 마지막 묶음이 오늘까지이고, 첫 묶음은 더 짧을 수 있습니다(표에 날 수).",
    note: "추정값이라 모델 회사의 청구액과 다를 수 있습니다.",
  },
  en: {
    title: "Cost over time",
    view: "View",
    chartView: "Chart",
    tableView: "Table",
    chart: (split, period) =>
      `Cost over time by ${split.toLowerCase()}, ${period}`,
    hours24: "24 hours",
    when: "When",
    total: "Total",
    rest: (count) => (count === undefined ? "Others" : `${count} more`),
    noName: "No name",
    deletedAgent: "Deleted agent",
    partial: "some cost not reported",
    notReported: "not reported",
    dayCount: (days) => (days === 1 ? "1 day" : `${days} days`),
    weekNote:
      "Grouped by 7 days; the last group ends today and the first may be shorter (days in the table).",
    note: "An estimate; it may differ from the provider's bill.",
  },
  ja: {
    title: "費用の推移",
    view: "表示",
    chartView: "グラフ",
    tableView: "表",
    chart: (split, period) => `費用の推移 · ${split}別、${period}`,
    hours24: "24時間",
    when: "日時",
    total: "合計",
    rest: (count) => (count === undefined ? "残り" : `残り ${count} 件`),
    noName: "名前なし",
    deletedAgent: "削除されたエージェント",
    partial: "未報告のコストあり",
    notReported: "未報告",
    dayCount: (days) => `${days} 日`,
    weekNote:
      "7 日ずつまとめています。最後のまとまりは今日までで、最初のまとまりは短いことがあります(日数は表に)。",
    note: "推定値のため、モデル提供会社の請求額と異なる場合があります。",
  },
};
