import { afterEach, beforeEach, expect, test } from "bun:test";
import { slackEphemeralBlockActionsPayloadSchema } from "@werft-ai/contracts";
import { agentDigest, codeChannelTrial } from "./slack-code-channel-trial.ts";
import { createSlackBotApi } from "./slack-config-api.ts";
import {
  answerTrialPress,
  pressAnswerOf,
  tryPressCard,
} from "./slack-press-answer-trial.ts";

const TRIAL = crypto.randomUUID();
const OTHER = crypto.randomUUID();

const named = codeChannelTrial.agent;
beforeEach(() => {
  codeChannelTrial.agent = agentDigest(TRIAL);
});
afterEach(() => {
  codeChannelTrial.agent = named;
});

const logger = { info() {}, warn() {}, error() {} } as never;

async function ask(
  text: string,
  other: Partial<Parameters<typeof tryPressCard>[1]> = {},
) {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const slack = createSlackBotApi({
    apiUrl: "http://slack.invalid/api",
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({
        method: url.split("/").at(-1) ?? "",
        body: JSON.parse(String(init.body)),
      });
      return Response.json({ ok: true, message_ts: "300.000300" });
    }) as unknown as typeof fetch,
  });
  const taken = await tryPressCard(
    { slack, logger },
    {
      agentId: TRIAL,
      userId: "U0ASKED",
      channelId: "C0PAY",
      threadTs: "100.000100",
      eventType: "app_mention",
      mentioned: true,
      fromBot: false,
      text,
      botToken: crypto.randomUUID(),
      ...other,
    },
  );
  return { taken, calls };
}

const pressOf = (actionId: string, responseUrl?: string) =>
  slackEphemeralBlockActionsPayloadSchema.parse({
    type: "block_actions",
    api_app_id: "A0TRIAL",
    team: { id: "T0TEAM" },
    user: { id: "U0ASKED" },
    channel: { id: "C0PAY" },
    container: {
      type: "message",
      is_ephemeral: true,
      message_ts: "300.000300",
      thread_ts: "100.000100",
    },
    actions: [{ action_id: actionId, value: "trial" }],
    ...(responseUrl === undefined ? {} : { response_url: responseUrl }),
  });

/** The answers the buttons of the card `text` asks for send, in order. */
async function answersOf(text: string, agentId = TRIAL) {
  const { taken, calls } = await ask(text);
  expect(taken).toBe(true);
  expect(calls.map(({ method }) => method)).toEqual(["chat.postEphemeral"]);
  expect(calls[0]?.body).toMatchObject({
    channel: "C0PAY",
    user: "U0ASKED",
    thread_ts: "100.000100",
  });
  const blocks = calls[0]?.body.blocks as {
    elements?: { action_id: string }[];
  }[];
  return (blocks[1]?.elements ?? []).map(({ action_id }) =>
    pressAnswerOf(agentId, pressOf(action_id)),
  );
}

test("the card to replace turns into one line its reader alone sees, with and without its thread named", async () => {
  const line = {
    replace_original: true,
    response_type: "ephemeral",
    text: "예시 카드가 이 한 줄로 바뀌었어요.",
  };
  expect(await answersOf(" 카드 바꾸기 ")).toEqual([
    line,
    { ...line, thread_ts: "100.000100" },
  ]);
});

test("the card to delete goes", async () => {
  expect(await answersOf("카드 지우기")).toEqual([{ delete_original: true }]);
});

test("the mention's other event is taken with nothing shown", async () => {
  const { taken, calls } = await ask("카드 바꾸기", { eventType: "message" });
  expect(taken).toBe(true);
  expect(calls).toEqual([]);
});

test("any other agent, post or press goes on as it would", async () => {
  for (const [text, other] of [
    ["카드 바꾸기", { agentId: OTHER }],
    ["카드 지우기", { agentId: OTHER }],
    ["카드 바꾸기", { mentioned: false }],
    ["카드 바꾸기", { fromBot: true }],
    ["카드", {}],
    ["toString", {}],
  ] as const) {
    const { taken, calls } = await ask(text, other);
    expect(taken).toBe(false);
    expect(calls).toEqual([]);
  }
  expect(await answersOf("카드 바꾸기", OTHER)).toEqual([null, null]);
  expect(await answersOf("카드 지우기", OTHER)).toEqual([null]);
  expect(pressAnswerOf(TRIAL, pressOf("mcp_ask.agent"))).toBeNull();
});

test("the answer goes to Slack's own host and nowhere else", async () => {
  const sent: [string, unknown][] = [];
  const send = (async (url: URL, init: RequestInit) => {
    sent.push([url.href, JSON.parse(String(init.body))]);
    return new Response("ok");
  }) as unknown as typeof fetch;
  const answer = { delete_original: true };
  const answerAt = (url?: string) =>
    answerTrialPress(pressOf("x", url), answer, logger, send);
  await answerAt("https://hooks.slack.com/actions/one");
  expect(sent).toEqual([["https://hooks.slack.com/actions/one", answer]]);
  for (const elsewhere of [
    undefined,
    "not a url",
    "http://hooks.slack.com/actions/one",
    "https://hooks.slack.com.example.test/actions/one",
  ]) {
    await expect(answerAt(elsewhere)).rejects.toThrow(
      "Not an address of Slack's",
    );
  }
  expect(sent).toHaveLength(1);
});
