import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { slackBlockActionsPayloadSchema } from "@werft-ai/contracts";
import { createSlackBotApi, SlackApiError } from "./slack-config-api.ts";
import {
  PLAN_TRIAL_OPEN,
  planBlockTrial,
  planTrialDigest,
  tryPlanBlock,
  tryPlanWindow,
  tryTasksTab,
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

describe("the Tasks tab of the trial agent's app", () => {
  const OURS = "A0TRIAL";
  const THEIRS = "A0OTHER";
  const manifest = (appHome?: object) => ({
    display_information: { name: `name-${crypto.randomUUID()}` },
    features: {
      agent_view: { agent_description: "d" },
      ...(appHome === undefined ? {} : { app_home: appHome }),
    },
    oauth_config: { scopes: { bot: ["chat:write"] } },
    settings: { unknown_to_us: [1] },
  });

  async function tasks(
    text: string,
    apps: Record<string, unknown>,
    other: Partial<Parameters<typeof tryTasksTab>[1]> = {},
    refuse?: Error,
  ) {
    const { slack, calls } = slackOf();
    const held = structuredClone(apps);
    const logged: unknown[] = [];
    const log = (...entry: unknown[]) => logged.push(entry);
    const configToken = crypto.randomUUID();
    const workspaceId = crypto.randomUUID();
    const used: string[] = [];
    const taken = await tryTasksTab(
      {
        slack,
        logger: { info: log, warn: log, error: log } as never,
        trialConfig: {
          tokens: {
            withToken: (id, call) => {
              expect(id).toBe(workspaceId);
              return call(configToken, "U0MAKER");
            },
          },
          api: {
            exportApp: async (_token, appId) => {
              used.push(`export ${appId}`);
              return structuredClone(held[appId]);
            },
            updateApp: async (_token, appId, sent) => {
              used.push(`update ${appId}`);
              if (refuse) throw refuse;
              held[appId] = structuredClone(sent);
              return { permissionsUpdated: false };
            },
          },
        },
      },
      {
        agentId: TRIAL,
        workspaceId,
        appId: OURS,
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
    const said = calls.map(({ body }) => body.text as string);
    return { taken, held, used, said, configToken, logged };
  }

  test.each([
    [{ agent_tasks_enabled: false }, "agent_tasks_enabled: false"],
    [{ agent_tasks_enabled: true }, "agent_tasks_enabled: true"],
    [{ home_tab_enabled: true }, "agent_tasks_enabled: 없음"],
    [undefined, "agent_tasks_enabled: 없음"],
  ])("reads %p and changes nothing", async (appHome, value) => {
    const apps = { [OURS]: manifest(appHome) };
    const { held, used, said } = await tasks("Tasks 탭 보기", apps);
    expect(said).toEqual([`agent_view: 있음, ${value}`]);
    expect(used).toEqual([`export ${OURS}`]);
    expect(held).toEqual(apps);
  });

  test("an app with no agent view is said to have none", async () => {
    const { said } = await tasks("Tasks 탭 보기", { [OURS]: { features: {} } });
    expect(said).toEqual(["agent_view: 없음, agent_tasks_enabled: 없음"]);
  });

  test("sets that one value on the app that was asked, and on no other", async () => {
    const ours = manifest({ home_tab_enabled: true });
    const theirs = manifest({ agent_tasks_enabled: false });
    const { held, used, said, configToken, logged } = await tasks(
      "Tasks 탭 켜기",
      { [OURS]: ours, [THEIRS]: theirs },
    );
    expect(held).toEqual({
      [OURS]: {
        ...ours,
        features: {
          ...ours.features,
          app_home: { home_tab_enabled: true, agent_tasks_enabled: true },
        },
      },
      [THEIRS]: theirs,
    });
    expect(used).toEqual([
      `export ${OURS}`,
      `update ${OURS}`,
      `export ${OURS}`,
    ]);
    expect(said).toEqual([
      "전: agent_view: 있음, agent_tasks_enabled: 없음\n후: agent_view: 있음, agent_tasks_enabled: true",
    ]);
    for (const secret of [configToken, ours.display_information.name]) {
      expect(JSON.stringify([said, logged])).not.toContain(secret);
    }
  });

  test("a failure says its code and nothing the error quotes", async () => {
    const quoted = `quoted-${crypto.randomUUID()}`;
    for (const [error, why] of [
      [
        new SlackApiError("apps.manifest.update", "invalid_manifest", true, {
          details: [quoted],
        }),
        "apps.manifest.update: invalid_manifest",
      ],
      [new Error(quoted), "설정을 읽지 못함"],
    ] as const) {
      const { taken, said, logged } = await tasks(
        "Tasks 탭 켜기",
        { [OURS]: manifest() },
        {},
        error,
      );
      expect(taken).toBe(true);
      expect(said).toEqual([`하지 못했어요. ${why}`]);
      expect(JSON.stringify(logged)).not.toContain(quoted);
    }
  });

  test("another agent's app, another post and the mention's other event touch no app", async () => {
    for (const request of ["Tasks 탭 보기", "Tasks 탭 켜기"]) {
      for (const [text, other, taken] of [
        [request, { agentId: OTHER, appId: THEIRS }, false],
        [request, { mentioned: false }, false],
        [request, { fromBot: true }, false],
        ["Tasks 탭", {}, false],
        [request, { eventType: "message" }, true],
      ] as const) {
        const apps = { [OURS]: manifest(), [THEIRS]: manifest() };
        const got = await tasks(text, apps, other);
        expect(got).toMatchObject({ taken, used: [], said: [], held: apps });
      }
    }
  });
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
