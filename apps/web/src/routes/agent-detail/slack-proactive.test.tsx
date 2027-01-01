import { describe, expect, test } from "bun:test";
import type { components } from "@werft-ai/client";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  WORKSPACE_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();
// The tab loads on its first open: see slack.test.tsx.
await import("./slack.tsx");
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
    [`GET ${PATH}/slack/proactive`]: view ?? (() => json(200, proactive())),
    [`GET ${PATH}/slack/conversation`]: () =>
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

/** The row, once it is read: until then another row holds its place. */
const line = async () => {
  const section = await screen.findByRole("region", { name: "기능" });
  return waitFor(() => {
    const row = within(section)
      .getByText("먼저 제안하기")
      .closest("[data-slot=setting-row]") as HTMLElement;
    if (!sentence(row)) throw new Error("not read yet");
    return row;
  });
};
const sentence = (box: HTMLElement) =>
  box.querySelector("[data-slot=setting-row-below] > span")?.textContent;
const describedBy = (control: HTMLElement) =>
  (control.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "");
const channelSaves = (api: { calls: { method: string; body: unknown }[] }) =>
  api.calls.filter((call) => call.method === "PATCH").map((call) => call.body);
const puts = (
  api: { calls: { method: string; path: string; body: unknown }[] },
  path: string,
) =>
  api.calls
    .filter((call) => call.method === "PUT" && call.path === `${PATH}${path}`)
    .map((call) => call.body);

const HINT =
  "부르지 않아도 채널의 글을 듣고 할 일을 찾아 제안합니다. 시작은 사람이 누릅니다. 듣는 데 모델 비용이 듭니다.";
const FIRST_DAY = /^부르면 지금부터 답합니다\. 먼저 제안하는 것은 /;

describe("Slack first-suggestion line", () => {
  const STATES: readonly {
    readonly name: string;
    readonly view: Partial<Proactive>;
    readonly on: boolean;
    /** Why it cannot be turned on. */
    readonly locked?: string;
    /** The band over the switch, on a new agent's first day alone. */
    readonly firstDay?: RegExp;
  }[] = [
    { name: "on", view: {}, on: true },
    {
      name: "waiting for its first channel",
      view: { state: "waiting" },
      on: true,
      firstDay: /것은 채널에 처음 초대하고 하루 뒤부터입니다\.$/,
    },
    {
      name: "in its first day",
      view: { state: "listening", listening_until: "2026-12-23T12:00:00.000Z" },
      on: true,
      firstDay: /것은 12월 23일 \d\d:\d\d부터입니다\.$/,
    },
    { name: "off", view: { state: "off" }, on: false },
    {
      name: "without a response server",
      view: { state: "off", unavailable: "conversation_runtime_missing" },
      on: false,
      locked:
        "이 설치에는 응답 서버가 없어 먼저 제안하기를 켤 수 없습니다. 부르면 세션을 열어 답합니다.",
    },
  ];

  for (const row of STATES) {
    test(`is one switch for an agent ${row.name}`, async () => {
      renderAt(DETAIL, routes({ view: () => json(200, proactive(row.view)) }));
      const box = await line();
      const section = screen.getByRole("region", { name: "기능" });
      expect(within(box).getAllByRole("switch")).toHaveLength(1);
      const toggle = within(box).getByRole("switch", {
        name: "먼저 제안하기",
      });
      expect(sentence(box)).toBe(row.locked ? `${row.locked} ${HINT}` : HINT);
      expect(toggle.getAttribute("aria-checked")).toBe(String(row.on));
      expect(toggle.hasAttribute("disabled")).toBe(row.locked !== undefined);
      if (row.locked) expect(describedBy(toggle)).toContain(row.locked);
      const band = within(section).queryByText(FIRST_DAY)?.textContent;
      if (row.firstDay) expect(band).toMatch(row.firstDay);
      else expect(band).toBeUndefined();
    });
  }

  test("turning it on or off sends at once and asks nothing", async () => {
    let current = proactive({ state: "off", switches_mention_path: true });
    const { api } = renderAt(
      DETAIL,
      routes({
        view: () => json(200, current),
        extra: {
          [`PUT ${PATH}/slack/proactive`]: async (request: Request) => {
            const { enabled } = await request.json();
            current = proactive({ state: enabled ? "on" : "off" });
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
    expect(await screen.findByText("먼저 제안하기를 켰습니다.")).toBeDefined();
    await user.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(puts(api, "/slack/proactive")).toEqual([
      { enabled: true },
      { enabled: false },
    ]);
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
    const alert = await screen.findByRole("alert");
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
    await screen.findByRole("switch", { name: "먼저 제안하기" });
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
        view: () => json(200, proactive({ state: "off" })),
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
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "이 설치에는 응답 서버가 없어 먼저 제안하기를 켤 수 없습니다.",
    );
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
    await screen.findByRole("alert");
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
    const { services } = renderAt(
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
    void services.queryClient.invalidateQueries();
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
    const { services } = renderAt(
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
    void services.queryClient.invalidateQueries();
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

  test("waits while it is read, says when it cannot be read, and reads it again", async () => {
    const gate = Promise.withResolvers<void>();
    let broken = true;
    renderAt(
      DETAIL,
      routes({
        view: async () => {
          await gate.promise;
          return broken
            ? apiError(500, "INTERNAL_ERROR", "internal message")
            : json(200, proactive());
        },
      }),
    );
    const user = await setupUser();
    const section = await screen.findByRole("region", { name: "기능" });
    const retries = () =>
      within(section).queryAllByRole("button", { name: "다시 시도" });
    expect(retries()).toHaveLength(0);
    gate.resolve();
    await waitFor(() => expect(retries()).toHaveLength(1));
    broken = false;
    await user.click(retries()[0] as HTMLElement);
    expect(sentence(await line())).toBe(HINT);
  });

  for (const state of ["on", "off"] as const)
    test(`whoever may not manage reads that it is ${state} on a locked switch, and why`, async () => {
      renderAt(
        DETAIL,
        routes({
          view: () => json(200, proactive({ state, can_manage: false })),
        }),
      );
      const box = await line();
      const toggle = within(box).getByRole("switch");
      expect(toggle.getAttribute("aria-checked")).toBe(String(state === "on"));
      expect(toggle.hasAttribute("disabled")).toBe(true);
      expect(describedBy(toggle)).toContain(
        "에이전트 관리자와 오너만 할 수 있습니다.",
      );
    });
});

/** A channel's settings, opened from its row's menu. */
const openSettings = async (
  user: Awaited<ReturnType<typeof setupUser>>,
  channelId: string,
) => {
  const name = `채널 ID: ${channelId}`;
  await user.click(await screen.findByRole("button", { name: `${name} 메뉴` }));
  await user.click(await screen.findByRole("menuitem", { name: "채널 설정" }));
  return screen.findByRole("dialog", { name: `${name} · 채널 설정` });
};
const openListen = async (
  user: Awaited<ReturnType<typeof setupUser>>,
  channelId: string,
) =>
  within(await openSettings(user, channelId)).getByRole("combobox", {
    name: "듣기",
  }) as HTMLSelectElement;
const closeSettings = async (user: Awaited<ReturnType<typeof setupUser>>) => {
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
};

describe("What a channel is listened to for", () => {
  test("says under a channel moved to mentions who moved it and when, and nothing for one never moved", async () => {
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
    const user = await setupUser();
    const moved = [];
    for (const id of ["C0HOME", "C1", "C2", "C3", "C4", "C5", "C6"]) {
      const pick = await openListen(user, id);
      moved.push(
        pick
          .closest("[data-slot=setting-row]")
          ?.textContent?.replace(pick.textContent ?? "", "")
          .replace(/^듣기/, ""),
      );
      await closeSettings(user);
    }
    expect(moved).toEqual([
      "",
      "지호 님이 Slack에서 바꿈 · 10월 20일",
      "Slack에서 바꿈 · 10월 20일",
      "지호 님이 웹에서 바꿈 · 10월 20일",
      "웹에서 바꿈 · 10월 20일",
      "",
      expect.stringMatching(
        /^지호 님이 Slack에서 바꿈 · [월화수목금토일]요일$/,
      ),
    ]);
  });

  test("a pick saves at once and names nothing else", async () => {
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
          [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
            row = { ...row, listen: (await request.json()).listen };
            return json(200, {
              slack_binding: row,
              receipt_id: crypto.randomUUID(),
            });
          },
        },
      }),
    );
    const user = await setupUser();
    const pick = await openListen(user, "C3");
    await user.selectOptions(pick, "free");
    await screen.findByText("듣기를 저장했습니다.");
    await waitFor(() => expect(pick.value).toBe("free"));
    expect(channelSaves(api)).toEqual([{ channel_id: "C3", listen: "free" }]);
  });

  test("while one pick saves another sends nothing, and only a channel saved as off offers off", async () => {
    const answer = Promise.withResolvers<void>();
    const rows = [
      channel("C1", { listen: "mention" }),
      channel("C2", { listen: "off" }),
    ];
    const { api } = renderAt(
      DETAIL,
      routes({
        items: () => rows,
        extra: {
          [`PATCH ${PATH}/slack-bindings`]: async () => {
            await answer.promise;
            return json(200, {
              slack_binding: rows[0],
              receipt_id: crypto.randomUUID(),
            });
          },
        },
      }),
    );
    const user = await setupUser();
    const off = await openListen(user, "C2");
    expect([off.value, off.options.length]).toEqual(["off", 3]);
    await closeSettings(user);
    const first = await openListen(user, "C1");
    expect([...first.options].map((option) => option.value)).toEqual([
      "free",
      "mention",
    ]);
    const report = screen.getByRole("combobox", {
      name: "보고 방식",
    });
    await user.selectOptions(first, "free");
    await waitFor(() =>
      expect(report.getAttribute("aria-disabled")).toBe("true"),
    );
    await user.selectOptions(report, "per_step");
    answer.resolve();
    await screen.findByText("듣기를 저장했습니다.");
    expect(channelSaves(api)).toHaveLength(1);
  });

  test("a channel shared since it was read says why the pick was refused, and offers no pick from then on", async () => {
    let row = channel("C3", { listen: "mention" });
    const { api } = renderAt(
      DETAIL,
      routes({
        items: () => [row, channel("C1", { listen: "mention" })],
        extra: {
          [`PATCH ${PATH}/slack-bindings`]: () => {
            row = { ...row, external_shared: true };
            return apiError(400, "BAD_REQUEST", "internal message", false, {
              reason_code: "external_shared_channel",
            });
          },
        },
      }),
    );
    const user = await setupUser();
    const pick = await openListen(user, "C3");
    await user.selectOptions(pick, "free");
    await screen.findByText(
      "채널 ID: C3의 듣기를 저장하지 못했습니다. 다른 조직에 공유했거나 초대 중인 채널이라 멘션만 듣습니다.",
    );
    await screen.findByText("다른 조직과 함께 쓰는 채널이라 멘션만 듣습니다.");
    expect(pick.isConnected).toBe(false);
    await closeSettings(user);
    const other = await openListen(user, "C1");
    expect(other.getAttribute("aria-invalid")).toBeNull();
    expect(channelSaves(api)).toHaveLength(1);
  });
});

describe("A channel shared with another organization", () => {
  /** What the workspace allows there, as [calls, tools, files]. */
  const allowing = (
    [calls, tools, files]: readonly [boolean, boolean, boolean],
    routesOf: ReturnType<typeof routes>,
  ) => ({
    ...routesOf,
    "GET /v1/auth/me": () => {
      const admin = me();
      return json(200, {
        ...admin,
        workspace: admin.workspace && {
          ...admin.workspace,
          settings: {
            ...admin.workspace.settings,
            shared_channel_calls: calls,
            shared_channel_tools: tools,
            shared_channel_files: files,
          },
        },
      });
    },
  });
  const shared = (over: Partial<Binding> = {}) =>
    channel("C5", {
      listen: "mention",
      external_shared: true,
      shared_tools: false,
      shared_files: false,
      agent_account: false,
      ...over,
    });
  const TOOLS = { name: "연결 도구 사용" };
  const FILES = { name: "파일 업로드" };
  const LOCKED =
    "워크스페이스 설정에서 꺼져 있습니다. 오너만 바꿀 수 있습니다.";

  test.each([
    [
      [true, true, true],
      { shared_tools: false, shared_files: false },
      "멘션에 답합니다. 연결 도구와 파일 업로드 끔",
    ],
    [
      [true, true, true],
      { shared_tools: true, shared_files: false },
      "멘션에 답합니다. 연결 도구 켬",
    ],
    [
      [true, true, true],
      { shared_tools: true, shared_files: true },
      "멘션에 답합니다. 연결 도구와 파일 업로드 켬",
    ],
    // What the workspace turned off since is off in the channel.
    [
      [true, false, true],
      { shared_tools: true, shared_files: true },
      "멘션에 답합니다. 파일 업로드 켬",
    ],
    [
      [false, true, true],
      { shared_tools: true, shared_files: true },
      "워크스페이스 설정에서 꺼져 있어 이 채널에서는 답하지 않습니다.",
    ],
  ] as const)(
    "the list says what it does: %j with %j",
    async (workspace, over, says) => {
      renderAt(
        DETAIL,
        allowing(workspace, routes({ items: () => [shared(over)] })),
      );
      const list = within(
        await screen.findByRole("list", { name: "연결된 채널" }),
      );
      expect((await list.findByText(says)).textContent).toBe(says);
      list.getByText("다른 조직과 공유");
    },
  );

  test("its settings turn on what the workspace allows, each by itself, with no choice of what it hears or whose account it uses", async () => {
    let row = shared();
    const { api } = renderAt(
      DETAIL,
      allowing(
        [true, true, true],
        routes({
          items: () => [row],
          extra: {
            [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
              const { shared_tools } = await request.json();
              row = { ...row, shared_tools };
              return json(200, {
                slack_binding: row,
                receipt_id: crypto.randomUUID(),
              });
            },
          },
        }),
      ),
    );
    const user = await setupUser();
    const settings = await openSettings(user, "C5");
    within(settings).getByText(
      "다른 조직과 함께 쓰는 채널이라 멘션만 듣습니다.",
    );
    expect(
      within(settings)
        .getAllByRole("switch")
        .map((one) => one.getAttribute("aria-checked")),
    ).toEqual(["false", "false"]);
    expect(within(settings).getAllByRole("combobox")).toHaveLength(1);
    expect(within(settings).queryByRole("link")).toBeNull();
    const tools = within(settings).getByRole("switch", TOOLS);
    await user.click(tools);
    await waitFor(() =>
      expect(tools.getAttribute("aria-checked")).toBe("true"),
    );
    expect(channelSaves(api)).toEqual([
      { channel_id: "C5", shared_tools: true },
    ]);
  });

  test("what the workspace has off is locked, with why and the way there", async () => {
    renderAt(
      DETAIL,
      allowing(
        [true, false, true],
        routes({ items: () => [shared({ shared_tools: true })] }),
      ),
    );
    const settings = within(await openSettings(await setupUser(), "C5"));
    const tools = settings.getByRole("switch", TOOLS) as HTMLButtonElement;
    expect([tools.disabled, tools.getAttribute("aria-checked")]).toEqual([
      true,
      "false",
    ]);
    expect(settings.getAllByText(LOCKED)).toHaveLength(1);
    expect(
      (settings.getByRole("switch", FILES) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(
      settings
        .getByRole("link", { name: "워크스페이스 설정에서 바꾸기" })
        .getAttribute("href"),
    ).toBe("/settings/workspace/integrations/slack#slack-shared");
  });

  test.each([
    ["workspace_off", LOCKED],
    [
      "sharing_unknown",
      "Slack이 이 채널의 외부 공유 여부를 알려주지 않아 켜지 않았습니다. 잠시 뒤 다시 시도하세요.",
    ],
  ])(
    "a switch refused as %s stays off and says why",
    async (reason_code, why) => {
      renderAt(
        DETAIL,
        allowing(
          [true, true, true],
          routes({
            items: () => [shared()],
            extra: {
              [`PATCH ${PATH}/slack-bindings`]: () =>
                apiError(400, "BAD_REQUEST", "internal message", false, {
                  reason_code,
                }),
            },
          }),
        ),
      );
      const user = await setupUser();
      const settings = await openSettings(user, "C5");
      const files = within(settings).getByRole("switch", FILES);
      await user.click(files);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(why);
      expect(files.getAttribute("aria-checked")).toBe("false");
      expect(files.getAttribute("aria-invalid")).toBe("true");
      expect(files.getAttribute("aria-describedby")).toContain(alert.id);
    },
  );

  test("turned back on after hearing nothing, it hears mentions", async () => {
    const { api } = renderAt(
      DETAIL,
      routes({
        items: () => [shared({ listen: "off" })],
        extra: {
          [`PATCH ${PATH}/slack-bindings`]: () =>
            json(200, {
              slack_binding: shared(),
              receipt_id: crypto.randomUUID(),
            }),
        },
      }),
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("switch", { name: "채널 ID: C5에서 사용" }),
    );
    await waitFor(() =>
      expect(channelSaves(api)).toEqual([
        { channel_id: "C5", mode: "on", listen: "mention" },
      ]),
    );
  });

  test("on a phone the settings of any channel rise from the bottom, close with their one button and give its row the focus back", async () => {
    setViewport({ width: 390, height: 844 });
    try {
      renderAt(DETAIL, routes({ items: () => [shared(), channel("C6")] }));
      const user = await setupUser();
      for (const id of ["C5", "C6"]) {
        const press = (await screen.findByText(`채널 ID: ${id}`))
          .closest("li")
          ?.querySelector<HTMLElement>("[data-slot=setting-row-press]");
        await user.click(press as HTMLElement);
        const settings = await openSettings(user, id);
        expect(settings.getAttribute("data-phone-window")).toBe("sheet");
        await user.click(
          within(settings).getByRole("button", { name: "닫기" }),
        );
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        await waitFor(() =>
          expect(document.activeElement === press).toBe(true),
        );
      }
    } finally {
      setViewport({ width: 1440, height: 900 });
    }
  });
});
