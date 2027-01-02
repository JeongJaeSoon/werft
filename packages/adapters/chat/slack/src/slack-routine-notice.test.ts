import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  routineNoticeSaid,
  routineNoticeText,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeName,
  type UserLocale,
} from "@werft-ai/contracts";
import type { SurfaceCardClaim, SurfaceOutboxClaim } from "@werft-ai/platform";
import { startFakeSlackApi } from "@werft-ai/testkit/fakes/slack";
import { createRowDelivery } from "./outbox-delivery.ts";
import { createSlackBotApi } from "./slack-config-api.ts";
import { slackNoticeNow } from "./slack-notice-over.ts";
import {
  slackOutboxAiLabel,
  slackOutboxPresentation,
} from "./slack-outbox-render.ts";

const CHANNEL = "C0OPS";
const THREAD_TS = "1761300000.000100";

function routineRow(input: {
  threadTs: string;
  text: string;
  tells?: SlackNoticeName;
  locale?: UserLocale;
  routineId?: string;
}): SurfaceOutboxClaim {
  return {
    id: crypto.randomUUID(),
    claimToken: crypto.randomUUID(),
    attempts: 1,
    workspaceId: crypto.randomUUID(),
    agentId: crypto.randomUUID(),
    appId: "slack-app-1",
    installationId: crypto.randomUUID(),
    kind: "routine_notice",
    channelId: CHANNEL,
    threadTs: input.threadTs,
    surfaceUserId: null,
    sessionId: null,
    sessionLinkId: null,
    body: {
      text: input.text,
      ...(input.tells && { tells: input.tells }),
      locale: input.locale ?? "en",
      ...(input.routineId === undefined ? {} : { routine_id: input.routineId }),
    },
    dedupeKey: `routine_notice:${crypto.randomUUID()}`,
  };
}

describe("a routine run's first line", () => {
  test.each([
    ["ko", "⏳ 루틴 · 매일 보고 · 민수", "멈춤"],
    ["ja", "⏳ ルーティン · 매일 보고 · 민수", "停止"],
    ["en", "⏳ Routine · 매일 보고 · 민수", "Pause"],
  ] as const)(
    "in %s is Werft's grey line naming the routine and its maker, with [Pause] under it",
    (locale, line, label) => {
      const routineId = crypto.randomUUID();
      const said = routineNoticeSaid(locale, {
        kind: "run_started",
        name: "매일 보고",
        createdBy: "민수",
      });
      const claim = routineRow({ threadTs: "", ...said, locale, routineId });
      expect(slackOutboxPresentation(claim)).toEqual({
        kind: "blocks",
        fallback: false,
        blocks: [
          {
            type: "context",
            elements: [{ type: "mrkdwn", text: line, verbatim: true }],
          },
          {
            type: "actions",
            elements: [
              {
                type: "button",
                action_id: "routine.pause",
                text: { type: "plain_text", text: label, emoji: false },
                value: JSON.stringify({ t: routineId }),
              },
            ],
          },
        ],
      });
    },
  );

  test("carries no AI line: it is Werft's line, not the agent's words", () => {
    const claim = routineRow({
      threadTs: "",
      text: "Routine · Nightly report",
      routineId: crypto.randomUUID(),
    });
    expect(slackOutboxAiLabel(claim, { requestedBy: null })).toBeUndefined();
  });

  test("a name that would call a group or a person calls no one", () => {
    const claim = routineRow({
      threadTs: "",
      text: routineNoticeText("en", {
        kind: "run_started",
        name: "<!channel> report <@U0OTHER>",
        createdBy: null,
      }),
      routineId: crypto.randomUUID(),
    });
    const shown = JSON.stringify(slackOutboxPresentation(claim));
    expect(shown).not.toContain("<!channel>");
    expect(shown).not.toContain("<@U0OTHER>");
  });
});

describe("a look-around's line once it paused for ignored runs", () => {
  test.each([
    ["ko", "다시 켜기"],
    ["ja", "再開"],
    ["en", "Turn back on"],
  ] as const)(
    "in %s calls its people and carries [Turn back on] for that routine, not [Pause]",
    (locale, label) => {
      const routineId = crypto.randomUUID();
      const claim = routineRow({
        threadTs: "",
        text: routineNoticeText(locale, {
          kind: "paused_itself",
          name: "Look around",
          cause: "ignored",
          count: 3,
          mentionUserIds: ["U0MAKER"],
        }),
        locale,
      });
      claim.body = {
        ...claim.body,
        mention_user_ids: ["U0MAKER"],
        resume_routine_id: routineId,
      };
      const shown = slackOutboxPresentation(claim);
      expect(shown.kind).toBe("blocks");
      const blocks = (shown as { blocks: unknown[] }).blocks;
      expect(blocks.at(-1)).toEqual({
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: "routine.resume",
            text: { type: "plain_text", text: label, emoji: false },
            value: JSON.stringify({ t: routineId }),
          },
        ],
      });
      expect(JSON.stringify(blocks)).toContain("<@U0MAKER>");
      expect(JSON.stringify(blocks)).not.toContain("routine.pause");
    },
  );

  test("a line that asks to stop a look back carries [Turn off] for it alone", () => {
    const id = crypto.randomUUID();
    const claim = routineRow({ threadTs: THREAD_TS, text: "x", locale: "ko" });
    claim.body = { ...claim.body, stop_follow_up_id: id };
    const shown = slackOutboxPresentation(claim) as { blocks: unknown[] };
    expect(shown.blocks.at(-1)).toEqual({
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: "follow_up.stop",
          text: { type: "plain_text", text: "끄기", emoji: false },
          value: JSON.stringify({ t: id }),
        },
      ],
    });
  });

  test.each([
    [
      "ko",
      "held",
      "리마인드가 멈춰 있습니다. 이 스레드에서 저를 멘션하면 그 말과 함께 전합니다.",
      "끄기",
    ],
    [
      "ja",
      "held",
      "リマインドは停止しています。このスレッドで私をメンションすると、そのメッセージと一緒に伝えます。",
      "オフにする",
    ],
    [
      "en",
      "held",
      "The reminder is paused. Mention me in this thread, and it goes along with your message.",
      "Turn off",
    ],
    [
      "ko",
      "paused",
      "리마인드가 멈춰 있습니다. 작업이 일시 정지되어 있으니, 웹에서 다시 시작해 주세요.",
      "끄기",
    ],
    [
      "ja",
      "paused",
      "リマインドは停止しています。作業が一時停止しているため、Webで再開してください。",
      "オフにする",
    ],
    [
      "en",
      "paused",
      "The reminder is paused. The task is paused, so resume it on the web.",
      "Turn off",
    ],
  ] as const)(
    "the line of a look back says over its button how it goes on (%s, %s)",
    async (locale, standing, words, label) => {
      const id = crypto.randomUUID();
      const said = "Reminder · the pull request";
      const row = routineRow({ threadTs: THREAD_TS, text: said, locale });
      const claim: SurfaceCardClaim = {
        ...row,
        messageTs: "1761300001.000100",
        rendered: null,
        uncertainRev: 0,
        uncertain: false,
        inherited: false,
        attempts: 0,
        body: {
          ...row.body,
          tells: "schedule.stop_asked",
          stop_follow_up_id: id,
        },
      };
      const now = await slackNoticeNow(claim, "schedule.stop_asked", {
        standing,
        forNow: true,
      });
      if (now === "keep") throw new Error("left as it was");
      expect(now.rendered).toBe(`now:${standing}`);
      expect(now.text).toBe(`${said}\n${words}`);
      const [first, line, button] = now.blocks.map((one) =>
        JSON.stringify(one),
      );
      expect(now.blocks).toHaveLength(3);
      expect(first).toContain(said);
      expect(line).toContain(words);
      expect(button).toContain("follow_up.stop");
      expect(button).toContain(label);
      expect(button).toContain(id);

      // The work went on: the line is as it was sent.
      const again = await slackNoticeNow(
        { ...claim, rendered: `now:${standing}` },
        "schedule.stop_asked",
        { standing: "up" },
      );
      if (again === "keep") throw new Error("left as it was");
      expect(JSON.stringify(again)).not.toContain(words);
      expect(JSON.stringify(again.blocks)).toContain("follow_up.stop");
    },
  );

  test("a paused line with no routine to turn on carries no button", () => {
    const claim = routineRow({
      threadTs: "",
      text: routineNoticeText("en", {
        kind: "paused_itself",
        name: "Nightly",
        cause: "missed",
        count: 3,
        mentionUserIds: [],
      }),
    });
    expect(JSON.stringify(slackOutboxPresentation(claim))).not.toContain(
      "routine.",
    );
  });
});

describe("a run's first line once the run is over", () => {
  const outcomes = [
    ["ended", "routineRunEnded", "✅"],
    ["stopped", "routineRunStopped", "🛑"],
    ["failed", "routineRunFailed", "🚫"],
    ["skipped", "routineRunSkipped", "ℹ️"],
  ] as const;

  test.each(
    (["ko", "ja", "en"] as const).flatMap((locale) =>
      outcomes.map((outcome) => [locale, ...outcome] as const),
    ),
  )(
    "in %s, %s, keeps its words, opens with how it went and says so where [Pause] was",
    async (locale, outcome, name, sign) => {
      const line = SLACK_NOTICE_MESSAGES[locale][name];
      const text = routineNoticeText(locale, {
        kind: "run_started",
        name: "매일 보고",
        createdBy: "민수",
      });
      const claim = routineRow({
        threadTs: "",
        text,
        locale,
        tells: "routineLabel",
        routineId: crypto.randomUUID(),
      });
      const now = await slackNoticeNow(
        claim as unknown as SurfaceCardClaim,
        "routineLabel",
        { standing: "over", run: outcome },
      );
      expect(now === "keep" ? now : now.blocks).toEqual([
        {
          type: "context",
          elements: [
            {
              type: "mrkdwn",
              text: `${sign} ${text}`,
              verbatim: true,
            },
          ],
        },
        {
          type: "context",
          elements: [{ type: "mrkdwn", text: line, verbatim: true }],
        },
      ]);
    },
  );
});

describe("a run's first line that says why it did no work", () => {
  test.each([
    ["failed", "Why: a &lt; b"],
    ["skipped", "Why: a &lt; b"],
    // It went through after all, or someone stopped it.
    ["ended", SLACK_NOTICE_MESSAGES.en.routineRunEnded],
    ["stopped", SLACK_NOTICE_MESSAGES.en.routineRunStopped],
  ] as const)("once it %s", async (run, words) => {
    const claim = routineRow({
      threadTs: "",
      text: "Routine",
      locale: "en",
      tells: "routineLabel",
      routineId: crypto.randomUUID(),
    });
    claim.body = { ...claim.body, over: "Why: a < b" };
    const now = await slackNoticeNow(
      claim as unknown as SurfaceCardClaim,
      "routineLabel",
      { standing: "over", run },
    );
    expect(now === "keep" ? now : now.blocks.at(-1)).toEqual({
      type: "context",
      elements: [{ type: "mrkdwn", text: words, verbatim: true }],
    });
  });
});

describe("a grey line about a routine", () => {
  test("has no [Pause] and no AI line", () => {
    const text = "A note on this run.";
    const claim = routineRow({ threadTs: THREAD_TS, text });
    expect(slackOutboxPresentation(claim)).toEqual({
      kind: "blocks",
      fallback: true,
      blocks: [
        {
          type: "context",
          elements: [{ type: "mrkdwn", text: `ℹ️ ${text}`, verbatim: true }],
        },
      ],
    });
    expect(slackOutboxAiLabel(claim, { requestedBy: null })).toBeUndefined();
  });
});

describe("where a routine line goes", () => {
  const fakeSlack = startFakeSlackApi();
  const token = `token-${crypto.randomUUID()}`;
  const delivery = createRowDelivery({
    slack: createSlackBotApi({ apiUrl: fakeSlack.url }),
    botToken: async () => token,
    consoleOrigin: "https://console.example",
  });

  beforeAll(() => {
    fakeSlack.apps.set("slack-app-1", {
      appId: "slack-app-1",
      clientId: crypto.randomUUID(),
      clientSecret: crypto.randomUUID(),
      signingSecret: crypto.randomUUID(),
      manifest: null,
      botTokens: [token],
    });
  });
  beforeEach(() => {
    fakeSlack.messages.length = 0;
  });
  afterAll(() => fakeSlack.stop());

  const send = (claim: SurfaceOutboxClaim) =>
    delivery.direct({ row: claim, attempts: 1, begin: async () => true });

  test.each([
    ["a run's first line", crypto.randomUUID()],
    ["a grey line", undefined],
  ])(
    "%s of a routine made in a thread is a reply in that thread, never also at the top of the channel",
    async (_name, routineId) => {
      const outcome = await send(
        routineRow({
          threadTs: THREAD_TS,
          text: "Routine · Nightly report",
          ...(routineId === undefined ? {} : { routineId }),
        }),
      );
      expect(outcome.kind).toBe("sent");
      expect(
        fakeSlack.messages.map((m) => ({
          method: m.method,
          channelId: m.channelId,
          threadTs: m.threadTs,
          broadcast: m.options.reply_broadcast ?? null,
        })),
      ).toEqual([
        {
          method: "chat.postMessage",
          channelId: CHANNEL,
          threadTs: THREAD_TS,
          broadcast: null,
        },
      ]);
    },
  );

  test("a run's first line of a routine made in a channel goes at the top of it, in no thread", async () => {
    const outcome = await send(
      routineRow({
        threadTs: "",
        text: "Routine · Nightly report",
        routineId: crypto.randomUUID(),
      }),
    );
    expect(outcome.kind).toBe("sent");
    expect(
      fakeSlack.messages.map((m) => ({
        channelId: m.channelId,
        threadTs: m.threadTs,
        pause: (m.options.blocks ?? "").includes('"routine.pause"'),
      })),
    ).toEqual([{ channelId: CHANNEL, threadTs: null, pause: true }]);
  });
});
