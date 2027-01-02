import { expect, test } from "bun:test";
import { slackLineText } from "../notices/slack-lines.ts";
import { UNCONFIRMED_TOOL, withLateWork } from "./late-work.ts";

const merged = { work: "merge", result: "done" } as const;
const notStarted = { work: "workflow_run", result: "not_done" } as const;

const CAME_OUT = {
  ko: ["PR은 병합되었습니다.", "워크플로 실행은 시작되지 않았습니다."],
  en: ["The PR was merged.", "The workflow run was not started."],
  ja: ["PRはマージされました。", "ワークフローの実行は開始されませんでした。"],
} as const;
const EARLIER = {
  ko: "바깥 도구를 쓰던 중에 끊겼어요. 그 일이 됐는지는 확인하지 못했어요.",
  en: "I was cut off while using an outside tool. I couldn't confirm whether that work was done.",
  ja: "外部ツールを使っている途中で途切れました。その作業が終わったかどうかは確認できませんでした。",
} as const;

test.each(["ko", "en", "ja"] as const)(
  "%s: what came out takes its tools out of what nobody could confirm, and the words around stay",
  (locale) => {
    const [first, second] = CAME_OUT[locale];
    const said = (...doing: string[]) =>
      slackLineText(locale, "save.waits", {
        doing: doing.join(", "),
        time: "<save (1/2)>",
      });
    const push = "main <https://example.com/a.b|GitHub>";
    const tool = UNCONFIRMED_TOOL[locale];
    const some = { came_out: [merged], left: true };
    const all = { came_out: [merged, notStarted], left: false };
    const once = withLateWork(locale, said(push, tool), some);
    expect(once).toBe(`${first}\n${said(push, tool)}`);
    expect(withLateWork(locale, once, all)).toBe(
      `${first}\n${second}\n${said(push)}`,
    );
    // Nothing is left that nobody could confirm: only how it goes on.
    const known = withLateWork(locale, said(tool), all).split("\n");
    expect(known.slice(0, 2)).toEqual([first, second]);
    expect(said(tool)).toEndWith(known[2] ?? "-");
    expect(known[2]).not.toContain(tool);
  },
);

test.each(["ko", "en", "ja"] as const)(
  "%s: a post of an earlier version has each result in the place of its own line",
  (locale) => {
    const [first, second] = CAME_OUT[locale];
    const unsure = EARLIER[locale];
    const once = withLateWork(locale, `before\n${unsure}\nafter`, {
      came_out: [merged],
      left: true,
    });
    expect(once).toBe(`before\n${first}\n${unsure}\nafter`);
    expect(
      withLateWork(locale, once, {
        came_out: [merged, notStarted],
        left: false,
      }),
    ).toBe(`before\n${first}\n${second}\nafter`);
  },
);
