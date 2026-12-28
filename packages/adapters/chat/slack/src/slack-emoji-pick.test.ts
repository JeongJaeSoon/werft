import { beforeEach, describe, expect, test } from "bun:test";
import {
  type SlackEphemeralBlockActionsPayload,
  type SlackSaid,
  slackNoticeSaid,
} from "@werft-ai/contracts";
import {
  createEmojiPickPress,
  createSlackPressAnswer,
  isEmojiPick,
  type SlackEmojiPicker,
} from "./slack-emoji-pick.ts";
import type { PressHost } from "./slack-press-host.ts";

const ASKER = "019a0000-0000-7000-8000-0000000000a1";
const CHOSEN = "019a0000-0000-7000-8000-0000000000a2";
const POST = "1761300000.000100";
const PUT_ON = "1761300050.000200";
const ADDRESS = "https://hooks.slack.com/actions/T0/1/x";
const APP = { workspaceId: "w", slackAppId: "app-1", appId: "A01" };

const candidate = {
  agentId: CHOSEN,
  name: "Reviews",
  callable: true,
  bound: false,
  slackAppId: "app-2",
  appId: "A02",
};

type Recorded = Parameters<SlackEmojiPicker["inbox"]["record"]>[0];

let agents: (typeof candidate)[];
let recorded: Recorded[];
let removed: string[];
let told: SlackSaid[];
let handled: unknown[];
let work: Promise<void>[];
let recordError: Error | null;
let closed: string[];
let dm: string | null;
let deleted: unknown[];
let asked: [string, string][];

beforeEach(() => {
  agents = [candidate];
  recorded = [];
  removed = [];
  told = [];
  handled = [];
  work = [];
  recordError = null;
  closed = [];
  dm = null;
  deleted = [];
  asked = [];
});

const host = {
  ok: (result: string) => ({ kind: "ok", result }),
  defer: (run: () => Promise<void>) => void work.push(run()),
  botToken: () => Promise.resolve("held"),
  localeOf: () => Promise.resolve("en"),
  tell: (_pressed: unknown, said: SlackSaid) => {
    told.push(said);
    return Promise.resolve();
  },
  failed: () => {},
  handled: (_agentId: string, outcome: { result: string }) =>
    void handled.push(outcome.result),
} as unknown as PressHost;

async function press(value: unknown, over: Record<string, unknown> = {}) {
  const pressed = createEmojiPickPress(host, {
    emoji: {
      asks: {
        agentsIn: (input) => {
          asked.push([input.channelId, input.threadTs]);
          return Promise.resolve(agents);
        },
        answered: (key) => {
          closed.push(key);
          return Promise.resolve(dm);
        },
      },
      inbox: {
        record: (row) => {
          if (recordError !== null) return Promise.reject(recordError);
          recorded.push(row);
          return Promise.resolve("recorded" as never);
        },
      },
      answer: (address, message) => {
        expect(message).toEqual({ delete_original: true });
        removed.push(address);
        return Promise.resolve();
      },
      slack: {
        channelKind: () => Promise.reject(new Error("not asked")),
        openDirectMessage: (_token, user) => Promise.resolve(`D-${user}`),
        deleteMessage: (_token, at) => {
          deleted.push(at);
          return Promise.resolve({} as never);
        },
      },
    },
  });
  const answer = await pressed(ASKER, APP, {
    team: { id: "T0" },
    user: { id: "U0PERSON" },
    channel: { id: "C0" },
    container: {},
    actions: [
      { action_id: "emoji.pick:1", value: JSON.stringify(value) ?? "" },
    ],
    response_url: ADDRESS,
    ...over,
  } as unknown as SlackEphemeralBlockActionsPayload);
  await Promise.all(work);
  return answer;
}

const VALUE = { a: CHOSEN, p: POST, e: "look", t: PUT_ON };

describe("choosing the agent an emoji is for", () => {
  test("the chosen agent gets the emoji as the presser's, and the question goes", async () => {
    expect(await press(VALUE)).toMatchObject({ result: "accepted" });
    expect(recorded).toMatchObject([
      {
        agentId: CHOSEN,
        slackAppId: "app-2",
        appId: "A02",
        eventType: "reaction_added",
        status: "received",
        conversationKey: `app-2:C0:${POST}`,
        payload: {
          event: {
            type: "reaction_added",
            user: "U0PERSON",
            reaction: "mag",
            item: { type: "message", channel: "C0", ts: POST },
            event_ts: PUT_ON,
            picked: true,
          },
        },
      },
    ]);
    expect(removed).toEqual([ADDRESS]);
    expect(told).toEqual([]);
  });

  test("pressed twice, it is one event", async () => {
    await press(VALUE);
    await press(VALUE);
    expect(new Set(recorded.map((row) => row.eventId)).size).toBe(1);
  });

  test.each([
    ["gone from the channel", () => []],
    ["turned off there", () => [{ ...candidate, callable: false }]],
  ])(
    "an agent %s since is not asked: the presser is told",
    async (_name, now) => {
      agents = now();
      await press(VALUE);
      expect(recorded).toEqual([]);
      expect(told).toEqual([slackNoticeSaid("en", { message: "noAgentHere" })]);
      expect(removed).toEqual([ADDRESS]);
      expect(handled).toEqual(["emoji_pick:gone"]);
    },
  );

  test("a choice that was not kept leaves the question to press again", async () => {
    recordError = new Error("storage");
    await press(VALUE);
    expect(told).toEqual([slackNoticeSaid("en", { message: "failed" })]);
    expect(removed).toEqual([]);
    expect(closed).toEqual([]);
  });

  test("answered where it was shown, its direct message is closed, or taken down where it went", async () => {
    await press(VALUE);
    expect(closed).toEqual([
      `emoji_pick:app-1:C0:U0PERSON:${POST}:look:${PUT_ON}`,
    ]);
    expect(deleted).toEqual([]);
    dm = "1761300400.000300";
    await press(VALUE);
    expect(deleted).toEqual([{ channelId: "D-U0PERSON", ts: dm }]);
  });

  test("answered in the direct message, it is an ask in the channel it was about", async () => {
    dm = "1761300400.000300";
    const thread = "1761200000.000100";
    await press(
      { ...VALUE, c: "C0", h: thread },
      { channel: { id: "D0PERSON" }, container: { message_ts: dm } },
    );
    expect(asked).toEqual([["C0", thread]]);
    expect(recorded).toMatchObject([
      { payload: { event: { item: { channel: "C0", ts: POST } } } },
    ]);
    expect(closed).toEqual([
      `emoji_pick:app-1:C0:U0PERSON:${POST}:look:${PUT_ON}`,
    ]);
    // The press's own address takes the pressed one down.
    expect(deleted).toEqual([]);
    expect(removed).toEqual([ADDRESS]);
  });

  test("a value that is none of ours does nothing", async () => {
    expect(await press({ a: "x" })).toMatchObject({ result: "ignored" });
    expect([recorded, removed, told]).toEqual([[], [], []]);
  });

  test("its buttons are told from the others", () => {
    expect(isEmojiPick("emoji.pick:0")).toBe(true);
    expect(isEmojiPick("emoji.pick")).toBe(false);
    expect(isEmojiPick("question.answer")).toBe(false);
  });
});

describe("answering a press at its own address", () => {
  const sent: { url: string; init: RequestInit | undefined }[] = [];
  const remover = (apiUrl: string, status = 200) => {
    sent.length = 0;
    const answer = createSlackPressAnswer({
      apiUrl,
      fetch: ((url: URL, init?: RequestInit) => {
        sent.push({ url: String(url), init });
        return Promise.resolve(new Response("ok", { status }));
      }) as unknown as typeof fetch,
    });
    return (address: string) => answer(address, { delete_original: true });
  };

  test("goes to Slack's own address, following no redirect and carrying no token", async () => {
    await remover("https://slack.com/api")(ADDRESS);
    expect(sent.map((one) => one.url)).toEqual([ADDRESS]);
    const [call] = sent;
    expect(call?.init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ delete_original: true }),
    });
    expect(JSON.stringify(call?.init)).not.toMatch(/authorization/i);
  });

  test.each([
    "https://hooks.slack.com.example/actions/1",
    "https://example.com/actions/1",
    "http://hooks.slack.com/actions/1",
    "https://hooks.slack.com:8443/actions/1",
    "http://169.254.169.254/latest",
    "not an address",
  ])("%s is asked nothing", async (address) => {
    await expect(remover("https://slack.com/api")(address)).rejects.toThrow(
      "Not an address of Slack's",
    );
    expect(sent).toEqual([]);
  });

  test("a refusal is an error, not a question thought gone", async () => {
    await expect(
      remover("https://slack.com/api", 404)(ADDRESS),
    ).rejects.toThrow("404");
  });
});
