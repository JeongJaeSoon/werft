import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  REARM_BLOCK_VALUES,
  type RearmBlock,
  SLACK_INTERACTION_ACTIONS,
  SLACK_RESTART_MESSAGES,
  type SlackBlockActionsPayload,
  type SlackRearmResult,
  type SlackRestartedItem,
  USER_LOCALE_VALUES,
  type UserLocale,
} from "@werft-ai/contracts";
import { slackThreadNoticeEntry } from "./slack-outbox-enqueue.ts";
import type { PressHost } from "./slack-press-host.ts";
import { createRearmPress, type RearmPress } from "./slack-restart-notice.ts";

const SESSION = crypto.randomUUID();
const UNTIL = new Date("2027-01-02T03:04:00Z");
const STAMP = UNTIL.getTime() / 1000;

const wait = (
  kind: "pr_checks" | "pr_review" | "pr_merged",
  block: RearmBlock | null = null,
  pullRequestNumber: number | null = 7,
): SlackRestartedItem => ({
  id: crypto.randomUUID(),
  type: "wait",
  until: UNTIL,
  block,
  target: { kind, pullRequestNumber },
});

const lineOf = (items: SlackRestartedItem[], locale: UserLocale = "en") =>
  slackThreadNoticeEntry(
    {
      workspaceId: "ws",
      agentId: "agent-1",
      installationId: "inst",
      slackAppId: "A1",
      teamId: "T1",
      channelId: "C1",
      threadTs: "1.0",
      sessionId: null,
      sessionLinkId: null,
      notice: { message: "restarted" },
      more: [{ message: "restartEnded", count: items.length }],
      onceKey: "inst:command",
      restarted: { sessionId: SESSION, items },
    },
    locale,
  ).body;

type Section = {
  type: string;
  text: { text: string };
  accessory?: { action_id: string; value: string; text: { text: string } };
};
const sections = (blocks: unknown[] | undefined) =>
  (blocks ?? []).filter(
    (block) => (block as Section).type === "section",
  ) as Section[];

describe("a restart's line", () => {
  test("lists each thing it ended with its own button, in the reader's language", () => {
    const look: SlackRestartedItem = {
      id: crypto.randomUUID(),
      type: "follow_up",
      until: UNTIL,
      block: null,
      target: null,
    };
    const commitSha = randomBytes(20).toString("hex");
    const commit = `commit ${commitSha.slice(0, 7)}`;
    const onCommit = wait("pr_checks", null, null);
    const items = [
      wait("pr_checks"),
      wait("pr_review", null, null),
      wait("pr_merged"),
      { ...onCommit, target: { ...onCommit.target, commitSha } },
      look,
    ] as SlackRestartedItem[];
    const day = `<!date^${STAMP}^{date_short}|2027-01-02 UTC>`;
    const time = `<!date^${STAMP}^{date_short} {time}|2027-01-02 03:04 UTC>`;
    const said = {
      ko: [
        `PR #7 · CI가 끝나면 · ${day}까지`,
        `새 PR · 리뷰가 달리면 · ${day}까지`,
        `PR #7 · 병합되면 · ${day}까지`,
        `${commit} · CI가 끝나면 · ${day}까지`,
        `스레드 다시 확인 · ${time}`,
      ],
      ja: [
        `PR #7 · CIが終わったら · ${day}まで`,
        `新しい PR · レビューが付いたら · ${day}まで`,
        `PR #7 · マージされたら · ${day}まで`,
        `${commit} · CIが終わったら · ${day}まで`,
        `スレッドをもう一度確認 · ${time}`,
      ],
      en: [
        `PR #7 · when CI finishes · until ${day}`,
        `the new PR · when a review comes in · until ${day}`,
        `PR #7 · when it merges · until ${day}`,
        `${commit} · when CI finishes · until ${day}`,
        `Check the thread again · ${time}`,
      ],
    };
    for (const locale of USER_LOCALE_VALUES) {
      const listed = sections(lineOf(items, locale).blocks);
      expect(listed.map((block) => block.text.text)).toEqual(said[locale]);
      expect(
        listed.map(({ accessory }) => [
          accessory?.action_id,
          accessory?.text.text,
          JSON.parse(accessory?.value ?? ""),
        ]),
      ).toEqual(
        items.map((item) => [
          SLACK_INTERACTION_ACTIONS.waitRearm,
          SLACK_RESTART_MESSAGES[locale].again,
          { s: SESSION, t: item.type, i: item.id, l: locale },
        ]),
      );
    }
  });

  test.each(REARM_BLOCK_VALUES)(
    "one that is %s already says why in place of its button",
    (block) => {
      const [listed] = sections(lineOf([wait("pr_checks", block)]).blocks);
      expect(listed?.accessory).toBeUndefined();
      expect(listed?.text.text).toEndWith(
        ` · ${SLACK_RESTART_MESSAGES.en.told[block]}`,
      );
    },
  );

  test("more than a Slack message takes are counted, the ones that fit listed", () => {
    const body = lineOf(Array.from({ length: 60 }, () => wait("pr_checks")));
    expect(body.blocks).toHaveLength(50);
    expect(body.text).toContain("Waits ended: 60.");
  });

  test("with nothing ended it is the thread's plain line", () => {
    expect(lineOf([]).blocks).toBeUndefined();
  });
});

describe("the [Wait again] button", () => {
  async function pressed(
    items: SlackRestartedItem[],
    at: number,
    came: { result: SlackRearmResult; blocks?: Map<string, RearmBlock | null> },
    fails = false,
  ) {
    const seen = {
      asked: [] as RearmPress[],
      told: [] as unknown[],
      edits: [] as { ts: string; text: string; blocks: unknown[] }[],
      results: [] as string[],
    };
    const work: Promise<void>[] = [];
    const host = {
      ok: (result: string) => ({ kind: "ok", body: { ok: true }, result }),
      defer: (run: () => Promise<void>) => {
        work.push(run());
      },
      botToken: async () => "a-token",
      localeOf: async () => "en",
      tell: async (_pressed: unknown, text: string, url?: string) => {
        seen.told.push(url === undefined ? text : [text, url]);
      },
      edit: async (_token: string, message: (typeof seen.edits)[number]) => {
        seen.edits.push(message);
      },
      failed: () => {},
      handled: (_agentId: string, outcome: { result: string }) => {
        seen.results.push(outcome.result);
      },
    } as unknown as PressHost;
    const body = lineOf(items, "ko");
    const answer = await createRearmPress(host, {
      rearm: {
        rearm: async (input) => {
          seen.asked.push(input);
          if (fails) throw new Error("the database is gone");
          return came;
        },
      },
      connectUrl: "https://app.example/link",
    })(
      "agent-1",
      { workspaceId: "ws", slackAppId: "app", appId: "A1" },
      {
        team: { id: "T1" },
        user: { id: "U1" },
        channel: { id: "C1" },
        message: { ts: "2.0", thread_ts: "1.0", ...body },
      } as unknown as SlackBlockActionsPayload,
      sections(body.blocks)[at]?.accessory?.value,
    );
    await Promise.all(work);
    return { seen, answer };
  }

  test("a press names the item and its presser, and the message then shows how each stands, in its own language", async () => {
    const items = [
      wait("pr_checks"),
      wait("pr_review"),
      wait("pr_merged"),
    ] as const;
    // The second was armed by a press this copy of the message is older than.
    const { seen } = await pressed([...items], 0, {
      result: "armed",
      blocks: new Map([
        [items[0].id, "rearmed"],
        [items[1].id, "rearmed"],
        [items[2].id, null],
      ]),
    });
    expect(seen.asked).toMatchObject([
      {
        agentId: "agent-1",
        slackUserId: "U1",
        channelId: "C1",
        item: { s: SESSION, t: "wait", i: items[0].id },
      },
    ]);
    expect(seen.edits).toHaveLength(1);
    const shown = sections(seen.edits[0]?.blocks);
    expect(shown.map(({ accessory }) => accessory !== undefined)).toEqual([
      false,
      false,
      true,
    ]);
    expect(shown[0]?.text.text).toEndWith("까지 · 다시 걸었어요.");
    expect(seen.told).toEqual([
      { tells: "restart.put_back", text: "Waiting for it again." },
    ]);
    expect(seen.results).toEqual(["rearm:armed"]);
  });

  test.each([
    [
      "refused",
      {
        tells: "restart.not_put_back",
        text: "Only people who can write to this task can do this.",
      },
    ],
    [
      "unlinked",
      [
        {
          tells: "restart.link_first",
          text: "Only people with a linked Slack account can do this. Link your account, then press it again",
        },
        "https://app.example/link",
      ],
    ],
    [
      "closed",
      {
        tells: "restart.not_put_back",
        text: "The task is closed, so it can't wait for anything.",
      },
    ],
  ] as const)(
    "%s is told to the presser alone and leaves the message",
    async (result, told) => {
      const { seen } = await pressed([wait("pr_checks")], 0, { result });
      expect(seen.told).toEqual([told as never]);
      expect(seen.edits).toEqual([]);
    },
  );

  test("a failure is told as not done now", async () => {
    const { seen } = await pressed(
      [wait("pr_checks")],
      0,
      { result: "armed" },
      true,
    );
    expect(seen.told).toEqual([
      {
        tells: "restart.not_put_back",
        text: "This didn't work right now. Press it again in a moment",
      },
    ]);
    expect(seen.edits).toEqual([]);
  });

  test("a value that is no item's is ignored", async () => {
    const { seen, answer } = await pressed([wait("pr_checks", "past")], 0, {
      result: "armed",
    });
    expect(answer).toMatchObject({ result: "ignored" });
    expect(seen.asked).toEqual([]);
  });
});
