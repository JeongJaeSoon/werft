import { describe, expect, test } from "bun:test";
import { SLACK_NOTICE_MESSAGES, type UserLocale } from "@werft-ai/contracts";
import type { SurfaceThreadStatusFacts } from "@werft-ai/platform";
import { SLACK_OUTBOX_MESSAGES } from "./slack-outbox-render.ts";
import {
  type SlackSessionStatusMaterial,
  type SlackThreadStatus,
  slackProgressMessage,
  slackSessionStatus,
  slackStatusMaterial,
} from "./slack-session-status.ts";

const idle: SlackSessionStatusMaterial = {
  lifecycle: "open",
  answerableRequest: false,
  runningTurn: false,
  queuedTurn: false,
};

describe("slackSessionStatus", () => {
  const rows: [
    string,
    Partial<SlackSessionStatusMaterial>,
    SlackThreadStatus,
  ][] = [
    [
      "closed beats everything",
      {
        lifecycle: "closed",
        answerableRequest: true,
        runningTurn: true,
      },
      "closed",
    ],
    [
      "recovery with only a pending request is active",
      { lifecycle: "recovery", answerableRequest: true, runningTurn: true },
      "active",
    ],
    [
      "a pending request on a running turn waits on a person",
      { answerableRequest: true, runningTurn: true },
      "suspended",
    ],
    [
      "a request parked on a paused session waits on a person",
      { lifecycle: "paused", answerableRequest: true },
      "suspended",
    ],
    [
      "paused with a follow-up turn held is active",
      { lifecycle: "paused", queuedTurn: true },
      "active",
    ],
    ["a running turn is processing", { runningTurn: true }, "processing"],
    [
      "a queued continuation or follow-up turn is processing",
      { queuedTurn: true },
      "processing",
    ],
    ["nothing is active", {}, "active"],
  ];
  for (const [name, change, expected] of rows) {
    test(name, () => {
      expect(slackSessionStatus({ ...idle, ...change })).toBe(expected);
    });
  }
});

describe("slackStatusMaterial", () => {
  const facts: SurfaceThreadStatusFacts = {
    admissionState: "active",
    executionRevoked: false,
    unknownTurn: false,
    answerableRequest: false,
    runningTurn: false,
    queuedTurn: false,
  };

  test("reads where the session stands from its facts", () => {
    const rows: Array<[Partial<SurfaceThreadStatusFacts>, string]> = [
      [{}, "open"],
      [{ admissionState: "closed" }, "closed"],
      [{ admissionState: "paused" }, "paused"],
      [{ admissionState: "stopped" }, "paused"],
      [{ admissionState: "recovery_required" }, "recovery"],
      [{ unknownTurn: true }, "recovery"],
      [{ executionRevoked: true }, "recovery"],
    ];
    for (const [change, lifecycle] of rows) {
      expect(slackStatusMaterial({ ...facts, ...change })).toEqual({
        lifecycle,
        answerableRequest: false,
        runningTurn: false,
        queuedTurn: false,
      } as SlackSessionStatusMaterial);
    }
  });
});

describe("slackProgressMessage", () => {
  // 2026-11-27 05:31:12 UTC
  const STARTED = 1_795_757_472.5;

  test.each([
    ["capacity_wait:exec-1:0", "capacityWait"],
    ["needs_input:2", "progressNeedsInput"],
    ["provider_wait:2", "progressProviderWait"],
    ["running:2", "progressRunning"],
    ["queued:1", "progressQueued"],
    ["idle:3", "progressIdle"],
  ] as const)("%s says %s", (state, message) => {
    for (const locale of ["ko", "ja", "en"] as UserLocale[]) {
      const shown = slackProgressMessage({ locale, state, startedAt: null });
      expect(shown.text).toBe(SLACK_NOTICE_MESSAGES[locale][message]);
      expect(shown.blocks).toEqual([
        { type: "section", text: { type: "mrkdwn", text: shown.text } },
      ]);
    }
  });

  test("a worker waiting for server room is told so, not that work slots are full", () => {
    const shown = (locale: UserLocale) =>
      slackProgressMessage({
        locale,
        state: "capacity_wait:exec-1:0",
        startedAt: null,
      }).text;
    expect(shown("ko")).toBe(
      "서버에 빈 곳을 기다리는 중이에요. 빈 곳이 나면 바로 시작해요",
    );
    expect(shown("en")).toBe(
      "Waiting for free server capacity. It starts as soon as capacity frees up",
    );
    expect(shown("ja")).toBe(
      "サーバーの空きを待っています。空きが出しだい始めます",
    );
  });

  test("a provider's wait is told in the server's own words in each language", () => {
    const shown = (locale: UserLocale) =>
      slackProgressMessage({
        locale,
        state: "provider_wait:4",
        startedAt: null,
      }).text;
    expect(shown("ko")).toBe("모델 회사 한도에 걸려 잠시 기다리는 중이에요");
    expect(shown("en")).toBe(
      "Waiting a moment: the model provider's rate limit was reached",
    );
    expect(shown("ja")).toBe(
      "モデル提供元の上限に達したため、少し待っています",
    );
  });

  test("labels the start, drawn relative by Slack, absolute in its fallback", () => {
    for (const locale of ["ko", "ja", "en"] as UserLocale[]) {
      const shown = slackProgressMessage({
        locale,
        state: "running:1",
        startedAt: STARTED,
        linkUrl: "https://console.example/sessions/s1",
      });
      expect(shown.blocks[1]).toEqual({
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `${SLACK_NOTICE_MESSAGES[locale].progressStarted} <!date^1795757472^{ago}|2026-11-27 05:31 UTC> · <https://console.example/sessions/s1|${SLACK_OUTBOX_MESSAGES[locale].link}>`,
          },
        ],
      });
    }
  });

  test("a closed task's message says how it closed, with no buttons left", () => {
    for (const locale of ["ko", "ja", "en"] as UserLocale[]) {
      const closes = { sessionId: "s1", sessionLinkId: "l1" };
      expect(
        slackProgressMessage({
          locale,
          state: "closed:3",
          startedAt: null,
          closes,
        }).text,
      ).toBe(SLACK_NOTICE_MESSAGES[locale].progressClosed);
      const cancelled = slackProgressMessage({
        locale,
        state: "closed:3:cancelled",
        startedAt: null,
        closes,
      });
      expect(cancelled.text).toBe(
        SLACK_NOTICE_MESSAGES[locale].progressCancelled,
      );
      expect(cancelled.blocks).toEqual([
        { type: "section", text: { type: "mrkdwn", text: cancelled.text } },
      ]);
      const abandoned = slackProgressMessage({
        locale,
        state: "closed:3:abandoned",
        startedAt: null,
        closes,
      });
      expect(abandoned.text).toBe(
        SLACK_NOTICE_MESSAGES[locale].progressAbandoned,
      );
      expect(abandoned.blocks).toEqual([
        { type: "section", text: { type: "mrkdwn", text: abandoned.text } },
      ]);
      const undecided = slackProgressMessage({
        locale,
        state: "closed:3:undecided",
        startedAt: null,
        closes,
      });
      expect(undecided.text).toBe(
        SLACK_NOTICE_MESSAGES[locale].progressUndecided,
      );
      expect(undecided.blocks).toEqual([
        { type: "section", text: { type: "mrkdwn", text: undecided.text } },
      ]);
    }
  });

  test("an open task's message ends in its done and cancel buttons, naming its session and link", () => {
    for (const locale of ["ko", "ja", "en"] as UserLocale[]) {
      const shown = slackProgressMessage({
        locale,
        state: "running:1",
        startedAt: null,
        closes: { sessionId: "s1", sessionLinkId: "l1" },
      });
      const value = JSON.stringify({ s: "s1", r: "l1" });
      expect(shown.blocks.at(-1)).toEqual({
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: "task.complete",
            text: {
              type: "plain_text",
              text: SLACK_NOTICE_MESSAGES[locale].taskCloseComplete,
            },
            value,
          },
          {
            type: "button",
            action_id: "task.cancel",
            text: {
              type: "plain_text",
              text: SLACK_NOTICE_MESSAGES[locale].taskCloseCancel,
            },
            value,
          },
        ],
      });
    }
  });

  test("refuses a state it does not know", () => {
    expect(() =>
      slackProgressMessage({ locale: "en", state: "done:1", startedAt: null }),
    ).toThrow("Unknown progress state");
  });
});
