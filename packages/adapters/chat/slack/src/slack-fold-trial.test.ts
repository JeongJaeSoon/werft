import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { slackBlockActionsPayloadSchema } from "@werft-ai/contracts";
import { createSlackBotApi } from "./slack-config-api.ts";
import {
  PLAN_TRIAL_OPEN,
  planBlockTrial,
  planTrialDigest,
  tryPlanBlock,
  tryPlanWindow,
} from "./slack-fold-trial.ts";

const TRIAL = crypto.randomUUID();
const OTHER = crypto.randomUUID();
const TS = "300.000300";

const named = planBlockTrial.agent;
beforeEach(() => {
  planBlockTrial.agent = planTrialDigest(TRIAL);
});
afterEach(() => {
  planBlockTrial.agent = named;
});

type Block = Record<string, unknown> & { type: string };
type Call = { method: string; body: Record<string, unknown> };

function slackOf(answers: Record<string, object> = {}) {
  const calls: Call[] = [];
  const slack = createSlackBotApi({
    apiUrl: "http://slack.invalid/api",
    fetch: (async (url: string, init: RequestInit) => {
      const method = url.split("/").at(-1) ?? "";
      calls.push({ method, body: JSON.parse(String(init.body)) });
      return Response.json(
        answers[method] ?? { ok: true, ts: TS, view: { id: "V0TRIAL" } },
      );
    }) as unknown as typeof fetch,
  });
  return { slack, calls };
}

async function ask(
  text: string,
  other: Partial<Parameters<typeof tryPlanBlock>[1]> = {},
  answers?: Record<string, object>,
) {
  const { slack, calls } = slackOf(answers);
  const edits: (() => Promise<void>)[] = [];
  const taken = await tryPlanBlock(
    { slack, logger: { info() {}, warn() {}, error() {} } as never },
    {
      agentId: TRIAL,
      channelId: "C0PAY",
      threadTs: "100.000100",
      eventType: "app_mention",
      mentioned: true,
      fromBot: false,
      text,
      botToken: crypto.randomUUID(),
      ...other,
    },
    (work) => edits.push(work),
  );
  const before = calls.length;
  for (const edit of edits) await edit();
  const blocks = calls.map(({ body }) => body.blocks as Block[]);
  return { taken, calls, before, blocks };
}

const without = (block: Block | undefined, key: string) => {
  const { [key]: _, ...rest } = block ?? { type: "" };
  return rest;
};

describe("a plan block posted and edited once", () => {
  test.each([
    ["계획 블록 글", { plan: true, button: false }],
    ["계획 블록 단추", { plan: false, button: true }],
    ["계획 블록 그대로", { plan: false, button: false }],
  ])("%s changes that alone", async (text, changed) => {
    for (const sameId of [false, true]) {
      const { taken, calls, before, blocks } = await ask(
        sameId ? `${text} 같은 ID` : ` ${text} `,
      );
      expect(taken).toBe(true);
      expect(before).toBe(1);
      expect(calls.map(({ method }) => method)).toEqual([
        "chat.postMessage",
        "chat.update",
      ]);
      expect(calls[0]?.body).toMatchObject({
        channel: "C0PAY",
        thread_ts: "100.000100",
      });
      expect(calls[1]?.body).toMatchObject({ channel: "C0PAY", ts: TS });
      const [first, second] = blocks;
      expect(first?.map(({ type }) => type)).toEqual(["plan", "actions"]);
      expect(first?.[0]?.block_id === second?.[0]?.block_id).toBe(sameId);
      expect(
        !Bun.deepEquals(
          without(first?.[0], "block_id"),
          without(second?.[0], "block_id"),
        ),
      ).toBe(changed.plan);
      expect(!Bun.deepEquals(first?.[1], second?.[1])).toBe(changed.button);
    }
  });
});

test.each([600, 2_500])(
  "two sections of %d characters, one of them expanded, change their button alone",
  async (chars) => {
    const { blocks } = await ask(`글 블록 ${chars}자`);
    const [first, second] = blocks;
    expect(first?.map(({ type, expand }) => [type, expand])).toEqual([
      ["section", undefined],
      ["section", true],
      ["actions", undefined],
    ]);
    for (const block of first?.slice(0, 2) ?? []) {
      expect((block.text as { text: string }).text).toHaveLength(chars);
    }
    expect(second?.slice(0, 2)).toEqual(first?.slice(0, 2) ?? []);
    expect(second?.[2]).not.toEqual(first?.[2]);
  },
);

test("a refusal is said in the thread as Slack gave it", async () => {
  const refused = { ok: false, error: "invalid_blocks" };
  const post = await ask("계획 블록 글", {}, { "chat.postMessage": refused });
  expect(post.taken).toBe(true);
  expect(post.calls.map(({ method }) => method)).toEqual([
    "chat.postMessage",
    "chat.postMessage",
  ]);
  expect(post.calls[1]?.body.text).toContain("invalid_blocks");
  const edit = await ask("계획 블록 글", {}, { "chat.update": refused });
  expect(edit.calls.at(-1)?.method).toBe("chat.postMessage");
  expect(edit.calls.at(-1)?.body.text).toContain("invalid_blocks");
});

test("the mention's other event is taken with nothing done", async () => {
  const { taken, calls } = await ask("계획 블록 글", { eventType: "message" });
  expect(taken).toBe(true);
  expect(calls).toEqual([]);
});

test("any other agent or post goes on as it would", async () => {
  for (const [text, other] of [
    ["계획 블록 글", { agentId: OTHER }],
    ["계획 블록 글", { mentioned: false }],
    ["계획 블록 글", { fromBot: true }],
    ["계획 블록", {}],
    ["toString", {}],
  ] as const) {
    const { taken, calls } = await ask(text, other);
    expect(taken).toBe(false);
    expect(calls).toEqual([]);
  }
});

describe("the example's button", () => {
  const pressed = async (agentId: string, actionId: string) => {
    const { slack, calls } = slackOf();
    const opened = await tryPlanWindow(
      { slack, botToken: async () => crypto.randomUUID() },
      agentId,
      { workspaceId: crypto.randomUUID(), slackAppId: crypto.randomUUID() },
      slackBlockActionsPayloadSchema.parse({
        type: "block_actions",
        api_app_id: "A0APP",
        team: { id: "T0TEAM" },
        user: { id: "U0USER" },
        channel: { id: "C0PAY" },
        message: { ts: TS },
        trigger_id: "trigger-1",
        actions: [{ action_id: actionId, value: "trial" }],
      }),
    );
    return { opened, calls };
  };

  test("opens one window", async () => {
    const { opened, calls } = await pressed(TRIAL, PLAN_TRIAL_OPEN);
    expect(opened).toBe(true);
    expect(calls).toMatchObject([
      { method: "views.open", body: { view: { type: "modal" } } },
    ]);
  });

  test("does nothing for another agent or another button", async () => {
    for (const [agentId, actionId] of [
      [OTHER, PLAN_TRIAL_OPEN],
      [TRIAL, "other"],
    ] as const) {
      expect(await pressed(agentId, actionId)).toEqual({
        opened: false,
        calls: [],
      });
    }
  });
});
