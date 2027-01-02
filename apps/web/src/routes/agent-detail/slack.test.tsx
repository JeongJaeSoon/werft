import { describe, expect, test } from "bun:test";
import type { components } from "@werft-ai/client";
import type { AgentDetail } from "@werft-ai/contracts";
import { READ_ONCE_MORE_MS } from "@werft-ai/core";
import {
  refusalNote,
  rowDetails,
  setupUser,
} from "@werft-ai/ui/test-support/dom";
import {
  agentAdminReads,
  MANAGER_ACTIONS,
} from "../../test-support/agent-admins.ts";
import { agentMenu } from "../../test-support/agent-menu.ts";
import {
  AGENT_ID,
  agentServer,
  seedSettings,
} from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  me,
  memberMe,
  STORE_OFF,
  USER_ID,
  WORKSPACE_ID,
} from "../../test-support/fake-api.ts";
import { pacesOf } from "../../test-support/paces.ts";
import { appHarness } from "../../test-support/render-app.tsx";
import { expectStackGap } from "../../test-support/stack-gap.ts";

const { act, cleanup, renderAt, screen, waitFor, within } = await appHarness();
// After the harness: the module pulls in @werft-ai/ui, which needs the DOM.
const { UNVERIFIED_POLL_MS } = await import("./slack/shared.ts");
// The tab loads on its first open; loaded here, so that the first test's wait
// for the screen does not pay for reading the modules.
await import("./slack.tsx");
const PATH = `/v1/agents/${AGENT_ID}`;
const DETAIL = `/agents/${AGENT_ID}?tab=slack`;
const ID = "00000000-0000-4000-8000-000000000001";
const AT = "2026-10-24T00:00:00.000Z";
const summary = {
  configured: false,
  last4: null,
  updated_at: null,
  updated_by: null,
};
const APP: NonNullable<
  components["schemas"]["GetSlackAppResponse"]["slack_app"]
> = {
  id: ID,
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
};
const appResponse = (
  app: typeof APP | null,
  warnings: components["schemas"]["GetSlackAppResponse"]["warnings"] = [],
  configToken: components["schemas"]["GetSlackAppResponse"]["config_token"] = "active",
): components["schemas"]["GetSlackAppResponse"] => ({
  slack_app: app,
  // A server computes the address once there is an app to put it in.
  event_url: app ? `https://events.test/v1/slack/events/${AGENT_ID}` : null,
  events: { state: "pending", checked_at: null, url: null },
  manifest_sync: null,
  missing_features: [],
  reauthorization: null,
  warnings,
  config_token: configToken,
});
const IDENTITY: components["schemas"]["ListAgentIdentitiesResponse"]["items"][number] =
  {
    id: ID,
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
  };
const BINDING: components["schemas"]["ListSlackBindingsResponse"]["items"][number] =
  {
    id: ID,
    workspace_id: WORKSPACE_ID,
    owner_id: WORKSPACE_ID,
    surface: "slack",
    installation_id: ID,
    external_surface_id: "C123",
    surface_kind: "public_channel",
    agent_id: AGENT_ID,
    mode: "on",
    listen: "free",
    m1_judgments_per_hour: 12,
    report_mode: null,
    ceiling: { actions: ["session.read"], disclosure: "summary" },
    home: true,
    status: "ready",
    muted: false,
    revision: 0,
    created_at: AT,
    revoked_at: null,
  };
const PROACTIVE: components["schemas"]["AgentProactive"] = {
  state: "on",
  listening_until: null,
  can_manage: true,
  switches_mention_path: false,
  unavailable: null,
};
// The agent with its one-to-one conversations turned off.
function dmOff() {
  const server = agentServer();
  return {
    [`GET ${PATH}`]: () => {
      const detail = server.detail();
      return json(200, {
        ...detail,
        agent: { ...detail.agent, dm_enabled: false },
      });
    },
  };
}
// The home of a test whose own channel is not it.
const HOME_ROW: typeof BINDING = {
  ...BINDING,
  id: "00000000-0000-4000-8000-0000000000aa",
  external_surface_id: "C0HOME",
};
function routes(app: typeof APP | null = null, installed = false) {
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${PATH}/slack/app`]: () => json(200, appResponse(app)),
    [`GET ${PATH}/identities`]: () =>
      json(200, { items: installed ? [IDENTITY] : [] }),
    // An installed agent already has its home unless a test says otherwise.
    [`GET ${PATH}/slack-bindings`]: () =>
      json(200, { items: installed ? [BINDING] : [] }),
    [`GET ${PATH}/slack/proactive`]: () => json(200, PROACTIVE),
    [`GET ${PATH}/slack/conversation`]: () =>
      json(200, {
        rollout: "off",
        can_approve: true,
      }),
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
      json(200, {
        window_days: 7,
        since: AT,
        channels: [],
        recent: [],
      }),
    [`GET ${PATH}/slack/instructions-head`]: () =>
      json(200, { state: "unread", reason: "no_commit" }),
  };
}

/** The agent as someone reads it who may do only `actions` on it. */
const holding = (actions: AgentDetail["actions"]) => ({
  [`GET ${PATH}`]: () => json(200, agentServer({ actions }).detail()),
});

/** The page's head, where the connection tells its state. */
const pageHead = () =>
  screen
    .getByRole("heading", { level: 1 })
    .closest("[data-slot=page-header]") as HTMLElement;
const slackHead = async () => {
  await screen.findByRole("region", { name: "Slack" });
  return pageHead();
};

/** The row of the conversation section under this title. */
const settingRow = (title: string) =>
  waitFor(() => {
    // Its title is drawn anew as the row gains or loses its button.
    const row = screen.getByText(title).closest("[data-slot=setting-row]");
    expect(row === null).toBe(false);
    return row as HTMLElement;
  });

/** Opens a channel's settings from its row's menu. */
const openSettings = async (
  user: Awaited<ReturnType<typeof setupUser>>,
  channel = "채널 ID: C123",
) => {
  await user.click(
    await screen.findByRole("button", { name: `${channel} 메뉴` }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "채널 설정" }));
  return screen.findByRole("dialog", { name: `${channel} · 채널 설정` });
};

describe("Slack management", () => {
  test("a failed read asks again for that query only and saves nothing", async () => {
    let down = true;
    const user = await setupUser();
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        down
          ? apiError(500, "INTERNAL_ERROR", "down")
          : json(200, { items: [BINDING] }),
    });
    const state = await screen.findByRole("region", { name: "Slack" });
    const alert = await within(state).findByRole("alert");
    expect(alert.textContent).toContain("불러오지 못했습니다");
    expect(alert.textContent).not.toContain("INTERNAL_ERROR");
    const reads = (path: string) =>
      api.calls.filter((c) => c.method === "GET" && c.path === path).length;
    const before = {
      app: reads(`${PATH}/slack/app`),
      identities: reads(`${PATH}/identities`),
      bindings: reads(`${PATH}/slack-bindings`),
    };
    down = false;
    await user.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await waitFor(() =>
      expect(within(state).queryByRole("alert") === null).toBe(true),
    );
    await screen.findByRole("switch", { name: "먼저 제안하기" });
    expect(reads(`${PATH}/slack-bindings`)).toBeGreaterThan(before.bindings);
    expect(reads(`${PATH}/slack/app`)).toBe(before.app);
    expect(reads(`${PATH}/identities`)).toBe(before.identities);
    expect(api.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("the first-suggestion line whose read failed offers to read it again, apart from save errors", async () => {
    let down = true;
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/proactive`]: () =>
        down ? apiError(500, "INTERNAL_ERROR", "down") : json(200, PROACTIVE),
    });
    const user = await setupUser();
    const line = await screen.findByRole("region", { name: "기능" });
    const again = await within(line).findByRole("button", {
      name: "다시 시도",
    });
    const [alert] = within(line).getAllByRole("alert");
    expect(within(line).getAllByRole("alert")).toHaveLength(1);
    // Nothing was read yet, so the full failure state, not the kept alert.
    expect(alert?.getAttribute("data-variant") === "red").toBe(false);
    // The words say what to do; the API's code is not for the reader.
    expect(alert?.textContent).not.toContain("INTERNAL_ERROR");
    down = false;
    await user.click(again);
    expect(
      await within(line).findByRole("switch", { name: "먼저 제안하기" }),
    ).toBeTruthy();
    expect(within(line).queryByRole("alert") === null).toBe(true);
    expect(api.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("does not claim there are no channels when bindings or search failed", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        apiError(403, "FORBIDDEN", "refused"),
      [`GET ${PATH}/slack/channels`]: () =>
        apiError(403, "FORBIDDEN", "refused"),
    });
    const user = await setupUser();
    await screen.findByText("홈 채널");
    await waitFor(() =>
      expect(document.querySelector("main [role=alert]") !== null).toBe(true),
    );
    const state = pageHead();
    // The home reads as unknown; the agent's own setting does not need them.
    await waitFor(() =>
      expect(within(state).getAllByText("—")).toHaveLength(1),
    );
    expect(
      within(state).getByRole("link", { name: "개인 대화 켬" }),
    ).toBeDefined();
    expect(screen.queryByText("설정 안 됨") === null).toBe(true);
    await screen.findByRole("navigation", { name: "목차" });
    await waitFor(() =>
      expect(document.querySelector("main [role=alert]") !== null).toBe(true),
    );
    expect(screen.queryByText("연결된 채널이 없습니다") === null).toBe(true);
    await user.click(await screen.findByRole("button", { name: "채널 추가" }));
    expect(
      screen.queryByText(
        "찾은 채널이 없습니다. 비공개 채널은 먼저 /invite로 초대하세요.",
      ) === null,
    ).toBe(true);
  });

  test("asks for the home channel first and omits empty search result borders", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [] }),
    });
    const user = await setupUser();
    await screen.findByRole("navigation", { name: "목차" });
    await screen.findByRole("heading", { name: "홈 채널 지정" });
    // Channels and basic settings wait for the home; the app sections stay.
    expect(screen.queryByText("허용한 봇") === null).toBe(true);
    expect(screen.queryByRole("button", { name: "채널 추가" })).toBeNull();
    expect(screen.queryByText("연결된 채널이 없습니다")).toBeNull();
    expect(screen.getByRole("region", { name: "앱" })).toBeDefined();
    expect(screen.getByRole("region", { name: "위험 구역" })).toBeDefined();
    expectStackGap(
      screen.getByRole("region", { name: "위험 구역" }),
      "var(--werft-space-section)",
    );
    await user.click(screen.getByRole("button", { name: "홈 채널 고르기" }));
    await screen.findByText(
      "찾은 채널이 없습니다. 비공개 채널은 먼저 /invite로 초대하세요.",
    );
    expect(
      document.querySelector(
        "[data-slot=dialog-content] [data-slot=row-list]",
      ) === null,
    ).toBe(true);
  });

  describe("a team member of the agent", () => {
    const reading = (bindings: unknown) => ({
      ...routes(APP, true),
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...holding(["agent.emergency_stop"]),
      [`GET ${PATH}/slack-bindings`]: () => json(200, bindings),
      [`GET ${PATH}/slack/channels`]: () =>
        apiError(403, "FORBIDDEN", "refused"),
      [`GET ${PATH}/slack/proactive`]: () =>
        json(200, { ...PROACTIVE, can_manage: false }),
      [`GET ${PATH}/slack-channels`]: () =>
        json(200, { items: [{ id: "C123", name: "general", state: "known" }] }),
    });

    test("reads the channels by name and how many private ones are kept from them, with nothing to change", async () => {
      const { api } = renderAt(
        DETAIL,
        reading({ items: [BINDING], hidden_private_channels: 2 }),
      );
      const list = await screen.findByRole("list", { name: "연결된 채널" });
      await waitFor(() => expect(list.textContent).toContain("#general"));
      const status = pageHead();
      await waitFor(() => expect(status.textContent).toContain("#general"));
      expect(screen.getByText("볼 수 없는 비공개 채널 2개")).toBeDefined();
      const section = list.closest("section") as HTMLElement;
      expect(within(section).queryAllByRole("button")).toHaveLength(0);
      expect(within(section).queryAllByRole("switch")).toHaveLength(0);
      expect(within(section).queryAllByRole("alert")).toHaveLength(0);
      expect(
        api.calls.filter((call) => call.path === `${PATH}/slack/channels`),
      ).toHaveLength(0);
    });

    test("is not asked to pick a home channel they cannot pick", async () => {
      renderAt(DETAIL, reading({ items: [], hidden_private_channels: 0 }));
      await screen.findByText("연결된 채널이 없습니다");
      expect(
        screen.queryByRole("heading", { name: "홈 채널 지정" }),
      ).toBeNull();
      expect(screen.queryByText(/홈 채널을 먼저 고르세요/)).toBeNull();
    });

    test("reads the home as unknown, not unset, while private channels are kept from them", async () => {
      renderAt(DETAIL, reading({ items: [], hidden_private_channels: 1 }));
      await screen.findByText("볼 수 없는 비공개 채널 1개");
      const status = pageHead();
      expect(status.textContent).not.toContain("지정 안 함");
      expect(screen.queryByText("연결된 채널이 없습니다")).toBeNull();
    });
  });

  test("the channels section says every channel member reads the replies, managing team or not", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [] }),
    });
    const heading = await screen.findByRole("heading", {
      name: "홈 채널 지정",
    });
    const section = heading.closest("section") as HTMLElement;
    expect(
      within(section).getByText("담당 팀 밖 사람도 이 채널의 답을 읽습니다."),
    ).toBeDefined();
  });

  test.each([
    ["선택한 팀만", "private", true],
    ["워크스페이스 모두", "workspace", false],
  ] as const)(
    "에이전트 멤버가 %s이면, 채널에 있어도 팀 밖의 사람은 쓰지 못한다는 안내는 %s일 때만 나온다",
    async (_, scope, told) => {
      let read = false;
      renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/usage`]: () => {
          read = true;
          return json(200, { scope, teams: [], revision: 1 });
        },
      });
      const section = (
        await screen.findByRole("heading", { level: 2, name: "채널" })
      ).closest("section") as HTMLElement;
      const notice = () =>
        within(section).queryByText(
          /^채널에 있어도 고른 팀 밖의 사람은 이 에이전트를 쓰지 못합니다\./,
        );
      // Said only once the usage is read: absent before that proves nothing.
      await waitFor(() => expect(read).toBe(true));
      await act(async () => {});
      await waitFor(() => expect(notice() !== null).toBe(told));
    },
  );

  test("offers no channel actions until the bindings say which step it is", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: async () => {
        await gate;
        return json(200, { items: [] });
      },
    });
    await screen.findByRole("region", { name: "앱" });
    expect(screen.queryByRole("button", { name: "채널 추가" })).toBeNull();
    expect(screen.queryByRole("button", { name: "홈 지정" })).toBeNull();
    release();
    await screen.findByRole("button", { name: "홈 채널 고르기" });
    expect(screen.queryByRole("button", { name: "채널 추가" })).toBeNull();
    expect(screen.queryByText("허용한 봇") === null).toBe(true);
  });

  test("shows one-to-one conversations at once but keeps the home placeholder until channel names arrive", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt(DETAIL, {
      ...routes(APP, true),
      ...dmOff(),
      [`GET ${PATH}/slack-channels`]: async () => {
        await gate;
        return json(200, {
          items: [{ id: "C123", name: "general", state: "known" }],
        });
      },
    });
    try {
      const status = await slackHead();
      await waitFor(() =>
        expect(
          within(status).queryByRole("link", { name: "개인 대화 끔" }) !== null,
        ).toBe(true),
      );
      expect(status.textContent).not.toContain("C123");
      release();
      await waitFor(() => expect(status.textContent).toContain("#general"));
    } finally {
      release();
    }
  });

  for (const [what, item, said] of [
    [
      "a public home",
      { id: "C123", name: "general", state: "known" },
      "홈 채널#general",
    ],
    [
      "a private home they are in",
      { id: "C123", name: "deals", state: "known" },
      "홈 채널#deals",
    ],
    [
      "a private home they are not in",
      { id: "C123", name: "unknown", state: "unknown" },
      "홈비공개 채널",
    ],
  ] as const)
    test(`the header names ${what}, never by its id`, async () => {
      renderAt(DETAIL, {
        ...routes(APP, true),
        ...dmOff(),
        [`GET ${PATH}/slack-channels`]: () => json(200, { items: [item] }),
      });
      const status = await slackHead();
      await waitFor(() => expect(status.textContent).toContain(said));
      expect(status.textContent).not.toContain("C123");
    });

  test("includes the visible English home action in its accessible name", async () => {
    renderAt(
      DETAIL,
      {
        ...routes(APP, true),
        [`GET ${PATH}/slack/channels`]: () =>
          json(200, {
            items: [
              {
                id: "C123",
                name: "general",
                is_private: false,
                is_member: true,
              },
            ],
            next_cursor: null,
            stale: false,
            truncated: false,
          }),
      },
      "en",
    );
    const user = await setupUser();
    await screen.findByRole("navigation", { name: "On this page" });
    await user.click(screen.getByRole("button", { name: "Set home" }));
    expect(
      await screen.findByRole("button", { name: "Set home: #general" }),
    ).toBeDefined();
  });

  test("[보안] names a channel the first page of the picker's list left out, and one the server withholds stays without its name", async () => {
    const row = (id: string, over: Partial<typeof BINDING>) => ({
      ...BINDING,
      id: crypto.randomUUID(),
      external_surface_id: id,
      home: false,
      ...over,
    });
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, {
          items: [
            HOME_ROW,
            row("C0LATER", {}),
            row("C0SECRET", {
              surface_kind: "private_channel",
              status: "left",
            }),
            row("C0GONE", { status: "gone" }),
          ],
        }),
      [`GET ${PATH}/slack-channels`]: () =>
        json(200, {
          items: [
            { id: "C0HOME", name: "ops", state: "known" },
            { id: "C0LATER", name: "release", state: "known" },
            { id: "C0SECRET", name: "unknown", state: "unknown" },
          ],
        }),
    });
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    expect(await within(list).findByText("#ops")).toBeDefined();
    expect(within(list).getByText("#release")).toBeDefined();
    expect(within(list).getByText("비공개 채널")).toBeDefined();
    expect(within(list).getByText("채널 ID: C0GONE")).toBeDefined();
    expect(
      api.calls
        .filter((call) => call.path === `${PATH}/slack-channels`)
        .map((call) => new URLSearchParams(call.search).get("ids")),
    ).toContain("C0HOME,C0LATER,C0SECRET");
  });

  test("labels unresolved bindings as channel IDs without scanning every channel page", async () => {
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [BINDING] }),
      [`GET ${PATH}/slack/channels`]: () =>
        json(200, {
          items: [
            {
              id: "C999",
              name: "another-channel",
              is_private: false,
              is_member: true,
            },
          ],
          next_cursor: "next-page",
          stale: false,
          truncated: false,
        }),
    });
    await screen.findByRole("navigation", { name: "목차" });
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    expect(await within(list).findByText("채널 ID: C123")).toBeDefined();
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.path === `${PATH}/slack/channels`),
      ).toHaveLength(1),
    );
    expect(within(list).queryByText("#C123")).toBeNull();
  });

  test("reads home and one-to-one conversations in the status row and jumps to a section from the side list", async () => {
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      ...dmOff(),
    });
    const user = await setupUser();
    const status = await slackHead();
    await waitFor(() => expect(status.textContent).toContain("C123"));
    expect(
      within(status)
        .getByRole("link", { name: "개인 대화 끔" })
        .getAttribute("href"),
    ).toBe(`/agents/${AGENT_ID}?tab=general`);
    const nav = screen.getByRole("navigation", { name: "목차" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["채널", "기능", "앱", "최근 기록", "위험 구역"]);
    expect(within(status).getByText("연결됨").dataset.slot).toBe("status-text");
    const danger = within(nav).getByRole("link", { name: "위험 구역" });
    expect(danger.getAttribute("href")).toBe("#slack-danger");
    await user.click(danger);
    expect(danger.getAttribute("aria-current")).toBe("location");
    expect(
      within(nav)
        .getByRole("link", { name: "채널" })
        .getAttribute("aria-current"),
    ).toBeNull();
    expect(
      document.activeElement ===
        screen.getByRole("region", { name: "위험 구역" }),
    ).toBe(true);
    // The router owns the location; the jump stays off the hash.
    expect(window.location.hash).toBe("");
    expect(
      api.calls.filter((call) => call.path === `${PATH}/slack-bindings`),
    ).toHaveLength(1);
  });

  test("keeps the wide section list on a page that fits the window", async () => {
    const root = document.documentElement;
    Object.defineProperty(root, "clientHeight", {
      configurable: true,
      get: () => 900,
    });
    Object.defineProperty(root, "scrollHeight", {
      configurable: true,
      get: () => 900,
    });
    try {
      renderAt(DETAIL, routes(APP, true));
      const nav = await screen.findByRole("navigation", {
        name: "목차",
      });
      expect(
        within(nav)
          .getAllByRole("link")
          .map((link) => link.textContent),
      ).toContain("앱");
      const hidden = () =>
        [...nav.classList].filter((name) => name.endsWith("hidden"));
      expect(hidden()).toEqual([]);
      await act(async () => {
        window.dispatchEvent(new Event("resize"));
        await new Promise((done) => requestAnimationFrame(done));
      });
      expect(hidden()).toEqual([]);
      // The list holds its links even while the narrow fold is closed: only
      // widths below xl hide it.
      const list = nav.querySelector("[data-slot=side-nav-list]");
      expect(
        [...(list?.classList ?? [])].filter((name) => name.endsWith("hidden")),
      ).toEqual(["max-xl:hidden"]);
    } finally {
      Reflect.deleteProperty(root, "clientHeight");
      Reflect.deleteProperty(root, "scrollHeight");
    }
  });

  test("folds the narrow list after a pick and leaves focus on the section", async () => {
    renderAt(DETAIL, routes(APP, true));
    const user = await setupUser();
    const nav = await screen.findByRole("navigation", { name: "목차" });
    const toggle = within(nav).getByRole("button", { name: /^목차/ });
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    // The sheet is outside the nav element.
    await user.click(
      within(screen.getByRole("dialog", { name: "목차" })).getByRole("link", {
        name: "앱",
      }),
    );
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await new Promise((done) => setTimeout(done, 20));
    expect(toggle.textContent).toContain("앱");
    expect(
      document.activeElement === screen.getByRole("group", { name: "앱" }),
    ).toBe(true);
  });

  test("gives a channel's row one switch and one menu, and its settings a pick each for what it hears and how it reports", async () => {
    let row: typeof BINDING = { ...BINDING };
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [row] }),
      [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
        row = { ...row, mode: (await request.json()).mode };
        return json(200, { slack_binding: row, receipt_id: ID });
      },
    });
    const user = await setupUser();
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    const use = await within(list).findByRole("switch", {
      name: "채널 ID: C123에서 사용",
    });
    expect(within(list).getAllByRole("switch")).toEqual([use]);
    expect(
      within(list)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["채널 ID: C123 메뉴"]);
    expect(within(list).queryAllByRole("combobox")).toHaveLength(0);
    const settings = await openSettings(user);
    expect(
      within(settings)
        .getAllByRole("combobox")
        .map((pick) => (pick as HTMLSelectElement).labels?.[0]?.textContent),
    ).toEqual(["듣기", "보고 방식"]);
    await user.click(within(settings).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "채널 ID: C123 메뉴" }),
      ),
    );
    expect(list.querySelector("[data-slot=setting-row-value]")).toBeNull();
    expect(use.getAttribute("aria-checked")).toBe("true");
    const puts = () =>
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => (call.body as { mode: string }).mode);
    await user.click(use);
    await waitFor(() => expect(use.getAttribute("aria-checked")).toBe("false"));
    await user.click(use);
    await waitFor(() => expect(use.getAttribute("aria-checked")).toBe("true"));
    expect(puts()).toEqual(["off", "on"]);
  });

  test("a channel that hears nothing reads as not in use, and using it saves mode on with listen free", async () => {
    let row: typeof BINDING = { ...BINDING, listen: "off" };
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [row] }),
      [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
        const body = await request.json();
        row = { ...row, mode: body.mode, listen: body.listen ?? row.listen };
        return json(200, { slack_binding: row, receipt_id: ID });
      },
    });
    const user = await setupUser();
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    const use = await within(list).findByRole("switch");
    // Its mode says on, but a channel that hears nothing is not in use.
    expect(use.getAttribute("aria-checked")).toBe("false");
    await user.click(use);
    await waitFor(() => expect(use.getAttribute("aria-checked")).toBe("true"));
    expect(
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
    ).toEqual([
      {
        channel_id: "C123",
        mode: "on",
        listen: "free",
      },
    ]);
  });

  test("switching a channel off or on again sends no listen unless it hears nothing", async () => {
    let row: typeof BINDING = { ...BINDING, listen: "mention" };
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [row] }),
      [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
        row = { ...row, mode: (await request.json()).mode };
        return json(200, { slack_binding: row, receipt_id: ID });
      },
    });
    const user = await setupUser();
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    const use = await within(list).findByRole("switch");
    await user.click(use);
    await waitFor(() => expect(use.getAttribute("aria-checked")).toBe("false"));
    await user.click(use);
    await waitFor(() => expect(use.getAttribute("aria-checked")).toBe("true"));
    // The channel the server moved to mention is never put back to free.
    expect(
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
    ).toEqual([
      { channel_id: "C123", mode: "off" },
      { channel_id: "C123", mode: "on" },
    ]);
  });

  test("shows each channel's report mode, its default by what applies now, and sends report_mode only when it is changed", async () => {
    let row: typeof BINDING = { ...BINDING };
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/conversation`]: () =>
        json(200, {
          rollout: "on",
          can_approve: true,
        }),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [row] }),
      [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
        const body = await request.json();
        row = {
          ...row,
          report_mode:
            body.report_mode === undefined ? row.report_mode : body.report_mode,
        };
        return json(200, { slack_binding: row, receipt_id: ID });
      },
    });
    const user = await setupUser();
    const settings = await openSettings(user);
    const report = (await within(settings).findByRole("combobox", {
      name: "보고 방식",
    })) as HTMLSelectElement;
    expect(report.value).toBe("default");
    await waitFor(() =>
      expect(
        [...report.options].map((option) => [option.value, option.textContent]),
      ).toEqual([
        ["default", "기본"],
        ["notify_only", "알림만"],
        ["progress", "진행 메시지 하나"],
        ["per_step", "단계마다 새 글"],
      ]),
    );
    const now = await within(settings).findByText("지금: 진행 메시지 하나");
    expect(report.getAttribute("aria-describedby")).toBe(now.id);
    const bodies = () =>
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body as Record<string, unknown>);

    await user.selectOptions(report, "per_step");
    await waitFor(() => expect(report.value).toBe("per_step"));
    // What the default stands for is said only while it is the pick.
    expect(within(settings).queryByText(/^지금:/)).toBeNull();
    expect(report.getAttribute("aria-describedby")).toBeNull();
    expect(bodies()[0]).toEqual({
      channel_id: "C123",
      report_mode: "per_step",
    });
    await waitFor(() =>
      expect(
        screen.getByText(
          "보고 방식을 저장했습니다. 따로 고르지 않은 진행 중인 작업에도 바로 쓰입니다.",
        ),
      ).toBeDefined(),
    );

    // Back to the default: stored as none picked.
    await user.selectOptions(report, "default");
    await waitFor(() => expect(report.value).toBe("default"));
    expect(bodies()[1]).toEqual({ channel_id: "C123", report_mode: null });
    expect(bodies()).toHaveLength(2);
  });

  test("names per step as the default while the agent does not answer in conversations", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/conversation`]: () =>
        json(200, {
          rollout: "shadow",
          can_approve: true,
        }),
    });
    const settings = await openSettings(await setupUser());
    expect(
      await within(settings).findByText("지금: 단계마다 새 글"),
    ).toBeDefined();
  });

  test("names the channel whose report mode was refused and keeps its value", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [{ ...BINDING, report_mode: "notify_only" }] }),
      [`PATCH ${PATH}/slack-bindings`]: () =>
        apiError(409, "REVISION_CONFLICT", "internal message", false),
    });
    const user = await setupUser();
    const settings = await openSettings(user);
    const report = (await within(settings).findByRole("combobox", {
      name: "보고 방식",
    })) as HTMLSelectElement;
    await user.selectOptions(report, "progress");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toStartWith(
      "채널 ID: C123의 보고 방식을 저장하지 못했습니다.",
    );
    expect(report.value).toBe("notify_only");
    expect(report.getAttribute("aria-invalid")).toBe("true");
    expect(report.getAttribute("aria-describedby")?.split(" ")).toContain(
      alert.id,
    );
    expect(document.body.textContent).not.toContain("internal message");
  });

  test("a member reads a channel that hears nothing as off, without a way to change it", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      "GET /v1/auth/me": () => json(200, memberMe()),
      // Not the managing team's manager: no binding.manage on this agent.
      ...holding([]),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [{ ...BINDING, listen: "off" }] }),
    });
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    await within(list).findByText("끔");
    expect(within(list).queryAllByRole("button")).toHaveLength(0);
    expect(within(list).queryAllByRole("switch")).toHaveLength(0);
  });

  describe("a channel's agent account", () => {
    const PAUSED: typeof BINDING = {
      ...BINDING,
      agent_account: true,
      agent_account_guest_paused_at: AT,
    };
    const bodies = (api: { calls: { method: string; body: unknown }[] }) =>
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body as Record<string, unknown>);
    const PAUSE = { name: "자세히: 채널 ID: C123" };
    // The row says it in a word; the reason, the time and what ends it open.
    const readsPause = async (
      user: Awaited<ReturnType<typeof setupUser>>,
      list: HTMLElement,
    ) => {
      const pause = await within(list).findByRole("button", PAUSE);
      within(pause.closest("li") as HTMLElement).getByText("멈춤");
      expect(document.body.textContent).not.toContain("다른 조직 사람이 모두");
      await user.click(pause);
      const note = await screen.findByRole("dialog");
      expect(
        within(note).getByText("멈춤: 게스트나 다른 조직 사람이 들어왔습니다"),
      ).toBeDefined();
      expect(
        within(note).getByText(
          /^.+부터 멈춤\. 게스트와 다른 조직 사람이 모두 나가면 다시 켤 수 있습니다$/,
        ),
      ).toBeDefined();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    };

    test("an owner turns it on and off per channel, and each save names it", async () => {
      let row: typeof BINDING = {
        ...BINDING,
        agent_account: false,
        agent_account_guest_paused_at: null,
      };
      const { api } = renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [row] }),
        [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
          row = { ...row, agent_account: (await request.json()).agent_account };
          return json(200, { slack_binding: row, receipt_id: ID });
        },
      });
      const user = await setupUser();
      const list = await screen.findByRole("list", { name: "연결된 채널" });
      expect(within(list).queryByRole("button", PAUSE)).toBeNull();
      const account = await within(await openSettings(user)).findByRole(
        "switch",
        { name: "채널 ID: C123에서 에이전트 계정 사용" },
      );
      expect(account.getAttribute("aria-checked")).toBe("false");
      await user.click(account);
      await waitFor(() =>
        expect(account.getAttribute("aria-checked")).toBe("true"),
      );
      await screen.findByText("에이전트 계정 설정을 저장했습니다.");
      await user.click(account);
      await waitFor(() =>
        expect(account.getAttribute("aria-checked")).toBe("false"),
      );
      expect(bodies(api)).toEqual([
        { channel_id: "C123", agent_account: true },
        { channel_id: "C123", agent_account: false },
      ]);
    });

    test("a guest's pause shows on the channel with when, and turning it back on sends the account on", async () => {
      let row: typeof BINDING = PAUSED;
      const { api } = renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [row] }),
        [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
          const body = await request.json();
          row = {
            ...row,
            agent_account: body.agent_account,
            agent_account_guest_paused_at: null,
          };
          return json(200, { slack_binding: row, receipt_id: ID });
        },
      });
      const user = await setupUser();
      const list = await screen.findByRole("list", { name: "연결된 채널" });
      await readsPause(user, list);
      const settings = await openSettings(user);
      // The stored switch stays on: the pause is the channel's state.
      expect(
        within(settings)
          .getByRole("switch", { name: "채널 ID: C123에서 에이전트 계정 사용" })
          .getAttribute("aria-checked"),
      ).toBe("true");
      await user.click(
        within(settings).getByRole("button", {
          name: "채널 ID: C123에서 에이전트 계정 다시 켜기",
        }),
      );
      await waitFor(() =>
        expect(
          within(settings).queryByRole("button", { name: /다시 켜기$/ }),
        ).toBeNull(),
      );
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(within(list).queryByRole("button", PAUSE)).toBeNull();
      expect(bodies(api)).toEqual([
        { channel_id: "C123", agent_account: true },
      ]);
    });

    test("a refused turn-on names the channel and the server's reason, beside its switch, and the pause stays", async () => {
      const other: typeof BINDING = {
        ...PAUSED,
        id: "00000000-0000-4000-8000-0000000000bb",
        external_surface_id: "C0OTHER",
        home: false,
      };
      let reason = "agent_account_external_shared";
      renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack-bindings`]: () =>
          json(200, { items: [PAUSED, other] }),
        [`PATCH ${PATH}/slack-bindings`]: () =>
          apiError(400, "BAD_REQUEST", "internal message", false, {
            reason_code: reason,
          }),
      });
      const user = await setupUser();
      const list = await screen.findByRole("list", { name: "연결된 채널" });
      const settings = await openSettings(user);
      const resume = await within(settings).findByRole("button", {
        name: "채널 ID: C123에서 에이전트 계정 다시 켜기",
      });
      await user.click(resume);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(
        "채널 ID: C123의 에이전트 계정 설정을 저장하지 못했습니다. 외부 조직과 공유한 채널에서는 에이전트 계정을 켤 수 없습니다.",
      );
      const account = within(settings).getByRole("switch", {
        name: "채널 ID: C123에서 에이전트 계정 사용",
      });
      expect(account.getAttribute("aria-invalid")).toBe("true");
      expect(account.getAttribute("aria-describedby")).toBe(alert.id);
      expect(document.body.textContent).not.toContain("internal message");

      for (const [next, text] of [
        [
          "sharing_unknown",
          "Slack이 이 채널의 외부 공유 여부를 알려주지 않아 켜지 않았습니다. 잠시 뒤 다시 시도하세요.",
        ],
        [
          "guest_in_channel",
          "게스트나 다른 조직 사람이 있는 채널에서는 에이전트 계정을 켤 수 없습니다.",
        ],
        [
          "guest_unknown",
          "Slack에서 이 채널에 게스트나 다른 조직 사람이 있는지 확인하지 못해 켜지 않았습니다. 잠시 뒤 다시 시도하세요.",
        ],
      ] as const) {
        reason = next;
        await user.click(resume);
        await waitFor(() =>
          expect(screen.getByRole("alert").textContent).toBe(
            `채널 ID: C123의 에이전트 계정 설정을 저장하지 못했습니다. ${text}`,
          ),
        );
      }

      // The reason first, then the dialog.
      await user.keyboard("{Escape}{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("dialog") === null).toBe(true),
      );
      expect(within(list).getAllByText("멈춤")).toHaveLength(2);
      // Another channel's settings do not open with this one's refusal.
      const others = await openSettings(user, "채널 ID: C0OTHER");
      expect(within(others).queryByRole("alert")).toBeNull();
      expect(
        within(others)
          .getByRole("switch", {
            name: "채널 ID: C0OTHER에서 에이전트 계정 사용",
          })
          .getAttribute("aria-invalid"),
      ).not.toBe("true");
    });

    test("someone who does not manage the agent reads its pause without a way to change it", async () => {
      renderAt(DETAIL, {
        ...routes(APP, true),
        "GET /v1/auth/me": () => json(200, memberMe()),
        ...holding([]),
        [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [PAUSED] }),
      });
      const list = await screen.findByRole("list", { name: "연결된 채널" });
      await readsPause(await setupUser(), list);
      expect(within(list).getAllByText("켬")).toHaveLength(1);
      expect(within(list).queryAllByRole("switch")).toHaveLength(0);
      expect(within(list).queryByRole("button", { name: /메뉴$/ })).toBeNull();
    });
  });

  test("tags only a private channel in the list, beside its name, and every channel in the picker", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, {
          items: [
            BINDING,
            {
              ...BINDING,
              id: "00000000-0000-4000-8000-0000000000bb",
              external_surface_id: "C8",
              surface_kind: "private_channel",
              home: false,
            },
          ],
        }),
      [`GET ${PATH}/slack/channels`]: () =>
        json(200, {
          items: [
            { id: "C123", name: "general", is_private: false, is_member: true },
            { id: "G9", name: "secret", is_private: true, is_member: true },
          ],
          next_cursor: null,
          stale: false,
          truncated: false,
        }),
    });
    const user = await setupUser();
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    expect(within(list).queryByText("공개")).toBeNull();
    expect(
      within(list).getByText("비공개").parentElement?.textContent,
    ).toStartWith("비공개 채널");
    expect(list.textContent).not.toContain("C8");
    await user.click(screen.getByRole("button", { name: "채널 추가" }));
    const dialog = screen.getByRole("dialog");
    await within(dialog).findByText("#secret");
    for (const [channel, tag] of [
      ["general", "공개"],
      ["secret", "비공개"],
    ] as const) {
      const button = within(dialog).getByRole("button", {
        name: `#${channel} 연결`,
      });
      const item = within(button.closest("li") as HTMLElement);
      // Beside the name, as in the list.
      const named = item.getByText(`#${channel}`).closest("[class*=row-start]");
      expect(named?.contains(item.getByText(tag))).toBe(true);
    }
  });

  test("saves the channel picked in the home step as in use and home, one someone bound turned off meanwhile too, then opens the tab", async () => {
    let items: (typeof BINDING)[] = [];
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items }),
      [`GET ${PATH}/slack/channels`]: () =>
        json(200, {
          items: [
            { id: "C123", name: "general", is_private: false, is_member: true },
            { id: "G9", name: "secret", is_private: true, is_member: false },
          ],
          next_cursor: null,
          stale: false,
          truncated: false,
        }),
      [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
        const body = await request.json();
        items = [{ ...BINDING, mode: body.mode, home: body.home }];
        return json(200, { slack_binding: items[0], receipt_id: ID });
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "홈 채널 고르기" }),
    );
    const dialog = screen.getByRole("dialog");
    // A private channel tells how to let the bot in before it is picked.
    await within(dialog).findByText("#secret");
    // An agent with no home has none to give up.
    expect(within(dialog).queryByText("홈 채널 없음")).toBeNull();
    items = [{ ...BINDING, home: false, mode: "off" }];
    expect(within(dialog).getAllByText("/invite 필요")).toHaveLength(1);
    await user.click(
      within(dialog).getByRole("button", { name: "#general 홈 지정" }),
    );
    await screen.findByText("허용한 봇");
    expect(screen.queryByRole("button", { name: "홈 채널 고르기" })).toBeNull();
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      channel_id: "C123",
      mode: "on",
      home: true,
    });
  });

  // The row as someone else left it after this screen read it: off, no longer
  // home, held to less.
  const MOVED_ON = {
    mode: "off" as const,
    home: false,
    ceiling: { actions: [], disclosure: "summary" as const },
  };
  const EDITS = [
    ["듣기", "mention", { listen: "mention" }],
    ["보고 방식", "per_step", { report_mode: "per_step" }],
    ["에이전트 계정 사용", null, { agent_account: true }],
  ] as const;
  const press = async (
    user: Awaited<ReturnType<typeof setupUser>>,
    control: string,
    value: string | null,
  ) => {
    const settings = within(await openSettings(user));
    if (value === null)
      await user.click(
        await settings.findByRole("switch", {
          name: `채널 ID: C123에서 ${control}`,
        }),
      );
    else
      await user.selectOptions(
        await settings.findByRole("combobox", { name: control }),
        value,
      );
  };

  for (const [control, value, changed] of EDITS) {
    test(`a channel someone else turned off stays off when this screen saves its ${Object.keys(changed)[0]}`, async () => {
      let row: typeof BINDING = {
        ...BINDING,
        agent_account: false,
        agent_account_guest_paused_at: null,
      };
      const { api } = renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack-bindings`]: () =>
          json(200, { items: [row, HOME_ROW] }),
        [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
          const { channel_id: _channel, ...named } = await request.json();
          row = { ...row, ...named };
          return json(200, { slack_binding: row, receipt_id: ID });
        },
      });
      const user = await setupUser();
      const use = await screen.findByRole("switch", {
        name: "채널 ID: C123에서 사용",
      });
      expect(use.getAttribute("aria-checked")).toBe("true");
      row = { ...row, ...MOVED_ON };
      await press(user, control, value);
      await waitFor(() =>
        expect(use.getAttribute("aria-checked")).toBe("false"),
      );
      expect(
        api.calls
          .filter((call) => call.method !== "GET")
          .map(({ method, body }) => ({ method, body })),
      ).toEqual([
        { method: "PATCH", body: { channel_id: "C123", ...changed } },
      ]);
      expect(row).toMatchObject({ ...MOVED_ON, ...changed });
    });

    test(`a server with no PATCH is sent the ${Object.keys(changed)[0]} with the rest as that server has it now`, async () => {
      let row: typeof BINDING = {
        ...BINDING,
        agent_account: false,
        agent_account_guest_paused_at: null,
      };
      const { api } = renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack-bindings`]: () =>
          json(200, { items: [row, HOME_ROW] }),
        [`PATCH ${PATH}/slack-bindings`]: () =>
          apiError(404, "NOT_FOUND", "Resource not found", false),
        [`PUT ${PATH}/slack-bindings`]: () =>
          json(200, { slack_binding: row, receipt_id: ID }),
      });
      const user = await setupUser();
      await screen.findByRole("switch", { name: "채널 ID: C123에서 사용" });
      row = { ...row, ...MOVED_ON };
      await press(user, control, value);
      await waitFor(() =>
        expect(api.calls.find((call) => call.method === "PUT")?.body).toEqual({
          channel_id: "C123",
          ...MOVED_ON,
          ...changed,
        }),
      );
      expect(screen.queryByRole("alert")).toBeNull();
    });
  }

  test("a channel unbound since it was read is told, and not bound again", async () => {
    let items = [BINDING, HOME_ROW];
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items }),
      [`PATCH ${PATH}/slack-bindings`]: () =>
        apiError(404, "NOT_FOUND", "internal message", false),
    });
    const user = await setupUser();
    await screen.findByRole("switch", { name: "채널 ID: C123에서 사용" });
    items = [HOME_ROW];
    await press(user, "보고 방식", "per_step");
    await screen.findByRole("alert");
    expect(api.calls.some((call) => call.method === "PUT")).toBe(false);
  });

  test("a channel someone else bound since the list was read keeps their settings when it is picked here", async () => {
    let items = [HOME_ROW];
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items }),
      [`GET ${PATH}/slack/channels`]: () =>
        json(200, {
          items: [
            { id: "C123", name: "general", is_private: false, is_member: true },
          ],
          next_cursor: null,
          stale: false,
          truncated: false,
        }),
      [`PATCH ${PATH}/slack-bindings`]: () =>
        json(200, { slack_binding: BINDING, receipt_id: ID }),
    });
    const user = await setupUser();
    await screen.findByRole("navigation", { name: "목차" });
    await user.click(await screen.findByRole("button", { name: "홈 지정" }));
    const pick = await screen.findByRole("button", {
      name: "#general 홈 지정",
    });
    items = [HOME_ROW, { ...BINDING, ...MOVED_ON }];
    await user.click(pick);
    await screen.findByText("홈 채널을 지정했습니다.");
    expect(
      api.calls
        .filter((call) => call.method !== "GET")
        .map(({ method, body }) => ({ method, body })),
    ).toEqual([{ method: "PATCH", body: { channel_id: "C123", home: true } }]);
  });

  test("changes home from the picker and names no other setting", async () => {
    let row = { ...BINDING, home: false, mode: "off" as const };
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [{ ...HOME_ROW, home: !row.home }, row] }),
      [`GET ${PATH}/slack/channels`]: () =>
        json(200, {
          items: [
            { id: "C123", name: "general", is_private: false, is_member: true },
          ],
          next_cursor: null,
          stale: false,
          truncated: false,
        }),
      [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
        const body = await request.json();
        row = { ...row, home: body.home };
        return json(200, { slack_binding: row, receipt_id: ID });
      },
    });
    const user = await setupUser();
    await screen.findByRole("navigation", { name: "목차" });
    await user.click(await screen.findByRole("button", { name: "홈 지정" }));
    await user.click(
      await screen.findByRole("button", { name: "#general 홈 지정" }),
    );
    await screen.findByText("홈 채널을 지정했습니다.");
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("button", { name: "홈 지정" }),
      ).toBe(true),
    );
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      channel_id: "C123",
      home: true,
    });
  });

  test("[홈 채널 없음] in the picker takes the home away and nothing else; the tab stays, saying no home is set", async () => {
    let home = true;
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [{ ...BINDING, home }] }),
      [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
        const body = await request.json();
        home = body.home;
        return json(200, {
          slack_binding: { ...BINDING, home },
          receipt_id: ID,
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "홈 지정" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("홈 채널 없음")).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "홈 해제" }));
    await screen.findByText("홈 채널을 해제했습니다.");
    expect(
      api.calls
        .filter((call) => ["PATCH", "PUT"].includes(call.method))
        .map((call) => call.body),
    ).toEqual([{ channel_id: "C123", home: false }]);
    const status = pageHead();
    await waitFor(() => expect(status.textContent).toContain("지정 안 함"));
    expect(screen.getByRole("button", { name: "채널 추가" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "홈 채널 고르기" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "홈 지정" }));
    expect(
      within(screen.getByRole("dialog")).queryByText("홈 채널 없음"),
    ).toBeNull();
  });

  test.each([
    ["said to be archived", { state: "known", archived: true }, true],
    ["said to be there", { state: "known" }, false],
    ["not told of", null, false],
  ] as const)(
    "a home channel Slack is asked about as the tab opens, though the picker's list names it, is shown archived only once it is so: %s",
    async (_, said, archived) => {
      const { api } = renderAt(DETAIL, {
        ...routes(APP, true),
        // The list is a while old: it still has the channel.
        [`GET ${PATH}/slack/channels`]: () =>
          json(200, {
            items: [
              {
                id: "C123",
                name: "launch",
                is_private: false,
                is_member: true,
              },
            ],
            next_cursor: null,
            stale: false,
            truncated: false,
          }),
        [`GET ${PATH}/slack-channels`]: () =>
          said === null
            ? json(503, {
                error: { code: "BACKEND_UNAVAILABLE", message: "down" },
              })
            : json(200, { items: [{ id: "C123", name: "launch", ...said }] }),
      });
      const list = await screen.findByRole("list", { name: "연결된 채널" });
      const name = archived ? "#launch (보관됨)" : "#launch";
      await within(list).findByText("#launch");
      await waitFor(() =>
        expect(
          api.calls.some((call) => call.path === `${PATH}/slack-channels`),
        ).toBe(true),
      );
      const status = pageHead();
      if (said !== null)
        await waitFor(() => expect(status.textContent).toContain(name));
      expect(status.textContent?.includes("보관됨")).toBe(archived);
      expect(within(list).queryByText("삭제됨") !== null).toBe(archived);
      expect(
        within(list).queryByText(
          "Slack에서 보관된 채널이라 글을 올리지 못합니다. 홈 채널을 새로 고르세요.",
        ) !== null,
      ).toBe(archived);
    },
  );

  test.each([
    ["ko", "비공개 채널 (보관됨)"],
    ["en", "Private channel (archived)"],
    ["ja", "非公開チャンネル(アーカイブ済み)"],
  ] as const)(
    "an archived home channel whose name is withheld is a private, archived one, without its id: %s",
    async (locale, shown) => {
      renderAt(
        DETAIL,
        {
          ...routes(APP, true),
          [`GET ${PATH}/slack-channels`]: () =>
            json(200, {
              items: [
                {
                  id: "C123",
                  name: "unknown",
                  state: "unknown",
                  archived: true,
                },
              ],
            }),
        },
        locale,
      );
      await waitFor(() => expect(pageHead().textContent).toContain(shown));
      expect(screen.getAllByText(shown)).toHaveLength(2);
      expect(document.body.textContent).not.toContain("C123");
    },
  );

  test("connects a new channel in use", async () => {
    let items: (typeof BINDING)[] = [HOME_ROW];
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items }),
      [`GET ${PATH}/slack/channels`]: () =>
        json(200, {
          items: [
            {
              id: "C123",
              name: "general",
              is_private: false,
              is_member: false,
            },
          ],
          next_cursor: null,
          stale: false,
          truncated: false,
        }),
      [`PUT ${PATH}/slack-bindings`]: async (request: Request) => {
        const body = await request.json();
        const row = { ...BINDING, mode: body.mode, home: body.home };
        items = [HOME_ROW, row];
        return json(200, { slack_binding: row, receipt_id: ID });
      },
    });
    const user = await setupUser();
    await screen.findByRole("navigation", { name: "목차" });
    await user.click(await screen.findByRole("button", { name: "채널 추가" }));
    await user.click(
      await screen.findByRole("button", { name: "#general 연결" }),
    );
    await screen.findByText("채널을 연결했습니다.");
    expect(document.querySelector("[data-slot=toast]")?.tagName).toBe("OUTPUT");
    expect(
      api.calls
        .filter(
          (call) =>
            call.method === "PUT" && call.path === `${PATH}/slack-bindings`,
        )
        .map((call) => call.body),
    ).toEqual([{ channel_id: "C123", mode: "on", home: false }]);
  });

  test("asks for /invite only on a private channel the bot has not joined", async () => {
    const row = (
      id: string,
      kind: "public_channel" | "private_channel",
      state: "joined" | "awaiting_invite" | "join_failed" | null,
    ) => ({
      ...BINDING,
      id: `${ID.slice(0, -1)}${id.at(-1)}`,
      external_surface_id: id,
      surface_kind: kind,
      home: false,
      ...(state ? { membership: { state, error: null } } : {}),
    });
    const channel = (id: string, name: string, isPrivate: boolean) => ({
      id,
      name,
      is_private: isPrivate,
      is_member: false,
    });
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, {
          items: [
            HOME_ROW,
            row("C1", "public_channel", "joined"),
            row("C2", "private_channel", "awaiting_invite"),
            row("C3", "public_channel", "join_failed"),
            row("C4", "private_channel", null),
            row("C5", "public_channel", null),
            // The server's membership wins over a channel list that lags.
            row("C6", "private_channel", "joined"),
          ],
        }),
      [`GET ${PATH}/slack/channels`]: () =>
        json(200, {
          items: [
            channel("C1", "pub-joined", false),
            channel("C2", "priv-waiting", true),
            channel("C3", "pub-failed", false),
            channel("C4", "priv-unchecked", true),
            channel("C5", "pub-unchecked", false),
            channel("C6", "priv-joined", true),
          ],
          next_cursor: null,
          stale: false,
          truncated: false,
        }),
    });
    const user = await setupUser();
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    await within(list).findByText("#priv-waiting");
    const hinted = (scope: HTMLElement) =>
      within(scope)
        .queryAllByText("/invite 필요")
        .map(
          (badge) =>
            badge.closest("[data-slot=setting-row], li")?.textContent ?? "",
        );
    expect(hinted(list).map((text) => text.match(/#[a-z-]+/)?.[0])).toEqual([
      "#priv-waiting",
      "#priv-unchecked",
    ]);
    await user.click(await screen.findByRole("button", { name: "채널 추가" }));
    const dialog = screen.getByRole("dialog");
    await within(dialog).findByText("#pub-joined");
    expect(hinted(dialog).map((text) => text.match(/#[a-z-]+/)?.[0])).toEqual([
      "#priv-waiting",
      "#priv-unchecked",
    ]);
  });

  describe("a channel the bot is not in says why and how to try again", () => {
    const JOIN_FAILED_WHY =
      "보관된 채널이거나 워크스페이스 정책이 봇의 참여를 막았습니다.";
    const JOIN_FAILED_RETRY =
      "보관을 풀거나 정책을 바꾼 뒤 이 채널의 사용을 껐다 켜면 다시 참여합니다.";
    const CONFIG_ERROR_WHY =
      "Slack이 앱의 토큰이나 권한을 거절해 봇이 채널에 있는지 알 수 없습니다.";
    const CONFIG_ERROR_RETRY =
      "Slack 앱을 다시 설치하면 다시 확인하고 참여합니다.";
    const BADGES = ["/invite 필요", "참여 실패", "채널 설정 확인 필요"];
    const cases = [
      {
        name: "waiting for an invite",
        kind: "private_channel",
        membership: { state: "awaiting_invite", error: null },
        badge: "/invite 필요",
        lines: [],
      },
      {
        name: "a join Slack refused, with Slack's code",
        kind: "public_channel",
        membership: { state: "join_failed", error: "is_archived" },
        badge: "참여 실패",
        lines: [
          `${JOIN_FAILED_WHY} (Slack 오류: is_archived)`,
          JOIN_FAILED_RETRY,
        ],
      },
      {
        name: "a join Slack refused, with no code",
        kind: "public_channel",
        membership: { state: "join_failed", error: null },
        badge: "참여 실패",
        lines: [JOIN_FAILED_WHY, JOIN_FAILED_RETRY],
      },
      {
        name: "a token or scope Slack refused",
        kind: "private_channel",
        membership: { state: "config_error", error: "token_revoked" },
        badge: "채널 설정 확인 필요",
        lines: [
          `${CONFIG_ERROR_WHY} (Slack 오류: token_revoked)`,
          CONFIG_ERROR_RETRY,
        ],
      },
    ] as const;

    for (const each of cases) {
      test(each.name, async () => {
        renderAt(DETAIL, {
          ...routes(APP, true),
          [`GET ${PATH}/slack-bindings`]: () =>
            json(200, {
              items: [
                HOME_ROW,
                {
                  ...BINDING,
                  surface_kind: each.kind,
                  home: false,
                  membership: each.membership,
                },
              ],
            }),
          [`GET ${PATH}/slack/channels`]: () =>
            json(200, {
              items: [
                {
                  id: "C123",
                  name: "trouble",
                  is_private: each.kind === "private_channel",
                  is_member: false,
                },
              ],
              next_cursor: null,
              stale: false,
              truncated: false,
            }),
        });
        const user = await setupUser();
        const list = await screen.findByRole("list", { name: "연결된 채널" });
        // The badge alone at rest; the reason opens on a press.
        const said = async (scope: HTMLElement) => {
          expect(
            BADGES.filter((badge) => within(scope).queryByText(badge)),
          ).toEqual([each.badge]);
          for (const line of each.lines)
            expect(screen.queryByText(line)).toBeNull();
          if (each.lines.length === 0) return;
          const more = within(scope).getByRole("button", {
            name: /^자세히: #trouble/,
          });
          await user.click(more);
          for (const line of each.lines)
            expect(await screen.findByText(line)).toBeDefined();
          await user.keyboard("{Escape}");
          await waitFor(() =>
            expect(screen.queryByText(each.lines[0] ?? "") === null).toBe(true),
          );
          await waitFor(() =>
            expect(document.activeElement === more).toBe(true),
          );
        };
        const archived =
          each.membership.error === "is_archived" ? " (보관됨)" : "";
        await said(
          (await within(list).findByText(`#trouble${archived}`)).closest(
            "[data-slot=setting-row]",
          ) as HTMLElement,
        );
        await user.click(
          await screen.findByRole("button", { name: "채널 추가" }),
        );
        const dialog = screen.getByRole("dialog");
        await said(
          (await within(dialog).findByText("#trouble")).closest(
            "[data-slot=setting-row], li",
          ) as HTMLElement,
        );
      });
    }

    for (const lookedUp of [
      {
        name: "a channel that was archived when the bot tried to join shows its looked-up name and 보관됨",
        item: { id: "C123", name: "old-launch", state: "known" },
        shown: "#old-launch (보관됨)",
      },
      {
        name: "an archived channel whose name is withheld is said to be private, without its id",
        item: { id: "C123", name: "unknown", state: "unknown" },
        shown: "비공개 채널 (보관됨)",
      },
    ] as const) {
      test(lookedUp.name, async () => {
        renderAt(DETAIL, {
          ...routes(APP, true),
          [`GET ${PATH}/slack-bindings`]: () =>
            json(200, {
              items: [
                HOME_ROW,
                {
                  ...BINDING,
                  surface_kind: "public_channel",
                  home: false,
                  membership: { state: "join_failed", error: "is_archived" },
                },
              ],
            }),
          [`GET ${PATH}/slack-channels`]: () =>
            json(200, { items: [lookedUp.item] }),
        });
        const list = await screen.findByRole("list", { name: "연결된 채널" });
        expect(await within(list).findByText(lookedUp.shown)).toBeDefined();
      });
    }

    test("what a save in a channel's settings says is said once", async () => {
      renderAt(DETAIL, {
        ...routes(APP, true),
        [`PATCH ${PATH}/slack-bindings`]: async (request: Request) =>
          "report_mode" in (await request.json())
            ? apiError(403, "FORBIDDEN", "refused")
            : json(200, { slack_binding: BINDING, receipt_id: ID }),
      });
      const user = await setupUser();
      const settings = await openSettings(user);
      const [listen, report] = within(settings).getAllByRole("combobox");
      await user.selectOptions(listen as HTMLElement, "mention");
      await screen.findByText("듣기를 저장했습니다.");
      await user.selectOptions(report as HTMLElement, "progress");
      const alert = await screen.findByRole("alert");
      expect(document.querySelectorAll(`[id="${alert.id}"]`)).toHaveLength(1);
    });

    test("lets a 64-character Slack code wrap in the reason", async () => {
      const code = "a".repeat(64);
      renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack-bindings`]: () =>
          json(200, {
            items: [
              HOME_ROW,
              {
                ...BINDING,
                surface_kind: "public_channel",
                home: false,
                membership: { state: "join_failed", error: code },
              },
            ],
          }),
      });
      const list = await screen.findByRole("list", { name: "연결된 채널" });
      const user = await setupUser();
      const row = (await within(list).findByText("참여 실패")).closest("li");
      await rowDetails(user, row as HTMLElement);
      const why = await screen.findByText(
        `${JOIN_FAILED_WHY} (Slack 오류: ${code})`,
      );
      expect(why.className).toContain("[overflow-wrap:anywhere]");
    });
  });

  for (const refused of [false, true]) {
    test(`connects a new channel in use while the first-suggestion line is ${refused ? "unreadable" : "loading"}`, async () => {
      const { api } = renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack/proactive`]: () =>
          refused
            ? apiError(403, "FORBIDDEN", "internal message")
            : new Promise<Response>(() => {}),
        [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [HOME_ROW] }),
        [`PUT ${PATH}/slack-bindings`]: () =>
          json(200, {
            slack_binding: { ...BINDING, home: false },
            receipt_id: ID,
          }),
        [`GET ${PATH}/slack/channels`]: () =>
          json(200, {
            items: [
              {
                id: "C123",
                name: "general",
                is_private: false,
                is_member: true,
              },
            ],
            next_cursor: null,
            stale: false,
            truncated: false,
          }),
      });
      const user = await setupUser();
      await screen.findByRole("navigation", { name: "목차" });
      await user.click(
        await screen.findByRole("button", { name: "채널 추가" }),
      );
      const dialog = screen.getByRole("dialog");
      const connect = await within(dialog).findByRole("button", {
        name: "#general 연결",
      });
      await waitFor(() => expect(connect.hasAttribute("disabled")).toBe(false));
      await user.click(connect);
      await screen.findByText("채널을 연결했습니다.");
      expect(
        api.calls.find((call) => call.method === "PUT")?.body,
      ).toMatchObject({ channel_id: "C123", mode: "on" });
    });
  }

  test("picks the bots to answer from Slack's list, shows a gone one, and saves with a toast", async () => {
    type Bot =
      components["schemas"]["GetSlackAppBotsResponse"]["items"][number];
    let items: Bot[] = [
      { user_id: "U0DEPLOY", name: "deploy", state: "active", allowed: false },
      { user_id: "U0REVIEW", name: "review", state: "active", allowed: false },
      { user_id: "U0OLD", name: "old", state: "gone", allowed: true },
    ];
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app/bots`]: () =>
        json(200, { items, truncated: false }),
      [`PUT ${PATH}/slack/app/bots`]: async (request: Request) => {
        const { add_user_ids: added, remove_user_ids: removed } =
          await request.json();
        items = items
          .map((bot) => ({
            ...bot,
            allowed:
              added.includes(bot.user_id) ||
              (bot.allowed && !removed.includes(bot.user_id)),
          }))
          .filter((bot) => bot.state === "active" || bot.allowed);
        return json(200, { items, truncated: false });
      },
    });
    const user = await setupUser();
    const basic = await settingRow("허용한 봇");
    await within(basic).findByText("1개");
    expect((await rowDetails(user, basic)).textContent).toContain(
      "Slack에서 사라짐",
    );
    await user.keyboard("{Escape}");
    await user.click(within(basic).getByRole("button", { name: "변경" }));
    const dialog = await screen.findByRole("dialog", {
      name: "허용할 봇 선택",
    });
    // Slack's whole list was read: no field to add a bot by its id.
    expect(
      within(dialog).queryByLabelText("Slack 사용자 ID로 추가") === null,
    ).toBe(true);
    const old = within(dialog).getByRole("checkbox", { name: /old/ });
    // The list scrolls: 4px of padding (and -4px margin) keep the checkboxes' focus ring from being cut.
    expect(old.closest(".overflow-y-auto")?.className.split(" ")).toEqual(
      expect.arrayContaining(["-m-1", "p-1"]),
    );
    expect(old.getAttribute("aria-checked")).toBe("true");
    await user.click(old);
    // A bot Slack lost can be let go, not picked again.
    expect(old.hasAttribute("disabled")).toBe(true);
    await user.click(within(dialog).getByRole("checkbox", { name: "review" }));
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await screen.findByText("허용한 봇을 저장했습니다.");
    const saved = api.calls.find(
      (call) => call.method === "PUT" && call.path === `${PATH}/slack/app/bots`,
    );
    expect(saved?.body).toEqual({
      add_user_ids: ["U0REVIEW"],
      remove_user_ids: ["U0OLD"],
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "허용할 봇 선택" }) === null,
      ).toBe(true),
    );
    const more = within(await rowDetails(user, basic));
    expect(more.getByText("review")).toBeDefined();
    expect(more.queryByText("Slack에서 사라짐") === null).toBe(true);
  });

  test("marks a saved bot of a large Slack as unchecked, says it still works, and adding its id again only ticks it", async () => {
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app/bots`]: () =>
        json(200, {
          items: [
            {
              user_id: "U0FAR",
              name: null,
              state: "unverified",
              allowed: true,
            },
          ],
          truncated: true,
        }),
    });
    const user = await setupUser();
    const basic = await settingRow("허용한 봇");
    await within(basic).findByText("경고");
    const more = await rowDetails(user, basic);
    within(more).getByText("확인 안 됨");
    within(more).getByText(
      "Slack 워크스페이스가 커서 '확인 안 됨' 봇은 지금 확인하지 못했습니다. 저장되어 있고 그대로 동작합니다.",
    );
    await user.keyboard("{Escape}");
    await user.click(within(basic).getByRole("button", { name: "변경" }));
    const dialog = await screen.findByRole("dialog", {
      name: "허용할 봇 선택",
    });
    const far = within(dialog).getByRole("checkbox", { name: /U0FAR/ });
    expect(far.hasAttribute("disabled")).toBe(false);
    await user.click(far);
    await user.type(
      within(dialog).getByLabelText("Slack 사용자 ID로 추가"),
      "U0FAR",
    );
    await user.click(within(dialog).getByRole("button", { name: "추가" }));
    expect(far.getAttribute("aria-checked")).toBe("true");
    expect(api.calls.some((call) => call.method === "PUT")).toBe(false);
  });

  test("keeps the bot picker open with Slack's refusal in words", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app/bots`]: () =>
        json(200, {
          items: [
            {
              user_id: "U0REVIEW",
              name: "review",
              state: "active",
              allowed: false,
            },
          ],
          truncated: false,
        }),
      [`PUT ${PATH}/slack/app/bots`]: () =>
        apiError(400, "BAD_REQUEST", "internal message", false, {
          reason_code: "slack_bot_unknown",
          user_ids: ["U0REVIEW"],
        }),
    });
    const user = await setupUser();
    const basic = await settingRow("허용한 봇");
    await within(basic).findByText("없음");
    await user.click(within(basic).getByRole("button", { name: "변경" }));
    const dialog = await screen.findByRole("dialog", {
      name: "허용할 봇 선택",
    });
    await user.click(within(dialog).getByRole("checkbox", { name: "review" }));
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await screen.findByText(
      "이 Slack 워크스페이스의 활성 봇이 아닙니다. 지워졌거나 비활성이 된 봇, 또는 사람 계정입니다.",
    );
    expect(document.body.textContent).not.toContain("internal message");
  });

  test("past a cut-short list, adds a bot by its Slack id and says why one is refused", async () => {
    const refusals = {
      U0NOTES: "slack_bot_own",
      U0WRITER: "slack_bot_werft_agent",
      U0FOREIGN: "slack_bot_other_team",
      U0DEAD: "slack_bot_unknown",
    } as const;
    let items: components["schemas"]["GetSlackAppBotsResponse"]["items"] = [
      { user_id: "U0REVIEW", name: "review", state: "active", allowed: true },
    ];
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app/bots`]: () =>
        json(200, { items, truncated: true }),
      [`PUT ${PATH}/slack/app/bots`]: async (request: Request) => {
        const [added = ""]: string[] = (await request.json()).add_user_ids;
        if (added in refusals) {
          return apiError(400, "BAD_REQUEST", "internal message", false, {
            reason_code: refusals[added as keyof typeof refusals],
            user_ids: [added],
          });
        }
        await held;
        items = [
          ...items,
          { user_id: added, name: "far", state: "active", allowed: true },
        ];
        return json(200, { items, truncated: true });
      },
    });
    const user = await setupUser();
    const basic = await settingRow("허용한 봇");
    await within(basic).findByText("1개");
    await user.click(within(basic).getByRole("button", { name: "변경" }));
    const dialog = await screen.findByRole("dialog", {
      name: "허용할 봇 선택",
    });
    expect(
      within(dialog).getByText(
        "워크스페이스가 커서 Slack 목록을 끝까지 읽지 못했습니다. 위에 없는 봇은 Slack 사용자 ID로 추가하세요. 추가하면 바로 저장됩니다.",
      ),
    ).toBeDefined();
    const field = within(dialog).getByLabelText("Slack 사용자 ID로 추가");
    const add = within(dialog).getByRole("button", { name: "추가" });

    await user.type(field, "not-an-id");
    await user.click(add);
    await screen.findByText("U 또는 W로 시작하는 Slack 사용자 ID를 넣으세요.");
    expect(
      api.calls.some(
        (call) => call.method === "PUT" && call.path.endsWith("/bots"),
      ),
    ).toBe(false);

    const words = {
      U0NOTES: "이 에이전트 자신의 봇은 고를 수 없습니다.",
      U0WRITER:
        "이 Werft에 있는 다른 에이전트의 봇입니다. 에이전트끼리는 Slack으로 부를 수 없습니다.",
      U0FOREIGN:
        "다른 Slack 워크스페이스의 봇입니다. Slack Connect로 들어온 봇은 고를 수 없습니다.",
      U0DEAD:
        "이 Slack 워크스페이스의 활성 봇이 아닙니다. 지워졌거나 비활성이 된 봇, 또는 사람 계정입니다.",
    };
    for (const [id, line] of Object.entries(words)) {
      await user.clear(field);
      await user.type(field, id);
      await user.click(add);
      await screen.findByText(line);
    }
    expect(document.body.textContent).not.toContain("internal message");

    await user.clear(field);
    await user.type(field, "U0FAR");
    await user.click(add);
    // Each answers the list, so a save waits for the add.
    const save = within(dialog).getByRole("button", { name: "저장" });
    await waitFor(() => expect(save.hasAttribute("disabled")).toBe(true));
    // Closed and opened again meanwhile, the picker still waits for it.
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "허용할 봇 선택" }) === null,
      ).toBe(true),
    );
    const edit = within(basic).getByRole("button", { name: "변경" });
    expect(edit.hasAttribute("disabled")).toBe(true);
    answer();
    await waitFor(() => expect(edit.hasAttribute("disabled")).toBe(false));
    await user.click(edit);
    const reopened = await screen.findByRole("dialog", {
      name: "허용할 봇 선택",
    });
    await screen.findByText("봇을 추가했습니다.");
    expect(
      within(reopened)
        .getByRole("button", { name: "저장" })
        .hasAttribute("disabled"),
    ).toBe(false);
    const last = api.calls.filter(
      (call) => call.method === "PUT" && call.path.endsWith("/bots"),
    );
    // Saved beside what was saved already.
    expect(last.at(-1)?.body).toEqual({ add_user_ids: ["U0FAR"] });
    const far = await within(reopened).findByRole("checkbox", { name: "far" });
    expect(far.getAttribute("aria-checked")).toBe("true");
    expect(
      (
        within(reopened).getByLabelText(
          "Slack 사용자 ID로 추가",
        ) as HTMLInputElement
      ).value,
    ).toBe("");
  });

  test("a member reads the bots to answer without a way to change them, and a failed read says so", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET ${PATH}/slack/app/bots`]: () =>
        apiError(409, "SLACK_NOT_INSTALLED", "internal message"),
    });
    const basic = await settingRow("허용한 봇");
    await waitFor(() =>
      expect(within(basic).getAllByText("—").length).toBeGreaterThan(0),
    );
    const change = within(basic).queryByRole("button", { name: "변경" });
    expect(change?.hasAttribute("disabled") ?? true).toBe(true);
    const under = basic.nextElementSibling as HTMLElement;
    expect(within(under).getByRole("alert")).toBeDefined();
    expect(document.body.textContent).not.toContain("internal message");
  });

  test("announces a failed channel connection in a toast", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [HOME_ROW] }),
      [`GET ${PATH}/slack/channels`]: () =>
        json(200, {
          items: [
            { id: "C123", name: "general", is_private: false, is_member: true },
          ],
          next_cursor: null,
          stale: false,
          truncated: false,
        }),
      [`PUT ${PATH}/slack-bindings`]: () =>
        apiError(409, "SLACK_NOT_INSTALLED", "internal message"),
    });
    const user = await setupUser();
    await screen.findByRole("navigation", { name: "목차" });
    await user.click(await screen.findByRole("button", { name: "채널 추가" }));
    await user.click(
      await screen.findByRole("button", { name: "#general 연결" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Slack 앱을 설치한 뒤 채널을 연결하세요.",
    );
    expect(document.querySelector("[data-slot=toast]") === null).toBe(true);
  });

  test("announces a copy made inside the open channel picker", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [HOME_ROW] }),
      [`GET ${PATH}/slack/channels`]: () =>
        json(200, {
          items: [
            {
              id: "C123",
              name: "general",
              is_private: true,
              is_member: false,
            },
          ],
          next_cursor: null,
          stale: false,
          truncated: false,
        }),
    });
    const user = await setupUser();
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async () => {} },
    });
    try {
      await screen.findByRole("navigation", { name: "목차" });
      await user.click(
        await screen.findByRole("button", { name: "채널 추가" }),
      );
      const dialog = screen.getByRole("dialog");
      await user.click(
        await within(dialog).findByRole("button", {
          name: "/invite 명령 복사",
        }),
      );
      await waitFor(() =>
        expect(document.querySelector("[data-slot=toast]")?.textContent).toBe(
          "복사됨",
        ),
      );
      // Mounted after the modal hid the page, so it is not hidden with it.
      const toast = document.querySelector("[data-slot=toast]") as HTMLElement;
      expect(
        (
          document.querySelector("nav[aria-label='목차']") as HTMLElement
        ).closest("[aria-hidden=true]") !== null,
      ).toBe(true);
      expect(toast.closest("[aria-hidden=true]") === null).toBe(true);
      expect(toast.getAttribute("aria-live")).toBe("polite");
      expect(dialog.contains(document.activeElement)).toBe(true);
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  for (const refused of [false, true]) {
    test(`copies the /invite line for a channel the bot has not joined${refused ? ", selecting it when the clipboard refuses" : ""}`, async () => {
      renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack-bindings`]: () =>
          json(200, {
            items: [
              HOME_ROW,
              {
                ...BINDING,
                surface_kind: "private_channel",
                home: false,
                membership: { state: "awaiting_invite", error: null },
              },
            ],
          }),
        [`GET ${PATH}/slack/channels`]: () =>
          json(200, {
            items: [
              {
                id: "C123",
                name: "general",
                is_private: true,
                is_member: false,
              },
            ],
            next_cursor: null,
            stale: false,
            truncated: false,
          }),
      });
      const user = await setupUser();
      // After setupUser, which installs a clipboard of its own.
      const copied: string[] = [];
      const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            if (refused) throw new Error("denied");
            copied.push(text);
          },
        },
      });
      try {
        await screen.findByRole("navigation", { name: "목차" });
        const list = await screen.findByRole("list", { name: "연결된 채널" });
        await user.click(
          await within(list).findByRole("button", {
            name: "/invite 명령 복사",
          }),
        );
        const toast = () =>
          document.querySelector("[data-slot=toast]")?.textContent;
        if (!refused) {
          expect(copied).toEqual(["/invite @billing"]);
          await waitFor(() => expect(toast()).toBe("복사됨"));
          return;
        }
        const field = (await within(list).findByRole("textbox", {
          name: "/invite 명령",
        })) as HTMLInputElement;
        expect(field.value).toBe("/invite @billing");
        await waitFor(() =>
          expect(document.activeElement === field).toBe(true),
        );
        expect([field.selectionStart, field.selectionEnd]).toEqual([
          0,
          field.value.length,
        ]);
        await waitFor(() =>
          expect(toast()).toBe(
            "클립보드에 복사하지 못했습니다. 선택된 명령을 직접 복사하세요.",
          ),
        );
      } finally {
        if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
        else Reflect.deleteProperty(navigator, "clipboard");
      }
    });
  }

  test("shows the agent's one app on one row: its ID, state and reinstall, and no address", async () => {
    renderAt(DETAIL, routes(APP, true));
    await screen.findByRole("navigation", { name: "목차" });
    const section = await screen.findByRole("region", {
      name: "앱",
    });
    const rows = within(section).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    const cells = within(rows[0] as HTMLElement);
    expect(cells.getByText("A123")).toBeDefined();
    expect(cells.getAllByText("연결됨")).toHaveLength(1);
    expect(section.textContent).not.toContain("https://events.test");
    const reinstall = cells.getByRole("button", { name: "다시 설치" });
    expect(
      document.getElementById(reinstall.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("권한이 바뀌었을 때 다시 설치합니다.");
    // The bot ID is the head's.
    expect(section.textContent?.includes("봇 ID")).toBe(false);
    expect(pageHead().textContent).toContain("봇 ID");
  });

  test("lists its sections in order, and says of the workspace's token only while it does not work, on its own title line", async () => {
    renderAt(DETAIL, routes(APP, true));
    await screen.findByRole("region", { name: "앱" });
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("heading", { level: 2 })
          .map((heading) => heading.textContent),
      ).toEqual(["채널", "기능", "앱", "최근 기록", "위험 구역"]),
    );
    expect(screen.queryByRole("region", { name: "앱 생성 토큰" })).toBeNull();
    cleanup();

    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, { ...appResponse(APP), config_token: "needs_reentry" }),
    });
    const token = await screen.findByRole("region", { name: "앱 생성 토큰" });
    expect(within(token).getByText("재등록 필요")).toBeDefined();
    // One token: its state, name and link are the section's own, not a row
    // in a box under it, and only this section says where it is registered.
    expect(within(token).queryByRole("list") === null).toBe(true);
    expect(pageHead().textContent).not.toContain("워크스페이스의 Slack 설정");
    expect(
      within(token)
        .getByRole("link", { name: "워크스페이스의 Slack 설정에서 관리" })
        .getAttribute("href"),
    ).toBe("/settings/workspace/integrations/slack");
  });

  for (const refused of [false, true]) {
    test(`copies the /invite line from the channels and keeps the app ID as a link${refused ? ", selecting it when the clipboard refuses" : ""}`, async () => {
      renderAt(DETAIL, routes(APP, true));
      const user = await setupUser();
      const copied: string[] = [];
      const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            if (refused) throw new Error("denied");
            copied.push(text);
          },
        },
      });
      try {
        // The section first; the table's scroller inside it shares the name.
        const [advanced] = (await screen.findAllByRole("region", {
          name: "채널",
        })) as [HTMLElement];
        const button = within(advanced).getByRole("button", {
          name: "/invite 명령 복사",
        });
        await user.click(button);
        await waitFor(() =>
          expect(document.querySelector("[data-slot=toast]")?.textContent).toBe(
            refused
              ? "클립보드에 복사하지 못했습니다. 명령 줄을 직접 선택해 복사하세요."
              : "복사됨",
          ),
        );
        expect(copied).toEqual(refused ? [] : ["/invite @billing"]);
        expect(within(advanced).getByText("채널에 초대")).toBeDefined();
        // A refused copy opens no field: the command just before the button
        // stays for the reader to select.
        expect(
          within(advanced).queryByRole("textbox", { name: "/invite 명령" }) ===
            null,
        ).toBe(true);
        const line = within(advanced).getByText("/invite @billing");
        expect(line.tagName).toBe("CODE");
        expect(button.closest("li")?.contains(line)).toBe(true);
        expect(document.activeElement === button).toBe(true);
        await user.click(screen.getByRole("button", { name: "Slack 앱 메뉴" }));
        const open = await screen.findByRole("menuitem", {
          name: "Slack에서 열기 (새 탭에서 열림)",
        });
        expect(open.getAttribute("href")).toBe(
          "https://api.slack.com/apps/A123",
        );
        expect(open.getAttribute("target")).toBe("_blank");
        expect(open.getAttribute("rel")).toBe("noopener noreferrer");
      } finally {
        if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
        else Reflect.deleteProperty(navigator, "clipboard");
      }
    });
  }

  test("creates the app before requesting installation", async () => {
    const server = agentServer();
    let app: typeof APP | null = null;
    const { api, left } = renderAt(DETAIL, {
      ...routes(),
      [`GET ${PATH}`]: () => {
        const detail = server.detail();
        return json(200, {
          ...detail,
          agent: {
            ...detail.agent,
            active_settings_id: `sha256:${"a".repeat(64)}`,
          },
        });
      },
      [`GET ${PATH}/slack/app`]: () => json(200, appResponse(app)),
      [`POST ${PATH}/slack/app`]: () => {
        app = APP;
        return json(200, { slack_app: APP, created: true, warnings: [] });
      },
      [`POST ${PATH}/slack/install/start`]: () =>
        json(200, {
          authorize_url: "https://slack.com/oauth/v2/authorize",
          expires_at: AT,
        }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "Slack 앱 만들고 설치" }),
    );
    await waitFor(() => expect(left).toHaveLength(1));
    expect(
      api.calls
        .filter((call) => call.method === "POST")
        .map((call) => call.path),
    ).toEqual([`${PATH}/slack/app`, `${PATH}/slack/install/start`]);
  });

  test("warns, with the settings, that Slack cannot start a session of a repository-only agent, and still offers to connect", async () => {
    renderAt(DETAIL, {
      ...routes(),
      [`GET ${PATH}/slack/app`]: () =>
        json(
          200,
          appResponse(null, [
            { code: "repository_required", settings_id: "sha256:rel-1" },
          ]),
        ),
    });
    expect(
      await screen.findByText("Slack에서는 세션을 시작할 수 없습니다"),
    ).toBeDefined();
    expect(document.body.textContent).toContain(
      "지금 설정(sha256:rel-1)으로는 Slack 세션이 시작되지 못합니다. 그 설정의 저장소가 카탈로그에서 빠졌거나",
    );
    expect(
      screen.getByRole("button", { name: "Slack 앱 만들고 설치" }),
    ).toBeDefined();
  });

  test("blocks creating the app without a config token and links an owner to the workspace Slack settings", async () => {
    const { api } = renderAt(DETAIL, {
      ...routes(),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, appResponse(null, [], "unset")),
    });
    const create = await screen.findByRole("button", {
      name: "Slack 앱 만들고 설치",
    });
    expect((create as HTMLButtonElement).disabled).toBe(true);
    const reason = screen.getByText(
      "워크스페이스에 App Configuration Token이 등록되지 않아 앱을 만들 수 없습니다.",
    );
    expect(create.getAttribute("aria-describedby")).toContain(
      reason.closest("[id]")?.id ?? "missing",
    );
    const link = screen.getByRole("link", {
      name: "워크스페이스의 Slack 설정에서 토큰 등록",
    });
    expect(link.getAttribute("href")).toBe(
      "/settings/workspace/integrations/slack",
    );
    expect(api.calls.some((call) => call.path.includes("config-token"))).toBe(
      false,
    );
  });

  test("asks a member to request the config token from an owner, with no settings link", async () => {
    renderAt(DETAIL, {
      ...routes(),
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...agentAdminReads(PATH, () => ({
        users: [
          {
            user_id: USER_ID,
            email: "owner@example.com",
            display_name: "Owner",
            created_by: USER_ID,
            created_at: "2026-10-11T00:00:00.000Z",
          },
        ],
        teams: [],
      })),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, appResponse(null, [], "needs_reentry")),
    });
    const create = await screen.findByRole("button", {
      name: "Slack 앱 만들고 설치",
    });
    expect((create as HTMLButtonElement).disabled).toBe(true);
    const reason = screen.getByText(
      "워크스페이스에 저장된 토큰을 사용할 수 없어 앱을 만들 수 없습니다.",
    ).parentElement;
    expect(reason?.textContent).toContain("오너에게 토큰 등록을 요청하세요.");
    expect(create.getAttribute("aria-describedby")).toBe(reason?.id ?? "");
    expect(
      screen.queryByRole("link", {
        name: "워크스페이스의 Slack 설정에서 토큰 등록",
      }),
    ).toBeNull();
  });

  test("a failed app read claims neither no app nor a missing token", async () => {
    let down = true;
    renderAt(DETAIL, {
      ...routes(),
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...agentAdminReads(PATH, () => ({
        users: [
          {
            user_id: USER_ID,
            email: "owner@example.com",
            display_name: "Owner",
            created_by: USER_ID,
            created_at: "2026-10-11T00:00:00.000Z",
          },
        ],
        teams: [],
      })),
      [`GET ${PATH}/slack/app`]: () =>
        down
          ? apiError(500, "INTERNAL_ERROR", "down")
          : json(200, appResponse(null)),
    });
    const user = await setupUser();
    const app = await screen.findByRole("region", {
      name: "앱",
    });
    await within(app).findByText("불러오지 못했습니다");
    expect(
      within(app).queryByText("이 에이전트의 Slack 앱이 아직 없습니다."),
    ).toBeNull();
    expect(
      within(app).queryByRole("button", { name: "Slack 앱 만들고 설치" }),
    ).toBeNull();
    // The token's state is unknown, so nobody is told to register one.
    expect(screen.queryByRole("region", { name: "앱 생성 토큰" })).toBeNull();
    down = false;
    await user.click(within(app).getByRole("button", { name: "새로고침" }));
    await within(app).findByText("이 에이전트의 Slack 앱이 아직 없습니다.");
  });

  test("does not block installing an app that already exists when the token is unset", async () => {
    renderAt(DETAIL, {
      ...routes(),
      [`GET ${PATH}/slack/app`]: () => json(200, appResponse(APP, [], "unset")),
    });
    const install = await screen.findByRole("button", {
      name: "Slack 앱 설치",
    });
    expect((install as HTMLButtonElement).disabled).toBe(false);
    // The token section says the token is missing; nothing says the app is blocked.
    expect(screen.queryByText(/앱을 만들 수 없습니다/)).toBeNull();
  });

  const subscribed = (
    events: components["schemas"]["GetSlackAppResponse"]["events"],
    eventUrl: string | null = `https://events.test/v1/slack/events/${AGENT_ID}`,
  ) => ({
    ...routes(APP, true),
    [`GET ${PATH}/slack/app`]: () =>
      json(200, { ...appResponse(APP), event_url: eventUrl, events }),
  });

  const SENT = `https://events.test/v1/slack/events/${AGENT_ID}`;
  const LOCK = "Request URL 확인 전에는 채널을 고를 수 없습니다";

  test("says once, in the channels, that Slack has not checked the sent URL and how to get it checked", async () => {
    renderAt(
      DETAIL,
      subscribed({ state: "pending", checked_at: AT, url: SENT }),
    );
    const channels = await screen.findByRole("region", {
      name: "채널",
    });
    const lock = await within(channels).findByRole("group", { name: LOCK });
    await screen.findByRole("button", { name: "다시 설치" });
    expect(lock.getAttribute("aria-describedby")).toBeTruthy();
    // The warning surface the status card's callout had.
    expect(lock.getAttribute("data-slot")).toBe("alert");
    expect(lock.getAttribute("data-variant")).toBe("amber");
    // What whoever installed it can do comes first.
    expect(lock.textContent).toContain(
      "먼저 Slack에서 이 앱을 열어 보세요. Slack이 이벤트를 하나라도 보내면 바로 확인되고",
    );
    // Slack need not check an unchanged URL again, so the banner does not
    // promise that a recheck gets it checked.
    expect(lock.textContent).toContain(
      "'다시 확인'은 지금 주소를 Slack에 다시 보낼 뿐이고, 주소가 그대로면 Slack은 다시 확인하지 않을 수 있습니다",
    );
    expect(lock.textContent).toContain(
      "그래도 그대로면 이 앱의 Slack 설정을 열 수 있는 사람이 Event Subscriptions에서 Verify(또는 Retry)를 눌러야 합니다",
    );
    expect(lock.textContent).toContain("저절로 사라집니다");
    // The card is the only notice: none in the head or above the sections.
    const above = screen.getByRole("region", { name: "Slack" });
    for (const place of [pageHead(), above]) {
      expect(place.textContent).not.toContain("Request URL");
      expect(within(place).queryByRole("alert")).toBeNull();
    }
    expect(screen.getAllByText(LOCK)).toHaveLength(1);
    expect(
      screen.getAllByRole("link", { name: /Event Subscriptions 열기/ }),
    ).toHaveLength(1);
    // The card rechecks itself; nothing sends the reader elsewhere to do it.
    expect(screen.queryByText(/다시 확인으로 이동/)).toBeNull();
    expect(within(lock).getAllByRole("button")).toHaveLength(1);
    within(lock).getByRole("button", { name: "다시 확인" });
    const link = within(lock).getByRole("link", {
      name: /Event Subscriptions 열기/,
    });
    expect(link.getAttribute("href")).toBe(
      "https://api.slack.com/apps/A123/event-subscriptions",
    );
    expect(link.getAttribute("target")).toBe("_blank");
  });

  for (const [name, events, eventUrl] of [
    [
      "once verified",
      { state: "verified", checked_at: AT, url: SENT },
      undefined,
    ],
    [
      "before a Request URL went to Slack",
      { state: "pending", checked_at: null, url: null },
      undefined,
    ],
    [
      "without an event URL",
      { state: "pending", checked_at: null, url: null },
      null,
    ],
  ] as const) {
    test(`shows no Verify request ${name}`, async () => {
      renderAt(DETAIL, subscribed(events, eventUrl));
      // The app table reads the same query, so the tab has it too.
      await screen.findByRole("button", { name: "다시 설치" });
      expect(document.body.textContent).not.toContain("Event Subscriptions");
      expect(screen.queryByText(LOCK)).toBeNull();
    });
  }

  for (const [state, text] of [
    ["pending", "이벤트 Request URL: 아직 보내지 않음"],
    ["failed", "이벤트 Request URL: 등록 실패"],
  ] as const) {
    test(`says of a Request URL not recorded and ${state}: ${text}`, async () => {
      renderAt(
        DETAIL,
        subscribed({ state, checked_at: null, url: null }, undefined),
      );
      const app = await screen.findByRole("region", { name: "앱" });
      expect(await within(app).findByText(text)).toBeDefined();
    });
  }

  test("reads an app verified before its Request URL was recorded as verified", async () => {
    renderAt(
      DETAIL,
      subscribed({ state: "verified", checked_at: AT, url: null }, undefined),
    );
    const app = await screen.findByRole("region", { name: "앱" });
    await within(app).findByText("A123");
    expect(app.textContent).not.toContain("아직 보내지 않음");
    expect(
      within(app).queryByRole("button", { name: "다시 확인" }) === null,
    ).toBe(true);
  });

  test("sends the Request URL again from the app section", async () => {
    let read: components["schemas"]["GetSlackAppResponse"]["events"] = {
      state: "pending",
      checked_at: AT,
      url: SENT,
    };
    const posts: string[] = [];
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, { ...appResponse(APP), event_url: SENT, events: read }),
      [`POST ${PATH}/slack/app/events/recheck`]: () => {
        posts.push("recheck");
        read = { state: "verified", checked_at: AT, url: SENT };
        return json(200, {
          ...appResponse(APP),
          event_url: SENT,
          events: read,
          reinstall_required: false,
        });
      },
    });
    const user = await setupUser();
    const app = await screen.findByRole("region", { name: "앱" });
    await within(app).findByText(/Slack 확인 대기/);
    // The hint answers Slack's check only when Slack sends one.
    expect(app.textContent).toContain(
      "다시 확인하면 앱 설정에 지금 주소를 다시 보냅니다. Slack이 확인 요청을 보내면 자동으로 답합니다.",
    );
    await user.click(within(app).getByRole("button", { name: "다시 확인" }));
    await screen.findByText("Slack이 Request URL을 확인했습니다.");
    // Nothing is left to say about the address once Slack has checked it.
    await waitFor(() =>
      expect(within(app).queryByText(/Slack 확인 대기/) === null).toBe(true),
    );
    expect(posts).toEqual(["recheck"]);
    await waitFor(() =>
      expect(screen.queryByText("Event Subscriptions 열기")).toBeNull(),
    );
  });

  test("says a recheck's outcome and failure in the app section, where its button is", async () => {
    let fail = true;
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, {
          ...appResponse(APP),
          event_url: SENT,
          events: { state: "pending", checked_at: AT, url: SENT },
        }),
      [`POST ${PATH}/slack/app/events/recheck`]: () =>
        fail
          ? apiError(409, "SLACK_APP_CREATING", "busy")
          : json(200, {
              ...appResponse(APP),
              event_url: SENT,
              events: { state: "pending", checked_at: AT, url: SENT },
              reinstall_required: false,
            }),
    });
    const user = await setupUser();
    const app = await screen.findByRole("region", { name: "앱" });
    const channels = screen.getByRole("region", { name: "채널" });
    const recheck = await within(app).findByRole("button", {
      name: "다시 확인",
    });
    await user.click(recheck);
    expect(await screen.findAllByRole("alert")).toHaveLength(1);
    fail = false;
    await user.click(recheck);
    const sent = await within(app).findByText(
      "Request URL을 Slack에 다시 보냈습니다. 주소가 그대로면 Slack은 다시 확인하지 않을 수 있습니다. 확인 대기가 이어지면 Slack에서 이 앱을 열어 보세요.",
    );
    await waitFor(() => expect(document.activeElement === sent).toBe(true));
    expect(channels.textContent).not.toContain("다시 보냈습니다");
  });

  test("says a reinstall is needed when the recheck's manifest adds permissions", async () => {
    const events = { state: "verified", checked_at: AT, url: SENT } as const;
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, { ...appResponse(APP), event_url: SENT, events }),
      [`POST ${PATH}/slack/app/events/recheck`]: () =>
        json(200, {
          ...appResponse(APP),
          event_url: SENT,
          events,
          reinstall_required: true,
        }),
    });
    const user = await setupUser();
    const app = await screen.findByRole("region", { name: "앱" });
    // A checked app has no line about its address: the menu asks again.
    await user.click(
      await within(app).findByRole("button", { name: "Slack 앱 메뉴" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "상태 다시 확인" }),
    );
    await within(app).findByText(
      "manifest를 Slack에 다시 보냈습니다. 앱에 새 권한이 더해져, 앱을 다시 설치해야 적용됩니다.",
    );
    expect(app.textContent).not.toContain("Request URL을 확인했습니다");
  });

  test("says in the app section that the app needs an update, why, and clears it with a recheck there", async () => {
    const events = { state: "verified", checked_at: AT, url: SENT } as const;
    let sync: components["schemas"]["GetSlackAppResponse"]["manifest_sync"] = {
      error: "config_token_inactive",
      checked_at: AT,
    };
    const posts: string[] = [];
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, {
          ...appResponse(APP),
          event_url: SENT,
          events,
          manifest_sync: sync,
        }),
      [`POST ${PATH}/slack/app/events/recheck`]: () => {
        posts.push("recheck");
        sync = { error: null, checked_at: AT };
        return json(200, {
          ...appResponse(APP),
          event_url: SENT,
          events,
          manifest_sync: sync,
          reinstall_required: false,
        });
      },
    });
    const user = await setupUser();
    const app = await screen.findByRole("region", {
      name: "앱",
    });
    await within(app).findByText("갱신 필요");
    within(app).getByText(
      "App Configuration Token이 활성 상태가 아니어서 Werft가 이 앱의 Slack 설정을 확인하거나 갱신하지 못했습니다. 새로 더해진 이벤트를 받지 못할 수 있습니다. 토큰을 다시 넣은 뒤 다시 확인을 누르세요.",
    );
    await user.click(within(app).getByRole("button", { name: "다시 확인" }));
    expect(posts).toEqual(["recheck"]);
    await waitFor(() =>
      expect(within(app).queryByText("갱신 필요")).toBeNull(),
    );
  });

  test("says nothing about an update when the manifest is current or the API is older", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, {
          ...appResponse(APP),
          manifest_sync: { error: null, checked_at: AT },
        }),
    });
    const app = await screen.findByRole("region", {
      name: "앱",
    });
    await within(app).findByText("A123");
    expect(within(app).queryByText("갱신 필요")).toBeNull();
  });

  const REACTIONS_OFF: components["schemas"]["GetSlackAppResponse"]["missing_features"] =
    [{ feature: "reactions", scopes: ["reactions:write"] }];

  for (const action of ["Slack에서 승인", "다시 설치"])
    test(`while a feature waits for a new approval, "${action}" starts the approval and comes back to this tab`, async () => {
      const { api, left } = renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack/app`]: () =>
          json(200, { ...appResponse(APP), missing_features: REACTIONS_OFF }),
        [`POST ${PATH}/slack/app/approval/start`]: () =>
          json(200, {
            authorize_url: "https://slack.com/oauth/v2/authorize",
            expires_at: AT,
          }),
      });
      const user = await setupUser();
      await screen.findByText(
        "승인하기 전에는 이 기능만 꺼져 있습니다: 부탁한 글에 상태 이모지 달기.",
      );
      expect(
        screen.getByRole("link", { name: "모든 앱 보기" }).getAttribute("href"),
      ).toBe("/agents/slack-approvals");
      await user.click(await screen.findByRole("button", { name: action }));
      await waitFor(() =>
        expect(left).toEqual(["https://slack.com/oauth/v2/authorize"]),
      );
      expect(
        api.calls.flatMap((call) =>
          call.method === "POST" ? [[call.path, call.body]] : [],
        ),
      ).toEqual([[`${PATH}/slack/app/approval/start`, { return_to: "agent" }]]);
    });

  for (const [when, installed, missing_features] of [
    ["once the install holds every scope", true, []],
    ["before the app is installed", false, REACTIONS_OFF],
  ] as const)
    test(`says nothing about an approval ${when}`, async () => {
      renderAt(DETAIL, {
        ...routes(APP, installed),
        [`GET ${PATH}/slack/app`]: () =>
          json(200, { ...appResponse(APP), missing_features }),
      });
      const app = await screen.findByRole("region", {
        name: "앱",
      });
      await within(app).findByText("A123");
      expect(screen.queryAllByText("승인 필요")).toHaveLength(0);
    });

  test("shows no approval or its button to someone who does not manage the agent", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...holding([]),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, {
          ...appResponse(APP),
          missing_features: REACTIONS_OFF,
        }),
    });
    await screen.findByRole("list", { name: "연결된 채널" });
    expect(screen.queryByText("승인 필요")).toBeNull();
    expect(screen.queryByRole("button", { name: "Slack에서 승인" })).toBeNull();
  });

  describe("[보안] the agent's search of public channels", () => {
    const SEARCH = `${PATH}/channel-search`;
    const shown = async (extra: Parameters<typeof renderAt>[1] = {}) => {
      const { api } = renderAt(DETAIL, { ...routes(APP, true), ...extra });
      const box = await screen.findByRole("region", {
        name: "기능",
      });
      const toggle = await within(box).findByRole("switch", {
        name: "공개 채널 검색",
      });
      return { api, box, toggle };
    };
    /** What the search row says, its window included. */
    const searchWords = async (box: HTMLElement) => {
      const row = within(box).getByText("공개 채널 검색").closest("li");
      const said = row?.textContent ?? "";
      if (!said.includes("자세히")) return said;
      const more = await rowDetails(await setupUser(), row as HTMLElement);
      return said + more.textContent;
    };

    test("turned off, it says turning it on takes one more approval of the app; on, it does not", async () => {
      const text = "켠 뒤에 앱을 한 번 더 승인해야 검색합니다.";
      for (const off of [true, false]) {
        const { box } = await shown({
          [`GET ${SEARCH}`]: () =>
            json(200, {
              channel_search_off: off,
              workspace_channel_search: true,
            }),
        });
        expect((await searchWords(box)).includes(text)).toBe(off);
        cleanup();
      }
    });

    test("one that could not be read says so, with no switch", async () => {
      renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${SEARCH}`]: () => apiError(500, "INTERNAL", "boom", true),
      });
      const box = await screen.findByRole("region", {
        name: "기능",
      });
      expect(
        await within(box).findByRole("button", { name: "다시 시도" }),
      ).toBeDefined();
      expect(
        within(box).queryByRole("switch", { name: "공개 채널 검색" }),
      ).toBeNull();
    });

    test("a workspace owner turns it off for this agent alone", async () => {
      const saving = Promise.withResolvers<void>();
      let off = false;
      const { api, toggle } = await shown({
        [`GET ${SEARCH}`]: () =>
          json(200, {
            channel_search_off: off,
            workspace_channel_search: true,
          }),
        [`PUT ${SEARCH}`]: async (request: Request) => {
          off = ((await request.json()) as { channel_search_off: boolean })
            .channel_search_off;
          await saving.promise;
          return json(200, {
            channel_search_off: off,
            workspace_channel_search: true,
          });
        },
      });
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      const user = await setupUser();
      await user.click(toggle);
      await waitFor(() =>
        expect(toggle.getAttribute("aria-disabled")).toBe("true"),
      );
      saving.resolve();
      await screen.findByText(
        "이 에이전트는 이제 들어가 있는 채널만 읽습니다.",
      );
      expect(
        api.calls
          .filter((c) => c.method === "PUT")
          .map((c) => [c.path, c.body]),
      ).toEqual([[SEARCH, { channel_search_off: true }]]);
      await waitFor(() =>
        expect(toggle.getAttribute("aria-checked")).toBe("false"),
      );
    });

    test("while the workspace has it off it reads as off and cannot be turned on here", async () => {
      const { box, toggle } = await shown({
        [`GET ${SEARCH}`]: () =>
          json(200, {
            channel_search_off: false,
            workspace_channel_search: false,
          }),
      });
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      expect(toggle.hasAttribute("disabled")).toBe(true);
      expect(box.textContent).toContain(
        "워크스페이스 설정에서 꺼져 있어 이 에이전트도 들어간 채널만 읽습니다.",
      );
      const row = toggle.closest("li") as HTMLElement;
      expect(
        within(row)
          .getByRole("link", { name: "워크스페이스 설정" })
          .getAttribute("href"),
      ).toBe("/settings/workspace/integrations/slack#channel_search");
    });

    test("an app not approved for the search says it does not search yet, and another missing scope says nothing here", async () => {
      const missing = (scope: string) => ({
        [`GET ${PATH}/slack/app`]: () =>
          json(200, {
            ...appResponse(APP),
            reauthorization: { missing_scopes: [scope] },
          }),
      });
      const text = "Slack 앱에 검색 권한이 아직 없습니다.";
      const first = await shown(missing("search:read.public"));
      within(first.box).getByText("경고");
      expect(await searchWords(first.box)).toContain(text);
      cleanup();
      const other = await shown(missing("reactions:write"));
      expect(await searchWords(other.box)).not.toContain(text);
    });

    test("one who manages the agent but not the workspace reads it with no working switch", async () => {
      const { toggle } = await shown({
        "GET /v1/auth/me": () => json(200, memberMe()),
      });
      expect(toggle.hasAttribute("disabled")).toBe(true);
      const why = (toggle.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent);
      expect(why.join(" ")).toContain("워크스페이스 오너만 바꿉니다.");
      expect(
        screen.queryByRole("link", { name: "워크스페이스 설정" }),
      ).toBeNull();
    });
  });

  test("locks picking the home until Slack checks the Request URL", async () => {
    let read: components["schemas"]["GetSlackAppResponse"]["events"] = {
      state: "pending",
      checked_at: AT,
      url: SENT,
    };
    const posts: string[] = [];
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, { ...appResponse(APP), event_url: SENT, events: read }),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [] }),
      [`POST ${PATH}/slack/app/events/recheck`]: () => {
        posts.push("recheck");
        read = { state: "verified", checked_at: AT, url: SENT };
        return json(200, {
          ...appResponse(APP),
          event_url: SENT,
          events: read,
          reinstall_required: false,
        });
      },
    });
    const user = await setupUser();
    const channels = await screen.findByRole("region", {
      name: "홈 채널 지정",
    });
    const lock = await within(channels).findByRole("group", {
      name: LOCK,
    });
    // Nothing to pick with until Slack checks.
    expect(within(channels).queryByText("홈 채널 고르기")).toBeNull();
    expect(lock.closest("[inert]")).toBeNull();
    expect(within(channels).queryByRole("alert")).toBeNull();
    expect(screen.getAllByText(LOCK)).toHaveLength(1);
    // Slack's own page is the second way, beside the card's Recheck.
    const open = within(lock).getByRole("link", {
      name: /Event Subscriptions 열기/,
    });
    expect(open.getAttribute("href")).toBe(
      "https://api.slack.com/apps/A123/event-subscriptions",
    );
    expect(open.getAttribute("target")).toBe("_blank");
    expect(open.getAttribute("rel")?.split(" ").sort()).toEqual([
      "noopener",
      "noreferrer",
    ]);
    const recheck = within(lock).getByRole("button", { name: "다시 확인" });
    expect(recheck.closest("[inert]")).toBeNull();
    await user.click(recheck);
    expect(posts).toEqual(["recheck"]);
    await waitFor(() =>
      expect(within(channels).queryByRole("group")).toBeNull(),
    );
    // Said where it was asked, after the lock has gone.
    const done = await within(channels).findByText(
      "Slack이 Request URL을 확인했습니다.",
    );
    await waitFor(() => expect(document.activeElement === done).toBe(true));
    expect(
      screen.getByRole("region", { name: "앱" }).textContent,
    ).not.toContain("확인했습니다");
    const pick = await within(channels).findByText("홈 채널 고르기");
    expect(pick.closest("[inert]")).toBeNull();
  });

  test("the notice's Recheck is the app section's: one request, both wait, its failure stays in the notice", async () => {
    let release!: () => void;
    let fail = true;
    renderAt(DETAIL, {
      ...subscribed({ state: "pending", checked_at: AT, url: SENT }),
      [`POST ${PATH}/slack/app/events/recheck`]: async () => {
        if (fail) return apiError(409, "SLACK_APP_CREATING", "busy");
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return json(200, {
          ...appResponse(APP),
          event_url: SENT,
          events: { state: "pending", checked_at: AT, url: SENT },
          reinstall_required: false,
        });
      },
    });
    const user = await setupUser();
    const channels = await screen.findByRole("region", {
      name: "채널",
    });
    const lock = await within(channels).findByRole("group", { name: LOCK });
    const app = screen.getByRole("region", { name: "앱" });
    await user.click(within(lock).getByRole("button", { name: "다시 확인" }));
    expect(await screen.findAllByRole("alert")).toHaveLength(1);
    fail = false;
    await user.click(within(lock).getByRole("button", { name: "다시 확인" }));
    // Pending: the notice's button says so, and neither can send again.
    const working = await within(lock).findByRole("button", {
      name: "준비 중…",
    });
    expect(working.getAttribute("aria-disabled")).toBe("true");
    expect(
      (
        within(app).getByRole("button", {
          name: "다시 확인",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(within(lock).queryByRole("alert")).toBeNull();
    release();
    const sent = await within(channels).findByText(
      "Request URL을 Slack에 다시 보냈습니다. 주소가 그대로면 Slack은 다시 확인하지 않을 수 있습니다. 확인 대기가 이어지면 Slack에서 이 앱을 열어 보세요.",
    );
    await waitFor(() => expect(document.activeElement === sent).toBe(true));
    expect(app.textContent).not.toContain("다시 보냈습니다");
  });

  test("keeps the lock's way out when the app has no event URL", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, {
          ...appResponse(APP),
          event_url: null,
          events: { state: "pending", checked_at: AT, url: SENT },
        }),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [] }),
    });
    const lock = await within(
      await screen.findByRole("region", { name: "홈 채널 지정" }),
    ).findByRole("group", {
      name: LOCK,
    });
    // Without an address there is nothing to send again, here or in the app.
    expect(screen.queryAllByRole("button", { name: "다시 확인" })).toHaveLength(
      0,
    );
    expect(within(lock).queryByRole("button")).toBeNull();
    expect(lock.textContent).not.toContain("다시 확인");
    expect(
      within(lock)
        .getByRole("link", { name: /Event Subscriptions 열기/ })
        .getAttribute("href"),
    ).toBe("https://api.slack.com/apps/A123/event-subscriptions");
  });

  test("gives a member who reads the app but does not manage the agent the notice too, without the jump to Recheck", async () => {
    renderAt(DETAIL, {
      ...subscribed({ state: "pending", checked_at: AT, url: SENT }),
      "GET /v1/auth/me": () => json(200, memberMe()),
      // Outside the managing team: its members manage the agent.
      ...holding([]),
    });
    const channels = await screen.findByRole("region", {
      name: "채널",
    });
    const lock = await within(channels).findByRole("group", { name: LOCK });
    expect(screen.queryByRole("region", { name: "앱" }) === null).toBe(true);
    expect(within(lock).queryByRole("button")).toBeNull();
    expect(lock.textContent).not.toContain("다시 확인");
    expect(
      within(lock)
        .getByRole("link", { name: /Event Subscriptions 열기/ })
        .getAttribute("href"),
    ).toBe("https://api.slack.com/apps/A123/event-subscriptions");
  });

  test("asks Slack's answer again while the notice shows, drops it without a refresh, then stops asking", async () => {
    let read: components["schemas"]["GetSlackAppResponse"]["events"] = {
      state: "pending",
      checked_at: AT,
      url: SENT,
    };
    const { services } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, { ...appResponse(APP), event_url: SENT, events: read }),
    });
    await screen.findByText(LOCK);
    const appQuery = () => {
      const found = services.queryClient
        .getQueryCache()
        .findAll()
        .find(
          (query) =>
            query.queryKey.at(-2) === "slack" &&
            query.queryKey.at(-1) === "app",
        );
      if (!found) throw new Error("no Slack app query");
      return found;
    };
    const intervals = () => {
      const query = appQuery();
      return query.observers.map((observer) => {
        const every = observer.options.refetchInterval;
        return typeof every === "function" ? every(query as never) : every;
      });
    };
    expect(intervals()).not.toHaveLength(0);
    expect(new Set(intervals())).toEqual(new Set([UNVERIFIED_POLL_MS]));
    // Slack's check lands in the next read: the notice goes, no reload.
    read = { state: "verified", checked_at: AT, url: SENT };
    await act(async () => {
      await appQuery().fetch();
      // The query tells its observers on a zero timer of its own, set before
      // fetch() resolves: one more lets it run inside act.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByText(LOCK) === null).toBe(true);
    expect(new Set(intervals())).toEqual(new Set([false]));
  });

  test("locks the connected channels too while Slack has not checked", async () => {
    const { services } = renderAt(
      DETAIL,
      subscribed({ state: "pending", checked_at: AT, url: SENT }),
    );
    const channels = await screen.findByRole("region", {
      name: "채널",
    });
    await within(channels).findByRole("group", {
      name: LOCK,
    });
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    // Not rendered at all: a hidden list would still hold its height.
    expect(
      within(channels).queryByRole("switch", { hidden: true }) === null,
    ).toBe(true);
    expect(
      within(channels).queryByRole("button", { name: "채널 추가" }),
    ).toBeNull();
    // The way out is never locked.
    expect(
      within(screen.getByRole("region", { name: "앱" }))
        .getByRole("button", { name: "다시 확인" })
        .closest("[inert]"),
    ).toBeNull();
  });

  test("leaves the channels open once Slack checked the Request URL", async () => {
    renderAt(
      DETAIL,
      subscribed({ state: "verified", checked_at: AT, url: SENT }),
    );
    const [channels] = (await screen.findAllByRole("region", {
      name: "채널",
    })) as [HTMLElement];
    await screen.findByRole("button", { name: "다시 설치" });
    const add = await within(channels).findByRole("button", {
      name: "채널 추가",
    });
    expect(add.closest("[inert]")).toBeNull();
    expect(within(channels).queryByRole("group")).toBeNull();
  });

  test("keeps focus in the channels when Slack's check lands while the lock's link holds it", async () => {
    let read: components["schemas"]["GetSlackAppResponse"]["events"] = {
      state: "pending",
      checked_at: AT,
      url: SENT,
    };
    const { services } = renderAt(DETAIL, {
      ...subscribed(read),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, { ...appResponse(APP), event_url: SENT, events: read }),
    });
    const channels = await screen.findByRole("region", {
      name: "채널",
    });
    const lock = await within(channels).findByRole("group", {
      name: LOCK,
    });
    const open = within(lock).getByRole("link", {
      name: /Event Subscriptions 열기/,
    });
    act(() => open.focus());
    expect(document.activeElement === open).toBe(true);
    read = { state: "verified", checked_at: AT, url: SENT };
    const appQuery = services.queryClient
      .getQueryCache()
      .findAll()
      .find(
        (query) =>
          query.queryKey.at(-2) === "slack" && query.queryKey.at(-1) === "app",
      );
    if (!appQuery) throw new Error("no Slack app query");
    await act(() => appQuery.fetch());
    await within(channels).findByRole("switch", { name: /사용/ });
    expect(within(channels).queryByRole("group")).toBeNull();
    expect(document.activeElement === channels).toBe(true);
  });

  test("says when the active settings' connection cannot run them", async () => {
    renderAt(DETAIL, {
      ...routes(),
      [`GET ${PATH}/slack/app`]: () =>
        json(
          200,
          appResponse(null, [
            { code: "settings_unavailable", settings_id: "sha256:rel-1" },
          ]),
        ),
    });
    expect(
      await screen.findByText("Slack에서는 세션을 시작할 수 없습니다"),
    ).toBeDefined();
    expect(document.body.textContent).toContain(
      "지금 설정(sha256:rel-1)의 모델 연결이 꺼졌거나, 그 모델이 연결의 모델 목록에서 빠졌습니다.",
    );
  });

  test("says when no settings are active", async () => {
    renderAt(DETAIL, {
      ...routes(),
      [`GET ${PATH}/slack/app`]: () =>
        json(200, appResponse(null, [{ code: "no_active_settings" }])),
    });
    expect(await screen.findByText("지금 설정이 없습니다")).toBeDefined();
  });

  test("shows no repository warning when the settings have no warning", async () => {
    renderAt(DETAIL, routes(APP, true));
    await screen.findByRole("button", { name: "다시 설치" });
    expect(document.body.textContent).not.toContain(
      "Slack에서는 세션을 시작할 수 없습니다",
    );
  });

  test("revokes an identity after confirmation and focuses the result", async () => {
    let installed = true;
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/identities`]: () =>
        json(200, { items: installed ? [IDENTITY] : [] }),
      [`DELETE ${PATH}/identities/${ID}`]: () => {
        installed = false;
        return json(200, {
          agent_identity: { ...IDENTITY, status: "revoked", revoked_at: AT },
          receipt_id: ID,
        });
      },
    });
    const user = await setupUser();
    await screen.findByRole("navigation", { name: "목차" });
    const revoke = await screen.findByRole("button", {
      name: "Slack 연결 해제",
    });
    expect(revoke.textContent).toBe("연결 해제");
    await user.click(revoke);
    const dialog = within(await screen.findByRole("dialog"));
    expect(
      dialog
        .getByText(
          "채널 연결도 모두 해지되고, Slack의 글을 더 받지 않습니다. 앱은 남지만, 다시 설치하면 채널을 새로 연결해야 합니다.",
        )
        .closest("details"),
    ).toBeNull();
    await user.click(dialog.getByRole("button", { name: "연결 해제" }));
    const result = await screen.findByText("Slack 연결을 해제했습니다.");
    await waitFor(() => expect(document.activeElement === result).toBe(true));
    // No active bot is left to invite into a channel.
    await waitFor(() => expect(screen.queryByText("채널에 초대")).toBeNull());
    // The side list's app link still lands on a section of that name.
    const nav = screen.getByRole("navigation", { name: "목차" });
    const link = within(nav).getByRole("link", {
      name: "앱",
    });
    expect(
      screen.getByRole("group", { name: "앱" }).id ===
        link.getAttribute("href")?.slice(1),
    ).toBe(true);
    expect(
      api.calls.some(
        (call) =>
          call.method === "DELETE" && call.path.endsWith(`/identities/${ID}`),
      ),
    ).toBe(true);
  });

  for (const [configured, label] of [
    [false, "설치 대기"],
    [true, "재설치 필요"],
  ] as const) {
    test(`shows ${label} in the status row after a revoke with bot token configured=${configured}`, async () => {
      const app = {
        ...APP,
        secrets: {
          ...APP.secrets,
          slack_bot_token: { ...APP.secrets.slack_bot_token, configured },
        },
      };
      let installed = true;
      renderAt(DETAIL, {
        ...routes(app, true),
        [`GET ${PATH}/identities`]: () =>
          json(200, { items: installed ? [IDENTITY] : [] }),
        [`DELETE ${PATH}/identities/${ID}`]: () => {
          installed = false;
          return json(200, {
            agent_identity: { ...IDENTITY, status: "revoked", revoked_at: AT },
            receipt_id: ID,
          });
        },
      });
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: "Slack 연결 해제" }),
      );
      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "연결 해제",
        }),
      );
      await screen.findByText("Slack 연결을 해제했습니다.");
      await waitFor(() => expect(pageHead().textContent).toContain(label));
    });
  }

  test("the status row's one-to-one setting opens the General page, which holds it", async () => {
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, {
          items: [
            HOME_ROW,
            {
              ...BINDING,
              external_surface_id: null,
              surface_kind: "dm",
              home: false,
              mode: "on",
            },
          ],
        }),
    });
    const user = await setupUser();
    const status = await slackHead();
    await user.click(
      await within(status).findByRole("link", { name: "개인 대화 켬" }),
    );
    await waitFor(() => expect(agentMenu(screen).open()).toBe("일반"));
    expect(
      await screen.findByRole("switch", { name: "개인 대화" }),
    ).toBeDefined();
    expect(api.calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  test("merges overlapping channel pages by ID", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/channels`]: (request: Request) => {
        const next = new URL(request.url).searchParams.has("cursor");
        const one = {
          id: "C1",
          name: "one",
          is_private: false,
          is_member: true,
        };
        return json(200, {
          items: next ? [one, { ...one, id: "C2", name: "two" }] : [one],
          next_cursor: next ? null : "page2",
          stale: false,
          truncated: false,
        });
      },
    });
    const user = await setupUser();
    await screen.findByRole("navigation", { name: "목차" });
    await user.click(await screen.findByRole("button", { name: "채널 추가" }));
    await user.click(await screen.findByRole("button", { name: "더 보기" }));
    await screen.findByText("#two");
    expect(screen.getAllByText("#one")).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: /#(one|two) 연결/ }),
    ).toHaveLength(2);
  });

  test("a failed channel search in the picker is an alert that reads the channels again, apart from save errors", async () => {
    let down = true;
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/channels`]: () =>
        down
          ? apiError(500, "INTERNAL_ERROR", "down")
          : json(200, {
              items: [
                { id: "C9", name: "found", is_private: false, is_member: true },
              ],
              next_cursor: null,
              stale: false,
              truncated: false,
            }),
    });
    const user = await setupUser();
    await screen.findByRole("navigation", { name: "목차" });
    await user.click(await screen.findByRole("button", { name: "채널 추가" }));
    const dialog = await screen.findByRole("dialog");
    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-variant")).toBe("red");
    expect(alert.textContent).toContain("불러오지 못했습니다");
    const reads = (path: string) =>
      api.calls.filter((c) => c.method === "GET" && c.path === path).length;
    const bindingsBefore = reads(`${PATH}/slack-bindings`);
    const channelsBefore = reads(`${PATH}/slack/channels`);
    down = false;
    await user.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await within(dialog).findByText("#found");
    expect(within(dialog).queryByRole("alert") === null).toBe(true);
    expect(reads(`${PATH}/slack/channels`)).toBeGreaterThan(channelsBefore);
    expect(reads(`${PATH}/slack-bindings`)).toBe(bindingsBefore);
    expect(api.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("clears the previous result for consecutive saves and keeps focus during the request", async () => {
    let row = BINDING;
    let writes = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [row] }),
      [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
        writes += 1;
        if (writes === 2) await gate;
        if (writes === 3) return apiError(403, "FORBIDDEN", "internal");
        const body = await request.json();
        row = { ...row, mode: body.mode };
        return json(200, { slack_binding: row, receipt_id: ID });
      },
    });
    const user = await setupUser();
    await screen.findByRole("navigation", { name: "목차" });
    const toggle = await screen.findByRole("switch", {
      name: "채널 ID: C123에서 사용",
    });
    toggle.focus();
    await user.keyboard(" ");
    await screen.findByText("채널 사용 설정을 저장했습니다.");
    await user.keyboard(" ");
    try {
      await waitFor(() =>
        expect(
          screen.queryByText("채널 사용 설정을 저장했습니다.") === null,
        ).toBe(true),
      );
      expect(document.activeElement === toggle).toBe(true);
    } finally {
      release();
    }
    await screen.findByText("채널 사용 설정을 저장했습니다.");
    await user.keyboard(" ");
    await screen.findByRole("alert");
    expect(screen.queryByText("채널 사용 설정을 저장했습니다.")).toBeNull();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  for (const [label, app, installed, dot] of [
    ["만들기 전", null, false, "idle"],
    ["설치 대기", APP, false, "idle"],
    ["연결됨", APP, true, "done"],
    [
      "재설치 필요",
      {
        ...APP,
        secrets: {
          ...APP.secrets,
          slack_bot_token: { ...summary, configured: true },
        },
      },
      false,
      "wait",
    ],
  ] as const) {
    test(`shows ${label} from API state`, async () => {
      renderAt(DETAIL, routes(app, installed));
      expect((await screen.findAllByText(label)).length).toBeGreaterThan(0);
      // The head names the state in a word beside the title, with its dot.
      const card = pageHead();
      const dotOf = (state: HTMLElement) =>
        state
          .querySelector("[data-slot=status-dot]")
          ?.getAttribute("data-status");
      expect(dotOf(within(card).getByText(label))).toBe(dot);
      if (installed) expect(card.textContent).toContain("·");
      // The app's row reads its state from the same table.
      if (app) {
        const rows = within(screen.getByRole("region", { name: "앱" }))
          .getAllByText(label)
          .filter((node) => node.dataset.slot === "status-text");
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows) expect(dotOf(row)).toBe(dot);
      }
      // Before an install there are no channels to list, and too few sections
      // for a list of them.
      const nav = screen.queryByRole("navigation", { name: "목차" });
      expect(
        nav &&
          within(nav)
            .getAllByRole("link")
            .map((link) => link.textContent),
      ).toEqual(
        installed ? ["채널", "기능", "앱", "최근 기록", "위험 구역"] : null,
      );
      // The /invite hint belongs to the channel picker alone.
      expect(screen.queryByText(/비공개 채널은 \/invite/)).toBeNull();
      if (installed) {
        const user = await setupUser();
        await user.click(
          await screen.findByRole("button", { name: "채널 추가" }),
        );
        expect(
          within(screen.getByRole("dialog")).getByText(
            "공개 채널은 반응을 켜면 봇이 자동으로 참여합니다. 비공개 채널은 /invite로 봇을 초대하세요.",
          ),
        ).toBeDefined();
      }
    });
  }
  test("the overview tab reads where the agent is reached, none of this tab's settings", async () => {
    const { api } = renderAt(`/agents/${AGENT_ID}`, routes());
    await agentMenu(screen).ready();
    await waitFor(() =>
      expect(api.calls.some((call) => call.path.includes("/slack"))).toBe(true),
    );
    expect(
      api.calls.filter((call) =>
        /^\/v1\/agents\/[^/]+\/slack\/(app|notice|proactive|judgments)/.test(
          call.path,
        ),
      ),
    ).toEqual([]);
  });

  test("the overview says where the agent is connected, and says what it could not read", async () => {
    renderAt(`/agents/${AGENT_ID}`, {
      ...routes(APP, true),
      ...agentAdminReads(PATH, () => ({
        users: [],
        teams: [],
        managing_team: {
          team_id: ID,
          name: "플랫폼 팀",
          manager_names: ["Ada", "Grace"],
        },
      })),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, {
          items: [
            BINDING,
            {
              ...BINDING,
              id: crypto.randomUUID(),
              surface_kind: "dm",
              external_surface_id: null,
              home: false,
            },
          ],
        }),
      [`GET ${PATH}/github`]: () => apiError(500, "INTERNAL_ERROR", "boom"),
    });
    const list = await screen.findByRole("list", { name: "연결" });
    const lines = () =>
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent);
    await waitFor(() =>
      expect(lines()).toEqual([
        expect.stringMatching(/^Slack채널 1.*연결됨$/),
        "GitHub불러오지 못함",
      ]),
    );
    expect(
      within(list)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([
      `/agents/${AGENT_ID}?tab=slack`,
      `/agents/${AGENT_ID}?tab=github`,
    ]);
  });

  test("starts an existing app installation and leaves through app services", async () => {
    const { left, api } = renderAt(DETAIL, {
      ...routes(APP),
      [`POST ${PATH}/slack/install/start`]: () =>
        json(200, {
          authorize_url: "https://slack.com/oauth/v2/authorize",
          expires_at: AT,
        }),
    });
    const user = await setupUser();
    const button = await screen.findByRole("button", { name: "Slack 앱 설치" });
    button.focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(left).toEqual(["https://slack.com/oauth/v2/authorize"]),
    );
    expect(
      api.calls.some(
        (call) => call.method === "POST" && call.path === `${PATH}/slack/app`,
      ),
    ).toBe(false);
  });
  test("warns that another Slack user made the app and says Slack no longer has it when installing", async () => {
    const { left } = renderAt(DETAIL, {
      ...routes(APP),
      [`GET ${PATH}/slack/app`]: () =>
        json(
          200,
          appResponse(APP, [
            {
              code: "config_token_issuer_changed",
              previous_user_id: "U0MOCK",
              user_id: "U123",
            },
            { code: "no_active_settings" },
          ]),
        ),
      [`POST ${PATH}/slack/install/start`]: () =>
        apiError(409, "SLACK_APP_GONE", "internal description"),
    });
    expect(
      await screen.findByText("다른 Slack 사용자가 만든 앱입니다"),
    ).toBeDefined();
    expect(document.body.textContent).toContain(
      "앱을 만든 Slack 사용자(U0MOCK)와 지금 App Configuration Token의 사용자(U123)가 다릅니다.",
    );
    expect(screen.getByText("지금 설정이 없습니다")).toBeDefined();
    const user = await setupUser();
    const button = screen.getByRole("button", { name: "Slack 앱 설치" });
    button.focus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByText(
        "Slack에 이 앱이 더 이상 없습니다. 위험 구역에서 앱을 삭제한 뒤 다시 설치하면 새 앱이 만들어집니다.",
      ),
    ).toBeDefined();
    expect(left).toEqual([]);
    expect(document.body.textContent).not.toContain("internal description");
  });
  test("shows 403 and withholds installation", async () => {
    renderAt(DETAIL, {
      ...routes(),
      [`GET ${PATH}/slack/app`]: () =>
        apiError(403, "FORBIDDEN", "internal description"),
    });
    expect(await screen.findByText("오류")).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Slack 앱 만들고 설치" }),
    ).toBeNull();
    expect(document.body.textContent).not.toContain("internal description");
  });
  const REFUSED_APP_READS: {
    name: string;
    error: Parameters<typeof apiError>;
    lang?: "en" | "ja";
    text: string;
    absent: string[];
  }[] = [
    {
      name: "names the missing secret store as the workspace Slack screen does",
      error: [503, "BACKEND_UNAVAILABLE", "secret store off", false, STORE_OFF],
      text: "비밀 저장소를 사용할 수 없습니다. 운영자에게 저장소 설정을 확인해 달라고 요청하세요.",
      absent: ["서버가 응답하지 않습니다"],
    },
    {
      name: "names the missing secret store in English too",
      error: [503, "BACKEND_UNAVAILABLE", "secret store off", false, STORE_OFF],
      lang: "en",
      text: "The secret store is unavailable. Ask the server's operator to check its configuration.",
      absent: [],
    },
    {
      name: "names Slack's refusal, not the secret store, when Slack refused the call",
      error: [
        503,
        "BACKEND_UNAVAILABLE",
        "Slack refused apps.manifest.create: invalid_manifest",
        false,
        { reason_code: "slack_refused", slack_error: "invalid_manifest" },
      ],
      text: "Slack이 요청을 거절했습니다(코드: invalid_manifest). 코드를 오너에게 알려 주세요.",
      absent: ["비밀 저장소"],
    },
    {
      name: "names the unset console address in English",
      error: [
        503,
        "BACKEND_UNAVAILABLE",
        "not configured",
        false,
        { reason_code: "console_origin_unset" },
      ],
      lang: "en",
      text: "The console's public address (CONSOLE_ORIGIN) is not set, so no Slack app can be created. Ask an owner to configure it.",
      absent: [],
    },
    {
      name: "names the unset events address and both settings that fix it",
      error: [
        503,
        "BACKEND_UNAVAILABLE",
        "no events address",
        false,
        { reason_code: "events_url_unset" },
      ],
      text: "Slack이 이벤트를 보낼 https 주소를 알 수 없습니다. 운영자에게 CONSOLE_ORIGIN 설정을 요청하거나, 이벤트를 콘솔과 따로 받으면 오너가 워크스페이스 설정 > 연결 > Slack의 '수신 주소'를 적으세요.",
      absent: [],
    },
    {
      name: "shows the code of an unknown reason instead of try-again or the secret store",
      error: [
        503,
        "BACKEND_UNAVAILABLE",
        "new cause",
        false,
        { reason_code: "something_new" },
      ],
      text: "요청을 처리하지 못했습니다. 다시 시도해도 같을 수 있습니다(코드: something_new). 코드를 오너에게 알려 주세요.",
      absent: ["비밀 저장소", "잠시 뒤 다시 시도"],
    },
    {
      name: "tells to start the install again when Slack did not answer the install",
      error: [
        503,
        "BACKEND_UNAVAILABLE",
        "Slack did not answer",
        false,
        {
          reason_code: "slack_no_answer",
          slack_method: "oauth.v2.access",
          failure: "timeout",
        },
      ],
      text: "Slack이 응답하지 않아 설치를 끝내지 못했습니다. Slack 화면에서 설치를 처음부터 다시 시작하세요.",
      absent: ["코드:"],
    },
    {
      name: "keeps the try-again text for a retryable 503 even when it names an unknown reason",
      error: [
        503,
        "BACKEND_UNAVAILABLE",
        "busy",
        true,
        { reason_code: "something_new" },
      ],
      text: "서버가 응답하지 않습니다 — 잠시 뒤 다시 시도하세요.",
      absent: ["something_new"],
    },
    {
      name: "shows the error code when a non-retryable 503 names no reason",
      error: [503, "BACKEND_UNAVAILABLE", "unavailable"],
      text: "요청을 처리하지 못했습니다. 다시 시도해도 같을 수 있습니다(코드: BACKEND_UNAVAILABLE). 코드를 오너에게 알려 주세요.",
      absent: ["비밀 저장소"],
    },
    {
      name: "names the unset events address in Japanese",
      error: [
        503,
        "BACKEND_UNAVAILABLE",
        "no events address",
        false,
        { reason_code: "events_url_unset" },
      ],
      lang: "ja",
      text: "Slack がイベントを送る https アドレスが分かりません。運用者に CONSOLE_ORIGIN の設定を依頼するか、イベントをコンソールと別に受ける場合はワークスペースオーナーが ワークスペース設定 > 接続 > Slack の「受信アドレス」を入力してください。",
      absent: [],
    },
    {
      name: "keeps the try-again text for a 503 a retry can clear",
      error: [503, "BACKEND_UNAVAILABLE", "busy", true],
      text: "서버가 응답하지 않습니다 — 잠시 뒤 다시 시도하세요.",
      absent: ["비밀 저장소"],
    },
  ];
  test.each([true, false])(
    "names the key service that opens stored credentials, not a code (retryable: %p)",
    async (retryable) => {
      renderAt(DETAIL, {
        ...routes(),
        [`GET ${PATH}/slack/app`]: () => keyServiceError(retryable),
      });
      expect(await screen.findByText(KEY_SERVICE_SAID)).toBeDefined();
      expect(document.body.textContent).not.toContain("코드:");
    },
  );
  test("the refused app reads are eleven rows", () => {
    expect(REFUSED_APP_READS).toHaveLength(11);
  });
  test.each(REFUSED_APP_READS)(
    "$name",
    async ({ error, lang, text, absent }) => {
      renderAt(
        DETAIL,
        {
          ...routes(),
          [`GET ${PATH}/slack/app`]: () => apiError(...error),
        },
        lang,
      );
      expect(await screen.findByText(text)).toBeDefined();
      for (const gone of absent) {
        expect(document.body.textContent).not.toContain(gone);
      }
    },
  );
  test("switching a channel off with the keyboard names no other setting", async () => {
    let row = BINDING;
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [row] }),
      [`GET ${PATH}/slack/channels`]: () =>
        json(200, {
          items: [
            { id: "C123", name: "general", is_private: false, is_member: true },
          ],
          next_cursor: null,
          stale: false,
          truncated: false,
        }),
      [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
        const body = await request.json();
        row = { ...row, mode: body.mode };
        return json(200, { slack_binding: row, receipt_id: ID });
      },
    });
    const user = await setupUser();
    await screen.findByRole("navigation", { name: "목차" });
    const toggle = await screen.findByRole("switch", {
      name: "#general에서 사용",
    });
    toggle.focus();
    await user.keyboard(" ");
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      channel_id: "C123",
      mode: "off",
    });
    expect(
      await screen.findByText("채널 사용 설정을 저장했습니다."),
    ).toBeDefined();
  });
  test("debounces a search and passes the page cursor with the same query", async () => {
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/channels`]: (request: Request) => {
        const url = new URL(request.url);
        const q = url.searchParams.get("q");
        return json(200, {
          items: [
            {
              id: url.searchParams.has("cursor") ? "C2" : "C1",
              name: q || "general",
              is_private: true,
              is_member: true,
            },
          ],
          next_cursor:
            q === "dev" && !url.searchParams.has("cursor") ? "page2" : null,
          stale: false,
          truncated: false,
        });
      },
    });
    const user = await setupUser();
    await screen.findByRole("navigation", { name: "목차" });
    await user.click(await screen.findByRole("button", { name: "채널 추가" }));
    await user.type(await screen.findByLabelText("채널 찾기"), "dev");
    await user.click(await screen.findByRole("button", { name: "더 보기" }));
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.search.includes("cursor=page2")),
      ).toBe(true),
    );
    const searches = api.calls.filter((call) =>
      call.path.includes("/slack/channels"),
    );
    expect(
      searches.filter((call) => call.search.includes("q=dev")).length,
    ).toBe(2);
    expect(
      searches.some((call) => /q=d(&|$)|q=de(&|$)/.test(call.search)),
    ).toBe(false);
  });
  test("requires confirmation before deleting an app", async () => {
    let app: typeof APP | null = APP;
    const { api } = renderAt(DETAIL, {
      ...routes(APP),
      [`GET ${PATH}/slack/app`]: () => json(200, appResponse(app)),
      [`DELETE /v1/workspaces/${WORKSPACE_ID}/slack/apps/${ID}`]: () => {
        app = null;
        return json(200, {
          slack_app: { ...APP, state: "deleted" },
          slack_cleanup: null,
        });
      },
    });
    const user = await setupUser();
    const remove = await screen.findByRole("button", { name: "Slack 앱 삭제" });
    expect(remove.textContent).toBe("삭제");
    await user.click(remove);
    expect(api.calls.some((call) => call.method === "DELETE")).toBe(false);
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "앱 삭제",
      }),
    );
    expect(await screen.findByText("Slack 앱을 삭제했습니다.")).toBeDefined();
    expect(
      await within(screen.getByRole("region", { name: "앱" })).findByText(
        "이 에이전트의 Slack 앱이 아직 없습니다.",
      ),
    ).toBeDefined();
  });

  test.each([
    [
      "that Werft goes on while it tries again",
      true,
      "Slack 앱을 삭제했습니다. Slack이 아직 답하지 않아, Slack 쪽 정리는 Werft가 이어서 다시 시도합니다.",
    ],
    [
      "to delete the app in Slack once it does not",
      false,
      "Werft에서는 Slack 앱을 삭제했지만 Slack 쪽 정리에 실패했습니다. Slack 앱 관리 화면(api.slack.com/apps)에서 앱을 지워 주세요.",
    ],
  ])("Slack's cleanup failed: tells %s", async (_name, retrying, notice) => {
    let app: typeof APP | null = APP;
    renderAt(DETAIL, {
      ...routes(APP),
      [`GET ${PATH}/slack/app`]: () => json(200, appResponse(app)),
      [`DELETE /v1/workspaces/${WORKSPACE_ID}/slack/apps/${ID}`]: () => {
        app = null;
        return json(200, {
          slack_app: { ...APP, state: "deleted" },
          slack_cleanup: {
            outcome: "failed",
            failed_steps: ["apps.manifest.delete"],
            message: "Slack-side cleanup failed",
            bot_token_unreadable: false,
            retrying,
          },
        });
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "Slack 앱 삭제" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "앱 삭제",
      }),
    );
    expect(await screen.findByText(notice)).toBeDefined();
    expect(screen.queryByText("Slack 앱을 삭제했습니다.") === null).toBe(true);
  });

  test("tells to revoke the bot token in Slack when it could not be opened", async () => {
    let app: typeof APP | null = APP;
    renderAt(DETAIL, {
      ...routes(APP),
      [`GET ${PATH}/slack/app`]: () => json(200, appResponse(app)),
      [`DELETE /v1/workspaces/${WORKSPACE_ID}/slack/apps/${ID}`]: () => {
        app = null;
        return json(200, {
          slack_app: { ...APP, state: "deleted" },
          slack_cleanup: {
            outcome: "failed",
            failed_steps: ["auth.revoke"],
            message: "bot token not revoked",
            bot_token_unreadable: true,
          },
        });
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "Slack 앱 삭제" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "앱 삭제",
      }),
    );
    expect(
      await screen.findByText(
        "Werft에서는 Slack 앱을 삭제했지만 봇 토큰을 이 서버에서 열지 못해(키가 다르거나 저장된 값이 망가짐) Slack에서 철회하지 못했습니다. 앱 설정 화면(api.slack.com/apps의 OAuth & Permissions)에서 직접 철회하고, 앱이 아직 남아 있으면 지워 주세요.",
      ),
    ).toBeDefined();
    expect(
      screen.queryByText(
        "Werft에서는 Slack 앱을 삭제했지만 Slack 쪽 정리에 실패했습니다. Slack 앱 관리 화면(api.slack.com/apps)에서 앱을 지워 주세요.",
      ) === null,
    ).toBe(true);
  });

  test("drops the delete notice once a new app is asked for", async () => {
    const server = agentServer();
    let app: typeof APP | null = APP;
    renderAt(DETAIL, {
      ...routes(APP),
      [`GET ${PATH}`]: () => {
        const detail = server.detail();
        return json(200, {
          ...detail,
          agent: {
            ...detail.agent,
            active_settings_id: `sha256:${"a".repeat(64)}`,
          },
        });
      },
      [`GET ${PATH}/slack/app`]: () => json(200, appResponse(app)),
      [`DELETE /v1/workspaces/${WORKSPACE_ID}/slack/apps/${ID}`]: () => {
        app = null;
        return json(200, {
          slack_app: { ...APP, state: "deleted" },
          slack_cleanup: null,
        });
      },
      [`POST ${PATH}/slack/app`]: () =>
        json(503, {
          error: {
            code: "BACKEND_UNAVAILABLE",
            message: "down",
            retryable: true,
          },
        }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "Slack 앱 삭제" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "앱 삭제",
      }),
    );
    await screen.findByText("Slack 앱을 삭제했습니다.");
    await user.click(
      await screen.findByRole("button", { name: "Slack 앱 만들고 설치" }),
    );
    await screen.findByRole("alert");
    expect(screen.queryByText("Slack 앱을 삭제했습니다.") === null).toBe(true);
  });

  test("lets a delete that Slack refused be asked again", async () => {
    let app: typeof APP | null = { ...APP, state: "deleting" };
    const { api } = renderAt(DETAIL, {
      ...routes(app),
      [`GET ${PATH}/slack/app`]: () => json(200, appResponse(app)),
      [`DELETE /v1/workspaces/${WORKSPACE_ID}/slack/apps/${ID}`]: () => {
        app = null;
        return json(200, {
          slack_app: { ...APP, state: "deleted" },
          slack_cleanup: null,
        });
      },
    });
    const user = await setupUser();
    const remove = await screen.findByRole("button", { name: "Slack 앱 삭제" });
    expect((remove as HTMLButtonElement).disabled).toBe(false);
    expect(
      (
        screen.getByRole("button", {
          name: "Slack 앱 설치",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    await user.click(remove);
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "앱 삭제",
      }),
    );
    expect(await screen.findByText("Slack 앱을 삭제했습니다.")).toBeDefined();
    expect(api.calls.filter((call) => call.method === "DELETE")).toHaveLength(
      1,
    );
  });

  test("drops the danger zone link once the installed app is deleted", async () => {
    let app: typeof APP | null = APP;
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app`]: () => json(200, appResponse(app)),
      [`DELETE /v1/workspaces/${WORKSPACE_ID}/slack/apps/${ID}`]: () => {
        app = null;
        return json(200, {
          slack_app: { ...APP, state: "deleted" },
          slack_cleanup: null,
        });
      },
    });
    const user = await setupUser();
    const nav = await screen.findByRole("navigation", { name: "목차" });
    expect(within(nav).getByRole("link", { name: "위험 구역" })).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Slack 앱 삭제" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "앱 삭제",
      }),
    );
    await screen.findByText("Slack 앱을 삭제했습니다.");
    await waitFor(() =>
      expect(within(nav).queryByRole("link", { name: "위험 구역" })).toBeNull(),
    );
    expect(document.getElementById("slack-danger")).toBeNull();
  });

  const SPOKEN = 'output.werft-skeleton:not([aria-hidden="true"])';
  const hold = () => new Promise<Response>(() => {});

  test("says it is loading once while the app is read before the first install", async () => {
    renderAt(DETAIL, { ...routes(), [`GET ${PATH}/slack/app`]: hold });
    const busy = await waitFor(() => {
      const found = document.querySelector('main div[aria-busy="true"]');
      if (!found) throw new Error("no loading block");
      return found;
    });
    expect(busy.querySelectorAll("output.werft-skeleton")).toHaveLength(3);
    expect(busy.querySelectorAll(SPOKEN)).toHaveLength(1);
  });

  test("the status row says it is loading once, at its first placeholder", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/app`]: hold,
      [`GET ${PATH}/slack-bindings`]: hold,
    });
    const status = await slackHead();
    await waitFor(() =>
      expect(status.querySelectorAll("output.werft-skeleton")).toHaveLength(2),
    );
    const spoken = status.querySelectorAll(SPOKEN);
    expect(spoken).toHaveLength(1);
    expect(spoken[0] === status.querySelector("output.werft-skeleton")).toBe(
      true,
    );
  });

  test("once the app is read, the home channel placeholder alone says it is loading", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: hold,
    });
    const status = await slackHead();
    await waitFor(() =>
      expect(status.querySelectorAll("output.werft-skeleton")).toHaveLength(1),
    );
    const spoken = status.querySelectorAll(SPOKEN);
    expect(spoken).toHaveLength(1);
    expect(spoken[0] === status.querySelector("output.werft-skeleton")).toBe(
      true,
    );
  });
});

describe("Slack private channel states", () => {
  const PRIVATE_ID = "00000000-0000-4000-8000-0000000000c2";
  const pending: typeof BINDING = {
    ...BINDING,
    id: PRIVATE_ID,
    external_surface_id: "C2",
    surface_kind: "private_channel",
    home: false,
    status: "pending_approval",
    membership: { state: "joined", error: null },
    revision: 3,
  };
  const left: typeof BINDING = {
    ...pending,
    status: "left",
    approved_at: null,
    membership: { state: "awaiting_invite", error: null },
    revision: 4,
  };
  // The default viewer administers the agent as its managing team's manager;
  // this one is a workspace owner in no team and on no manager row.
  // What an owner may do on an agent they do not manage.
  const notAdmin = holding(
    MANAGER_ACTIONS.filter((action) => action !== "binding.approve"),
  );

  test("shows a channel waiting for approval and approves it with the revision it read", async () => {
    let approved = false;
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, {
          items: [
            BINDING,
            approved ? { ...pending, status: "ready", revision: 4 } : pending,
          ],
        }),
      [`POST ${PATH}/slack-bindings/${PRIVATE_ID}/approve`]: () => {
        approved = true;
        return json(200, {
          slack_binding: { ...pending, status: "ready", revision: 4 },
          receipt_id: ID,
        });
      },
    });
    const user = await setupUser();
    const band = await screen.findByRole("list", { name: "승인 대기" });
    expect(
      within(band).getByText(
        /승인하기 전에는 이 채널의 메시지에 답하지 않습니다/,
      ),
    ).toBeDefined();
    const list = screen.getByRole("list", { name: "연결된 채널" });
    expect(within(list).getAllByRole("switch")).toHaveLength(1);
    await user.click(within(band).getByRole("button", { name: /^채널 승인/ }));
    await screen.findByText("채널을 승인했습니다.");
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      revision: 3,
    });
    // It joins the channels in use.
    await waitFor(() =>
      expect(within(list).getAllByRole("switch")).toHaveLength(2),
    );
    expect(screen.queryByText("승인 대기")).toBeNull();
    expect(screen.queryByRole("button", { name: /^채널 승인/ })).toBeNull();
  });

  test("rejects a waiting channel with the revision it read, and says the bot is still in it", async () => {
    let row: typeof BINDING | null = pending;
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: row ? [BINDING, row] : [BINDING] }),
      [`POST ${PATH}/slack-bindings/${PRIVATE_ID}/reject`]: () => {
        row = null;
        return json(200, {
          slack_binding: {
            ...pending,
            status: "revoked",
            revoked_at: AT,
            revision: 4,
          },
          receipt_id: ID,
        });
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: /^채널 거절/ }));
    await screen.findByText(
      /채널 연결을 거절했습니다. 봇은 채널에 남아 있으니/,
    );
    expect(
      api.calls
        .filter((call) => call.method === "POST")
        .map((call) => [call.path, call.body]),
    ).toEqual([
      [`${PATH}/slack-bindings/${PRIVATE_ID}/reject`, { revision: 3 }],
    ]);
    await waitFor(() =>
      expect(screen.queryByText("승인 대기") === null).toBe(true),
    );
  });

  test("someone who stopped being a manager is sent to the agent's managers, not to the owner", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [BINDING, pending] }),
      [`POST ${PATH}/slack-bindings/${PRIVATE_ID}/approve`]: () =>
        apiError(403, "FORBIDDEN", "no"),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: /^채널 승인/ }));
    expect((await refusalNote()).textContent).toBe(
      "이 에이전트의 관리자만 승인하거나 거절할 수 있습니다. 에이전트 관리자에게 요청하세요.",
    );
  });

  test("offers neither answer to a workspace owner who is not one of the agent's managers", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      ...notAdmin,
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [BINDING, pending] }),
    });
    const band = await screen.findByRole("list", { name: "승인 대기" });
    // An owner still manages the channels; only the approval is the owners'.
    expect(
      await within(
        screen.getByRole("list", { name: "연결된 채널" }),
      ).findByRole("switch"),
    ).toBeDefined();
    expect(within(band).queryAllByRole("button")).toHaveLength(0);
  });

  test("offers the approve button to a member of a team that administers the agent", async () => {
    const LENT = "00000000-0000-4000-8000-0000000000e9";
    renderAt(DETAIL, {
      ...routes(APP, true),
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () =>
        json(200, {
          items: [{ id: LENT, name: "approvers", role: "member" }],
          next_cursor: null,
        }),
      ...agentAdminReads(PATH, () => ({
        users: [],
        teams: [
          {
            team_id: LENT,
            name: "approvers",
            manager_names: [],
            created_by: USER_ID,
            created_at: "2026-10-11T00:00:00.000Z",
          },
        ],
      })),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [BINDING, pending] }),
    });
    expect(
      await screen.findByRole("button", { name: /^채널 승인/ }),
    ).toBeDefined();
  });

  test("announces a conflict and shows the row as the server has it now", async () => {
    // The bot left between the read and the click.
    let moved = false;
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [BINDING, moved ? left : pending] }),
      [`POST ${PATH}/slack-bindings/${PRIVATE_ID}/approve`]: () => {
        moved = true;
        return apiError(409, "REVISION_CONFLICT", "moved");
      },
    });
    const user = await setupUser();
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    await user.click(await screen.findByRole("button", { name: /^채널 승인/ }));
    await screen.findByText(/다른 곳에서 먼저 바꿨습니다/);
    await within(list).findByText("채널에서 내보내짐");
    expect(screen.queryByText("승인 대기")).toBeNull();
    expect(screen.queryByRole("button", { name: /^채널 승인/ })).toBeNull();
  });

  test("does not offer a binding the bot left as the home channel", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [BINDING, left] }),
      [`GET ${PATH}/slack/channels`]: () =>
        json(200, {
          items: [
            {
              id: "C0HOME",
              name: "general",
              is_private: false,
              is_member: true,
            },
            { id: "C2", name: "secret", is_private: true, is_member: false },
          ],
          next_cursor: null,
          stale: false,
          truncated: false,
        }),
    });
    const user = await setupUser();
    await screen.findByRole("list", { name: "연결된 채널" });
    await user.click(screen.getByRole("button", { name: "홈 지정" }));
    const dialog = await screen.findByRole("dialog");
    const secret = await within(dialog).findByRole("button", {
      name: "#secret 홈 지정",
    });
    expect(secret.hasAttribute("disabled")).toBe(true);
    expect(
      within(dialog)
        .getByRole("button", { name: "#general 홈 지정" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  test("shows a binding the bot left as inactive with the re-invite guidance", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [BINDING, left] }),
    });
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    await within(list).findByText("채널에서 내보내짐");
    expect(within(list).getByText("비활성")).toBeDefined();
    expect(
      within(list).getByText("다시 쓰려면 Slack에서 초대하세요."),
    ).toBeDefined();
    expect(
      within(list).getByRole("button", { name: "/invite 명령 복사" }),
    ).toBeDefined();
    // No switch that would read "in use", and no settings to change.
    expect(within(list).queryByRole("switch", { name: /C2/ })).toBeNull();
    expect(within(list).queryByRole("button", { name: /C2 메뉴/ })).toBeNull();
  });

  const gone: typeof BINDING = {
    ...BINDING,
    id: PRIVATE_ID,
    external_surface_id: "C3",
    home: false,
    status: "gone",
    revision: 5,
  };

  test("a channel Slack deleted can be taken off the list, once asked", async () => {
    let listedNow = [BINDING, gone];
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: listedNow }),
      [`DELETE ${PATH}/slack-bindings/${PRIVATE_ID}`]: () => {
        listedNow = [BINDING];
        return json(200, { surface_binding_id: PRIVATE_ID, receipt_id: ID });
      },
    });
    const user = await setupUser();
    const removals = () =>
      api.calls.filter((call) => call.method === "DELETE").length;
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    await user.click(
      await within(list).findByRole("button", { name: "채널 ID: C3 빼기" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "이 채널에서 답한 기록과 세션은 그대로 남습니다.",
    );
    expect(removals()).toBe(0);
    await user.click(within(dialog).getByRole("button", { name: "빼기" }));
    await screen.findByText("채널 ID: C3 채널을 목록에서 뺐습니다.");
    await waitFor(() => expect(within(list).queryByText("삭제됨")).toBeNull());
    expect(removals()).toBe(1);
  });

  test.each([
    ["archived", { name: "old", state: "known", archived: true }, "#old"],
    [
      "deleted with no event to say so",
      { name: "unknown", state: "unknown", deleted: true },
      "채널 ID: C3",
    ],
  ])(
    "a channel Slack says is %s takes no input and can be taken off the list",
    async (_, said, name) => {
      const ready = { ...gone, status: "ready" } as typeof BINDING;
      let listedNow = [BINDING, ready];
      renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack-bindings`]: () => json(200, { items: listedNow }),
        [`GET ${PATH}/slack-channels`]: () =>
          json(200, { items: [{ id: "C3", ...said }] }),
        [`DELETE ${PATH}/slack-bindings/${PRIVATE_ID}`]: () => {
          listedNow = [BINDING];
          return json(200, { surface_binding_id: PRIVATE_ID, receipt_id: ID });
        },
      });
      const user = await setupUser();
      const list = await screen.findByRole("list", { name: "연결된 채널" });
      await within(list).findByText("삭제됨");
      expect(within(list).getAllByRole("switch")).toHaveLength(1);
      await user.click(
        within(list).getByRole("button", { name: `${name} 빼기` }),
      );
      const dialog = await screen.findByRole("dialog");
      await user.click(within(dialog).getByRole("button", { name: "빼기" }));
      await screen.findByText(`${name} 채널을 목록에서 뺐습니다.`);
      await waitFor(() =>
        expect(within(list).queryByText("삭제됨")).toBeNull(),
      );
    },
  );

  const connectedMany = (count: number) =>
    Array.from({ length: count }, (_, at) => ({
      ...gone,
      status: "ready" as const,
      id: `00000000-0000-4000-8000-${String(1000 + at).padStart(12, "0")}`,
      external_surface_id: `C9${String(at).padStart(3, "0")}`,
    }));
  /** What Slack says of the ids a lookup asks about. */
  const saidOf = (request: Request, archived: (id: string) => boolean) =>
    (new URL(request.url).searchParams.get("ids") ?? "")
      .split(",")
      .map((id) => ({
        id,
        name: `old-${id}`,
        state: "known" as const,
        ...(archived(id) ? { archived: true } : {}),
      }));

  test.each([
    ["all of them", "C9000", 60],
    ["only those after the first fifty", "C9050", 10],
  ])(
    "every one of 60 connected channels is asked about, a part at a time: %s archived",
    async (_, from, ended) => {
      const archived = (id: string) => id >= from && id.startsWith("C9");
      let [running, most] = [0, 0];
      const asked: string[] = [];
      renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack-bindings`]: () =>
          json(200, { items: [BINDING, ...connectedMany(60)] }),
        [`GET ${PATH}/slack-channels`]: async (request: Request) => {
          const items = saidOf(request, archived);
          most = Math.max(most, ++running);
          await Bun.sleep(20);
          running -= 1;
          asked.push(...items.map(({ id }) => id));
          expect(items.length).toBeLessThanOrEqual(50);
          return json(200, { items });
        },
      });
      const list = await screen.findByRole("list", { name: "연결된 채널" });
      await waitFor(() =>
        expect(within(list).queryAllByText("삭제됨")).toHaveLength(ended),
      );
      expect(
        within(list).getAllByRole("button", { name: /빼기$/ }),
      ).toHaveLength(ended);
      expect(within(list).getAllByRole("switch")).toHaveLength(61 - ended);
      expect(new Set(asked).size).toBe(61);
      expect(most).toBe(1);
    },
  );

  test("the part Slack does not answer for stays ordinary and is asked about again later, the rest still told", async () => {
    let limited = true;
    const {
      services: { queryClient },
    } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [BINDING, ...connectedMany(60)] }),
      [`GET ${PATH}/slack-channels`]: (request: Request) => {
        const items = saidOf(request, (id) => id.startsWith("C9"));
        if (limited && items.some(({ id }) => id === "C9000"))
          return new Response(
            apiError(503, "BACKEND_UNAVAILABLE", "limited").body,
            { status: 503, headers: { "Retry-After": "40" } },
          );
        return json(200, { items });
      },
    });
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    const ended = (count: number) =>
      waitFor(() =>
        expect(within(list).queryAllByText("삭제됨")).toHaveLength(count),
      );
    // The home and 49 more are in the part refused.
    await ended(11);
    const paces = pacesOf(queryClient, "channel-names");
    expect(paces.filter(Boolean)).toEqual([40_000]);
    limited = false;
    await queryClient.refetchQueries({
      predicate: ({ state }) => state.status === "error",
    });
    await ended(60);
  });

  test("taking one channel off leaves the others as Slack said, though they are asked about anew", async () => {
    let rows = connectedMany(60);
    let hold: Promise<unknown> = Promise.resolve();
    const {
      services: { queryClient },
    } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [BINDING, ...rows] }),
      [`GET ${PATH}/slack-channels`]: async (request: Request) => {
        await hold;
        return json(200, {
          items: saidOf(request, (id) => id.startsWith("C9")),
        });
      },
    });
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    const ended = (count: number) =>
      waitFor(() =>
        expect(within(list).queryAllByText("삭제됨")).toHaveLength(count),
      );
    await ended(60);
    const answers = Promise.withResolvers<void>();
    hold = answers.promise;
    rows = rows.slice(1);
    await queryClient.invalidateQueries({
      predicate: ({ queryKey }) => queryKey.at(-1) === "bindings",
    });
    await waitFor(() =>
      expect(within(list).queryAllByText(/^#old-C9/)).toHaveLength(59),
    );
    await ended(59);
    answers.resolve();
  });

  test("an archived channel is an ordinary one again once unarchived, and while Slack does not answer", async () => {
    let answer = () =>
      json(200, {
        items: [{ id: "C3", name: "old", state: "known", archived: true }],
      });
    const {
      services: { queryClient },
    } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [BINDING, { ...gone, status: "ready" }] }),
      [`GET ${PATH}/slack-channels`]: () => answer(),
    });
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    const ordinary = async () => {
      await queryClient.invalidateQueries();
      await waitFor(() =>
        expect(within(list).getAllByRole("switch")).toHaveLength(2),
      );
      expect(within(list).queryByText("삭제됨")).toBeNull();
    };
    await within(list).findByText("삭제됨");
    const archived = answer;
    answer = () => apiError(503, "BACKEND_UNAVAILABLE", "down");
    await ordinary();
    answer = archived;
    await queryClient.invalidateQueries();
    await within(list).findByText("삭제됨");
    answer = () =>
      json(200, { items: [{ id: "C3", name: "old", state: "known" }] });
    await ordinary();
  });

  test("a refused removal says why and keeps the channel", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [BINDING, gone] }),
      [`DELETE ${PATH}/slack-bindings/${PRIVATE_ID}`]: () =>
        apiError(409, "REVISION_CONFLICT", "no", false, {
          reason_code: "not_gone",
        }),
    });
    const user = await setupUser();
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    await user.click(
      await within(list).findByRole("button", { name: "채널 ID: C3 빼기" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "빼기" }));
    await screen.findByRole("alert");
    expect(within(list).queryByText("삭제됨") === null).toBe(false);
  });

  test("shows a binding whose channel Slack deleted with its removal, and no invite or switch", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [BINDING, gone] }),
    });
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    await within(list).findByText("삭제됨");
    expect(
      within(list).getByText("Slack에서 삭제된 채널입니다."),
    ).toBeDefined();
    expect(
      within(list).queryByRole("button", { name: "/invite 명령 복사" }),
    ).toBeNull();
    expect(within(list).queryByRole("switch", { name: /C3/ })).toBeNull();
    // The live channel keeps its switch.
    expect(within(list).getAllByRole("switch")).toHaveLength(1);
  });

  test("leaves an active binding as it was", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [BINDING, { ...pending, status: "ready" }] }),
    });
    const list = await screen.findByRole("list", { name: "연결된 채널" });
    await within(list).findAllByRole("switch");
    expect(screen.queryByText("승인 대기")).toBeNull();
    expect(within(list).queryByText("채널에서 내보내짐")).toBeNull();
    expect(within(list).queryByText("비활성")).toBeNull();
    expect(within(list).getAllByRole("switch")).toHaveLength(2);
  });
});

describe("M1 judgment records behind the Slack tab", () => {
  const TAB = `/agents/${AGENT_ID}?tab=slack`;
  const DETAIL = `${TAB}&judge=all`;
  const JUDGMENTS: components["schemas"]["GetSlackJudgmentsResponse"] = {
    window_days: 7,
    since: "2026-10-17T00:00:00.000Z",
    channels: [
      {
        slack_team_id: "T123",
        channel_id: "C123",
        channel_kind: "public_channel",
        m1_judgments_per_hour: 12,
        judgments: 4,
        speak: 1,
        reasons: [
          { reason: "human_conversation", count: 2 },
          { reason: "needs_agent", count: 1 },
          { reason: "rate_limited", count: 1 },
        ],
        unlistened_dropped: 0,
        unjudged_dropped: 0,
      },
    ],
    recent: [
      {
        id: "00000000-0000-4000-8000-0000000000b1",
        grade: "buffer_m1",
        slack_team_id: "T123",
        channel_id: "C123",
        ts: "1761264000.000100",
        url: "https://slack.com/archives/C123/p1761264000000100",
        outcome: "judged",
        decision: "speak",
        reason: "needs_agent",
        answer: "replied",
        judged_at: AT,
      },
    ],
  };
  const withSettings = (
    snapshot: NonNullable<
      ReturnType<ReturnType<typeof agentServer>["detail"]>["active_settings"]
    >["instructions_snapshot"],
  ) => {
    const server = agentServer();
    return {
      [`GET ${PATH}`]: () =>
        json(200, {
          ...server.detail(),
          active_settings: {
            ...seedSettings(1),
            instructions_snapshot: snapshot,
          },
        }),
    };
  };

  test("counts each channel and lists the newest judgments as Slack links and reasons only, says whose channels it counts, and reads once more soon", async () => {
    const { services } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () => json(200, JUDGMENTS),
      ...withSettings({
        kind: "text",
        repository_id: "repo-1",
        commit: "abcdef0123456789abcdef0123456789abcdef01",
        file: "AGENTS.md",
        text: "be brief",
        bytes: 8,
        truncated: true,
      }),
    });
    const byChannel = await screen.findByRole("table", {
      name: "채널별 판단",
    });
    expect(byChannel.textContent).toContain("4");
    expect(byChannel.textContent).toContain("25% (1건)");
    expect(byChannel.textContent).toContain("사람끼리의 대화 2");
    expect(byChannel.textContent).toContain("시간당 상한 넘김 1");
    const recent = screen.getByRole("table", { name: "최근 판단" });
    const link = within(recent).getByRole("link", {
      name: "채널 ID: C123의 글을 Slack에서 보기",
    });
    expect(link.getAttribute("href")).toBe(
      "https://slack.com/archives/C123/p1761264000000100",
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(recent.textContent).toContain("답하기");
    expect(recent.textContent).toContain("에이전트가 필요함");
    expect(document.body.textContent).toContain(
      "M1 지침: 설정 10월 11일 10:01, commit abcdef0",
    );
    expect(document.body.textContent).toContain(
      "숫자는 내가 볼 수 있는 채널만 센 것입니다.",
    );
    expect(pacesOf(services.queryClient, "judgments")).toEqual([
      READ_ONCE_MORE_MS,
    ]);
  });

  test("each channel's deferred judgments are a column of their own, read from its reasons; the judgment count stays every record", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () =>
        json(200, {
          ...JUDGMENTS,
          channels: [
            {
              ...JUDGMENTS.channels[0],
              judgments: 8,
              speak: 2,
              reasons: [
                { reason: "needs_agent", count: 5 },
                { reason: "concurrency_limited", count: 3 },
              ],
            },
            {
              ...JUDGMENTS.channels[0],
              channel_id: "C456",
              judgments: 2,
              speak: 0,
              reasons: [{ reason: "human_conversation", count: 2 }],
            },
          ],
        }),
    });
    const table = await screen.findByRole("table", { name: "채널별 판단" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual([
      "채널",
      "판단 수",
      "미룸",
      "듣기 끔으로 지움(누적)",
      "판단 없이 지움(누적)",
      "답하기 비율",
      "이유 코드",
    ]);
    const counts = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        within(row)
          .getAllByRole("cell")
          .slice(1, 3)
          .map((cell) => [cell.dataset.label, cell.textContent]),
      );
    // Each cell carries its column's name, which a phone draws before it.
    expect(counts).toEqual([
      [
        ["판단 수", "8"],
        ["미룸", "3"],
      ],
      [
        ["판단 수", "2"],
        ["미룸", "0"],
      ],
    ]);
  });

  test("a judged channel goes by its name in Slack, and as a private one with its ID when its name is withheld", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () =>
        json(200, {
          ...JUDGMENTS,
          channels: ["C123", "C456"].map((channel_id) => ({
            ...JUDGMENTS.channels[0],
            channel_id,
          })),
        }),
      [`GET ${PATH}/slack-channels`]: () =>
        json(200, {
          items: [
            { id: "C456", name: "unknown", state: "unknown" },
            { id: "C123", name: "team-ops", state: "known" },
          ],
        }),
    });
    const table = await screen.findByRole("table", { name: "채널별 판단" });
    expect(await within(table).findByText("#team-ops")).toBeDefined();
    expect(within(table).getByText("비공개 채널")).toBeDefined();
  });

  test("each channel's posts dropped as listening stopped are a column of their own", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () =>
        json(200, {
          ...JUDGMENTS,
          channels: [
            { ...JUDGMENTS.channels[0], unlistened_dropped: 5 },
            {
              ...JUDGMENTS.channels[0],
              channel_id: "C456",
              unlistened_dropped: 0,
            },
          ],
        }),
    });
    const table = await screen.findByRole("table", { name: "채널별 판단" });
    const dropped = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[3]?.textContent);
    expect(dropped).toEqual(["5", "0"]);
  });

  test("each channel's posts removed with no judgment are a column of their own", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () =>
        json(200, {
          ...JUDGMENTS,
          channels: [
            { ...JUDGMENTS.channels[0], unjudged_dropped: 7 },
            {
              ...JUDGMENTS.channels[0],
              channel_id: "C456",
              unjudged_dropped: 0,
            },
          ],
        }),
    });
    const table = await screen.findByRole("table", { name: "채널별 판단" });
    const dropped = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[4]?.textContent);
    expect(dropped).toEqual(["7", "0"]);
  });

  test("the judgments' note names the listening setting, the instructions and the agent's monthly budget, with no hourly limit", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () => json(200, JUDGMENTS),
    });
    await screen.findByRole("table", { name: "채널별 판단" });
    const text = document.body.textContent ?? "";
    expect(text).toContain(
      "판단이 너무 잦거나 드물면 먼저 제안하기 설정이나 에이전트 지침으로 맞춥니다. 판단 비용은 이 에이전트의 월 예산에서 나갑니다.",
    );
    expect(text).not.toContain("시간당 판단 상한");
  });

  for (const state of ["off", "listening", "on"] as const)
    test(`the hint says whether the agent speaks first while it is ${state}`, async () => {
      renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack/proactive`]: () =>
          json(200, {
            ...PROACTIVE,
            state,
            listening_until: state === "listening" ? AT : null,
          }),
        [`GET ${PATH}/slack/judgments`]: () => json(200, JUDGMENTS),
      });
      await screen.findByRole("table", { name: "채널별 판단" });
      const quiet = "지금은 먼저 제안하지 않습니다. 부르면 그대로 답합니다.";
      const speaks = "답하기로 판단한 글에는 대화 턴이 답합니다";
      const [says, saysNot] =
        state === "on" ? [speaks, quiet] : [quiet, speaks];
      await waitFor(() => expect(document.body.textContent).toContain(says));
      expect(document.body.textContent).not.toContain(saysNot);
    });

  test("picking a reason asks the server for it, keeps it in the URL, and clearing drops it", async () => {
    const needsAgent = {
      ...JUDGMENTS,
      recent: JUDGMENTS.recent.filter((row) => row.reason === "needs_agent"),
    };
    const { api, history } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () => json(200, JUDGMENTS),
      [`GET ${PATH}/slack/judgments?reason=needs_agent`]: () =>
        json(200, needsAgent),
      [`GET ${PATH}/slack/judgments?reason=timed_out`]: () =>
        json(200, { ...JUDGMENTS, recent: [] }),
    });
    const user = await setupUser();
    const select = await screen.findByLabelText("이유로 거르기");
    const names = (select as HTMLSelectElement).options.length;
    // "All reasons" and each of the 18 codes the contract lists.
    expect(names).toBe(19);
    await user.selectOptions(select, "needs_agent");
    await waitFor(() =>
      expect(history.location.search).toContain("judgment_reason=needs_agent"),
    );
    expect(history.location.search).toContain("tab=slack");
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.search === "?reason=needs_agent"),
      ).toBe(true),
    );
    await user.selectOptions(select, "timed_out");
    expect(
      await screen.findByText("고른 조건의 판단이 최근 목록에 없습니다"),
    ).toBeDefined();
    expect(screen.queryByRole("table", { name: "최근 판단" })).toBeNull();
    // The counts per channel stay on screen.
    expect(screen.getByRole("table", { name: "채널별 판단" })).toBeDefined();
    await user.selectOptions(select, "");
    await waitFor(() =>
      expect(history.location.search).not.toContain("judgment_reason"),
    );
    expect(screen.getByRole("table", { name: "최근 판단" })).toBeDefined();
  });

  test("while a new reason's list is on its way no row of the last list shows under it", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () => json(200, JUDGMENTS),
      [`GET ${PATH}/slack/judgments?reason=timed_out`]: async () => {
        await held;
        return json(200, { ...JUDGMENTS, recent: [] });
      },
    });
    const user = await setupUser();
    expect(
      await screen.findByRole("table", { name: "최근 판단" }),
    ).toBeDefined();
    await user.selectOptions(
      await screen.findByLabelText("이유로 거르기"),
      "timed_out",
    );
    await waitFor(() =>
      expect(screen.queryByRole("table", { name: "최근 판단" })).toBeNull(),
    );
    expect(
      screen.queryByText("고른 조건의 판단이 최근 목록에 없습니다"),
    ).toBeNull();
    // The counts and the choice stay while it loads.
    expect(screen.getByRole("table", { name: "채널별 판단" })).toBeDefined();
    release();
    expect(
      await screen.findByText("고른 조건의 판단이 최근 목록에 없습니다"),
    ).toBeDefined();
  });

  test("a row shows what became of its judgment, or none", async () => {
    const [first] = JUDGMENTS.recent;
    if (!first) throw new Error("fixture");
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () =>
        json(200, {
          ...JUDGMENTS,
          recent: [
            first,
            {
              ...first,
              id: "00000000-0000-4000-8000-0000000000b2",
              decision: "quiet",
              answer: null,
            },
            {
              ...first,
              id: "00000000-0000-4000-8000-0000000000b3",
              decision: "quiet",
              answer: null,
              answered_with_later: true,
            },
          ],
        }),
    });
    const recent = await screen.findByRole("table", { name: "최근 판단" });
    expect(within(recent).getByText("뒤의 글에서 함께 답함")).toBeDefined();
    expect(within(recent).getByText("답하기로 정함")).toBeDefined();
    expect(within(recent).getByText("없음")).toBeDefined();
  });

  test("a proposing row names its proposal and result, and a line over the tables counts the window's proposals by result", async () => {
    const [first] = JUDGMENTS.recent;
    if (!first) throw new Error("fixture");
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () =>
        json(200, {
          ...JUDGMENTS,
          recent: [
            {
              ...first,
              answer: "no_reply",
              proposal: {
                effect: "proposed",
                state: "started",
                result: "completed",
              },
            },
            {
              ...first,
              id: "00000000-0000-4000-8000-0000000000b2",
              answer: "no_reply",
              proposal: { effect: "open_work", state: null, result: null },
            },
            {
              ...first,
              id: "00000000-0000-4000-8000-0000000000b3",
              answer: "no_reply",
              proposal: {
                effect: "proposed",
                state: "expired",
                result: "ignored",
              },
            },
          ],
          proposals: {
            count: 4,
            results: [
              { result: "completed", count: 1 },
              { result: "ignored", count: 1 },
              { result: "expired", count: 1 },
            ],
          },
        }),
    });
    const recent = await screen.findByRole("table", { name: "최근 판단" });
    expect(within(recent).getByText("작업 제안 · 완료됨")).toBeDefined();
    expect(within(recent).getByText("작업 제안 · 무시됨")).toBeDefined();
    expect(
      within(recent).getByText("작업 제안 · 진행 중인 작업이 있어 내지 않음"),
    ).toBeDefined();
    expect(within(recent).queryByText("답하지 않기로 정함")).toBeNull();
    expect(
      screen.getByText(
        "최근 7일 작업 제안 4건 · 완료됨 1건 · 무시됨 1건 · 만료됨 1건",
      ),
    ).toBeDefined();
  });

  test("a proposal result this screen does not know falls to its state, and the table stays", async () => {
    const [first] = JUDGMENTS.recent;
    if (!first) throw new Error("fixture");
    renderAt(
      DETAIL,
      {
        ...routes(APP, true),
        [`GET ${PATH}/slack/judgments`]: () =>
          json(200, {
            ...JUDGMENTS,
            recent: [
              {
                ...first,
                answer: "no_reply",
                proposal: {
                  effect: "proposed",
                  state: "expired",
                  result: "some_new_result",
                },
              },
            ],
          }),
      },
      "ko",
      // Production only warns on a value a later release added.
      "warn",
    );
    const recent = await screen.findByRole("table", { name: "최근 판단" });
    expect(within(recent).getByText("작업 제안 · 만료됨")).toBeDefined();
  });

  test("a result in the window's count this screen does not know shows as named, with its count", async () => {
    renderAt(
      DETAIL,
      {
        ...routes(APP, true),
        [`GET ${PATH}/slack/judgments`]: () =>
          json(200, {
            ...JUDGMENTS,
            proposals: {
              count: 2,
              results: [
                { result: "completed", count: 1 },
                { result: "some_new_result", count: 1 },
              ],
            },
          }),
      },
      "ko",
      "warn",
    );
    await screen.findByRole("table", { name: "최근 판단" });
    expect(
      screen.getByText(
        "최근 7일 작업 제안 2건 · 완료됨 1건 · some_new_result 1건",
      ),
    ).toBeDefined();
  });

  test("no proposal line when the window has none or an older server sends no count", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () =>
        json(200, { ...JUDGMENTS, proposals: { count: 0, results: [] } }),
    });
    await screen.findByRole("table", { name: "최근 판단" });
    expect(document.body.textContent).not.toContain("작업 제안");
  });

  test("picking an outcome asks the server for it, alone or with a reason, and keeps both in the URL", async () => {
    const { api, history } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () => json(200, JUDGMENTS),
      [`GET ${PATH}/slack/judgments?answer=no_reply`]: () =>
        json(200, { ...JUDGMENTS, recent: [] }),
      [`GET ${PATH}/slack/judgments?answer=replied`]: () =>
        json(200, JUDGMENTS),
      [`GET ${PATH}/slack/judgments?reason=needs_agent&answer=replied`]: () =>
        json(200, JUDGMENTS),
    });
    const user = await setupUser();
    const select = await screen.findByLabelText("결과로 거르기");
    // "All outcomes" and the seven answers the contract lists.
    expect((select as HTMLSelectElement).options.length).toBe(8);
    await user.selectOptions(select, "replied");
    await waitFor(() =>
      expect(history.location.search).toContain("judgment_answer=replied"),
    );
    expect(history.location.search).toContain("tab=slack");
    await waitFor(() =>
      expect(api.calls.some((call) => call.search === "?answer=replied")).toBe(
        true,
      ),
    );
    await user.selectOptions(
      screen.getByLabelText("이유로 거르기"),
      "needs_agent",
    );
    await waitFor(() =>
      expect(
        api.calls.some(
          (call) => call.search === "?reason=needs_agent&answer=replied",
        ),
      ).toBe(true),
    );
    expect(history.location.search).toContain("judgment_reason=needs_agent");
    expect(history.location.search).toContain("judgment_answer=replied");
    await user.selectOptions(select, "no_reply");
    await waitFor(() =>
      expect(history.location.search).toContain("judgment_answer=no_reply"),
    );
    await user.selectOptions(select, "");
    await waitFor(() =>
      expect(history.location.search).not.toContain("judgment_answer"),
    );
    expect(history.location.search).toContain("judgment_reason=needs_agent");
  });

  test("while a new outcome's list is on its way no row of the last list shows under it", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () => json(200, JUDGMENTS),
      [`GET ${PATH}/slack/judgments?answer=no_reply`]: async () => {
        await held;
        return json(200, { ...JUDGMENTS, recent: [] });
      },
    });
    const user = await setupUser();
    try {
      expect(
        await screen.findByRole("table", { name: "최근 판단" }),
      ).toBeDefined();
      await user.selectOptions(
        await screen.findByLabelText("결과로 거르기"),
        "no_reply",
      );
      await waitFor(() =>
        expect(screen.queryByRole("table", { name: "최근 판단" })).toBeNull(),
      );
      expect(
        screen.queryByText("고른 조건의 판단이 최근 목록에 없습니다"),
      ).toBeNull();
    } finally {
      release();
    }
    expect(
      await screen.findByText("고른 조건의 판단이 최근 목록에 없습니다"),
    ).toBeDefined();
  });

  test("an outcome with no row says so and hides the table", async () => {
    const { api } = renderAt(`${DETAIL}&judgment_answer=no_reply`, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments?answer=no_reply`]: () =>
        json(200, { ...JUDGMENTS, recent: [] }),
    });
    const select = await screen.findByLabelText("결과로 거르기");
    expect((select as HTMLSelectElement).value).toBe("no_reply");
    expect(
      await screen.findByText("고른 조건의 판단이 최근 목록에 없습니다"),
    ).toBeDefined();
    expect(
      api.calls
        .filter((call) => call.path.endsWith("/slack/judgments"))
        .map((call) => call.search),
    ).toEqual(["?answer=no_reply"]);
  });

  test("an unknown outcome in the URL is ignored and not sent", async () => {
    const { api } = renderAt(`${DETAIL}&judgment_answer=nope`, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () => json(200, JUDGMENTS),
    });
    const select = await screen.findByLabelText("결과로 거르기");
    expect((select as HTMLSelectElement).value).toBe("");
    expect(
      api.calls
        .filter((call) => call.path.endsWith("/slack/judgments"))
        .map((call) => call.search),
    ).toEqual([""]);
  });

  test("a reason in the opening URL is asked for and shown chosen", async () => {
    const { api } = renderAt(`${DETAIL}&judgment_reason=needs_agent`, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments?reason=needs_agent`]: () =>
        json(200, JUDGMENTS),
    });
    const select = await screen.findByLabelText("이유로 거르기");
    expect((select as HTMLSelectElement).value).toBe("needs_agent");
    expect(
      api.calls
        .filter((call) => call.path.endsWith("/slack/judgments"))
        .map((call) => call.search),
    ).toEqual(["?reason=needs_agent"]);
  });

  test("an unknown reason in the URL is not sent to the server", async () => {
    const { api } = renderAt(`${DETAIL}&judgment_reason=nope`, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () => json(200, JUDGMENTS),
    });
    const select = await screen.findByLabelText("이유로 거르기");
    expect((select as HTMLSelectElement).value).toBe("");
    expect(
      api.calls
        .filter((call) => call.path.endsWith("/slack/judgments"))
        .map((call) => call.search),
    ).toEqual([""]);
  });

  test("says there is nothing to see, and which settings have no instructions", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () =>
        json(200, { ...JUDGMENTS, channels: [], recent: [] }),
      ...withSettings({ kind: "no_repository" }),
    });
    expect(await screen.findByText("볼 수 있는 기록이 없습니다")).toBeDefined();
    expect(screen.queryByRole("table", { name: "채널별 판단" })).toBeNull();
    expect(document.body.textContent).toContain(
      "판단에는 에이전트 지침을 씁니다. 저장소를 연결하면 저장소의 AGENTS.md도 함께 씁니다.",
    );
  });

  const TEXT = {
    kind: "text",
    repository_id: "repo-1",
    commit: "abcdef0123456789abcdef0123456789abcdef01",
    file: "AGENTS.md",
    text: "be brief",
    bytes: 8,
    truncated: false,
  } as const;
  const NEWER =
    "저장소에 더 새 지침이 있습니다. 설정을 바꿔 저장하면 반영됩니다.";

  test("tells when the repository's branch has moved past the snapshot", async () => {
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () => json(200, JUDGMENTS),
      [`GET ${PATH}/slack/instructions-head`]: () =>
        json(200, { state: "read", commit: "f".repeat(40), newer: true }),
      ...withSettings(TEXT),
    });
    expect(await screen.findByText(NEWER)).toBeDefined();
    expect(
      api.calls.filter((call) =>
        call.path.endsWith("/slack/instructions-head"),
      ),
    ).toHaveLength(1);
  });

  for (const [name, head] of [
    [
      "at the snapshot",
      () => json(200, { state: "read", commit: TEXT.commit, newer: false }),
    ],
    [
      "unreadable on GitHub",
      () =>
        json(503, {
          error: {
            code: "BACKEND_UNAVAILABLE",
            message: "GitHub could not be read",
          },
        }),
    ],
  ] as const) {
    test(`says nothing more when the branch is ${name}`, async () => {
      const { api } = renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack/judgments`]: () => json(200, JUDGMENTS),
        [`GET ${PATH}/slack/instructions-head`]: head,
        ...withSettings(TEXT),
      });
      await screen.findByRole("table", { name: "채널별 판단" });
      await waitFor(() =>
        expect(
          api.calls.some((call) =>
            call.path.endsWith("/slack/instructions-head"),
          ),
        ).toBe(true),
      );
      expect(document.body.textContent).toContain(
        "M1 지침: 설정 10월 11일 10:01, commit abcdef0",
      );
      expect(screen.queryByText(NEWER)).toBeNull();
    });
  }

  for (const [reason, line] of [
    [
      "github_refused",
      "GitHub가 저장소 읽기 요청을 거절해 더 새 지침이 있는지 모릅니다. 다시 해도 낫지 않습니다. GitHub App의 권한, 저장소 상태, GitHub의 IP allow list 등을 확인하세요.",
    ],
    [
      "github_api_base",
      "GitHub가 저장소를 찾지 못해 더 새 지침이 있는지 모릅니다. 설치의 GitHub API 주소와 GitHub App의 저장소 접근 권한을 확인하세요.",
    ],
  ] as const) {
    test(`a ${reason} read says where to fix it, and no "shortly"`, async () => {
      renderAt(DETAIL, {
        ...routes(APP, true),
        [`GET ${PATH}/slack/judgments`]: () => json(200, JUDGMENTS),
        [`GET ${PATH}/slack/instructions-head`]: () =>
          json(503, {
            error: {
              code: "BACKEND_UNAVAILABLE",
              message: "GitHub could not be read",
              retryable: false,
              details: { reason_code: reason },
            },
          }),
        ...withSettings(TEXT),
      });
      expect(await screen.findByText(line)).toBeDefined();
      expect(line).not.toContain("잠시 뒤");
      expect(screen.queryByText(NEWER)).toBeNull();
    });
  }

  test("hides the notice when a later read fails", async () => {
    let head = () =>
      json(200, { state: "read", commit: "f".repeat(40), newer: true });
    const { api, services } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () => json(200, JUDGMENTS),
      [`GET ${PATH}/slack/instructions-head`]: () => head(),
      ...withSettings(TEXT),
    });
    expect(await screen.findByText(NEWER)).toBeDefined();
    const heads = () =>
      api.calls.filter((call) => call.path.endsWith("/slack/instructions-head"))
        .length;
    expect(heads()).toBe(1);
    head = () =>
      json(503, {
        error: {
          code: "BACKEND_UNAVAILABLE",
          message: "GitHub could not be read",
        },
      });
    await act(() => services.queryClient.invalidateQueries());
    await waitFor(() => expect(heads()).toBe(2));
    await waitFor(() => expect(screen.queryByText(NEWER)).toBeNull());
    expect(document.body.textContent).toContain(
      "M1 지침: 설정 10월 11일 10:01, commit abcdef0",
    );
  });

  test("a snapshot with no commit asks GitHub nothing", async () => {
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      ...withSettings({ kind: "no_repository" }),
    });
    expect(await screen.findByText("볼 수 있는 기록이 없습니다")).toBeDefined();
    expect(
      api.calls.some((call) => call.path.endsWith("/slack/instructions-head")),
    ).toBe(false);
  });

  test("a member is told who reads the records and the server is not asked", async () => {
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      "GET /v1/auth/me": () => json(200, memberMe()),
      // Not the managing team's manager: not this agent's manager.
      ...holding([]),
    });
    expect(
      await screen.findByText(
        "최근 기록은 워크스페이스 오너와 이 에이전트의 관리자만 봅니다.",
      ),
    ).toBeDefined();
    expect(
      api.calls.some(
        (call) =>
          call.path.includes("/slack/judgments") ||
          call.path.includes("/slack/instructions-head"),
      ),
    ).toBe(false);
  });

  test("the tab lists the newest five only; the link opens them all with the filters, and back returns to the section", async () => {
    const [first] = JUDGMENTS.recent;
    if (!first) throw new Error("fixture");
    const { history } = renderAt(TAB, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/judgments`]: () =>
        json(200, {
          ...JUDGMENTS,
          recent: Array.from({ length: 6 }, (_, n) => ({
            ...first,
            id: `00000000-0000-4000-8000-0000000000c${n}`,
          })),
        }),
    });
    const user = await setupUser();
    const rows = async () =>
      within(await screen.findByRole("table", { name: "최근 판단" }))
        .getAllByRole("row")
        .slice(1).length;
    expect(await rows()).toBe(5);
    expect(screen.queryByRole("table", { name: "채널별 판단" }) === null).toBe(
      true,
    );
    expect(screen.queryByLabelText("이유로 거르기") === null).toBe(true);

    await user.click(screen.getByRole("link", { name: "모두 보기" }));
    await screen.findByRole("table", { name: "채널별 판단" });
    expect(await rows()).toBe(6);
    expect(history.location.search).toContain("judge=all");
    const focused = () => document.activeElement?.id;
    await waitFor(() => expect(focused()).toBe("slack-judgments"));

    const page = document.getElementById("slack-judgments") as HTMLElement;
    await user.click(within(page).getByRole("link", { name: "Slack" }));
    await screen.findByRole("list", { name: "연결된 채널" });
    expect(history.location.search).not.toContain("judge=");
    expect(await rows()).toBe(5);
    await waitFor(() => expect(focused()).toBe("slack-judgments"));
  });
});

describe("Slack emergency stop", () => {
  const listed = () =>
    json(200, {
      items: [
        { id: "C123", name: "general", is_private: true, is_member: true },
      ],
      next_cursor: null,
      stale: false,
      truncated: false,
    });
  test("asks why, refuses an empty reason, then stops and says only counts", async () => {
    let row: typeof BINDING = { ...BINDING, surface_kind: "private_channel" };
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [row] }),
      [`GET ${PATH}/slack/channels`]: listed,
      [`POST ${PATH}/slack-bindings/${ID}/emergency-stop`]: async (
        request: Request,
      ) => {
        const body = await request.json();
        row = {
          ...row,
          mode: "off",
          revision: 1,
          emergency_stop: {
            stopped_at: AT,
            stopped_by: { user_id: USER_ID, name: "관리자" },
            reason: body.reason,
          },
        };
        return json(200, {
          slack_binding: row,
          stopped: { sessions: 2, turns: 3, posts: 1 },
          receipt_id: ID,
        });
      },
    });
    const user = await setupUser();
    const menu = await screen.findByRole("button", { name: "#general 메뉴" });
    await user.click(menu);
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["채널 설정", "긴급 정지"]);
    await user.click(screen.getByRole("menuitem", { name: "긴급 정지" }));
    const dialog = await screen.findByRole("dialog", {
      name: "이 채널 긴급 정지: #general",
    });
    await user.click(within(dialog).getByRole("button", { name: "긴급 정지" }));
    expect(within(dialog).getByText("이유를 입력하세요.")).toBeDefined();
    expect(api.calls.filter((call) => call.method === "POST")).toEqual([]);
    await user.type(within(dialog).getByLabelText("이유"), "  유출 의심  ");
    await user.click(within(dialog).getByRole("button", { name: "긴급 정지" }));
    expect(
      await screen.findByText(
        "#general: 세션 2개와 작업 3개를 멈추고, 보내지 않은 글 1개를 취소했습니다.",
      ),
    ).toBeDefined();
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      reason: "유출 의심",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("긴급 정지됨")).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(menu));
    await user.click(menu);
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["채널 설정", "긴급 정지 풀기"]);
  });

  test("a code channel says what it is, one stopped too, and any other does not", async () => {
    const at = (channel: string, over: Partial<typeof BINDING>) => ({
      ...BINDING,
      ...over,
      id: BINDING.id.replace(/.$/, channel.slice(-1)),
      external_surface_id: channel,
    });
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, {
          items: [
            at("C121", {}),
            at("C122", { code_channel: true, home: false }),
            at("C123", {
              code_channel: true,
              home: false,
              mode: "off",
              emergency_stop: {
                stopped_at: AT,
                stopped_by: null,
                reason: "점검",
              },
            }),
          ],
        }),
      [`GET ${PATH}/slack/channels`]: () =>
        json(200, {
          items: ["C121", "C122", "C123"].map((id) => ({
            id,
            name: `방-${id}`,
            is_private: false,
            is_member: true,
          })),
          next_cursor: null,
          stale: false,
          truncated: false,
        }),
    });
    const rowOf = async (name: string) =>
      (await screen.findByText(name)).closest("li")?.textContent;
    expect(await rowOf("#방-C121")).not.toContain("코드 채널");
    expect(await rowOf("#방-C122")).toContain("코드 채널");
    expect(await rowOf("#방-C123")).toMatch(/코드 채널.*긴급 정지됨/);
  });

  test("the row's menu opens, leaves and stops by keyboard, and has the focus back", async () => {
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack/channels`]: listed,
    });
    const user = await setupUser();
    const menu = await screen.findByRole("button", { name: "#general 메뉴" });
    expect(menu.getAttribute("aria-haspopup")).toBe("menu");
    menu.focus();
    await user.keyboard("{Enter}");
    const first = await screen.findByRole("menuitem", { name: "채널 설정" });
    await waitFor(() => expect(document.activeElement).toBe(first));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(menu));
    await user.keyboard("{Enter}");
    const stop = await screen.findByRole("menuitem", { name: "긴급 정지" });
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(document.activeElement).toBe(stop));
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog", { name: "이 채널 긴급 정지: #general" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(menu));
    expect(api.calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  test("a stopped channel's menu lifts the stop through the same dialog as its switch, naming the stop it shows, and an older server none", async () => {
    const { api } = renderAt(DETAIL, {
      [`PATCH ${PATH}/slack-bindings`]: async (request: Request) =>
        "emergency_stopped_at" in (await request.json())
          ? apiError(400, "INVALID_REQUEST", "Unrecognized key")
          : json(200, { slack_binding: BINDING, receipt_id: ID }),
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, {
          items: [
            {
              ...BINDING,
              mode: "off",
              emergency_stop: {
                stopped_at: AT,
                stopped_by: { user_id: USER_ID, name: "관리자" },
                reason: "유출 의심",
              },
            },
          ],
        }),
      [`GET ${PATH}/slack/channels`]: listed,
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "#general 메뉴" }),
    );
    expect(screen.queryByRole("menuitem", { name: "긴급 정지" })).toBeNull();
    await user.click(screen.getByRole("menuitem", { name: "긴급 정지 풀기" }));
    const dialog = await screen.findByRole("dialog", {
      name: "이 채널 긴급 정지 풀기: #general",
    });
    expect(dialog.textContent).toContain("이유: 유출 의심");

    await user.type(within(dialog).getByLabelText("이유"), "확인함");
    await user.click(within(dialog).getByRole("button", { name: "풀기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const edit = { channel_id: "C123", mode: "on", reason: "확인함" };
    expect(
      api.calls
        .filter((call) => call.method === "PATCH")
        .map((call) => call.body),
    ).toEqual([{ ...edit, emergency_stopped_at: AT }, edit]);
  });

  test("with no home yet and no channel but one waiting for approval, it is still listed beside the home step", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, {
          items: [
            {
              ...BINDING,
              home: false,
              surface_kind: "private_channel",
              status: "pending_approval",
            },
          ],
        }),
      [`GET ${PATH}/slack/channels`]: listed,
    });
    const table = await screen.findByRole("list", { name: "승인 대기" });
    expect(await within(table).findByText("#general")).toBeDefined();
    // The home step still leads: its hint and button, and nothing past it.
    const section = table.closest("section") as HTMLElement;
    expect(
      within(section).getByRole("heading", { name: "채널" }),
    ).toBeDefined();
    expect(within(section).getByText(/홈 채널을 먼저 고르세요/)).toBeDefined();
    expect(
      within(section).getByRole("button", { name: "홈 채널 고르기" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "채널 추가" })).toBeNull();
    expect(screen.queryByText("허용한 봇") === null).toBe(true);
    expect(screen.queryByRole("region", { name: "최근 기록" })).toBeNull();
    expect(screen.queryByRole("link", { name: "최근 기록" })).toBeNull();
  });

  test.each([
    ["with a home", true],
    ["with channels and no home", false],
  ])("%s, the tab reads whole, with no home step", async (_, home) => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [{ ...BINDING, home }] }),
      [`GET ${PATH}/slack/channels`]: listed,
    });
    const table = await screen.findByRole("list", { name: "연결된 채널" });
    expect(
      await within(table).findByRole("button", {
        name: "#general 메뉴",
      }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "홈 채널 고르기" })).toBeNull();
    expect(screen.queryByText(/홈 채널을 먼저 고르세요/)).toBeNull();
    expect(screen.getByRole("button", { name: "홈 지정" })).toBeDefined();
    expect(screen.getByRole("button", { name: "채널 추가" })).toBeDefined();
    expect(await screen.findByText("허용한 봇")).toBeDefined();
    // The names the home-step test looks for, so its absence checks can fail.
    expect(screen.getByRole("region", { name: "최근 기록" })).toBeDefined();
    expect(screen.getByRole("link", { name: "최근 기록" })).toBeDefined();
  });

  test("a member sees the channels of an agent with no home, with no stop", async () => {
    renderAt(DETAIL, {
      ...routes(APP, true),
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...holding([]),
      [`GET ${PATH}/slack-bindings`]: () =>
        json(200, { items: [{ ...BINDING, home: false }] }),
    });
    const table = await screen.findByRole("list", { name: "연결된 채널" });
    await waitFor(() => expect(table.textContent).toContain("켬"));
    // The channel's name is not known here, so any row's menu button counts.
    expect(within(table).queryByRole("button", { name: /메뉴$/ })).toBeNull();
    expect(within(table).queryAllByRole("switch")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "홈 채널 고르기" })).toBeNull();
  });

  test("turning a stopped channel on shows who stopped it and why, and asks a reason", async () => {
    let row: typeof BINDING = {
      ...BINDING,
      mode: "off",
      emergency_stop: {
        stopped_at: AT,
        stopped_by: { user_id: USER_ID, name: "관리자" },
        reason: "유출 의심",
      },
    };
    const { api } = renderAt(DETAIL, {
      ...routes(APP, true),
      [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [row] }),
      [`GET ${PATH}/slack/channels`]: listed,
      [`PATCH ${PATH}/slack-bindings`]: async (request: Request) => {
        const body = await request.json();
        row = { ...row, mode: body.mode, emergency_stop: null };
        return json(200, { slack_binding: row, receipt_id: ID });
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("switch", { name: "#general에서 사용" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 채널 긴급 정지 풀기: #general",
    });
    expect(dialog.textContent).toContain("관리자님이");
    expect(dialog.textContent).toContain("이유: 유출 의심");
    // Nothing is written by the switch itself.
    expect(api.calls.filter((call) => call.method === "PATCH")).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "풀기" }));
    expect(within(dialog).getByText("이유를 입력하세요.")).toBeDefined();
    expect(api.calls.filter((call) => call.method === "PATCH")).toEqual([]);
    await user.type(within(dialog).getByLabelText("이유"), "확인 끝");
    await user.click(within(dialog).getByRole("button", { name: "풀기" }));
    expect(
      await screen.findByText("#general의 긴급 정지를 풀었습니다."),
    ).toBeDefined();
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      channel_id: "C123",
      mode: "on",
      reason: "확인 끝",
      emergency_stopped_at: AT,
    });
    await waitFor(() => expect(screen.queryByText("긴급 정지됨")).toBeNull());
  });
});
