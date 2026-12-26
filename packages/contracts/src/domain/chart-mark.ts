export const CHART_KIND_VALUES = ["bar", "line", "area", "pie"] as const;
export type ChartKind = (typeof CHART_KIND_VALUES)[number];

/**
 * How an agent asks for a Markdown table as a chart: this comment after the
 * title over the table. Where no chart is drawn the comment is left out, and
 * the title and the table say the same.
 */
export const CHART_MARK = /<!--[ \t]*chart:[ \t]*(\w+)[ \t]*-->/;
