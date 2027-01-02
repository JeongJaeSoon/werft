import { expect, test } from "bun:test";
import {
  SESSION_STATE_REASON_VALUES,
  SESSION_STATE_REASON_WORDS,
  SESSION_STATE_VALUES,
  SESSION_STATE_WORDS,
  SESSION_TAB_STATES,
  sessionStateReasonOf,
} from "./session-state.ts";
import { slackNoticeText } from "./slack-notices.ts";

test("every state is under exactly one tab", () => {
  expect(Object.values(SESSION_TAB_STATES).flat().sort()).toEqual(
    [...SESSION_STATE_VALUES].sort(),
  );
});

test("no two states or reasons share a word, in any language", () => {
  for (const words of [
    ...Object.values(SESSION_STATE_WORDS),
    ...Object.values(SESSION_STATE_REASON_WORDS),
  ])
    expect(new Set(Object.values(words)).size).toBe(Object.keys(words).length);
});

test("a line in Slack says the state first, in the screen's word", () => {
  for (const locale of ["ko", "en", "ja"] as const)
    for (const state of SESSION_STATE_VALUES)
      expect(slackNoticeText(locale, { message: "statusMuted", state })).toBe(
        `*${SESSION_STATE_WORDS[locale][state]}* · ${slackNoticeText(locale, { message: "statusMuted" })}`,
      );
});

test("a reason stands beside three states alone, and only where the word leaves it open", () => {
  const told = SESSION_STATE_VALUES.flatMap((state) =>
    [
      {},
      { merged: true },
      { unopened: true },
      { wait_reason: "waiting_for_capacity" as const },
      { wait_reason: "waiting_for_isolation" as const },
      { closed_unfinished: true, merged: true },
    ].map((facts) => [state, sessionStateReasonOf(state, facts, facts)]),
  ).filter(([, reason]) => reason !== null);
  expect(new Set(told.map(([state]) => state))).toEqual(
    new Set(["ended", "needs_look", "queued"]),
  );
  expect(new Set(told.map(([, reason]) => reason))).toEqual(
    new Set(SESSION_STATE_REASON_VALUES),
  );
  // Work left undone says more than the merge that closed it.
  expect(
    sessionStateReasonOf(
      "ended",
      { closed_unfinished: true },
      { merged: true },
    ),
  ).toBe("unfinished");
  for (const wait_reason of [
    "waiting_for_isolation",
    "fetching_history",
  ] as const) {
    expect(sessionStateReasonOf("queued", { wait_reason })).toBeNull();
  }
});
