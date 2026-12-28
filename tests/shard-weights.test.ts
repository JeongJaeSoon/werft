import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  domainMedians,
  domainReports,
  fileSeconds,
  latestReports,
  parseArgs,
  plan,
  render,
  yaml,
} from "../.github/scripts/shard-weights.ts";

const processes = new Map([["d", 4]]);

const xml = `<testsuites>
  <testsuite name="a.test.ts" file="a.test.ts" time="12.5" hostname="x">
    <testsuite name="inner" file="a.test.ts" time="3" hostname="x">
  <testsuite name="b.test.ts" file="b.test.ts" time="2" hostname="x">
`;

test("reads only a file's own top-level suite time", () => {
  expect(fileSeconds(xml)).toEqual(
    new Map([
      ["a.test.ts", 12.5],
      ["b.test.ts", 2],
    ]),
  );
});

test("uses the fewest shards whose slowest stays within the target", () => {
  const seconds = new Map([
    ["big.test.ts", 100],
    ["mid.test.ts", 60],
    ["small.test.ts", 40],
  ]);
  const p = plan(seconds, 1, 100, 120);
  expect(p.shards).toBe(2);
  expect(p.worst).toBe(100);
  expect(p.ok).toBe(true);
});

test("processes share a shard's files, and none is quicker than its longest file", () => {
  const even = new Map(["a", "b", "c", "d"].map((file) => [file, 100]));
  expect(plan(even, 4, 100, 120)).toMatchObject({ shards: 1, worst: 100 });
  expect(plan(even, 2, 100, 120)).toMatchObject({ shards: 2, worst: 100 });
  const long = new Map([...even, ["e", 300]]);
  expect(plan(long, 4, 300, 360)).toMatchObject({ shards: 1, worst: 300 });
});

test("a file longer than the limit cannot be split and is reported", () => {
  const p = plan(new Map([["huge.test.ts", 500]]), 4, 300, 360);
  expect(p.ok).toBe(false);
});

test("only files at the weight floor get a weight, rounded", () => {
  const p = plan(
    new Map([
      ["at.test.ts", 15.4],
      ["under.test.ts", 14.9],
    ]),
    4,
    300,
    360,
  );
  expect(p.weights).toEqual({ "at.test.ts": 15 });
  const exact = plan(new Map([["at.test.ts", 15]]), 4, 300, 360);
  expect(exact.weights).toEqual({ "at.test.ts": 15 });
});

test("a suite without time is skipped and a file's top-level suites add up", () => {
  const sums = `<testsuites>
  <testsuite name="n" file="n.test.ts" hostname="x">
  <testsuite name="y1" file="y.test.ts" time="2" hostname="x">
  <testsuite name="y2" file="y.test.ts" time="3" hostname="x">
`;
  expect(fileSeconds(sums)).toEqual(new Map([["y.test.ts", 5]]));
});

test("a worst shard exactly at the max is still ok", () => {
  const p = plan(new Map([["f.test.ts", 360]]), 4, 300, 360);
  expect(p.worst).toBe(360);
  expect(p.ok).toBe(true);
});

test("a domain without files reports no slowest shard and is not an error", () => {
  const r = render(new Map([["d", [new Map()]]]), processes, 300, 360);
  expect(r.err).toEqual([]);
  expect(r.out[0]).toBe("# d: 0s of tests in 0 files, slowest shard ~0s");
});

const suite = (file: string, time: number) =>
  `<testsuites>\n  <testsuite name="${file}" file="${file}" time="${time}">\n`;

test("latestReports merges a domain's shards and lets the later attempt win", () => {
  const artifacts: Record<string, string> = {
    "junit-sessions-1-2": suite("a.test.ts", 30),
    "junit-sessions-2-1": suite("b.test.ts", 20),
    "junit-sessions-1-1": suite("a.test.ts", 10),
    "junit-worker-1-1": suite("c.test.ts", 5),
    "other-artifact": suite("z.test.ts", 1),
  };
  expect(
    latestReports(Object.keys(artifacts), (name) => artifacts[name]!),
  ).toEqual(
    new Map([
      [
        "sessions",
        new Map([
          ["a.test.ts", 30],
          ["b.test.ts", 20],
        ]),
      ],
      ["worker", new Map([["c.test.ts", 5]])],
    ]),
  );
});

test("domainReports reads junit.xml from each artifact directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "shard-weights-test-"));
  try {
    mkdirSync(join(dir, "junit-worker-1-1"));
    writeFileSync(
      join(dir, "junit-worker-1-1", "junit.xml"),
      suite("c.test.ts", 5),
    );
    expect(domainReports(dir)).toEqual(
      new Map([["worker", new Map([["c.test.ts", 5]])]]),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("adds no shard once the longest file alone is the slowest", () => {
  const seconds = new Map([
    ["a.test.ts", 200],
    ["b.test.ts", 50],
    ["c.test.ts", 50],
    ["d.test.ts", 50],
  ]);
  const p = plan(seconds, 1, 100, 120);
  expect(p.shards).toBe(2);
  expect(p.worst).toBe(200);
  expect(p.ok).toBe(false);
});

test("domain median takes the middle of an odd count and the mean of an even one", () => {
  const med = (samples: number[]) =>
    domainMedians(
      new Map([["d", samples.map((s) => new Map([["f.test.ts", s]]))]]),
    )
      .get("d")
      ?.get("f.test.ts");
  expect(med([9, 1, 5])).toBe(5);
  expect(med([4, 2])).toBe(3);
  expect(med([100, 9, 10])).toBe(10);
});

test("yaml lists weights only for a domain that has some", () => {
  const weighted = { "a.test.ts": 40 };
  const some = yaml("d", { shards: 1, weights: weighted, worst: 1, ok: true });
  expect(some).toBe("d:\n  shards: 1\n  weights:\n    a.test.ts: 40");
  const empty = yaml("d", { shards: 2, weights: {}, worst: 1, ok: true });
  expect(empty).toBe("d:\n  shards: 2");
});

test("render fails only when some domain cannot get under the limit", () => {
  const run = (s: number) => new Map([["d", [new Map([["f.test.ts", s]])]]]);
  const bad = render(run(500), processes, 300, 360);
  expect(bad.err).toEqual(["d: no split gets under 360s (slowest 500s)"]);
  const good = render(run(20), processes, 300, 360);
  expect(good.err).toEqual([]);
  expect(good.out[0]).toBe("# d: 20s of tests in 1 files, slowest shard ~20s");
});

test("parseArgs reads options and run ids and rejects anything else", () => {
  expect(parseArgs([])).toEqual({ ids: [], limit: 5, target: 300, max: 360 });
  expect(
    parseArgs(["12", "--limit", "2", "--target", "100", "--max", "150", "34"]),
  ).toEqual({ ids: ["12", "34"], limit: 2, target: 100, max: 150 });
  expect(() => parseArgs(["--bogus"])).toThrow("unknown argument --bogus");
});
