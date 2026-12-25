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

/** The row, once it is read: until then another row holds its place. */
const line = async () => {
  const section = await screen.findByRole("region", { name: "대화 스위치" });
  return waitFor(() => {
    const row = within(section)
      .getByText("먼저 제안하기")
      .closest("[data-slot=setting-row]") as HTMLElement;
    if (!sentence(row)) throw new Error("not read yet");
    return row;
  });
};
const sentence = (box: HTMLElement) => box.querySelector("p")?.textContent;
const channelSaves = (api: { calls: { method: string; body: unknown }[] }) =>
  api.calls.filter((call) => call.method === "PATCH").map((call) => call.body);
const puts = (
  api: { calls: { method: string; path: string; body: unknown }[] },
  path: string,
) =>
  api.calls
    .filter((call) => call.method === "PUT" && call.path === `${PATH}${path}`)
    .map((call) => call.body);

describe("Slack first-suggestion line", () => {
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
      ...routes({
        items: () => [channel("C1"), channel("C9", { listen: "mention" })],
      }),
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [] }),
    });
    const box = await line();
    expect(sentence(box)).toBe(
      "이 에이전트는 채널 ID: C1에서는 먼저 제안하고, 채널 ID: C9에서는 부를 때만 답합니다.",
    );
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

  test("off says what off does", async () => {
    renderAt(
      DETAIL,
      routes({ view: () => json(200, proactive({ state: "off" })) }),
    );
    expect((await line()).textContent).toContain(
      "끄면 모든 채널이 '부를 때만 답'과 같아집니다. 이미 시작한 일과 기다리는 답은 그대로 이어집니다.",
    );
  });

  for (const path of ["/slack/proactive", "/slack-bindings"]) {
    test(`waits while ${path} is read, says when it cannot be read, and reads it again`, async () => {
      const gate = Promise.withResolvers<void>();
      let broken = true;
      const read = `GET ${PATH}${path}`;
      const base: Record<
        string,
        (request: Request) => Response | Promise<Response>
      > = routes();
      renderAt(DETAIL, {
        ...base,
        [read]: async (request: Request) => {
          await gate.promise;
          return broken
            ? apiError(500, "INTERNAL_ERROR", "internal message")
            : (base[read] as (r: Request) => Promise<Response>)(request);
        },
      });
      const user = await setupUser();
      const row = async () =>
        (
          await within(
            await screen.findByRole("region", { name: "대화 스위치" }),
          ).findByText("먼저 제안하기")
        ).closest("[data-slot=setting-row]") as HTMLElement;
      const retries = async () =>
        within(await row()).queryAllByRole("button", { name: "다시 시도" });
      expect(await retries()).toHaveLength(0);
      gate.resolve();
      await waitFor(async () => expect(await retries()).toHaveLength(1));
      broken = false;
      await user.click((await retries())[0] as HTMLElement);
      expect(sentence(await line())).toBe(
        "이 에이전트는 연결된 모든 채널에서 먼저 제안합니다.",
      );
    });
  }

  test("whoever may not manage reads the sentence with nothing to press", async () => {
    renderAt(
      DETAIL,
      routes({
        view: () => json(200, proactive({ can_manage: false })),
        items: () => [channel("C1"), channel("C3", { listen: "mention" })],
      }),
    );
    const box = await line();
    expect(sentence(box)).toBe(
      "이 에이전트는 #team-ops에서는 먼저 제안하고, #dev에서는 부를 때만 답합니다.",
    );
    expect(within(box).queryAllByRole("switch")).toHaveLength(0);
    expect(within(box).queryAllByRole("button")).toHaveLength(0);
  });
});

const listenPick = async (channelId: string) =>
  (await screen.findByRole("combobox", {
    name: `채널 ID: ${channelId} 듣기`,
  })) as HTMLSelectElement;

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
    const under = async (channelId: string) => {
      const pick = await listenPick(channelId);
      return pick
        .closest("td, [role=cell]")
        ?.textContent?.replace(pick.textContent ?? "", "");
    };
    const moved = [];
    for (const id of ["C0HOME", "C1", "C2", "C3", "C4", "C5", "C6"])
      moved.push(await under(id));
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

  test("a pick saves at once and names nothing else, and the sentence above follows", async () => {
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
    const pick = await listenPick("C3");
    expect(sentence(await line())).toBe(
      "지금은 모든 채널에서 부를 때만 답합니다.",
    );
    await user.selectOptions(pick, "free");
    await screen.findByText("듣기를 저장했습니다.");
    await waitFor(() => expect(pick.value).toBe("free"));
    expect(channelSaves(api)).toEqual([{ channel_id: "C3", listen: "free" }]);
    expect(sentence(await line())).toBe(
      "이 에이전트는 연결된 모든 채널에서 먼저 제안합니다.",
    );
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
    const [first, off] = [await listenPick("C1"), await listenPick("C2")];
    expect([...first.options].map((option) => option.value)).toEqual([
      "free",
      "mention",
    ]);
    expect([off.value, off.options.length]).toEqual(["off", 3]);
    await user.selectOptions(first, "free");
    await waitFor(() => expect(off.getAttribute("aria-disabled")).toBe("true"));
    await user.selectOptions(off, "free");
    answer.resolve();
    await screen.findByText("듣기를 저장했습니다.");
    expect(channelSaves(api)).toHaveLength(1);
  });

  test("a channel shared since it was read keeps its stored pick, says why, and holds every message from then on", async () => {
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
    const pick = await listenPick("C3");
    const every = pick.options[0] as HTMLOptionElement;
    expect([every.textContent, every.disabled]).toEqual(["모든 글", false]);
    await user.selectOptions(pick, "free");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "채널 ID: C3의 듣기를 저장하지 못했습니다. 다른 조직에 공유했거나 초대 중인 채널이라 멘션만 듣습니다.",
    );
    expect(pick.value).toBe("mention");
    expect(pick.getAttribute("aria-invalid")).toBe("true");
    await waitFor(() => expect(every.disabled).toBe(true));
    const other = await listenPick("C1");
    expect(other.options[0]?.disabled).toBe(false);
    expect(other.getAttribute("aria-invalid")).toBe("false");
    expect(channelSaves(api)).toHaveLength(1);
  });
});

describe("How the agent converses", () => {
  type Rollout = "off" | "shadow" | "on";
  /** A server that holds the switch, and refuses `on` from `off` as the API does. */
  const server = (stored: Rollout, canApprove = true) => {
    const state = { rollout: stored };
    const view = () =>
      json(200, { rollout: state.rollout, can_approve: canApprove });
    return {
      state,
      extra: {
        [`GET ${PATH}/slack/notice`]: view,
        [`POST ${PATH}/slack/notice/rollout`]: async (request: Request) => {
          const { rollout } = (await request.json()) as { rollout: Rollout };
          if (rollout === "on" && state.rollout === "off")
            return apiError(400, "BAD_REQUEST", "internal", false, {
              reason_code: "rollout_on_requires_shadow",
            });
          state.rollout = rollout;
          return view();
        },
      },
    };
  };
  const picks = () => screen.findByRole("group", { name: "대화 방식" });
  const picked = (group: HTMLElement) =>
    within(group)
      .getAllByRole("button")
      .filter((one) => one.getAttribute("aria-pressed") === "true")
      .map((one) => one.textContent);
  const posts = (api: { calls: { method: string; body: unknown }[] }) =>
    api.calls.filter((call) => call.method === "POST").map((call) => call.body);

  test("a pick saves at once; from off, answering is held with its reason and sends nothing", async () => {
    const { extra } = server("off");
    const { api } = renderAt(DETAIL, routes({ extra }));
    const user = await setupUser();
    const group = await picks();
    expect(picked(group)).toEqual(["끔"]);
    const answer = within(group).getByRole("button", {
      name: "부르면 답하기",
    });
    expect(answer.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.getElementById(answer.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("조용히 듣기를 먼저 고르세요.");
    await user.click(answer);
    expect(posts(api)).toEqual([]);

    await user.click(
      within(group).getByRole("button", { name: "조용히 듣기" }),
    );
    await waitFor(() =>
      expect(answer.getAttribute("aria-disabled") === null).toBe(true),
    );
    await user.click(answer);
    await waitFor(() => expect(group.getAttribute("aria-busy")).toBe(null));
    expect(picked(group)).toEqual(["부르면 답하기"]);
    expect(posts(api)).toEqual([{ rollout: "shadow" }, { rollout: "on" }]);
  });

  test("a pick refused as someone else moved the switch shows the stored value and says why", async () => {
    const { state, extra } = server("shadow");
    renderAt(DETAIL, routes({ extra }));
    const user = await setupUser();
    const group = await picks();
    state.rollout = "off";
    await user.click(
      within(group).getByRole("button", { name: "부르면 답하기" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "조용히 듣기를 먼저 고르세요.",
    );
    await waitFor(() => expect(picked(group)).toEqual(["끔"]));
    expect(document.body.textContent).not.toContain("internal");
  });

  test("a save left open by leaving the tab still lands, and the tab shows it on return", async () => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { state, extra } = server("shadow");
    const { api, history } = renderAt(
      DETAIL,
      routes({
        extra: {
          ...extra,
          [`POST ${PATH}/slack/notice/rollout`]: async () => {
            await held;
            state.rollout = "off";
            return json(200, { rollout: "off", can_approve: true });
          },
        },
      }),
    );
    const user = await setupUser();
    const group = await picks();
    const off = within(group).getByRole("button", { name: "끔" });
    await user.click(off);
    // Pressed again while it saves, it sends nothing more.
    await user.click(off);
    history.push(`/agents/${AGENT_ID}?tab=settings`);
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: "대화 방식" }) === null).toBe(
        true,
      ),
    );
    answer();
    history.push(DETAIL);
    const back = await picks();
    await waitFor(() => expect(picked(back)).toEqual(["끔"]));
    expect(posts(api)).toEqual([{ rollout: "off" }]);
  });

  const failing = (status: number, code: string) =>
    renderAt(
      DETAIL,
      routes({
        extra: {
          [`GET ${PATH}/slack/notice`]: () =>
            apiError(status, code, "internal"),
        },
      }),
    );
  test("whoever may not read it sees no such row", async () => {
    failing(403, "FORBIDDEN");
    await line();
    await waitFor(() =>
      expect(screen.queryByText("대화 방식") === null).toBe(true),
    );
  });

  test("a failed read says so in its row", async () => {
    failing(500, "INTERNAL_ERROR");
    const row = (await screen.findByText("대화 방식")).closest(
      "[data-slot=setting-row]",
    ) as HTMLElement;
    expect(
      await within(row).findByRole("button", { name: "다시 시도" }),
    ).toBeDefined();
  });

  test("an agent's own admin reads the value and who can change it", async () => {
    renderAt(DETAIL, routes({ extra: server("shadow", false).extra }));
    const row = (
      await screen.findByText("워크스페이스 어드민이 바꿀 수 있습니다.")
    ).closest("[data-slot=setting-row]") as HTMLElement;
    expect(within(row).getByText("조용히 듣기")).toBeDefined();
    expect(within(row).queryAllByRole("button")).toHaveLength(0);
  });
});
