import { expect, test } from "bun:test";
import { formatSpan } from "./format-span.ts";

test("a span reads in each language's words, without the parts that are zero", () => {
  const read = (locale: "ko" | "en" | "ja") =>
    [0, 14, 120, 134, 3601, 3903].map((seconds) => formatSpan(seconds, locale));
  expect(read("ko")).toEqual([
    "1초 미만",
    "14초",
    "2분",
    "2분 14초",
    "1시간 1초",
    "1시간 5분 3초",
  ]);
  expect(read("en")).toEqual([
    "<1 s",
    "14 s",
    "2 min",
    "2 min 14 s",
    "1 h 1 s",
    "1 h 5 min 3 s",
  ]);
  expect(read("ja")).toEqual([
    "1秒未満",
    "14秒",
    "2分",
    "2分14秒",
    "1時間1秒",
    "1時間5分3秒",
  ]);
});
