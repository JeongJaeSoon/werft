import { expect, test } from "bun:test";
import { withLateWork } from "./late-work.ts";

const merged = { work: "merge", result: "done" } as const;
const notStarted = { work: "workflow_run", result: "not_done" } as const;

test.each([
  ["ko", "PR은 병합됐어요. ", "실행은 시작되지 않았어요."],
  ["en", "The PR was merged. ", "The run was not started."],
  ["ja", "PRはマージされました。", "実行は開始されませんでした。"],
] as const)(
  "%s: each result takes its place in the notice as it comes, and the words around it stay",
  (locale, first, second) => {
    const unsure = "<unsure (1/2)>";
    const space = locale === "ja" ? "" : " ";
    const sent = `before\n${unsure}${space}after`;
    const once = withLateWork(
      locale,
      "person",
      sent,
      { came_out: [merged], left: true },
      unsure,
    );
    expect(once).toBe(`before\n${first}${unsure}${space}after`);
    expect(
      withLateWork(
        locale,
        "person",
        once,
        { came_out: [merged, notStarted], left: false },
        unsure,
      ),
    ).toBe(`before\n${first}${second}${space}after`);
  },
);
