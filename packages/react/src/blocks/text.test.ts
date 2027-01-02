import { expect, test } from "bun:test";
import { SLACK_WERFT_LINE } from "@werft-ai/contracts";
import { formatClockTime } from "@werft-ai/ui";
import {
  backgroundStopsEn,
  backgroundStopsJa,
  backgroundStopsKo,
} from "../messages/background-stops.ts";
import {
  unsavedWorkEn,
  unsavedWorkJa,
  unsavedWorkKo,
} from "../messages/unsaved-work.ts";
import { type BlockText, turnEventText } from "./text.ts";

test.each([
  ["ko", backgroundStopsKo],
  ["en", backgroundStopsEn],
  ["ja", backgroundStopsJa],
] as const)(
  "%s: Slack says of running background work what the web does",
  (locale, words) => {
    expect(SLACK_WERFT_LINE[locale].background).toBe(
      words["session.background.running"],
    );
  },
);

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
    for (const key of [
      "session.event.backgroundTasksStopped",
      "session.event.backgroundTasksStopped.seatHandover",
      "session.event.backgroundTasksStopped.sessionPause",
      "session.event.backgroundTasksStopped.unexplained",
      "session.event.backgroundTasksStopped.workerChange",
    ] as const) {
      const said = turnEventText(t, {
        key,
        params: { commands: "npm, subagent" },
      });
      expect(said).toBe(words[key].replace("{commands}", named));
      expect(said).toContain(named);
    }
  },
);

test("work left unsaved names commits and GitHub only where there is a repository", () => {
  for (const catalog of [unsavedWorkKo, unsavedWorkEn, unsavedWorkJa]) {
    const keys = Object.keys(catalog) as (keyof typeof unsavedWorkKo)[];
    const none = keys.filter((key) => key.endsWith(".noRepository"));
    expect(none).toHaveLength(keys.length / 2);
    for (const key of none) {
      expect(catalog[key]).not.toMatch(/GitHub|커밋|commit|コミット/);
      expect(catalog[key.replace(".noRepository", "") as typeof key]).toContain(
        "GitHub",
      );
    }
  }
});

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
