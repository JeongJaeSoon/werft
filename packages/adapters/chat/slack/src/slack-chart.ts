import { CHART_KIND_VALUES, type ChartKind } from "@werft-ai/contracts";

/** What Slack's chart takes, and how many a message does (data_visualization). */
export const SLACK_CHART_MAX = {
  charts: 2,
  title: 50,
  label: 20,
  points: 20,
  series: 12,
  segments: 12,
};

export type SlackChart = {
  kind: ChartKind;
  title: string;
  /** What the categories are, from the table's first heading; "" for none. */
  axis: string;
  categories: string[];
  series: { name: string; values: number[] }[];
};

const NUMBER = /^[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?$/;

function chartNumber(cell: string): number | null {
  const text = cell.replace(/\s*%$/, "");
  return /\d/.test(text) && NUMBER.test(text)
    ? Number(text.replaceAll(",", ""))
    : null;
}

/** The table as a chart Slack can draw; null when one of its limits is passed. */
export function chartOf(
  kind: string,
  title: string,
  rows: readonly string[][],
): SlackChart | null {
  const known = CHART_KIND_VALUES.find((one) => one === kind);
  const [head = [], ...points] = rows;
  const names = head.slice(1);
  const categories = points.map((row) => row[0] ?? "");
  const values = names.map((_, column) =>
    points.map((row) => chartNumber(row[column + 1] ?? "")),
  );
  const max = SLACK_CHART_MAX;
  const pie = known === "pie";
  const labels = (words: readonly string[]) =>
    new Set(words).size === words.length &&
    words.every((word) => word !== "—" && word.length <= max.label);
  if (
    known === undefined ||
    title === "" ||
    title.length > max.title ||
    points.length === 0 ||
    points.length > (pie ? max.segments : max.points) ||
    names.length === 0 ||
    names.length > (pie ? 1 : max.series) ||
    !labels(names) ||
    !labels(categories) ||
    values.some((column) =>
      column.some((value) => value === null || (pie && value <= 0)),
    )
  ) {
    return null;
  }
  return {
    kind: known,
    title,
    axis: head[0] === "—" ? "" : (head[0] ?? ""),
    categories,
    series: names.map((name, column) => ({
      name,
      values: (values[column] ?? []).map(Number),
    })),
  };
}

/** A chart block; null when a guarded word no longer fits or names one thing. */
export function slackChartBlock(
  chart: SlackChart,
  guard: (text: string) => string,
): unknown {
  const title = guard(chart.title);
  const categories = chart.categories.map(guard);
  const names = chart.series.map(({ name }) => guard(name));
  const label = guard(chart.axis);
  const fits = (words: readonly string[]) =>
    new Set(words).size === words.length &&
    words.every(
      (word) => word.trim() !== "" && word.length <= SLACK_CHART_MAX.label,
    );
  if (
    title.trim() === "" ||
    title.length > SLACK_CHART_MAX.title ||
    !fits(categories) ||
    !fits(names)
  ) {
    return null;
  }
  const points = (values: readonly number[]) =>
    values.map((value, index) => ({ label: categories[index], value }));
  return {
    type: "data_visualization",
    title,
    chart:
      chart.kind === "pie"
        ? { type: "pie", segments: points(chart.series[0]?.values ?? []) }
        : {
            type: chart.kind,
            series: chart.series.map(({ values }, index) => ({
              name: names[index],
              data: points(values),
            })),
            axis_config: {
              categories,
              ...(label.trim() === "" || label.length > SLACK_CHART_MAX.title
                ? {}
                : { x_label: label }),
            },
          },
  };
}
