import { describe, expect, test } from "bun:test";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import type {
  SurfaceBudgetNoticeTarget,
  SurfaceOutboxWriter,
} from "@werft-ai/platform";
import type { RowDeliveryInput } from "./outbox-delivery.ts";
import type { SlackChannelQuestion } from "./slack-audience.ts";
import {
  budgetNoticeWithheld,
  enqueueSlackBudgetNotices,
  slackBudgetNoticeDedupeKey,
} from "./slack-budget-notice.ts";
import { SLACK_SEND_MAX_ATTEMPTS } from "./slack-send-result.ts";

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

  test("a store without the read enqueues nothing", async () => {
    const enqueue = async () => {
      throw new Error("not reached");
    };
    expect(
      await enqueueSlackBudgetNotices({ outbox: { enqueue }, limit: 10 }),
    ).toBe(0);
  });

  test("the key is the one the store spells in SQL, a uuid's text", () => {
    expect(slackBudgetNoticeDedupeKey({ accountId: ACCOUNT, line: 100 })).toBe(
      `budget-alert:${ACCOUNT.toLowerCase()}:100`,
    );
  });
});

describe("budgetNoticeWithheld", () => {
  const withheld = async (
    sharing: "internal" | "external" | null | undefined,
    attempts = 1,
  ) => {
    const asked: SlackChannelQuestion[] = [];
    const token = crypto.randomUUID();
    const outcome = await budgetNoticeWithheld(
      {
        ...(sharing === undefined
          ? {}
          : {
              audience: {
                channelSharing: async (question) => {
                  asked.push(question);
                  return sharing;
                },
              },
            }),
        botToken: async () => token,
      },
      {
        row: { agentId: "agent-1", channelId: "C0HOME" },
        attempts,
      } as RowDeliveryInput,
    );
    return { outcome, asked, token };
  };

  test("a channel Slack says is shared with no one else takes the line, asked at the send", async () => {
    const { outcome, asked, token } = await withheld("internal");
    expect(outcome).toBeNull();
    expect(asked).toEqual([
      {
        agentId: "agent-1",
        channelId: "C0HOME",
        botToken: token,
        fresh: true,
      },
    ]);
  });

  test("a channel shared with another organization never gets it", async () => {
    expect((await withheld("external")).outcome).toEqual({
      kind: "failed",
      code: "channel_shared",
    });
  });

  test("while Slack cannot tell, the line waits, and is dropped at the last try", async () => {
    for (const sharing of [null, undefined]) {
      expect((await withheld(sharing)).outcome).toMatchObject({
        kind: "retry",
        code: "sharing_unconfirmed",
      });
      expect(
        (await withheld(sharing, SLACK_SEND_MAX_ATTEMPTS)).outcome,
      ).toEqual({ kind: "failed", code: "sharing_unconfirmed" });
    }
  });
});
