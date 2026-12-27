import { expect, test } from "bun:test";
import { USER_LOCALE_VALUES } from "../access-control/auth.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";
import {
  type WaitNotice,
  type WaitNoticeSubject,
  waitNoticeText,
  waitOverText,
} from "./slack-wait-notice.ts";

const day = (at: string) => new Date(`${at}T03:00:00Z`);
const shown = (at: string) =>
  `<!date^${day(at).getTime() / 1000}^{date_short}|${at} UTC>`;

const UNTIL = shown("2026-10-10");
const HELD = shown("2026-10-03");
const NOW = shown("2026-10-05");
const heldAt = day("2026-10-03");
const now = day("2026-10-05");

const LINES: [WaitNoticeSubject["kind"], WaitNotice, string][] = [
  [
    "pr_checks",
    { is: "armed" },
    `PR #412의 CI가 끝나면 이어서 할게요. ${UNTIL}까지 기다려요.`,
  ],
  [
    "pr_review",
    { is: "armed" },
    `PR #412의 리뷰가 오면 이어서 할게요. ${UNTIL}까지 기다려요.`,
  ],
  [
    "pr_merged",
    { is: "armed" },
    `PR #412의 머지가 끝나면 이어서 할게요. ${UNTIL}까지 기다려요.`,
  ],
  [
    "pr_checks",
    { is: "held", reason: "same_failure" },
    `같은 실패가 세 번 이어져 PR #412 일을 멈췄어요. 이 스레드에 글을 쓰면 ${UNTIL}까지 이어서 해요.`,
  ],
  [
    "pr_checks",
    { is: "held", reason: "same_failure", cause: "budget" },
    `이번 달 에이전트 예산이 모자라 PR #412 일을 이어 가지 못해 멈췄어요. 워크스페이스 어드민이 월 예산을 올린 뒤 이 스레드에서 다시 부르면 ${UNTIL}까지 이어서 해요.`,
  ],
  [
    "pr_checks",
    { is: "held", reason: "same_failure", cause: "session_limit" },
    `세션 한도에 닿아 PR #412 일을 이어 가지 못해 멈췄어요. 세션 한도를 올린 뒤 이 스레드에서 다시 부르면 ${UNTIL}까지 이어서 해요.`,
  ],
  [
    "pr_checks",
    { is: "held", reason: "same_failure", cause: "unknown_price" },
    `모델의 단가를 알 수 없어 PR #412 일을 이어 가지 못해 멈췄어요. 워크스페이스 어드민에게 알려 주세요. 고친 뒤 이 스레드에서 다시 부르면 ${UNTIL}까지 이어서 해요.`,
  ],
  [
    "pr_checks",
    { is: "held", reason: "same_failure", cause: "limits" },
    `예산이나 한도에 닿아 PR #412 일을 이어 가지 못해 멈췄어요. 예산이나 한도를 올린 뒤 이 스레드에서 다시 부르면 ${UNTIL}까지 이어서 해요.`,
  ],
  [
    "pr_checks",
    { is: "held", reason: "same_failure", cause: "mixed" },
    `PR #412 일을 이어 가지 못해 멈췄어요. 예산이나 한도에 닿은 때도 있고, 다른 까닭으로 실패한 때도 있어요. 예산이나 한도를 확인한 뒤 이 스레드에서 다시 부르면 ${UNTIL}까지 이어서 해요.`,
  ],
  [
    "pr_checks",
    { is: "held", reason: "budget" },
    `이번 달 에이전트 예산이 부족해 PR #412 일을 멈췄어요. 예산이 다시 열리면 ${UNTIL}까지 이어서 해요. 워크스페이스 어드민에게 월 예산을 올려 달라고 해 주세요.`,
  ],
  [
    "pr_checks",
    { is: "held", reason: "work_stopped" },
    `작업이 멈춰 있어 PR #412 일을 이어서 하지 못했어요. 작업이 다시 이어지면 ${UNTIL}까지 이어서 해요.`,
  ],
  [
    "pr_checks",
    { is: "held", reason: "emergency_stopped" },
    `긴급 정지로 PR #412 일을 멈췄어요. 정지가 풀린 뒤 이 스레드에서 다시 부르면 ${UNTIL}까지 이어서 해요.`,
  ],
  [
    "pr_checks",
    { is: "resumed", from: "budget", heldAt, now },
    `${HELD} 예산 부족으로 멈췄다가 ${NOW} 예산이 열려 이어서 해요.`,
  ],
  [
    "pr_checks",
    { is: "held", reason: "session_limit", cause: "session_limit" },
    `세션 한도에 닿아 PR #412 일을 멈췄어요. 세션 한도가 오르면 ${UNTIL}까지 이어서 해요. 워크스페이스 어드민에게 세션 한도를 올려 달라고 해 주세요.`,
  ],
  [
    "pr_checks",
    { is: "resumed", from: "session_limit", heldAt, now },
    `${HELD} 세션 한도에 닿아 멈췄다가 ${NOW} 한도가 올라 이어서 해요.`,
  ],
  [
    "pr_checks",
    { is: "expired", while: "session_limit", heldAt },
    `${HELD}부터 세션 한도에 닿아 멈춰 있다가 ${UNTIL} 끝나는 날이 지나 PR #412 일을 그만 기다려요. 이어 가려면 워크스페이스 어드민에게 세션 한도를 올려 달라고 한 뒤 말해 주세요.`,
  ],
  [
    "pr_checks",
    { is: "expired", while: "waiting" },
    `${UNTIL}까지 PR #412의 CI가 끝나지 않아서 그만 기다려요. 더 기다리려면 말해 주세요.`,
  ],
  [
    "pr_review",
    { is: "expired", while: "waiting" },
    `${UNTIL}까지 PR #412의 리뷰가 없어서 그만 기다려요. 더 기다리려면 말해 주세요.`,
  ],
  [
    "pr_merged",
    { is: "expired", while: "waiting" },
    `${UNTIL}까지 PR #412의 머지가 없어서 그만 기다려요. 더 기다리려면 말해 주세요.`,
  ],
  [
    "pr_checks",
    { is: "expired", while: "budget", heldAt },
    `${HELD}부터 예산이 없어 멈춰 있다가 ${UNTIL} 끝나는 날이 지나 PR #412 일을 그만 기다려요. 이어 가려면 워크스페이스 어드민에게 월 예산을 올려 달라고 한 뒤 말해 주세요.`,
  ],
  [
    "pr_checks",
    { is: "expired", while: "unfinished" },
    `${UNTIL} 끝나는 날이 지나 PR #412 일을 이어서 하지 않아요. 이어 가려면 말해 주세요.`,
  ],
  [
    "pr_checks",
    { is: "expired", while: "connection" },
    `모델 연결에 문제가 있어 PR #412 일을 이어서 하지 못했고, ${UNTIL} 끝나는 날이 지나 그만 기다려요. 이어 가려면 워크스페이스 어드민에게 알린 뒤 말해 주세요.`,
  ],
  [
    "pr_checks",
    { is: "asker_gone" },
    "요청한 사람이 이제 이 에이전트에 일을 맡길 수 없어 PR #412 일을 이어서 하지 않아요.",
  ],
  [
    "pr_checks",
    { is: "needs_person", seen: "checks" },
    "PR #412의 CI가 끝났어요. 여기에 글을 쓰면 이어서 해요.",
  ],
  [
    "pr_review",
    { is: "needs_person", seen: "review" },
    "PR #412에 리뷰가 왔어요. 여기에 글을 쓰면 이어서 해요.",
  ],
  [
    "pr_merged",
    { is: "needs_person", seen: "merged" },
    "PR #412의 머지가 끝났어요. 여기에 글을 쓰면 이어서 해요.",
  ],
  [
    "pr_merged",
    { is: "needs_person", seen: "closed" },
    "PR #412: 머지하지 않고 닫혔어요. 여기에 글을 쓰면 이어서 해요.",
  ],
  [
    "pr_checks",
    { is: "needs_person", seen: "push_failed" },
    "PR #412 일의 push가 되지 않았어요. 여기에 글을 쓰면 이어서 해요.",
  ],
];

test.each(LINES)("%s %o reads as written", (kind, notice, text) => {
  const subject = {
    kind,
    pullRequestNumber: 412,
    expiresAt: day("2026-10-10"),
  };
  expect(waitNoticeText("ko", subject, notice)).toBe(text);
  for (const locale of USER_LOCALE_VALUES) {
    expect(waitNoticeText(locale, subject, notice)).not.toMatch(
      /\{(pr|until|held|now)\}/,
    );
  }
});

test.each([
  [
    "ko",
    "PR #412의 머지 기다리기가 끝났어요.",
    "새 PR의 CI 기다리기를 껐어요.",
  ],
  [
    "ja",
    "PR #412 のマージ待ちは終わりました。",
    "新しい PR の CI 待ちをオフにしました。",
  ],
  [
    "en",
    "The wait for PR #412 to be merged is over.",
    "The wait for CI on the new PR was turned off.",
  ],
] as const)(
  "the armed line says its wait is over, or that a person turned it off: %s",
  (locale, ended, turnedOff) => {
    expect(
      waitOverText(
        locale,
        { kind: "pr_merged", pullRequestNumber: 412 },
        "expired",
      ),
    ).toBe(ended);
    expect(
      waitOverText(
        locale,
        { kind: "pr_checks", pullRequestNumber: null },
        "cancelled_by_person",
      ),
    ).toBe(turnedOff);
  },
);

test.each([
  ["ko", "PR #412의 CI 기다리기를 껐어요. 하던 일은 끝까지 해요."],
  [
    "ja",
    "PR #412 の CI 待ちをオフにしました。進行中だった作業は最後まで行います。",
  ],
  [
    "en",
    "The wait for CI on PR #412 was turned off. Work already under way goes on to its end.",
  ],
] as const)(
  "turned off with its work under way, the line says that goes on; one over by itself does not: %s",
  (locale, said) => {
    const subject = { kind: "pr_checks", pullRequestNumber: 412 } as const;
    expect(waitOverText(locale, subject, "cancelled_by_person", true)).toBe(
      said,
    );
    expect(waitOverText(locale, subject, "done", true)).toBe(
      waitOverText(locale, subject, "done"),
    );
  },
);

test.each([...USER_LOCALE_VALUES])(
  "where the reason is withheld, it is the line any refusal of the budget gets there: %s",
  (locale) => {
    expect(
      waitNoticeText(
        locale,
        {
          kind: "pr_checks",
          pullRequestNumber: 412,
          expiresAt: day("2026-10-10"),
        },
        { is: "held", reason: "same_failure", cause: "withheld" },
      ),
    ).toBe(SLACK_NOTICE_MESSAGES[locale].budgetUntold);
  },
);

test("a wait for a reply is told as one, naming no pull request, in every language", () => {
  const subject = {
    kind: "slack_reply" as const,
    pullRequestNumber: null,
    expiresAt: day("2026-10-10"),
  };
  expect(waitNoticeText("ko", subject, { is: "armed" })).toBe(
    `이 스레드에 답글이 오면 이어서 할게요. ${UNTIL}까지 기다려요.`,
  );
  const stopped = { is: "held", reason: "same_failure" } as const;
  expect(waitNoticeText("ko", subject, stopped)).toBe(
    `같은 실패가 세 번 이어져 답글 뒤의 일을 멈췄어요. 이 스레드에 글을 쓰면 ${UNTIL}까지 이어서 해요.`,
  );
  expect(waitNoticeText("ja", subject, stopped)).toStartWith(
    "同じ失敗が3回続いたため、返信の対応を止めました。",
  );
  for (const locale of USER_LOCALE_VALUES) {
    for (const said of [
      waitNoticeText(locale, subject, { is: "armed" }),
      waitNoticeText(locale, subject, { is: "expired", while: "waiting" }),
      waitNoticeText(locale, subject, { is: "asker_gone" }),
      waitOverText(locale, subject, "done"),
      waitOverText(locale, subject, "cancelled_by_person", true),
    ]) {
      expect(said).not.toMatch(/PR|pull request|\{(pr|until)\}/);
    }
  }
});

test("a time to look again is told by that time, naming no pull request and no end date, in every language", () => {
  const at = Date.parse("2026-10-09T03:00:00Z") / 1000;
  const subject = {
    kind: "time" as const,
    pullRequestNumber: null,
    dueAt: new Date(at * 1000),
    expiresAt: day("2026-10-10"),
  };
  const armed = waitNoticeText("ko", subject, { is: "armed" });
  expect(armed).toStartWith(`<!date^${at}^`);
  expect(armed).toEndWith(">에 다시 볼게요.");
  const stopped = { is: "held", reason: "same_failure" } as const;
  expect(waitNoticeText("ko", subject, stopped)).toStartWith(
    "같은 실패가 세 번 이어져 다시 보기로 한 일을 멈췄어요.",
  );
  for (const locale of USER_LOCALE_VALUES) {
    for (const said of [
      waitNoticeText(locale, subject, { is: "armed" }),
      waitNoticeText(locale, subject, { is: "expired", while: "waiting" }),
      waitNoticeText(locale, subject, { is: "needs_person", seen: "time" }),
      waitNoticeText(locale, subject, { is: "asker_gone" }),
      waitOverText(locale, subject, "done"),
      waitOverText(locale, subject, "cancelled_by_person", true),
    ]) {
      expect(said).not.toMatch(/PR|pull request|\{(pr|until|due)\}|2026-10-10/);
    }
  }
});

test("a pull request not opened yet is named as the new one, and past the end date the line says it was not opened", () => {
  const subject = {
    kind: "pr_checks" as const,
    pullRequestNumber: null,
    expiresAt: day("2026-10-10"),
  };
  expect(waitNoticeText("ko", subject, { is: "armed" })).toBe(
    `새 PR의 CI가 끝나면 이어서 할게요. ${UNTIL}까지 기다려요.`,
  );
  expect(
    waitNoticeText("ko", subject, { is: "expired", while: "not_opened" }),
  ).toBe(
    `${UNTIL}까지 PR이 열리지 않아 그만 기다려요. 더 기다리려면 말해 주세요.`,
  );
});
