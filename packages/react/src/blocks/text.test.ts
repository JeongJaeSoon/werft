import { expect, test } from "bun:test";
import { formatClockTime } from "@werft-ai/ui";
import {
  backgroundStopsEn,
  backgroundStopsJa,
  backgroundStopsKo,
} from "../messages/background-stops.ts";
import { type BlockText, turnEventText } from "./text.ts";

test.each([
  ["ko", backgroundStopsKo, "npm, 하위 에이전트"],
  ["en", backgroundStopsEn, "npm, subagent"],
  ["ja", backgroundStopsJa, "npm, サブエージェント"],
] as const)(
  "%s: a subagent stopped beside a command reads in the reader's words",
  (_, words, named) => {
    const t: BlockText = (key, vars) =>
      (words as Record<string, string>)[key]?.replace(
        "{commands}",
        String(vars?.commands),
      ) ?? key;
    const key = "session.event.backgroundTasksStopped.workerChange";
    expect(
      turnEventText(t, { key, params: { commands: "npm, subagent" } }),
    ).toBe(words[key].replace("{commands}", named));
  },
);

test("the time of a save reads on the reader's clock, not as an instant", () => {
  const savedAt = "2026-12-25T03:04:00.000Z";
  const t: BlockText = (_, vars) => String(vars?.savedAt);
  const read = (locale: "ko" | "en") =>
    turnEventText(
      t,
      { key: "session.event.unsavedWorkDropped", params: { savedAt } },
      locale,
    );
  expect(read("ko")).toBe(formatClockTime(savedAt, "ko", true));
  expect(read("en")).toBe(formatClockTime(savedAt, "en", true));
  expect(read("ko")).not.toBe(read("en"));
});
