import { expect, test } from "bun:test";
import { fileSeconds, plan } from "../.github/scripts/shard-weights.ts";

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
  const p = plan(seconds, 100, 120);
  expect(p.shards).toBe(2);
  expect(p.worst).toBe(100);
  expect(p.ok).toBe(true);
});

test("a file longer than the limit cannot be split and is reported", () => {
  const p = plan(new Map([["huge.test.ts", 500]]), 300, 360);
  expect(p.ok).toBe(false);
});
