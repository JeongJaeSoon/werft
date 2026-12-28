import { describe, expect, test } from "bun:test";
import type { OtlpMetric } from "@werft-ai/observability";
import { encodeMetrics } from "@werft-ai/observability/otel";
import { decodeMetrics } from "@werft-ai/observability/testing";
import type { Family } from "./families.ts";
import { OTEL_METRICS } from "./otel-names.ts";
import { otlpMetrics, totalsOf } from "./otlp-metrics.ts";

test("the metrics reference lists every OTLP name with its unit, in each language", async () => {
  const rows = Object.entries(OTEL_METRICS).map(
    ([name, { name: otlp, unit }]) =>
      `| \`werft_${name}\` | \`${otlp}\` | \`${unit}\` |`,
  );
  // Each path written whole, so a change to a page selects this test.
  for (const url of [
    new URL(
      "../../../docs/content/docs/run-server/self-hosting/reference/metrics.mdx",
      import.meta.url,
    ),
    new URL(
      "../../../docs/content/docs/run-server/self-hosting/reference/metrics.en.mdx",
      import.meta.url,
    ),
    new URL(
      "../../../docs/content/docs/run-server/self-hosting/reference/metrics.ja.mdx",
      import.meta.url,
    ),
  ]) {
    const page = await Bun.file(url).text();
    expect(rows.filter((row) => !page.includes(row))).toEqual([]);
  }
});

const SINCE = 1_000_000;
const FIRST = 2_000_000;
const NEXT = FIRST + 60_000;

/** What /metrics renders, in small: turns, their time, and who waits. */
function families(
  given: {
    completed?: number;
    failed?: number;
    le?: [number, number, number];
    sum?: number;
    waiting?: number;
  } = {},
): Family[] {
  const [one, five, all] = given.le ?? [1, 3, 4];
  const status = { status: "completed" };
  return [
    {
      name: "turns_total",
      type: "counter",
      help: "Turns.",
      samples: [
        { labels: status, value: given.completed ?? 10 },
        ...(given.failed === undefined
          ? []
          : [{ labels: { status: "failed" }, value: given.failed }]),
      ],
    },
    {
      name: "turn_duration_seconds",
      type: "histogram",
      help: "Turn time.",
      samples: [
        { suffix: "_bucket", labels: { ...status, le: "1" }, value: one },
        { suffix: "_bucket", labels: { ...status, le: "5" }, value: five },
        { suffix: "_bucket", labels: { ...status, le: "+Inf" }, value: all },
        { suffix: "_sum", labels: status, value: given.sum ?? 20 },
        { suffix: "_count", labels: status, value: all },
      ],
    },
    {
      name: "launch_queue_sessions",
      type: "gauge",
      help: "Waiting.",
      samples: [{ labels: {}, value: given.waiting ?? 0 }],
    },
  ];
}

/** Through the bytes a receiver is sent. */
const received = (metrics: OtlpMetric[]) =>
  new Map(
    decodeMetrics(
      encodeMetrics({ "service.name": "werft-metrics" }, metrics),
    ).metrics.map((metric) => [metric.name, metric]),
  );

describe("cumulative, as Grafana Cloud counts", () => {
  test("every total since the one start, buckets each their own part", () => {
    const got = received(
      otlpMetrics(families({ completed: 12 }), {
        temporality: "cumulative",
        sinceMs: SINCE,
        atMs: NEXT,
      }),
    );
    expect(got.get("werft.turns")).toEqual({
      name: "werft.turns",
      unit: "{turn}",
      kind: "sum",
      temporality: "cumulative",
      monotonic: true,
      points: [
        {
          attributes: { status: "completed" },
          startMs: SINCE,
          atMs: NEXT,
          value: 12,
        },
      ],
    });
    expect(got.get("werft.turn.duration")).toEqual({
      name: "werft.turn.duration",
      unit: "s",
      kind: "histogram",
      temporality: "cumulative",
      points: [
        {
          attributes: { status: "completed" },
          startMs: SINCE,
          atMs: NEXT,
          count: 4,
          sum: 20,
          counts: [1, 2, 1],
          bounds: [1, 5],
        },
      ],
    });
  });
});

describe("delta, as Datadog counts", () => {
  const told = totalsOf(families(), FIRST);
  const delta = (now: Family[], from = told as typeof told | null) =>
    received(
      otlpMetrics(now, { temporality: "delta", told: from, atMs: NEXT }),
    );

  test("only what was added since the last time, from the last time", () => {
    const got = delta(families({ completed: 13, le: [1, 5, 7], sum: 27.5 }));
    expect(got.get("werft.turns")).toMatchObject({
      temporality: "delta",
      monotonic: true,
      points: [{ startMs: FIRST, atMs: NEXT, value: 3 }],
    });
    expect(got.get("werft.turn.duration")).toMatchObject({
      temporality: "delta",
      points: [
        { startMs: FIRST, atMs: NEXT, count: 3, sum: 7.5, counts: [0, 2, 1] },
      ],
    });
  });

  test("the first time only says where to go on from: no counter, gauges as they are", () => {
    const got = delta(families({ waiting: 2 }), null);
    expect([...got.keys()]).toEqual(["werft.launch_queue.sessions"]);
    expect(got.get("werft.launch_queue.sessions")?.points[0]?.value).toBe(2);
  });

  test("nothing added is not told, so the same totals twice count once", () => {
    const now = families({ completed: 13 });
    expect(delta(now).get("werft.turns")?.points[0]?.value).toBe(3);
    expect(delta(now, totalsOf(now, NEXT)).has("werft.turns")).toBe(false);
  });

  test("a total that went down sends no negative, and goes on from there", () => {
    const fewer = families({ completed: 4, le: [0, 1, 1], sum: 3 });
    const got = delta(fewer);
    expect(got.has("werft.turns")).toBe(false);
    expect(got.has("werft.turn.duration")).toBe(false);
    expect(
      delta(
        families({ completed: 5, le: [0, 1, 1], sum: 3 }),
        totalsOf(fewer, NEXT),
      ).get("werft.turns")?.points[0]?.value,
    ).toBe(1);
  });

  test("a label not seen before began at zero; a metric a release added did not", () => {
    expect(delta(families({ failed: 2 })).get("werft.turns")?.points).toEqual([
      {
        attributes: { status: "failed" },
        startMs: FIRST,
        atMs: NEXT,
        value: 2,
      },
    ]);
    const before = {
      ...told,
      families: told.families.filter((name) => name !== "turns_total"),
    };
    expect(delta(families({ completed: 500 }), before).has("werft.turns")).toBe(
      false,
    );
  });

  test("what was told survives the database's JSON", () => {
    const back = JSON.parse(JSON.stringify(told));
    expect(
      delta(families({ completed: 11 }), back).get("werft.turns")?.points[0]
        ?.value,
    ).toBe(1);
  });
});
