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
  /** What a hatched bar means. */
  readonly hatch: string;
  /** The same where a bar is also hatched for cost not reported yet. */
  readonly hatchUnreported: string;
  /** In a bar's tooltip while its time is not over. */
  readonly counting: string;
  /** The last bar's name while its time is not over. */
  readonly now: Readonly<Record<"hour" | "day" | "week" | "fortnight", string>>;
  readonly average: Readonly<Record<"hour" | "day" | "week", string>>;
  readonly perSession: (usd: string) => string;
  /** After it, when the conversation calls' cost is left out of it. */
  readonly withoutTalk: string;
  /** Lifts the pick of one name. */
  readonly all: string;
  readonly details: string;
  /** The details of one measure. */
  readonly detail: {
    readonly total: string;
    readonly busiest: Readonly<Record<"hour" | "day" | "week", string>>;
    readonly perSession: string;
    readonly weekdays: string;
    /** Monday first. */
    readonly weekdayNames: readonly string[];
    readonly names: (split: string) => string;
    /** The small charts share one scale. */
    readonly sameScale: string;
    readonly none: string;
    readonly close: string;
    /** Lets the pressed bar go. */
    readonly unpick: string;
  };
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
    hatch: "빗금은 날이 다 차지 않은 구간입니다.",
    hatchUnreported:
      "빗금은 날이 다 차지 않았거나 비용이 아직 다 보고되지 않은 구간입니다.",
    counting: "아직 세는 중",
    now: {
      hour: "지금",
      day: "오늘",
      week: "최근 7일",
      fortnight: "최근 2주",
    },
    average: {
      hour: "한 시간 평균",
      day: "하루 평균",
      week: "한 주 평균",
    },
    perSession: (usd) => `세션당 ${usd}`,
    withoutTalk: "대화 제외",
    all: "모두",
    details: "자세히",
    detail: {
      total: "기간 합계",
      busiest: {
        hour: "가장 많은 시간",
        day: "가장 많은 날",
        week: "가장 많은 주",
      },
      perSession: "세션당",
      weekdays: "요일별 평균",
      weekdayNames: ["월", "화", "수", "목", "금", "토", "일"],
      names: (split) => `${split} 나눠 보기`,
      sameScale: "모두 같은 눈금",
      none: "이 기간의 기록이 없습니다.",
      close: "닫기",
      unpick: "날짜 선택 해제",
    },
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
    hatch: "Hatched: a period that is not complete.",
    hatchUnreported:
      "Hatched: a period that is not complete, or with cost not reported yet.",
    counting: "still counting",
    now: {
      hour: "Now",
      day: "Today",
      week: "Last 7 days",
      fortnight: "2 weeks",
    },
    average: {
      hour: "Hourly average",
      day: "Daily average",
      week: "Weekly average",
    },
    perSession: (usd) => `${usd} per session`,
    withoutTalk: "without conversations",
    all: "All",
    details: "Details",
    detail: {
      total: "Period total",
      busiest: {
        hour: "Busiest hour",
        day: "Busiest day",
        week: "Busiest week",
      },
      perSession: "Per session",
      weekdays: "Average by weekday",
      weekdayNames: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
      names: (split) => `Split by ${split.toLowerCase()}`,
      sameScale: "All on one scale",
      none: "No records in this period.",
      close: "Close",
      unpick: "Clear the picked day",
    },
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
    hatch: "斜線は、まだ終わっていない期間です。",
    hatchUnreported:
      "斜線は、まだ終わっていないか、費用がまだすべて報告されていない期間です。",
    counting: "集計中",
    now: {
      hour: "現在",
      day: "今日",
      week: "直近7日",
      fortnight: "直近2週",
    },
    average: {
      hour: "1時間の平均",
      day: "1日の平均",
      week: "1週間の平均",
    },
    perSession: (usd) => `セッションあたり ${usd}`,
    withoutTalk: "会話を除く",
    all: "すべて",
    details: "詳細",
    detail: {
      total: "期間の合計",
      busiest: {
        hour: "最も多い時間",
        day: "最も多い日",
        week: "最も多い週",
      },
      perSession: "セッションあたり",
      weekdays: "曜日別の平均",
      weekdayNames: ["月", "火", "水", "木", "金", "土", "日"],
      names: (split) => `${split}別の内訳`,
      sameScale: "すべて同じ目盛り",
      none: "この期間の記録はありません。",
      close: "閉じる",
      unpick: "日付の選択を解除",
    },
  },
};
