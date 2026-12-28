import { afterEach, describe, expect, test } from "bun:test";
import type { MemberView, SettingsConnection } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { assignedAgents } from "../test-support/agent-admins.ts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  GITHUB_SETTINGS,
  githubConnection,
  githubInstallation,
  githubSettings,
  json,
  me,
  memberMe,
  memberPage,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import {
  MODEL_CONNECTION,
  modelConnections,
  overview,
  overviewAgent,
} from "../test-support/fake-overview.ts";
import { appHarness } from "../test-support/render-app.tsx";

const harness = await appHarness();
const { screen, waitFor, within } = harness;

const settingsReads = (connections: readonly SettingsConnection[]) => ({
  "GET /v1/installation/settings/connections": modelConnections(...connections),
});

// An installation with a connection that lists a model and a GitHub App
// installed nowhere, unless a test says not.
const renderAt: typeof harness.renderAt = (path, routes, ...rest) =>
  harness.renderAt(
    path,
    {
      ...settingsReads([MODEL_CONNECTION]),
      [`GET ${GITHUB_SETTINGS}`]: () => json(200, githubSettings()),
      ...routes,
    },
    ...rest,
  );

const owner: MemberView = {
  user_id: USER_ID,
  email: "owner@example.com",
  display_name: "Owner",
  role: "owner",
  disabled_at: null,
  created_at: "2026-10-01T00:00:00.000Z",
};

const noSessions = {
  "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
};

const oneSession = {
  id: "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01",
  revision: 1,
  admission_state: "active",
  status: "idle",
  runtime: {
    kind: "claude_agent_sdk",
    version: "1.0.0",
    connection_id: "default",
    model: "model-default",
    permission_mode: "default",
  },
  repository_id: "demo",
  current_turn_id: null,
  queued_turn_count: 0,
  model: "model-default",
  last_event_at: null,
  created_at: "2026-10-01T00:00:00.000Z",
  updated_at: "2026-10-01T00:00:00.000Z",
};

async function states() {
  await screen.findByRole("heading", { name: "현황" });
  // Home has other lists; the checklist is the region named for it.
  return () =>
    checklistSteps().map((step) => {
      const state = step.getAttribute("data-state");
      return state === "todo" ? "pending" : state;
    });
}

function checklistSteps() {
  return within(screen.getByRole("region", { name: "시작하기" })).getAllByRole(
    "listitem",
  );
}

/** Each step's action link: its text and where it goes, done or not. */
function stepLinks() {
  return checklistSteps().map((step) => {
    const link = within(step).queryByRole("link");
    return link
      ? [link.textContent, link.getAttribute("href"), link.className]
      : null;
  });
}

describe("bootstrap checklist", () => {
  test("처음에는 소유자만 완료이고, 초대·에이전트·세션 단계는 각 화면으로 잇는다", async () => {
    const server = agentServer();
    const { api } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      "GET /v1/invites": () => json(200, { items: [] }),
      "GET /v1/agents": server.routes["GET /v1/agents"],
      ...noSessions,
    });
    const read = await states();
    await waitFor(() =>
      expect(api.calls.some((c) => c.path === "/v1/sessions")).toBe(true),
    );
    await waitFor(() =>
      expect(read()).toEqual([
        "done",
        "done",
        "done",
        "pending",
        "pending",
        "pending",
        "pending",
        "pending",
      ]),
    );
    const order = [...document.querySelectorAll("main section > div h2")].map(
      (heading) => heading.textContent,
    );
    expect(order[0]).toBe("시작하기");
    // The owner step has nothing to open; the next step to do gets the
    // primary button, the rest the outline one.
    const links = stepLinks();
    expect(links.map((link) => link?.slice(0, 2) ?? null)).toEqual([
      null,
      ["AI 모델", "/settings/workspace/model-connections"],
      ["AI 모델", "/settings/workspace/model-connections"],
      ["GitHub 연동", "/settings/workspace/integrations/github"],
      ["구성원 목록", "/members"],
      ["에이전트 목록", "/agents"],
      ["에이전트 목록", "/agents"],
      ["세션 목록", "/sessions"],
    ]);
    expect(
      links.map((link) => (link?.[2] ?? "").includes("bg-primary")),
    ).toEqual([false, false, false, true, false, false, false, false]);
    // The mockup's order: GitHub right after the model steps, Slack after the agent.
    expect(checklistSteps()[3]?.textContent).toContain("GitHub App 연결하기");
    expect(checklistSteps()[6]?.textContent).toContain("Slack 앱 연결하기");
  });

  describe("beside the rest of the overview", () => {
    const newInstall = (agents: Parameters<typeof overview>[0]) => ({
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      "GET /v1/invites": () => json(200, { items: [] }),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      ...noSessions,
      "GET /v1/overview": () => json(200, overview(agents)),
    });
    const regions = () =>
      [...document.querySelectorAll("main section h2")].map(
        (heading) => heading.textContent,
      );

    test("nothing has worked yet: the first steps are all there is", async () => {
      renderAt("/", newInstall({}));
      await states();
      await waitFor(() => expect(regions()).toEqual(["시작하기"]));
    });

    test("an agent has worked: the rest follows the steps left", async () => {
      renderAt(
        "/",
        newInstall({ agents: [overviewAgent(AGENT_ID, "도우미")] }),
      );
      await states();
      await waitFor(() =>
        expect(regions()).toEqual([
          "시작하기",
          "볼 일",
          "오늘",
          "에이전트",
          "비용",
        ]),
      );
    });
  });

  describe("GitHub 단계 건너뛰기", () => {
    const SKIP_KEY = `ap.home.skip-github.${WORKSPACE_ID}`;
    const skipRoutes = () => ({
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      "GET /v1/invites": () => json(200, { items: [] }),
      "GET /v1/agents": agentServer().routes["GET /v1/agents"],
      ...noSessions,
    });

    afterEach(() => {
      globalThis.localStorage.clear();
    });

    // Storage that refuses one method for the skip key and works for the rest.
    // happy-dom hands out bound methods once used, so a prototype spy misses.
    function refuse(method: "getItem" | "setItem") {
      const real = globalThis.localStorage;
      let refused = 0;
      const stub = new Proxy(real, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target);
          if (typeof value !== "function") return value;
          if (prop !== method) return value.bind(target);
          return (key: string, ...rest: string[]) => {
            if (key.startsWith("ap.home.skip-github.")) {
              refused += 1;
              throw new Error("blocked");
            }
            return (value as (...a: string[]) => unknown).call(
              target,
              key,
              ...rest,
            );
          };
        },
      });
      Object.defineProperty(globalThis, "localStorage", {
        value: stub,
        configurable: true,
        writable: true,
      });
      return {
        refused: () => refused,
        restore: () =>
          Object.defineProperty(globalThis, "localStorage", {
            value: real,
            configurable: true,
            writable: true,
          }),
      };
    }

    test('건너뛸 수 있고, 건너뛰면 단계가 빠지고 이 워크스페이스 키로 "1"이 남는다', async () => {
      const user = await setupUser();
      globalThis.localStorage.clear();
      renderAt("/", skipRoutes());
      const skip = await screen.findByRole("button", { name: "건너뛰기" });
      expect(
        checklistSteps().filter((step) => within(step).queryByText("건너뛰기")),
      ).toHaveLength(1);
      const step = checklistSteps()[3] as HTMLElement;
      expect(within(step).getByText(/건너뛸 수 있습니다/)).toBeTruthy();
      // Skip sits before the GitHub button on the same row.
      const connect = within(step).getByRole("link", { name: /GitHub 연동/ });
      expect(
        skip.compareDocumentPosition(connect) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      await user.click(skip);
      await waitFor(() =>
        expect(screen.queryByText("GitHub App 연결하기")).toBeNull(),
      );
      expect(screen.queryByRole("button", { name: "건너뛰기" })).toBeNull();
      expect(globalThis.localStorage.getItem(SKIP_KEY)).toBe("1");
    });

    test("이 워크스페이스 키가 저장된 채 열면 GitHub 단계가 없다", async () => {
      globalThis.localStorage.setItem(SKIP_KEY, "1");
      renderAt("/", skipRoutes());
      await waitFor(() => expect(checklistSteps()).toHaveLength(7));
      expect(screen.queryByText("GitHub App 연결하기")).toBeNull();
    });

    test("다른 워크스페이스 키만 저장돼 있으면 GitHub 단계가 있다", async () => {
      globalThis.localStorage.setItem(
        "ap.home.skip-github.other-workspace",
        "1",
      );
      renderAt("/", skipRoutes());
      await waitFor(() => expect(checklistSteps()).toHaveLength(8));
      expect(screen.getByText("GitHub App 연결하기")).toBeTruthy();
    });

    test("GitHub가 이미 설치된 홈에는 건너뛰기가 없다", async () => {
      renderAt("/", {
        ...skipRoutes(),
        [`GET ${GITHUB_SETTINGS}`]: () =>
          json(200, {
            ...githubSettings(),
            connections: [
              githubConnection({ installations: [githubInstallation()] }),
            ],
          }),
      });
      const read = await states();
      await waitFor(() => expect(read()[3]).toBe("done"));
      expect(screen.queryByRole("button", { name: "건너뛰기" })).toBeNull();
    });

    test("저장소를 읽지 못해도 홈이 그려지고 단계가 남는다", async () => {
      const storage = refuse("getItem");
      try {
        renderAt("/", skipRoutes());
        await waitFor(() => expect(checklistSteps()).toHaveLength(8));
        expect(storage.refused()).toBeGreaterThan(0);
        expect(screen.getByText("GitHub App 연결하기")).toBeTruthy();
      } finally {
        storage.restore();
      }
    });

    test("저장소에 쓰지 못해도 누른 뒤 그 화면에서는 단계가 빠진다", async () => {
      const user = await setupUser();
      const storage = refuse("setItem");
      try {
        renderAt("/", skipRoutes());
        await user.click(
          await screen.findByRole("button", { name: "건너뛰기" }),
        );
        await waitFor(() =>
          expect(screen.queryByText("GitHub App 연결하기")).toBeNull(),
        );
        expect(storage.refused()).toBe(1);
      } finally {
        storage.restore();
      }
    });
  });

  test("초대를 보냈고 활성 release가 있는 에이전트가 있으면 두 단계가 완료다", async () => {
    const server = agentServer();
    const agent = { ...server.detail().agent, active_settings_id: "rel-1" };
    renderAt("/", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      "GET /v1/invites": () =>
        json(200, {
          items: [
            {
              id: "9e8d7c6b-5a49-4382-9170-6f5e4d3c2b1a",
              workspace_id: me().workspace?.id,
              email: "late@example.com",
              role: "member",
              invited_by: USER_ID,
              status: "pending",
              expires_at: "2026-10-18T00:00:00.000Z",
              accepted_at: null,
              revoked_at: null,
              created_at: "2026-10-11T00:00:00.000Z",
            },
          ],
        }),
      "GET /v1/agents": () => json(200, { items: [agent], next_cursor: null }),
      ...noSessions,
    });
    const read = await states();
    await waitFor(() =>
      expect(read()).toEqual([
        "done",
        "done",
        "done",
        "pending",
        "done",
        "done",
        "pending",
        "pending",
      ]),
    );
    expect(agent.id).toBe(AGENT_ID);
  });

  // An owner alone, no invites, no agents, no sessions, unless a row changes it.
  const CHECKLIST_READS = [
    {
      name: "만들기만 하고 활성화하지 않은 에이전트는 아직이다",
      routes: () => ({
        "GET /v1/members": () =>
          json(
            200,
            memberPage({
              items: [owner, { ...owner, user_id: AGENT_ID }],
              next_cursor: null,
            }),
          ),
        "GET /v1/agents": agentServer().routes["GET /v1/agents"],
      }),
      states: [
        "done",
        "done",
        "done",
        "pending",
        "done",
        "pending",
        "pending",
        "pending",
      ],
    },
    {
      name: "구성원은 혼자인데 초대 조회가 실패하면 초대 단계는 모른다",
      routes: () => ({
        "GET /v1/invites": () => apiError(500, "INTERNAL", "boom"),
      }),
      states: [
        "done",
        "done",
        "done",
        "pending",
        "unknown",
        "pending",
        "pending",
        "pending",
      ],
    },
    {
      name: "소유자에게는 내 세션이 하나라도 있으면 세션 단계가 완료다",
      routes: () => ({
        "GET /v1/sessions": () =>
          json(200, { items: [oneSession], next_cursor: null }),
      }),
      states: [
        "done",
        "done",
        "done",
        "pending",
        "pending",
        "pending",
        "pending",
        "done",
      ],
    },
    {
      name: "세션 목록을 읽지 못하면 세션 단계는 모른다",
      routes: () => ({
        "GET /v1/sessions": () => apiError(500, "INTERNAL", "boom"),
      }),
      states: [
        "done",
        "done",
        "done",
        "pending",
        "pending",
        "pending",
        "pending",
        "unknown",
      ],
    },
    {
      name: "Slack 앱이 설치된 에이전트가 하나라도 있으면 Slack 단계가 완료다",
      routes: () => ({
        "GET /v1/agents/counts": () =>
          json(200, {
            counts: {
              all: 1,
              assigned: 1,
              active: 0,
              draft: 1,
              inactive: 0,
              without_manager: 0,
              slack_installed: 1,
            },
          }),
      }),
      states: [
        "done",
        "done",
        "done",
        "pending",
        "pending",
        "pending",
        "done",
        "pending",
      ],
    },
    {
      name: "Slack 설치 수를 주지 않는 옛 서버에서는 Slack 단계는 모른다",
      routes: () => ({
        "GET /v1/agents/counts": () =>
          json(200, {
            counts: {
              all: 1,
              assigned: 1,
              active: 0,
              draft: 1,
              inactive: 0,
              without_manager: 0,
            },
          }),
      }),
      states: [
        "done",
        "done",
        "done",
        "pending",
        "pending",
        "pending",
        "unknown",
        "pending",
      ],
    },
    {
      name: "GitHub App이 어디든 설치되어 있으면 GitHub 단계가 완료다",
      routes: () => ({
        [`GET ${GITHUB_SETTINGS}`]: () =>
          json(200, {
            ...githubSettings(),
            connections: [
              githubConnection({ installations: [githubInstallation()] }),
            ],
          }),
      }),
      states: [
        "done",
        "done",
        "done",
        "done",
        "pending",
        "pending",
        "pending",
        "pending",
      ],
    },
    {
      name: "App을 등록만 하고 설치하지 않았으면 GitHub 단계는 아직이다",
      routes: () => ({
        [`GET ${GITHUB_SETTINGS}`]: () =>
          json(200, { ...githubSettings(), connections: [githubConnection()] }),
      }),
      states: [
        "done",
        "done",
        "done",
        "pending",
        "pending",
        "pending",
        "pending",
        "pending",
      ],
    },
    {
      name: "설치 목록을 읽지 못한 App만 있으면 GitHub 단계는 모른다",
      routes: () => ({
        [`GET ${GITHUB_SETTINGS}`]: () =>
          json(200, {
            ...githubSettings(),
            connections: [
              githubConnection({
                check: {
                  state: "failed",
                  reason_code: "github_app_auth_failed",
                  checked_at: "2026-11-01T00:00:00.000Z",
                },
              }),
            ],
          }),
      }),
      states: [
        "done",
        "done",
        "done",
        "unknown",
        "pending",
        "pending",
        "pending",
        "pending",
      ],
    },
    {
      name: "GitHub 설정을 읽지 못하면 GitHub 단계는 모른다",
      routes: () => ({
        [`GET ${GITHUB_SETTINGS}`]: () => apiError(500, "INTERNAL", "boom"),
      }),
      states: [
        "done",
        "done",
        "done",
        "unknown",
        "pending",
        "pending",
        "pending",
        "pending",
      ],
    },
  ];

  test("the checklist reads are ten rows", () => {
    expect(CHECKLIST_READS).toHaveLength(10);
  });

  test.each(CHECKLIST_READS)("$name", async ({ routes, states: expected }) => {
    renderAt("/", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      "GET /v1/invites": () => json(200, { items: [] }),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      ...noSessions,
      ...routes(),
    });
    const read = await states();
    await waitFor(() => expect(read()).toEqual(expected));
  });

  test("워크스페이스를 관리하지 못하면 GitHub 단계가 없고 GitHub 설정도 읽지 않는다", async () => {
    const self = me();
    const { api } = renderAt("/", {
      "GET /v1/auth/me": () =>
        json(200, {
          ...self,
          permissions: self.permissions.filter(
            (action) => action !== "workspace.manage",
          ),
        }),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      "GET /v1/invites": () => json(200, { items: [] }),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      ...noSessions,
    });
    const read = await states();
    await waitFor(() => expect(read()).toHaveLength(7));
    expect(stepLinks().map((link) => link?.[1])).not.toContain(
      "/settings/workspace/integrations/github",
    );
    expect(api.calls.some((call) => call.path === GITHUB_SETTINGS)).toBe(false);
  });

  test("에이전트 관리자에게는 시작하기를 보이지 않고 구성원·초대·에이전트 목록을 묻지 않는다", async () => {
    // What the server answers a member; the record shows it was never asked.
    const forbidden = () => apiError(403, "FORBIDDEN", "not allowed");
    const { api } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/members": forbidden,
      "GET /v1/invites": forbidden,
      "GET /v1/agents": forbidden,
      "GET /v1/assigned-agents": () =>
        assignedAgents([agentServer().detail().agent]),
      "GET /v1/overview": () => json(200, overview()),
      ...noSessions,
    });
    await screen.findByRole("region", { name: "오늘" });
    const asked = api.calls
      .filter(
        (c) =>
          ["/v1/members", "/v1/invites", "/v1/agents"].includes(c.path) &&
          // The shell's own, for the characters it draws.
          !(c.path === "/v1/agents" && c.search.includes("limit=100")),
      )
      .map((c) => `${c.method} ${c.path}`);
    expect(asked).toEqual([]);
    expect(screen.queryByRole("region", { name: "시작하기" }) === null).toBe(
      true,
    );
  });

  test("빈 설치의 소유자에게는 모델 연결과 모델 단계가 아직이고, 다음 할 일은 연결이다", async () => {
    const { api } = renderAt("/", {
      ...settingsReads([]),
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      "GET /v1/invites": () => json(200, { items: [] }),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      ...noSessions,
    });
    const read = await states();
    await waitFor(() =>
      expect(read()).toEqual([
        "done",
        "pending",
        "pending",
        "pending",
        "pending",
        "pending",
        "pending",
        "pending",
      ]),
    );
    expect(checklistSteps()[1]?.textContent).toContain("모델 연결 추가하기");
    expect(checklistSteps()[2]?.textContent).toContain(
      "모델 연결에 사용할 모델 정하기",
    );
    const links = stepLinks();
    expect(
      links.map((link) => (link?.[2] ?? "").includes("bg-primary")),
    ).toEqual([false, true, false, false, false, false, false, false]);
    expect(
      api.calls.some((c) => c.path === "/v1/installation/settings/connections"),
    ).toBe(true);
  });

  test("사용 중지되거나 값이 없는 연결만 있으면 연결 단계는 아직이다", async () => {
    renderAt("/", {
      ...settingsReads([
        { ...MODEL_CONNECTION, state: "disabled" },
        { ...MODEL_CONNECTION, id: "empty", state: "needs_value" },
      ]),
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      "GET /v1/invites": () => json(200, { items: [] }),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      ...noSessions,
    });
    const read = await states();
    await waitFor(() =>
      expect(read().slice(0, 3)).toEqual(["done", "pending", "pending"]),
    );
  });
});
