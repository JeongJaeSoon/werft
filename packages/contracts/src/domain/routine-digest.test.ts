import { expect, test } from "bun:test";
import { slackLineText } from "../notices/slack-lines.ts";
import { routineLeftWork } from "./routine-digest.ts";

const WORK = "볼륨 3개 삭제. [a] {work}";

test.each([
  ["ko", `실행하지 않은 작업: ${WORK}`],
  ["en", `Not done: ${WORK}`],
  ["ja", `実行していない作業: ${WORK}`],
] as const)(
  "the work a run left is read back from its line, an earlier version's too: %s",
  (locale, earlier) => {
    const line = slackLineText(locale, "routine.not_done", { work: WORK });
    expect(routineLeftWork(locale, line)).toBe(WORK);
    expect(routineLeftWork(locale, earlier)).toBe(WORK);
  },
);
