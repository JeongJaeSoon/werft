import { expect, test } from "bun:test";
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
