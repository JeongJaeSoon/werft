import { describe, expect, test } from "bun:test";
import { SLACK_NOTICE_MESSAGES, USER_LOCALE_VALUES } from "@werft-ai/contracts";
import type {
  SurfaceBudgetNoticeTarget,
  SurfaceOutboxWriter,
} from "@werft-ai/platform";
import {
  enqueueSlackBudgetNotices,
  slackBudgetNoticeDedupeKey,
} from "./slack-budget-notice.ts";

const ACCOUNT = "019A0000-0000-7000-8000-0000000000A1";

const target = (
  over: Partial<SurfaceBudgetNoticeTarget> = {},
): SurfaceBudgetNoticeTarget => ({
  workspaceId: "019a0000-0000-7000-8000-0000000000f1",
  agentId: "019A0000-0000-7000-8000-0000000000B1",
  slackAppId: "019a0000-0000-7000-8000-0000000000c1",
  installationId: "019a0000-0000-7000-8000-0000000000d1",
  channelId: "C0HOME",
  accountId: ACCOUNT,
  line: 80,
  short: false,
  locale: "ja",
  ...over,
});

const outboxOf = (targets: SurfaceBudgetNoticeTarget[]) => {
  const enqueued: Parameters<SurfaceOutboxWriter["enqueue"]>[0][] = [];
  return {
    enqueued,
    outbox: {
      untoldBudgetAlerts: async () => targets,
      enqueue: async (row: (typeof enqueued)[number]) => {
        enqueued.push(row);
        return { enqueued: true } as never;
      },
    },
  };
};

describe("enqueueSlackBudgetNotices", () => {
  test("each line goes to the home channel's top as a notice in the agent's language, keyed once per account and line", async () => {
    const { outbox, enqueued } = outboxOf([
      target(),
      target({ line: 100, locale: null }),
    ]);
    expect(await enqueueSlackBudgetNotices({ outbox, limit: 10 })).toBe(2);
    expect(enqueued).toMatchObject([
      {
        kind: "budget_notice",
        channelId: "C0HOME",
        threadTs: "",
        agentId: "019a0000-0000-7000-8000-0000000000b1",
        body: {
          text: SLACK_NOTICE_MESSAGES.ja.budgetAlert80,
          locale: "ja",
          look: "notice",
        },
        dedupeKey: "budget-alert:019a0000-0000-7000-8000-0000000000a1:80",
      },
      {
        body: { text: SLACK_NOTICE_MESSAGES.en.budgetAlert100, locale: "en" },
        dedupeKey: "budget-alert:019a0000-0000-7000-8000-0000000000a1:100",
      },
    ]);
  });

  test("work stopped short of a line is told as too little left, never as the line reached, under a key of its own", async () => {
    const words = {
      ko: /조금 남아 있지만 모델을 한 번 부르기에는 모자라/,
      en: /a little of this month's budget left.*too little for one model call/,
      ja: /少し残っていますが、モデルを1回呼び出すには足りない/,
    };
    for (const line of [80, 100] as const) {
      for (const locale of USER_LOCALE_VALUES) {
        const { outbox, enqueued } = outboxOf([
          target({ line, short: true, locale }),
        ]);
        await enqueueSlackBudgetNotices({ outbox, limit: 10 });
        expect(enqueued[0]?.body.text).toMatch(words[locale]);
        expect(enqueued[0]?.body.text).not.toMatch(/닿|reached|達した/);
        expect(enqueued[0]?.dedupeKey).toBe(
          `budget-alert:${ACCOUNT.toLowerCase()}:${line}:short`,
        );
      }
    }
  });

  test("a store without the read enqueues nothing", async () => {
    const enqueue = async () => {
      throw new Error("not reached");
    };
    expect(
      await enqueueSlackBudgetNotices({ outbox: { enqueue }, limit: 10 }),
    ).toBe(0);
  });

  test("the key is the one the store spells in SQL, a uuid's text", () => {
    expect(slackBudgetNoticeDedupeKey(target({ line: 100 }))).toBe(
      `budget-alert:${ACCOUNT.toLowerCase()}:100`,
    );
  });
});
