import { beforeEach, describe, expect, test } from "bun:test";
import {
  SLACK_ASK_MENU_CALLBACKS,
  SLACK_FEATURES,
  SLACK_NOTICE_MESSAGES,
  type SlackMessageActionPayload,
  slackMessageActionPayloadSchema,
} from "@werft-ai/contracts";
import { createAskMenuPress, slackAskMenuItems } from "./slack-ask-menu.ts";
import { SlackApiError } from "./slack-config-api.ts";
import type { SlackEmojiPicker } from "./slack-emoji-pick.ts";
import type { PressHost } from "./slack-press-host.ts";

const SCOPES = SLACK_FEATURES.quick_asks.scopes;
const AGENT = "019a0000-0000-7000-8000-0000000000a1";
const POST = "1761300000.000100";
const ADDRESS = "https://hooks.slack.com/app/T0/1/x";
const NOW = new Date("2026-12-25T03:04:05.678Z");
const APP = { workspaceId: "w", slackAppId: "app-1", appId: "A01" };

type Recorded = Parameters<SlackEmojiPicker["inbox"]["record"]>[0];
type Deps = Parameters<typeof createAskMenuPress>[1];

let live: { status: string; mode: string } | null;
let ownDm: Error | null;
let recordError: Error | null;
let recorded: Recorded[];
let answered: Record<string, unknown>[];
let handled: string[];
let work: Promise<void>[];

beforeEach(() => {
  live = { status: "ready", mode: "on" };
  ownDm = null;
  recordError = null;
  recorded = [];
  answered = [];
  handled = [];
  work = [];
});

const host = {
  ok: (result: string) => ({ kind: "ok", result }),
  defer: (run: () => Promise<void>) => void work.push(run()),
  botToken: () => Promise.resolve("held"),
  localeOf: () => Promise.resolve("en"),
  tell: () => Promise.reject(new Error("the bot may not be there to tell")),
  failed: () => {},
  handled: (_agentId: string, outcome: { result: string }) =>
    void handled.push(outcome.result),
} as unknown as PressHost;

async function choose(over: Record<string, unknown> = {}) {
  const press = createAskMenuPress(host, {
    now: () => NOW,
    agents: {
      resolveSlackEvent: () =>
        Promise.resolve({
          status: "resolved",
          workspaceId: "w",
          agentId: AGENT,
          installationId: "i",
          botUserId: "U0BOT",
          werftBotUserIds: [],
          allowedBotUserIds: [],
        }),
    } as unknown as Deps["agents"],
    bindings: {
      findLiveSlackChannel: () => Promise.resolve(live),
    } as unknown as Deps["bindings"],
    emoji: {
      asks: {
        agentsIn: () => Promise.reject(new Error("no one is asked")),
        answered: () => Promise.reject(new Error("no one is asked")),
      },
      inbox: {
        record: (row) => {
          if (recordError !== null) return Promise.reject(recordError);
          recorded.push(row);
          return Promise.resolve("recorded" as never);
        },
      },
      answer: (address, message) => {
        expect(address).toBe(ADDRESS);
        answered.push(message);
        return Promise.resolve();
      },
      slack: {
        channelKind: () =>
          ownDm === null
            ? Promise.resolve("im" as never)
            : Promise.reject(ownDm),
        openDirectMessage: () => Promise.reject(new Error("no one is asked")),
        deleteMessage: () => Promise.reject(new Error("no one is asked")),
      },
    },
  });
  const payload: SlackMessageActionPayload =
    slackMessageActionPayloadSchema.parse({
      type: "message_action",
      callback_id: SLACK_ASK_MENU_CALLBACKS.take,
      trigger_id: "13345224609.738474920.8088930838d88f008e0",
      team: { id: "T0" },
      user: { id: "U0PERSON" },
      channel: { id: "C0" },
      message: { ts: POST, text: "The build is red.", user: "U0WRITER" },
      response_url: ADDRESS,
      ...over,
    });
  const answer = await press(AGENT, APP, payload);
  await Promise.all(work);
  return answer;
}

describe("the app's items in a message's menu", () => {
  test("three, in the agent's language, within what Slack takes", () => {
    expect(slackAskMenuItems(SCOPES, "ko")?.map((one) => one.name)).toEqual([
      "맡기기",
      "조사만",
      "요약",
    ]);
    for (const locale of ["ko", "ja", "en"] as const) {
      for (const item of slackAskMenuItems(SCOPES, locale) ?? []) {
        expect(item.type).toBe("message");
        expect(item.name.length).toBeLessThanOrEqual(24);
        expect(item.description.length).toBeLessThanOrEqual(150);
      }
    }
  });

  test("none for an app that may not hear them asked", () => {
    expect(slackAskMenuItems(["reactions:read"], "ko")).toBeUndefined();
  });
});

describe("an item chosen on a message", () => {
  test.each([
    ["take", "robot_face"],
    ["look", "mag"],
    ["tidy", "memo"],
  ] as const)(
    "%s is kept as the chooser's %s, for this agent alone",
    async (ask, reaction) => {
      expect(
        await choose({ callback_id: SLACK_ASK_MENU_CALLBACKS[ask] }),
      ).toMatchObject({ result: "accepted" });
      expect(recorded).toMatchObject([
        {
          agentId: AGENT,
          eventType: "reaction_added",
          status: "received",
          eventTime: NOW,
          conversationKey: `app-1:C0:${POST}`,
          payload: {
            event: {
              type: "reaction_added",
              user: "U0PERSON",
              reaction,
              item: { type: "message", channel: "C0", ts: POST },
              picked: true,
            },
          },
        },
      ]);
      expect(recorded).toMatchObject([
        {
          payload: {
            event: {
              event_ts: expect.stringMatching(/^1798167845\.678\d{3}$/),
            },
          },
        },
      ]);
      expect(answered).toEqual([]);
      // What the message says is read from Slack, not taken off the payload.
      expect(JSON.stringify(recorded)).not.toContain("The build is red.");
    },
  );

  test("Slack sending the same choice twice is one event", async () => {
    await choose();
    await choose();
    expect(new Set(recorded.map((row) => row.eventId)).size).toBe(1);
  });

  test("where the agent waits for approval, it goes the emoji's way, which says so", async () => {
    live = { status: "pending_approval", mode: "on" };
    await choose();
    expect(recorded).toHaveLength(1);
  });

  test.each([
    ["the agent is not in", () => null],
    ["the agent left", () => ({ status: "left", mode: "on" })],
    ["the agent is turned off", () => ({ status: "ready", mode: "off" })],
  ])("where %s, the chooser alone is told", async (_name, now) => {
    live = now();
    await choose();
    expect(recorded).toEqual([]);
    expect(answered).toMatchObject([
      { response_type: "ephemeral", replace_original: false },
    ]);
    expect(answered[0]?.text).toContain(SLACK_NOTICE_MESSAGES.en.noAgentHere);
    expect(handled).toEqual(["ask_menu:gone"]);
  });

  test("in the agent's own DM it asks the agent; in another's it is told no agent is there", async () => {
    await choose({ channel: { id: "D0OWN" } });
    expect(recorded).toHaveLength(1);
    ownDm = new SlackApiError("conversations.info", "channel_not_found", true);
    await choose({ channel: { id: "D0THEIRS" } });
    expect(recorded).toHaveLength(1);
    expect(answered[0]?.text).toContain(SLACK_NOTICE_MESSAGES.en.noAgentHere);
  });

  test("one that could not be kept asks to try again", async () => {
    recordError = new Error("storage");
    await choose();
    expect(answered[0]?.text).toContain(SLACK_NOTICE_MESSAGES.en.failed);
    expect(handled).toEqual(["ask_menu:failed"]);
  });

  test("another item does nothing", async () => {
    expect(await choose({ callback_id: "message.other" })).toMatchObject({
      result: "ignored",
    });
    expect([recorded, answered]).toEqual([[], []]);
  });
});
