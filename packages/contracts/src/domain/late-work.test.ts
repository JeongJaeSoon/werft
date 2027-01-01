import { expect, test } from "bun:test";
import { withLateWork } from "./late-work.ts";

const merged = { work: "merge", result: "done" } as const;
const notStarted = { work: "workflow_run", result: "not_done" } as const;

test.each([
  [
    "ko",
    "PR을 병합하던 중에 끊겼어요. PR은 병합됐어요.",
    "워크플로를 실행하던 중에 끊겼어요. 실행은 시작되지 않았어요.",
  ],
  [
    "en",
    "I was cut off while merging the PR. The PR was merged.",
    "I was cut off while starting a workflow. The run was not started.",
  ],
  [
    "ja",
    "PRをマージしている途中で途切れました。PRはマージされました。",
    "ワークフローを実行している途中で途切れました。実行は開始されませんでした。",
  ],
] as const)(
  "%s: each result takes its place in the line as it comes, and the words around it stay",
  (locale, first, second) => {
    const unsure = "<unsure (1/2)>";
    const sent = `before\n${unsure}\nafter`;
    const once = withLateWork(
      locale,
      sent,
      { came_out: [merged], left: true },
      unsure,
    );
    expect(once).toBe(`before\n${first}\n${unsure}\nafter`);
    expect(
      withLateWork(
        locale,
        once,
        { came_out: [merged, notStarted], left: false },
        unsure,
      ),
    ).toBe(`before\n${first}\n${second}\nafter`);
  },
);
