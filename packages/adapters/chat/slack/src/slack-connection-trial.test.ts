import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { slackAppHomeView } from "./slack-app-home.ts";
import { createSlackBotApi, SlackApiError } from "./slack-config-api.ts";
import {
  connectionTrial,
  connectionTrialDigest,
  tryConnectionEvent,
  tryConnectionHome,
  tryConnectionPress,
  tryConnectionSetting,
} from "./slack-connection-trial.ts";

const TRIAL = crypto.randomUUID();
const OTHER = crypto.randomUUID();
const OURS = "A0OURS";
const URL_ = "https://werft.example.com/settings/linked-accounts";
const APP = {
  workspaceId: crypto.randomUUID(),
  slackAppId: "row",
  appId: OURS,
};

const named = connectionTrial.agent;
beforeEach(() => {
  connectionTrial.agent = connectionTrialDigest(TRIAL);
});
afterEach(() => {
  connectionTrial.agent = named;
});

type Block = Record<string, unknown> & { type: string };

function slackOf(answer: (body: string) => object = () => ({ ok: true })) {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const slack = createSlackBotApi({
    apiUrl: "http://slack.invalid/api",
    fetch: (async (url: string, init: RequestInit) => {
      const body = String(init.body);
      calls.push({
        method: url.split("/").at(-1) ?? "",
        body: JSON.parse(body),
      });
      return Response.json({ view: { id: "V0TRIAL" }, ...answer(body) });
    }) as unknown as typeof fetch,
  });
  return { slack, calls };
}

const botToken = async () => crypto.randomUUID();
const silent = { info() {}, warn() {} };

describe("the app's setting", () => {
  const manifest = {
    display_information: { name: "Trial" },
    features: { app_home: { home_tab_enabled: true } },
    settings: {
      event_subscriptions: { request_url: URL_, bot_events: ["app_mention"] },
      interactivity: { is_enabled: true },
    },
  };

  async function set(
    text: string,
    other: { agentId?: string; refuse?: Error; fromBot?: boolean } = {},
    held: Record<string, unknown> = structuredClone(manifest),
  ) {
    const { slack, calls } = slackOf();
    const logged: unknown[] = [];
    const log = (...entry: unknown[]) => logged.push(entry);
    let kept = held;
    let updates = 0;
    const taken = await tryConnectionSetting(
      {
        slack,
        logger: { info: log, warn: log },
        connectUrl: URL_,
        trialConfig: {
          tokens: { withToken: (_id, call) => call("held", "U0MAKER") },
          api: {
            exportApp: async () => structuredClone(kept),
            updateApp: async (_token, appId, sent) => {
              expect(appId).toBe(OURS);
              updates += 1;
              if (other.refuse) throw other.refuse;
              kept = structuredClone(sent) as typeof kept;
              return { permissionsUpdated: true };
            },
          },
        },
      },
      { agentId: other.agentId ?? TRIAL, workspaceId: APP.workspaceId },
      {
        appId: OURS,
        channelId: "C0PAY",
        threadTs: "100.000100",
        eventType: "app_mention",
        mentioned: true,
        fromBot: other.fromBot ?? false,
        text,
        botToken: crypto.randomUUID(),
      },
    );
    const said = calls.map(({ body }) => body.text as string);
    return { taken, kept, updates, said, logged };
  }

  test("on adds the host and both events, says Slack's answer, and off gives the manifest back", async () => {
    const on = await set("계정 연결 켜기");
    expect(on.kept).toEqual({
      ...manifest,
      features: {
        ...manifest.features,
        user_connections: {
          is_enabled: true,
          auth_hosts: ["werft.example.com"],
        },
      },
      settings: {
        ...manifest.settings,
        event_subscriptions: {
          request_url: URL_,
          bot_events: [
            "app_mention",
            "user_connection",
            "user_connection_status_requested",
          ],
        },
      },
    });
    expect(on.said).toEqual([
      "전: user_connections: 꺼짐, 주소 0개, 이벤트 0개\n후: user_connections: 켜짐, 주소 1개, 이벤트 2개\npermissions_updated: true",
    ]);
    const again = await set("계정 연결 켜기", {}, on.kept);
    expect(again.kept).toEqual(on.kept);
    const off = await set("계정 연결 끄기", {}, on.kept);
    expect(off.kept).toEqual(manifest);
  });

  test("reading changes nothing", async () => {
    const { updates, said } = await set("계정 연결 보기");
    expect(updates).toBe(0);
    expect(said).toEqual(["user_connections: 꺼짐, 주소 0개, 이벤트 0개"]);
  });

  test("a refusal is said by its code alone", async () => {
    const { said, logged } = await set("계정 연결 켜기", {
      refuse: new SlackApiError(
        "apps.manifest.update",
        "invalid_manifest",
        true,
      ),
    });
    expect(said).toEqual([
      "하지 못했어요. apps.manifest.update: invalid_manifest",
    ]);
    const odd = await set("계정 연결 켜기", { refuse: new Error(URL_) });
    expect(odd.said).toEqual(["하지 못했어요. 까닭을 알지 못함"]);
    expect(JSON.stringify([logged, odd.logged])).not.toContain(URL_);
  });

  test.each([
    ["another agent", "계정 연결 켜기", { agentId: OTHER }],
    ["a bot", "계정 연결 켜기", { fromBot: true }],
    ["another request", "계정 연결 켜기 부탁해요", {}],
  ])("%s goes on as any other post", async (_, text, other) => {
    const { taken, updates, said } = await set(text, other);
    expect({ taken, updates, said }).toEqual({
      taken: false,
      updates: 0,
      said: [],
    });
  });
});

describe("the Home tab", () => {
  const view = slackAppHomeView({
    locale: "ko",
    agentName: "a",
    role: "r",
    botUserId: "U0BOT",
    channelIds: [],
    settingsUrl: null,
    emoji: false,
  });
  const home = async (
    agentId: string,
    answer?: Parameters<typeof slackOf>[0],
  ) => {
    const { slack, calls } = slackOf(answer);
    const taken = await tryConnectionHome({ slack }, agentId, "held", {
      userId: "U0READER",
      view,
      connectUrl: URL_,
    });
    const views = calls.map(
      ({ body }) => (body.view as { blocks: Block[] }).blocks,
    );
    return { taken, views };
  };

  test("has both ways to show an account after what it always has", async () => {
    const { taken, views } = await home(TRIAL);
    expect(taken).toBe(true);
    expect(views).toHaveLength(1);
    const blocks = views[0] ?? [];
    expect(blocks.slice(0, view.blocks.length)).toEqual(view.blocks as Block[]);
    const rows = blocks.filter(({ type }) => type === "auth_provider");
    expect(rows.map((row) => [row.is_connected, row.auth_url])).toEqual([
      [true, undefined],
      [false, URL_],
    ]);
  });

  test("Slack's refusal of its rows is said in their place", async () => {
    const { views } = await home(TRIAL, (body) =>
      body.includes("auth_provider")
        ? { ok: false, error: "invalid_blocks" }
        : { ok: true },
    );
    expect(views).toHaveLength(2);
    expect(JSON.stringify(views[1])).toContain("views.publish: invalid_blocks");
    expect(JSON.stringify(views[1])).toContain("*GitHub* · 연결 안 됨");
  });

  test("another agent's is left to be drawn as it was", async () => {
    expect(await home(OTHER)).toEqual({ taken: false, views: [] });
  });
});

describe("a press", () => {
  const press = async (
    actionId: string,
    { agentId = TRIAL, view = "home", appId = OURS } = {},
  ) => {
    const { slack, calls } = slackOf();
    const taken = await tryConnectionPress(
      { slack, botToken, connectUrl: URL_, logger: silent },
      agentId,
      APP,
      {
        type: "block_actions",
        api_app_id: appId,
        trigger_id: "1.2.3",
        view: { type: view },
        actions: [{ action_id: actionId, value: "slack" }],
      },
    );
    return { taken, opened: calls.map(({ method }) => method) };
  };

  test.each([
    ["connection_trial.manage", "home", ["views.open"]],
    ["auth_provider_disconnect", "home", ["views.open"]],
    ["auth_provider_disconnect", "modal", []],
    ["auth_provider_connect", "home", []],
    ["connection_trial.link", "home", []],
  ])("%s in a %s is taken", async (action, view, opened) => {
    expect(await press(action, { view })).toEqual({ taken: true, opened });
  });

  test("another agent's, another app's and any other button are not", async () => {
    const left = { taken: false, opened: [] };
    const manage = "connection_trial.manage";
    expect(await press(manage, { agentId: OTHER })).toEqual(left);
    expect(await press(manage, { appId: "A0ELSE" })).toEqual(left);
    expect(await press("work.stop")).toEqual(left);
  });
});

describe("an event", () => {
  const send = async (
    event: { type: string } & Record<string, unknown>,
    agentId = TRIAL,
    answer?: Parameters<typeof slackOf>[0],
  ) => {
    const { slack, calls } = slackOf(answer);
    const logged: unknown[] = [];
    await tryConnectionEvent(
      {
        slack,
        botToken,
        connectUrl: URL_,
        logger: { info: (_, fields) => logged.push(fields) },
        now: () => 101_000,
      },
      agentId,
      APP,
      { user: "U0READER", event_ts: "100.000000", ...event },
    );
    return { calls, logged };
  };

  test("a wish to connect opens Slack's window with its own trigger", async () => {
    const { calls, logged } = await send({
      type: "user_connection",
      subtype: "connect",
      trigger_id: "1.2.3",
    });
    expect(calls).toMatchObject([
      {
        method: "apps.user.connection.requestAuth",
        body: {
          trigger_id: "1.2.3",
          primary_provider: { is_connected: false, auth_url: URL_ },
        },
      },
    ]);
    expect(logged).toMatchObject([{ answer: "ok", since_event_ms: 1_000 }]);
  });

  test("a question for the status is answered", async () => {
    const { calls } = await send({ type: "user_connection_status_requested" });
    expect(calls).toEqual([
      {
        method: "apps.user.connection.update",
        body: { user_id: "U0READER", status: "disconnected" },
      },
    ]);
  });

  test("a refusal is logged, never thrown", async () => {
    const { logged } = await send(
      { type: "user_connection_status_requested" },
      TRIAL,
      () => ({ ok: false, error: "app_not_subscribed" }),
    );
    expect(logged).toMatchObject([{ answer: "app_not_subscribed" }]);
  });

  test("another agent's, and any other event, ask Slack nothing", async () => {
    const none = { calls: [], logged: [] };
    const status = { type: "user_connection_status_requested" };
    expect(await send(status, OTHER)).toEqual(none);
    expect(await send({ type: "pin_added" })).toEqual(none);
  });
});
