import { expect, test } from "bun:test";
import { USER_LOCALE_VALUES } from "../access-control/auth.ts";
import {
  reminderHeldText,
  type WaitNotice,
  type WaitNoticeSubject,
  waitNoticeSaid,
  waitTurnOffSaid,
} from "./slack-wait-notice.ts";

const expiresAt = new Date("2026-10-10T03:00:00Z");
const UNTIL = `<!date^${expiresAt.getTime() / 1000}^{date_short}|2026-10-10 UTC>`;
const dueAt = new Date("2026-10-09T03:00:00Z");
const DUE = `<!date^${dueAt.getTime() / 1000}^{date_short} {time}|2026-10-09 03:00 UTC>`;

const pr = { kind: "pr_checks", pullRequestNumber: 412, expiresAt } as const;
const reply = {
  kind: "slack_reply",
  pullRequestNumber: null,
  expiresAt,
} as const;
const time = {
  kind: "time",
  pullRequestNumber: null,
  dueAt,
  expiresAt,
} as const;
const UNFILLED = /\{(?:pr|until|due|held|now)\}/;

const held = (
  reason: Extract<WaitNotice, { is: "held" }>["reason"],
  cause?: Extract<WaitNotice, { is: "held" }>["cause"],
): WaitNotice => ({ is: "held", reason, ...(cause && { cause }) });

test.each<[WaitNotice, string]>([
  [{ is: "armed" }, "wait.armed"],
  [{ is: "armed", followed: true }, "wait.armed"],
  [held("same_failure"), "wait.held"],
  [held("same_failure", "budget"), "wait.refused"],
  [held("same_failure", "session_limit"), "wait.refused"],
  [held("same_failure", "unknown_price"), "wait.refused"],
  [held("same_failure", "limits"), "wait.refused"],
  [held("same_failure", "mixed"), "wait.refused"],
  [held("budget"), "wait.held"],
  [held("session_limit"), "wait.held"],
  [held("work_stopped"), "wait.held"],
  [held("emergency_stopped"), "wait.held"],
  [{ is: "expired", while: "waiting" }, "wait.expired"],
  [{ is: "expired", while: "budget" }, "wait.expired"],
  [{ is: "expired", while: "session_limit" }, "wait.expired"],
  [{ is: "expired", while: "unfinished" }, "wait.expired"],
  [{ is: "expired", while: "connection" }, "wait.expired"],
  [{ is: "expired", while: "not_opened" }, "wait.expired"],
  [{ is: "ci_stopped" }, "wait.fixes_stopped"],
  [{ is: "ci_stopped", asked: true }, "wait.fixes_stopped"],
  [{ is: "checks_over" }, "wait.ended"],
  [{ is: "asker_gone" }, "wait.ended"],
  [{ is: "needs_person", seen: "checks" }, "wait.needs_person"],
  [{ is: "needs_person", seen: "closed" }, "wait.needs_person"],
  [{ is: "needs_person", seen: "push_failed" }, "wait.needs_person"],
])("%o is %s, and names the pull request", (notice, tells) => {
  for (const locale of USER_LOCALE_VALUES) {
    const said = waitNoticeSaid(locale, pr, notice);
    expect(said.tells).toBe(tells as typeof said.tells);
    expect(said.text).not.toMatch(UNFILLED);
    if (!(notice.is === "expired" && notice.while === "not_opened"))
      expect(said.text).toContain("PR #412");
  }
});

test("[보안] where the reason is withheld, neither the budget nor the work is spoken of", () => {
  for (const locale of USER_LOCALE_VALUES)
    expect(
      waitNoticeSaid(locale, pr, held("same_failure", "withheld")).text,
    ).not.toMatch(/예산|한도|budget|limit|予算|上限|PR/i);
});

test.each<[WaitNoticeSubject, RegExp]>([
  [reply, /PR|pull request/],
  // It is told by that time, and not by the day it is given up.
  [time, /PR|pull request|2026-10-10/],
])("a wait on no pull request names none: %o", (subject, other) => {
  for (const locale of USER_LOCALE_VALUES)
    for (const notice of [
      { is: "armed" },
      { is: "expired", while: "waiting" },
      { is: "asker_gone" },
    ] as const) {
      const { text } = waitNoticeSaid(locale, subject, notice);
      expect(text).not.toMatch(other);
      expect(text).not.toMatch(UNFILLED);
    }
});

test("a line that waits says until when, and one for a time which", () => {
  for (const locale of USER_LOCALE_VALUES) {
    expect(waitNoticeSaid(locale, pr, { is: "armed" }).text).toContain(UNTIL);
    expect(waitNoticeSaid(locale, time, { is: "armed" }).text).toContain(DUE);
    for (const held of [
      "held_for_words",
      "held_for_mention",
      "held_by_pause",
    ] as const) {
      expect(reminderHeldText(locale, dueAt, held)).toContain(DUE);
    }
  }
});

test("a pull request not opened yet is named as the new one", () => {
  const unopened = { ...pr, pullRequestNumber: null };
  expect(waitNoticeSaid("ko", unopened, { is: "armed" }).text).toStartWith(
    "새 PR의 CI가 끝나면",
  );
});

test("the presser of [Turn off] hears only why it is not off: its line goes once it is", () => {
  for (const locale of USER_LOCALE_VALUES) {
    expect(waitTurnOffSaid(locale, "turned_off")).toBeNull();
    expect(waitTurnOffSaid(locale, "turned_off_at_work")).toBeNull();
    expect(
      (["already_ended", "unlinked", "refused", "unavailable"] as const).map(
        (result) => waitTurnOffSaid(locale, result)?.tells,
      ),
    ).toEqual([
      "wait.already_ended",
      "wait.unlinked",
      "wait.not_turned_off",
      "wait.not_turned_off",
    ]);
  }
});
