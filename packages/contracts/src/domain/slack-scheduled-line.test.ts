import { expect, test } from "bun:test";
import { slackScheduledLine } from "./slack-scheduled-line.ts";

const stopped = { by: "U0DANA", at: new Date("2026-12-25T00:33:00.000Z") };
const at = stopped.at.getTime() / 1000;
const dueAt = new Date("2026-12-28T05:00:00.000Z");

test.each(["ko", "ja", "en"] as const)(
  "in %s the line names the work, and who stopped it and when, in the reader's own time",
  (locale) => {
    const routine = slackScheduledLine(locale, {
      kind: "routine",
      name: "Weekly report",
      stopped,
    });
    const lookBack = slackScheduledLine(locale, {
      kind: "follow_up",
      note: "See how the release went",
      dueAt,
      stopped,
    });
    expect(routine).toContain("Weekly report");
    expect(lookBack).toContain("See how the release went");
    // When it was to run, by which the person tells which one it was.
    expect(lookBack).toContain(`<!date^${dueAt.getTime() / 1000}^`);
    for (const line of [routine, lookBack]) {
      expect(line).toContain("<@U0DANA>");
      expect(line).toContain(`<!date^${at}^`);
    }
  },
);

test("with nobody who stopped it, the line says what the button under it does", () => {
  expect(slackScheduledLine("ko", { kind: "routine", name: "주간 보고" })).toBe(
    "루틴 · 주간 보고 · 멈춰 있어요. 아래 버튼을 누르면 다시 켜져요",
  );
  const asked = slackScheduledLine("ko", {
    kind: "follow_up",
    note: "출시 확인",
    dueAt,
  });
  expect(asked).toStartWith("리마인드 · 출시 확인 · ");
  expect(asked).toEndWith(" · 아래 버튼을 누르면 꺼져요");
});

test("a reminder is turned off, where a routine is stopped", () => {
  const line = (work: Parameters<typeof slackScheduledLine>[1]) =>
    slackScheduledLine("ko", { ...work, stopped })
      .split(" · ")
      .at(-1);
  expect(line({ kind: "follow_up", note: null, dueAt })).toMatch(
    /^<@U0DANA> 님이 <!date.+>에 껐어요$/,
  );
  expect(line({ kind: "routine", name: "주간 보고" })).toEndWith("에 멈췄어요");
});

test("a look back whose note may not be told is named by its time alone", () => {
  expect(
    slackScheduledLine("ko", { kind: "follow_up", note: null, dueAt }),
  ).toStartWith("리마인드 · <!date^");
});

test("a name that reads as a pattern is kept as it is", () => {
  const note = "$& and {due}";
  expect(
    slackScheduledLine("en", { kind: "follow_up", note, dueAt }),
  ).toContain(note);
});
