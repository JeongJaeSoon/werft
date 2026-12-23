import { describe, expect, test } from "bun:test";
import type { components } from "@werft-ai/client";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  WORKSPACE_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();
const PATH = `/v1/agents/${AGENT_ID}`;
const DETAIL = `/agents/${AGENT_ID}?tab=slack`;
const AT = "2026-11-24T00:00:00.000Z";
const APP_ID = crypto.randomUUID();
const summary = {
  configured: false,
  last4: null,
  updated_at: null,
  updated_by: null,
};

type Proactive = components["schemas"]["AgentProactive"];
type Binding =
  components["schemas"]["ListSlackBindingsResponse"]["items"][number];

const proactive = (over: Partial<Proactive> = {}): Proactive => ({
  state: "on",
  listening_until: null,
  can_manage: true,
  switches_mention_path: false,
  unavailable: null,
  ...over,
});

const CEILING: Binding["ceiling"] = {
  actions: ["session.read", "session.submit"],
  disclosure: "summary",
};

/** A ready, in-use channel that suggests first, unless `over` says otherwise. */
const channel = (channelId: string, over: Partial<Binding> = {}): Binding => ({
  id: crypto.randomUUID(),
  workspace_id: WORKSPACE_ID,
  owner_id: WORKSPACE_ID,
  surface: "slack",
  installation_id: APP_ID,
  external_surface_id: channelId,
  surface_kind: "public_channel",
  agent_id: AGENT_ID,
  mode: "on",
  listen: "free",
  m1_judgments_per_hour: 12,
  report_mode: null,
  ceiling: CEILING,
  home: false,
  memory_write_policy: "deny",
  status: "ready",
  muted: false,
  revision: 0,
  created_at: AT,
  revoked_at: null,
  ...over,
});

const HOME = channel("C0HOME", { home: true });

const NAMES: Record<string, string> = {
  C0HOME: "home",
  C1: "team-ops",
  C2: "payments",
  C3: "dev",
  C4: "ops",
  C5: "infra",
  C6: "sales",
};

type Setup = {
  readonly view?: () => Response | Promise<Response>;
  readonly items?: () => Binding[];
  readonly extra?: Record<
    string,
    (request: Request) => Response | Promise<Response>
  >;
};

function routes({ view, items, extra }: Setup = {}) {
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${PATH}/slack/app`]: () =>
      json(200, {
        slack_app: {
          id: APP_ID,
          kind: "agent",
          agent_id: AGENT_ID,
          state: "created",
          app_id: "A123",
          client_id: "123",
          redirect_url: `https://console.test/agents/${AGENT_ID}/slack/callback`,
          created_by_token_user: "U123",
          created_at: AT,
          updated_at: AT,
          secrets: {
            slack_signing_secret: summary,
            slack_client_secret: summary,
            slack_bot_token: summary,
          },
        },
        event_url: `https://events.test/v1/slack/events/${AGENT_ID}`,
        events: { state: "verified", checked_at: AT, url: null },
        manifest_sync: null,
        reauthorization: null,
        missing_features: [],
        warnings: [],
        config_token: "active",
      }),
    [`GET ${PATH}/identities`]: () =>
      json(200, {
        items: [
          {
            id: APP_ID,
            agent_id: AGENT_ID,
            provider: "slack_bot",
            app_id: "A123",
            team_id: "T123",
            bot_user_id: "U123",
            credential_ref: "slack/bot",
            status: "active",
            revision: 0,
            created_by: null,
            created_at: AT,
            revoked_at: null,
          },
        ],
      }),
    [`GET ${PATH}/slack-bindings`]: () =>
      json(200, { items: items ? items() : [HOME] }),
    [`GET ${PATH}/slack-channels`]: (request: Request) =>
      json(200, {
        items: (new URL(request.url).searchParams.get("ids") ?? "")
          .split(",")
          .filter((id) => id in NAMES)
          .map((id) => ({ id, name: NAMES[id], state: "known" })),
      }),
    [`GET ${PATH}/slack/proactive`]: view ?? (() => json(200, proactive())),
    [`GET ${PATH}/slack/notice`]: () =>
      json(200, { rollout: "on", can_approve: true }),
    [`GET ${PATH}/slack/app/bots`]: () =>
      json(200, { items: [], truncated: false }),
    [`GET ${PATH}/slack/channels`]: () =>
      json(200, {
        items: [],
        next_cursor: null,
        stale: false,
        truncated: false,
      }),
    [`GET ${PATH}/slack/judgments`]: () =>
      json(200, { window_days: 7, since: AT, channels: [], recent: [] }),
    [`GET ${PATH}/slack/instructions-head`]: () =>
      json(200, { state: "unread", reason: "no_commit" }),
    ...extra,
  };
}

const line = () => screen.findByRole("region", { name: "먼저 제안하기" });
const sentence = (box: HTMLElement) =>
  box.querySelector("[data-slot=setting-row] p")?.textContent;
const puts = (
  api: { calls: { method: string; path: string; body: unknown }[] },
  path: string,
) =>
  api.calls
    .filter((call) => call.method === "PUT" && call.path === `${PATH}${path}`)
    .map((call) => call.body);

describe("Slack first-suggestion line", () => {
  test("the three old handles are gone from the tab", async () => {
    renderAt(
      DETAIL,
      routes({ items: () => [HOME, channel("C3", { listen: "mention" })] }),
    );
    const box = await line();
    await waitFor(() => expect(within(box).getByRole("switch")).toBeDefined());
    expect(screen.queryByRole("group", { name: "대화 방식" })).toBeNull();
    expect(screen.queryByRole("region", { name: "대화 스위치" })).toBeNull();
    expect(
      screen.queryByRole("switch", { name: "멘션했을 때만 반응" }),
    ).toBeNull();
    const table = await screen.findByRole("table", { name: "연결된 채널" });
    expect(within(table).queryByText("듣기")).toBeNull();
    expect(within(table).queryAllByRole("columnheader")).toHaveLength(3);
    expect(screen.queryByText("멘션했을 때만 반응")).toBeNull();
  });

  const SENTENCES: readonly {
    readonly name: string;
    readonly view: Partial<Proactive>;
    readonly items: () => Binding[];
    readonly on: boolean;
    readonly text: string | RegExp;
  }[] = [
    {
      name: "on, some channels suggest and some answer only when called",
      view: {},
      items: () => [
        channel("C1"),
        channel("C2"),
        channel("C3", { listen: "mention" }),
      ],
      on: true,
      text: "이 에이전트는 #team-ops, #payments에서는 먼저 제안하고, #dev에서는 부를 때만 답합니다.",
    },
    {
      name: "on, every channel suggests",
      view: {},
      items: () => [channel("C1"), channel("C2")],
      on: true,
      text: "이 에이전트는 연결된 모든 채널에서 먼저 제안합니다.",
    },
    {
      name: "on, every channel answers only when called",
      view: {},
      items: () => [
        channel("C1", { listen: "mention" }),
        channel("C2", { listen: "mention" }),
      ],
      on: true,
      text: "지금은 모든 채널에서 부를 때만 답합니다.",
    },
    {
      name: "on, no channel",
      view: {},
      items: () => [],
      on: true,
      text: "채널을 연결하면 그 채널에서 먼저 제안합니다.",
    },
    {
      name: "waiting",
      view: { state: "waiting" },
      items: () => [channel("C1")],
      on: true,
      text: "첫 채널에 들어가면 하루 동안 듣기만 하고, 그 뒤 저절로 먼저 제안합니다.",
    },
    {
      name: "listening",
      view: { state: "listening", listening_until: "2026-12-23T12:00:00.000Z" },
      items: () => [channel("C1")],
      on: true,
      text: /^지금은 듣기만 합니다\. 2026\. 12\. 23\. \d\d:\d\d부터 저절로 먼저 제안합니다\.$/,
    },
    {
      name: "off",
      view: { state: "off" },
      items: () => [channel("C1")],
      on: false,
      text: "이 에이전트는 어느 채널에서도 먼저 제안하지 않습니다. 부르면 그대로 답합니다.",
    },
    {
      name: "unavailable",
      view: { state: "off", unavailable: "conversation_runtime_missing" },
      items: () => [channel("C1")],
      on: false,
      text: "이 설치에는 대화 실행기가 없어 먼저 제안하기를 켤 수 없습니다.",
    },
  ];

  for (const row of SENTENCES) {
    test(`says ${row.name}`, async () => {
      renderAt(
        DETAIL,
        routes({
          view: () => json(200, proactive(row.view)),
          items: row.items,
        }),
      );
      const box = await line();
      const toggle = await within(box).findByRole("switch", {
        name: "먼저 제안하기",
      });
      await waitFor(() =>
        typeof row.text === "string"
          ? expect(sentence(box)).toBe(row.text)
          : expect(sentence(box)).toMatch(row.text),
      );
      expect(toggle.getAttribute("aria-checked")).toBe(String(row.on));
      expect(toggle.getAttribute("aria-disabled")).toBe(
        String(row.view.unavailable !== undefined),
      );
    });
  }

  test("names three channels and counts the rest past four, and leaves out channels that do not take part", async () => {
    renderAt(
      DETAIL,
      routes({
        items: () => [
          HOME,
          channel("C1"),
          channel("C2"),
          channel("C4"),
          channel("C5"),
          channel("C6"),
          channel("C3", { listen: "mention" }),
          channel("C0X", { listen: "off" }),
          channel("C0Y", { mode: "off" }),
          channel("C0Z", {
            status: "left",
            surface_kind: "private_channel",
            membership: { state: "awaiting_invite", error: null },
          }),
          channel("C0W", {
            emergency_stop: { stopped_at: AT, stopped_by: null, reason: "r" },
          }),
          channel("C0V", { surface_kind: "dm", external_surface_id: null }),
        ],
      }),
    );
    const box = await line();
    await within(box).findByRole("switch", { name: "먼저 제안하기" });
    await waitFor(() =>
      expect(sentence(box)).toBe(
        "이 에이전트는 #home, #team-ops, #payments 외 3개에서는 먼저 제안하고, #dev에서는 부를 때만 답합니다.",
      ),
    );
  });

  test("names four channels in full and counts the rest from the fifth", async () => {
    const four = [
      HOME,
      channel("C1"),
      channel("C2"),
      channel("C4"),
      channel("C3", { listen: "mention" }),
    ];
    const five = [...four, channel("C5")];
    for (const [rows, text] of [
      [
        four,
        "이 에이전트는 #home, #team-ops, #payments, #ops에서는 먼저 제안하고, #dev에서는 부를 때만 답합니다.",
      ],
      [
        five,
        "이 에이전트는 #home, #team-ops, #payments 외 2개에서는 먼저 제안하고, #dev에서는 부를 때만 답합니다.",
      ],
    ] as const) {
      cleanup();
      renderAt(DETAIL, routes({ items: () => rows }));
      const box = await line();
      await within(box).findByRole("switch", { name: "먼저 제안하기" });
      await waitFor(() => expect(sentence(box)).toBe(text));
    }
  });

  test("names a channel it cannot read as its ID, and asks a reader who does not manage the agent for no names", async () => {
    const { api } = renderAt(DETAIL, {
      ...routes({ items: () => [channel("C9", { listen: "mention" })] }),
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [] }),
    });
    const box = await line();
    await waitFor(() =>
      expect(sentence(box)).toBe("지금은 모든 채널에서 부를 때만 답합니다."),
    );
    expect(within(box).getByText("채널 ID: C9")).toBeDefined();
    expect(
      api.calls.some((call) => call.path.endsWith("/slack-channels")),
    ).toBe(false);
  });

  test("turning it on asks first when it also switches the mention path, and sends nothing on cancel", async () => {
    let current = proactive({ state: "off", switches_mention_path: true });
    const { api } = renderAt(
      DETAIL,
      routes({
        view: () => json(200, current),
        extra: {
          [`PUT ${PATH}/slack/proactive`]: async (request: Request) => {
            current = proactive({
              state: (await request.json()).enabled ? "on" : "off",
            });
            return json(200, current);
          },
        },
      }),
    );
    const box = await line();
    const user = await setupUser();
    const toggle = await within(box).findByRole("switch", {
      name: "먼저 제안하기",
    });
    await user.click(toggle);
    const dialog = await screen.findByRole("dialog", {
      name: "먼저 제안하기를 켤까요?",
    });
    expect(dialog.textContent).toContain(
      "멘션에 답하는 길도 새 길로 바뀌고, 그 뒤로는 꺼도 되돌아가지 않습니다.",
    );
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(puts(api, "/slack/proactive")).toEqual([]);
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    await user.click(toggle);
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "켜기",
      }),
    );
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    expect(puts(api, "/slack/proactive")).toEqual([{ enabled: true }]);
    expect(await screen.findByText("먼저 제안하기를 켰습니다.")).toBeDefined();
  });

  test("turning it on without the mention path sends at once, and turning it off never asks", async () => {
    let current = proactive({ state: "off" });
    const { api } = renderAt(
      DETAIL,
      routes({
        view: () => json(200, current),
        items: () => [HOME, channel("C1")],
        extra: {
          [`PUT ${PATH}/slack/proactive`]: async (request: Request) => {
            const { enabled } = await request.json();
            current = proactive({
              state: enabled ? "on" : "off",
              switches_mention_path: true,
            });
            return json(200, current);
          },
        },
      }),
    );
    const box = await line();
    const user = await setupUser();
    const toggle = await within(box).findByRole("switch", {
      name: "먼저 제안하기",
    });
    await user.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(sentence(box)).toBe(
        "이 에이전트는 연결된 모든 채널에서 먼저 제안합니다.",
      ),
    );
    // The read now says a turn on would switch the path; a turn off asks nothing.
    await user.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(puts(api, "/slack/proactive")).toEqual([
      { enabled: true },
      { enabled: false },
    ]);
    expect(sentence(box)).toBe(
      "이 에이전트는 어느 채널에서도 먼저 제안하지 않습니다. 부르면 그대로 답합니다.",
    );
    expect(await screen.findByText("먼저 제안하기를 껐습니다.")).toBeDefined();
  });

  test("a refused change puts the switch back and says why", async () => {
    const { api } = renderAt(
      DETAIL,
      routes({
        extra: {
          [`PUT ${PATH}/slack/proactive`]: () =>
            apiError(500, "INTERNAL_ERROR", "internal message"),
        },
      }),
    );
    const box = await line();
    const user = await setupUser();
    const toggle = await within(box).findByRole("switch", {
      name: "먼저 제안하기",
    });
    await user.click(toggle);
    const alert = await within(box).findByRole("alert");
    expect(alert.textContent).toContain("서버에서 처리하지 못했습니다");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(puts(api, "/slack/proactive")).toEqual([{ enabled: false }]);
    expect(document.body.textContent).not.toContain("internal message");
  });

  test("an agent that is on with no response server says so, and only its own", async () => {
    const TITLE = "응답 서버가 없어 답하지 못하는 에이전트";
    const unanswered = (id: string) => ({
      "GET /v1/conversation-runtime-tokens": () =>
        json(200, {
          tokens: [],
          unanswered: { since: null, agents: [{ id, name: "Helper" }] },
        }),
    });
    renderAt(DETAIL, routes({ extra: unanswered(AGENT_ID) }), "ko", "warn");
    expect(await screen.findByText(TITLE)).toBeDefined();

    cleanup();
    const other = renderAt(
      DETAIL,
      routes({ extra: unanswered(crypto.randomUUID()) }),
      "ko",
      "warn",
    );
    await screen.findByRole("switch");
    await waitFor(() =>
      expect(
        other.api.calls.some(
          (call) => call.path === "/v1/conversation-runtime-tokens",
        ),
      ).toBe(true),
    );
    expect(screen.queryByText(TITLE) === null).toBe(true);
  });

  test("a turn on refused for want of a conversation runtime says so", async () => {
    renderAt(
      DETAIL,
      routes({
        view: () =>
          json(200, proactive({ state: "off", switches_mention_path: true })),
        extra: {
          [`PUT ${PATH}/slack/proactive`]: () =>
            apiError(409, "REVISION_CONFLICT", "runtime", false, {
              reason_code: "conversation_runtime_missing",
            }),
        },
      }),
    );
    const box = await line();
    const user = await setupUser();
    await user.click(
      await within(box).findByRole("switch", { name: "먼저 제안하기" }),
    );
    // Asked first, as the turn on would switch the mention path too.
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "켜기",
      }),
    );
    const alert = await within(box).findByRole("alert");
    expect(alert.textContent).toContain(
      "이 설치에는 대화 실행기가 없어 먼저 제안하기를 켤 수 없습니다.",
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("a save that changed the server and then failed shows the error, and the switch reads the server again", async () => {
    let current = proactive({ state: "on" });
    renderAt(
      DETAIL,
      routes({
        view: () => json(200, current),
        extra: {
          [`PUT ${PATH}/slack/proactive`]: () => {
            current = proactive({ state: "off" });
            return apiError(500, "INTERNAL", "boom", true);
          },
        },
      }),
    );
    const box = await line();
    const user = await setupUser();
    const toggle = await within(box).findByRole("switch", {
      name: "먼저 제안하기",
    });
    await user.click(toggle);
    await within(box).findByRole("alert");
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
  });

  test("no request leaves while the line is locked for want of a conversation runtime", async () => {
    const { api } = renderAt(
      DETAIL,
      routes({
        view: () =>
          json(
            200,
            proactive({
              state: "off",
              unavailable: "conversation_runtime_missing",
            }),
          ),
      }),
    );
    const box = await line();
    const user = await setupUser();
    await user.click(
      await within(box).findByRole("switch", { name: "먼저 제안하기" }),
    );
    expect(puts(api, "/slack/proactive")).toEqual([]);
  });

  test("keeps a saved setting when an older read lands after the save", async () => {
    let current = proactive({ state: "off" });
    let reads = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt(
      DETAIL,
      routes({
        view: async () => {
          reads += 1;
          const seen = current;
          if (reads === 2) await gate;
          return json(200, seen);
        },
        extra: {
          [`PUT ${PATH}/slack/proactive`]: async () => {
            current = proactive({ state: "on" });
            return json(200, current);
          },
        },
      }),
    );
    const box = await line();
    const user = await setupUser();
    const toggle = await within(box).findByRole("switch", {
      name: "먼저 제안하기",
    });
    await user.click(screen.getByRole("button", { name: "Slack 앱 메뉴" }));
    await user.click(await screen.findByRole("menuitem", { name: "새로고침" }));
    await waitFor(() => expect(reads).toBe(2));
    await user.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  test("keeps a saved setting when a read started during the save lands after it", async () => {
    let current = proactive({ state: "on" });
    let reads = 0;
    let saved = () => {};
    const saving = new Promise<void>((resolve) => {
      saved = resolve;
    });
    let late = () => {};
    const stale = new Promise<void>((resolve) => {
      late = resolve;
    });
    renderAt(
      DETAIL,
      routes({
        view: async () => {
          reads += 1;
          const seen = current;
          if (reads === 2) await stale;
          return json(200, seen);
        },
        extra: {
          [`PUT ${PATH}/slack/proactive`]: async () => {
            await saving;
            current = proactive({ state: "off" });
            return json(200, current);
          },
        },
      }),
    );
    const box = await line();
    const user = await setupUser();
    const toggle = await within(box).findByRole("switch", {
      name: "먼저 제안하기",
    });
    await user.click(toggle);
    // The refresh reads the old value while the save is still open.
    await user.click(screen.getByRole("button", { name: "Slack 앱 메뉴" }));
    await user.click(await screen.findByRole("menuitem", { name: "새로고침" }));
    await waitFor(() => expect(reads).toBe(2));
    saved();
    expect(await screen.findByText("먼저 제안하기를 껐습니다.")).toBeDefined();
    late();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
  });

  test("a second press while the save is open sends nothing more", async () => {
    let saved = () => {};
    const saving = new Promise<void>((resolve) => {
      saved = resolve;
    });
    const { api } = renderAt(
      DETAIL,
      routes({
        extra: {
          [`PUT ${PATH}/slack/proactive`]: async () => {
            await saving;
            return json(200, proactive({ state: "off" }));
          },
        },
      }),
    );
    const box = await line();
    const user = await setupUser();
    const toggle = await within(box).findByRole("switch", {
      name: "먼저 제안하기",
    });
    await user.click(toggle);
    await waitFor(() => expect(puts(api, "/slack/proactive")).toHaveLength(1));
    await waitFor(() =>
      expect(toggle.getAttribute("aria-disabled")).toBe("true"),
    );
    await user.click(toggle);
    saved();
    expect(await screen.findByText("먼저 제안하기를 껐습니다.")).toBeDefined();
    expect(puts(api, "/slack/proactive")).toEqual([{ enabled: false }]);
  });

  test("lists the channels that answer only when called, with who changed each and when, and nothing for a channel never changed", async () => {
    const recent = new Date(Date.now() - 3_600_000).toISOString();
    renderAt(
      DETAIL,
      routes({
        items: () => [
          HOME,
          channel("C1", {
            listen: "mention",
            listen_changed: {
              at: "2026-10-20T12:00:00.000Z",
              by_name: "지호",
              via: "slack",
            },
          }),
          channel("C2", {
            listen: "mention",
            listen_changed: {
              at: "2026-10-20T12:00:00.000Z",
              by_name: null,
              via: "slack",
            },
          }),
          channel("C3", {
            listen: "mention",
            listen_changed: {
              at: "2026-10-20T12:00:00.000Z",
              by_name: "지호",
              via: "web",
            },
          }),
          channel("C4", {
            listen: "mention",
            listen_changed: {
              at: "2026-10-20T12:00:00.000Z",
              by_name: null,
              via: "web",
            },
          }),
          channel("C5", { listen: "mention", listen_changed: null }),
          channel("C6", {
            listen: "mention",
            listen_changed: { at: recent, by_name: "지호", via: "slack" },
          }),
        ],
      }),
    );
    const box = await line();
    const list = await within(box).findByRole("list", {
      name: "부를 때만 답하는 채널 6",
    });
    await waitFor(() =>
      expect(
        within(list)
          .getAllByRole("listitem")
          .map((item) => item.textContent?.replace(/되돌리기$/, "")),
      ).toEqual([
        "#team-ops지호 님이 Slack에서 바꿈 · 10월 20일",
        "#paymentsSlack에서 바꿈 · 10월 20일",
        "#dev지호 님이 웹에서 바꿈 · 10월 20일",
        "#ops웹에서 바꿈 · 10월 20일",
        "#infra",
        expect.stringMatching(
          /^#sales지호 님이 Slack에서 바꿈 · [월화수목금토일]요일$/,
        ),
      ]),
    );
    expect(box.textContent).toContain(
      "채널은 Slack 제안 글의 단추로 더합니다.",
    );
    expect(box.textContent).toContain(
      "이미 대화하던 스레드에서는 부르지 않아도 이어서 답합니다.",
    );
  });

  test("off lists no channel and says what off does", async () => {
    renderAt(
      DETAIL,
      routes({
        view: () => json(200, proactive({ state: "off" })),
        items: () => [HOME, channel("C3", { listen: "mention" })],
      }),
    );
    const box = await line();
    await within(box).findByRole("switch", { name: "먼저 제안하기" });
    expect(within(box).queryByRole("list", { name: /^부를 때만/ })).toBeNull();
    expect(within(box).queryByRole("button", { name: /되돌리기/ })).toBeNull();
    expect(box.textContent).toContain(
      "끄면 모든 채널이 '부를 때만 답'과 같아집니다. 이미 시작한 일과 기다리는 답은 그대로 이어집니다.",
    );
  });

  test("undo puts the channel back to free and sends every other field as it is now", async () => {
    let row = channel("C3", {
      listen: "mention",
      home: true,
      ceiling: CEILING,
      report_mode: "progress",
    });
    const { api } = renderAt(
      DETAIL,
      routes({
        items: () => [row],
        extra: {
          [`PUT ${PATH}/slack-bindings`]: async (request: Request) => {
            row = { ...row, listen: (await request.json()).listen };
            return json(200, {
              slack_binding: row,
              receipt_id: crypto.randomUUID(),
            });
          },
        },
      }),
    );
    const box = await line();
    const user = await setupUser();
    await user.click(
      await within(box).findByRole("button", { name: "#dev 되돌리기" }),
    );
    await waitFor(() =>
      expect(
        within(box).queryByRole("list", { name: /^부를 때만/ }),
      ).toBeNull(),
    );
    expect(puts(api, "/slack-bindings")).toEqual([
      {
        channel_id: "C3",
        mode: "on",
        listen: "free",
        home: true,
        ceiling: CEILING,
      },
    ]);
    expect(
      await screen.findByText("그 채널에서 다시 먼저 제안합니다."),
    ).toBeDefined();
    expect(sentence(box)).toBe(
      "이 에이전트는 연결된 모든 채널에서 먼저 제안합니다.",
    );
  });

  test("a channel the read says is shared with another organization has no undo from the start", async () => {
    const { api } = renderAt(
      DETAIL,
      routes({
        items: () => [
          channel("C3", { listen: "mention", external_shared: true }),
          channel("C1", { listen: "mention" }),
        ],
      }),
    );
    const box = await line();
    await within(box).findByText("다른 조직에 공유했거나 초대 중인 채널");
    expect(
      within(box).queryByRole("button", { name: "#dev 되돌리기" }),
    ).toBeNull();
    expect(
      within(box).getByRole("button", { name: "#team-ops 되돌리기" }),
    ).toBeDefined();
    expect(puts(api, "/slack-bindings")).toEqual([]);
  });

  test("a channel shared with another organization loses its undo when the server refuses it", async () => {
    const rows = [
      channel("C3", { listen: "mention" }),
      channel("C1", { listen: "mention" }),
    ];
    const { api } = renderAt(
      DETAIL,
      routes({
        items: () => rows,
        extra: {
          [`PUT ${PATH}/slack-bindings`]: () =>
            apiError(400, "BAD_REQUEST", "internal message", false, {
              reason_code: "external_shared_channel",
            }),
        },
      }),
    );
    const box = await line();
    const user = await setupUser();
    await user.click(
      await within(box).findByRole("button", { name: "#dev 되돌리기" }),
    );
    await within(box).findByText("다른 조직에 공유했거나 초대 중인 채널");
    expect(
      within(box).queryByRole("button", { name: "#dev 되돌리기" }),
    ).toBeNull();
    expect(
      within(box).getByRole("button", { name: "#team-ops 되돌리기" }),
    ).toBeDefined();
    expect(within(box).queryByRole("alert")).toBeNull();
    expect(puts(api, "/slack-bindings")).toHaveLength(1);
  });

  test("a refused undo names the channel and says why", async () => {
    renderAt(
      DETAIL,
      routes({
        items: () => [channel("C3", { listen: "mention" })],
        extra: {
          [`PUT ${PATH}/slack-bindings`]: () =>
            apiError(409, "REVISION_CONFLICT", "internal message", false),
        },
      }),
    );
    const box = await line();
    const user = await setupUser();
    await user.click(
      await within(box).findByRole("button", { name: "#dev 되돌리기" }),
    );
    const alert = await within(box).findByRole("alert");
    expect(alert.textContent).toStartWith("되돌리지 못했습니다: #dev.");
    expect(document.body.textContent).not.toContain("internal message");
  });

  test("whoever may not manage reads the sentence and the list with nothing to press", async () => {
    const { api } = renderAt(
      DETAIL,
      routes({
        view: () => json(200, proactive({ can_manage: false })),
        items: () => [channel("C1"), channel("C3", { listen: "mention" })],
      }),
    );
    const box = await line();
    await waitFor(() =>
      expect(sentence(box)).toBe(
        "이 에이전트는 #team-ops에서는 먼저 제안하고, #dev에서는 부를 때만 답합니다.",
      ),
    );
    expect(within(box).queryAllByRole("switch")).toEqual([]);
    expect(within(box).queryAllByRole("button")).toEqual([]);
    expect(
      within(
        within(box).getByRole("list", { name: "부를 때만 답하는 채널 1" }),
      ).getAllByRole("listitem"),
    ).toHaveLength(1);
    expect(api.calls.filter((call) => call.method !== "GET")).toEqual([]);
  });
});
