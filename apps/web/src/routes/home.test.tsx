import {
  afterEach,
  describe,
  expect,
  jest,
  setSystemTime,
  test,
} from "bun:test";
import type {
  AgentListItem,
  LinkedAccount,
  MemberView,
  SettingsConnection,
} from "@werft-ai/contracts";
import { useMinute } from "@werft-ai/react/components";
import { formatElapsed } from "@werft-ai/ui";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import demo from "../demo/fixtures.json";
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
import { appHarness } from "../test-support/render-app.tsx";

const harness = await appHarness();
const { act, renderHook, screen, waitFor, within } = harness;

const CONNECTION: SettingsConnection = {
  id: "anthropic-main",
  origin: "console",
  state: "active",
  kind: "anthropic",
  endpoint: "https://api.anthropic.com",
  billing: "per_token",
  auth_kind: "api_key",
  credential: { source: "stored", last4: "abcd" },
  models: ["claude-sonnet-5"],
  model_families: null,
  created_at: "2026-10-01T00:00:00.000Z",
  disabled_at: null,
};

const settingsReads = (connections: readonly SettingsConnection[]) => ({
  "GET /v1/installation/settings/connections": () =>
    json(200, {
      items: connections,
      credential_hosts: null,
      endpoint_defaults: {},
    }),
});

// An installation with a connection that lists a model and a GitHub App
// installed nowhere, unless a test says not.
const renderAt: typeof harness.renderAt = (path, routes, ...rest) =>
  harness.renderAt(
    path,
    {
      ...settingsReads([CONNECTION]),
      [`GET ${GITHUB_SETTINGS}`]: () => json(200, githubSettings()),
      ...routes,
    },
    ...rest,
  );

const owner: MemberView = {
  user_id: USER_ID,
  email: "owner@example.com",
  display_name: "Owner",
  role: "admin",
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
              administered: 1,
              active: 0,
              draft: 1,
              inactive: 0,
              ownerless: 0,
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
              administered: 1,
              active: 0,
              draft: 1,
              inactive: 0,
              ownerless: 0,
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

  test("관리 권한이 없으면 시작하기를 보이지 않고 구성원·초대·에이전트 목록을 묻지 않는다", async () => {
    // What the server answers a member; the record shows it was never asked.
    const forbidden = () => apiError(403, "FORBIDDEN", "not allowed");
    const { api } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/members": forbidden,
      "GET /v1/invites": forbidden,
      "GET /v1/agents": forbidden,
      "GET /v1/administered-agents": () => json(200, { items: [] }),
      ...noSessions,
    });
    await screen.findByRole("region", { name: "지금" });
    await waitFor(() =>
      expect(api.calls.some((c) => c.path === "/v1/sessions")).toBe(true),
    );
    expect(
      api.calls
        .filter((c) =>
          ["/v1/members", "/v1/invites", "/v1/agents"].includes(c.path),
        )
        .map((c) => `${c.method} ${c.path}`),
    ).toEqual([]);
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
        { ...CONNECTION, state: "disabled" },
        { ...CONNECTION, id: "empty", state: "needs_value" },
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

describe("현황", () => {
  const inDays = (days: number) =>
    new Date(Date.now() + days * 86_400_000 + 60_000).toISOString();
  const ago = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000 - 1_000).toISOString();
  const forbidden = () => apiError(403, "FORBIDDEN", "not allowed");

  // The client checks every answer against the contract, so the answers start
  // from the demo build's recorded ones.
  const recorded = (path: string) => {
    const found = Object.entries(demo.responses).find(
      ([key]) => key === path || key.startsWith(`${path}?`),
    );
    return JSON.parse(JSON.stringify((found?.[1] as { json: unknown }).json));
  };
  const limits = (usage: object = {}) => {
    const answer = recorded("/v1/limits");
    Object.assign(answer.usage, {
      outputs: {
        used_bytes: 314572800,
        updated_at: "2026-10-24T12:35:00Z",
        complete: true,
      },
      ...usage,
    });
    return answer;
  };
  const series = (buckets: readonly object[], unknownCalls = 0) => {
    const answer = recorded("/v1/usage/series");
    const bucket = answer.buckets[0];
    return {
      ...answer,
      bucket: "day",
      unknown_price: { call_count: unknownCalls, token_count: unknownCalls },
      buckets: buckets.map((own) => ({ ...bucket, ...own })),
    };
  };
  const breakdown = (rows: readonly object[]) => {
    const answer = recorded("/v1/usage/breakdown");
    const row = answer.rows[0];
    return { ...answer, rows: rows.map((own) => ({ ...row, ...own })) };
  };
  const request = (created_at: string) => ({
    kind: "permission",
    request_id: `req-${created_at}`,
    turn_id: "turn-1",
    attempt_id: "attempt-1",
    created_at,
    expires_at: "2026-10-23T09:30:00.000Z",
    tool: "Bash",
    input: { command: "ls" },
  });

  const waiting = (n: number) => ({
    ...oneSession,
    id: `1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5${n}`,
    status: "needs_input",
  });
  const waits = (minutes: readonly number[]) => ({
    "GET /v1/sessions?status=needs_input": () =>
      json(200, {
        items: minutes.map((_, n) => waiting(n)),
        next_cursor: null,
      }),
    ...Object.fromEntries(
      minutes.map((age, n) => [
        `GET /v1/sessions/${waiting(n).id}/pending-requests`,
        () =>
          json(200, {
            answerable: true,
            items: [request(ago(age))],
          }),
      ]),
    ),
  });

  const listed = (
    actions: readonly (string | null)[],
    pendingChannels: readonly number[] = [],
    parked: readonly number[] = [],
    next_cursor: string | null = null,
  ) => {
    const base = agentServer().detail().agent;
    return () =>
      json(200, {
        items: actions.map((action, n) => ({
          ...base,
          id: `5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8${n}`,
          name: `에이전트 ${n}`,
          summary: {
            version: {
              version_no: 1,
              role: "reviewer",
              instructions: "Review.",
              mcp_servers: [],
            },
            connection_id: null,
            settings_label: null,
            settings_model: null,
            admins: ["Owner"],
            needs_input_count: 0,
            running_count: 0,
            slack_action: action,
            pending_channel_count: pendingChannels[n] ?? 0,
            parked_wait_count: parked[n] ?? 0,
            engine: null,
            channels: [],
          },
        })),
        next_cursor,
      });
  };

  const budgetAgent = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c80";
  const budget =
    (spent: number, stopped: boolean, limit = 100) =>
    () =>
      json(200, {
        agent_id: budgetAgent,
        limit: { cost_usd: limit },
        revision: "1",
        usage: {
          time_zone: "Asia/Seoul",
          agent_stop_percent: 80,
          estimated_call_count: 0,
          period_start: new Date(Date.now() - 10 * 86_400_000)
            .toISOString()
            .slice(0, 10),
          cost_usd: {
            spent,
            billed: spent,
            converted: 0,
            reserved: 0,
            agent_stopped: stopped || spent >= 80,
            stopped,
          },
          tokens: { spent: 0, reserved: 0 },
        },
        unpriced_model: null,
      });
  const budgetAlerts = (percent: 80 | 100, short?: true) => () =>
    json(200, {
      items: [
        {
          agent_id: budgetAgent,
          agent_name: "배포 지기",
          percent,
          ...(short ? { short } : {}),
          period_start: "2026-12-01",
          reached_at: "2026-12-10T00:00:00.000Z",
        },
      ],
    });

  const expiringKey = {
    id: "9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    kind: "agent",
    name: "배포 키",
    workspace_id: WORKSPACE_ID,
    agent_id: AGENT_ID,
    created_by: USER_ID,
    created_by_user: null,
    scopes: ["sessions:read"],
    created_at: "2026-10-01T00:00:00.000Z",
    expires_at: inDays(3),
    revoked_at: null,
    last_used_at: null,
    lifetime_applied_at: null,
  };

  const routes = () => ({
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/members": () =>
      json(200, memberPage({ items: [owner], next_cursor: null })),
    "GET /v1/invites": () => json(200, { items: [] }),
    "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
    ...noSessions,
    "GET /v1/limits": () => json(200, limits()),
  });

  const region = (name: string) => screen.findByRole("region", { name });
  // A boolean: `toBeNull` on a found element prints the whole DOM graph, which
  // took gigabytes when one of these failed.
  const absent = (element: Element | null) =>
    expect(element === null).toBe(true);
  const linkedTo = (
    provider: LinkedAccount["provider"],
    status: LinkedAccount["status"] = "active",
  ): LinkedAccount => ({
    id: crypto.randomUUID(),
    user_id: USER_ID as LinkedAccount["user_id"],
    provider,
    external_tenant: "T0HANBIT",
    external_user_id: "U0SEOYUN",
    external_tenant_name: null,
    external_user_name: null,
    status,
    verified_at: "2026-12-01T03:00:00.000Z",
    revision: 1,
    expires_at: null,
  });
  const todoRows = async () =>
    within(await screen.findByRole("list", { name: "할 일" }))
      .getAllByRole("listitem")
      .map((row) => [
        row.querySelector("p")?.textContent,
        [...row.querySelectorAll("a")].at(-1)?.getAttribute("href") ?? null,
      ]);

  test("the overview opens with four now figures", async () => {
    renderAt("/", {
      ...routes(),
      ...waits([125]),
      "GET /v1/sessions?status=running": () =>
        json(200, {
          items: [{ ...oneSession, title: "주간 문의 요약" }],
          next_cursor: null,
        }),
    });
    const now = await region("지금");
    await waitFor(() =>
      expect(
        within(now)
          .getAllByRole("link")
          .map((link) => [link.textContent, link.getAttribute("href")]),
      ).toEqual([
        ["진행 중1주간 문의 요약", "/sessions?status=running"],
        ["답변 대기4가장 오래 2시간", "/sessions?status=needs_input"],
        ["쉬는 중14다음 말을 기다리는 세션", "/sessions?status=idle"],
        ["실행 자리4 / 10기다리는 일 없음", "/operations#seats"],
      ]),
    );
    expect(
      screen.getByText("워크스페이스가 지금 어떤지와 어드민이 볼 일입니다."),
    ).toBeTruthy();
    // The idle card's fixed sentence wraps: Japanese was cut at 390px.
    expect(screen.getByText("다음 말을 기다리는 세션").className).not.toContain(
      "truncate",
    );
    for (const gone of [
      "한눈에 보기",
      "전체 사용량",
      "확인할 항목",
      "최근 세션",
      "답이 필요한 요청",
    ])
      absent(screen.queryByRole("heading", { name: gone }));
  });

  test("a member gets their own counts and no seat figure", async () => {
    const { api } = renderAt("/", {
      ...routes(),
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/administered-agents": () => json(200, { items: [] }),
      "GET /v1/limits": forbidden,
      "GET /v1/sessions/counts": () =>
        json(200, {
          counts: {
            queued: 0,
            running: 2,
            needs_input: 0,
            idle: 1001,
            failed: 0,
            stopped: 0,
          },
          total: 1001,
        }),
    });
    const now = await region("지금");
    await waitFor(() =>
      expect(
        within(now)
          .getAllByRole("link")
          .map((link) => link.querySelector("span.mt-1")?.textContent),
      ).toEqual(["2", "0", "1,000+"]),
    );
    expect(api.calls.some((call) => call.path === "/v1/limits")).toBe(false);
  });

  // One line per install past its deadline, for admins alone, at both places.
  const OVERDUE = `GET /v1/workspaces/${WORKSPACE_ID}/slack/overdue-purges`;
  const overdue = () =>
    json(200, {
      items: [
        {
          installation_id: "019a0000-0000-7000-8000-0000000000d1",
          team_id: "T0GONE",
          agent_name: "배포 지기",
          due_at: "2026-12-01T03:00:00.000Z",
        },
        {
          installation_id: "019a0000-0000-7000-8000-0000000000d2",
          team_id: "T0OTHER",
          agent_name: null,
          due_at: "2026-12-02T03:00:00.000Z",
        },
      ],
    });
  const OVERDUE_NOTES = [
    "배포 지기 앱 · Slack 워크스페이스 T0GONE · 기한 2026년 12월 1일. Werft가 자동으로 다시 시도합니다.",
    "Slack 워크스페이스 T0OTHER · 기한 2026년 12월 2일.",
  ];

  test("an overdue Slack deletion is one to-do per install", async () => {
    renderAt("/", { ...routes(), [OVERDUE]: overdue });
    const title = "Slack 기록 삭제가 기한을 지났습니다";
    const link = "/settings/workspace/integrations/slack";
    await waitFor(async () =>
      expect(await todoRows()).toEqual([
        [title, link],
        [title, link],
      ]),
    );
    const todo = await region("할 일");
    for (const note of OVERDUE_NOTES) expect(todo.textContent).toContain(note);
  });

  test("the Slack screen keeps the same lines, with nothing to close them", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      ...routes(),
      [OVERDUE]: overdue,
    });
    const lines = await screen.findByRole("list", {
      name: "Slack 기록 삭제가 기한을 지났습니다",
    });
    for (const note of OVERDUE_NOTES) expect(lines.textContent).toContain(note);
    expect(within(lines).queryAllByRole("button")).toEqual([]);
  });

  test("a member is not told of an overdue deletion, nor asks", async () => {
    const { api } = renderAt("/", {
      ...routes(),
      "GET /v1/auth/me": () => json(200, memberMe()),
      [OVERDUE]: overdue,
    });
    const todo = await region("할 일");
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === "/v1/api-keys")).toBe(true),
    );
    expect(todo.textContent).not.toContain("T0GONE");
    expect(api.calls.some((call) => call.path.includes("overdue"))).toBe(false);
  });

  test("to-dos of one kind are one row with a link", async () => {
    renderAt("/", {
      ...routes(),
      ...waits([125, 45, 5]),
      "GET /v1/agents": listed(["install", "install", "install"], [1]),
      "GET /v1/api-keys": () =>
        json(200, { items: [expiringKey], next_cursor: null }),
    });
    await waitFor(async () =>
      expect(await todoRows()).toEqual([
        [
          "답을 30분 넘게 기다리는 세션이 2개 있습니다",
          "/sessions?status=needs_input",
        ],
        ["Slack 앱 설치 대기 · 3곳", "/agents"],
        ["Slack 채널 승인 대기", `/agents/${budgetAgent}?tab=slack`],
        ["곧 만료되는 API 키가 1개 있습니다", "/account#api-keys"],
      ]),
    );
    const todo = await region("할 일");
    expect(todo.querySelector("h2 + span")?.textContent).toContain("4");
    expect(
      within(todo).getByRole("link", { name: "배포 키" }).getAttribute("href"),
    ).toBe("/account#agent-keys");
    expect(
      within(todo)
        .getByRole("link", { name: "수신함 열기" })
        .getAttribute("href"),
    ).toBe("/inbox");
  });

  test.each([
    ["neither", [], ["slack", "github"], "Slack, GitHub"],
    [
      "one, the other unlinked again",
      [linkedTo("slack"), linkedTo("github", "revoked")],
      ["slack", "github"],
      "GitHub",
    ],
    [
      "both",
      [linkedTo("slack"), linkedTo("github")],
      ["slack", "github"],
      null,
    ],
    ["neither, with nothing set up to link", [], [], null],
  ])(
    "accounts to link are one to-do: %s",
    async (_what, items, linkable_providers, services) => {
      const { api } = renderAt("/", {
        ...routes(),
        "GET /v1/linked-accounts": () =>
          json(200, { items, linkable_providers }),
      });
      await waitFor(() =>
        expect(
          api.calls.some((call) => call.path === "/v1/linked-accounts"),
        ).toBe(true),
      );
      await waitFor(async () =>
        expect(await todoRows()).toEqual([
          services === null
            ? ["지금 볼 일이 없습니다.", null]
            : [
                `내 ${services} 계정을 아직 연결하지 않았습니다`,
                "/account#linked-accounts",
              ],
        ]),
      );
    },
  );

  test.each([
    [
      85,
      false,
      "배포 지기가 이번 달 예산의 85%를 써서 스스로 하는 일이 멈췄습니다",
      /^이 속도면 .+에 다 씁니다\./,
    ],
    [100, true, "배포 지기가 이번 달 예산을 다 썼습니다", /^다음 달 1일까지/],
  ])(
    "an agent stopped by its budget at %d is a to-do",
    async (spent, stopped, title, note) => {
      renderAt("/", {
        ...routes(),
        "GET /v1/usage/breakdown": () =>
          json(200, breakdown([{ key: budgetAgent, label: "배포 지기" }])),
        [`GET /v1/agents/${budgetAgent}/budget-limit`]: budget(spent, stopped),
      });
      const todo = await region("할 일");
      expect(await within(todo).findByText(title)).toBeTruthy();
      expect(within(todo).getByText(note)).toBeTruthy();
      expect(
        within(todo)
          .getByRole("link", { name: "예산 보기" })
          .getAttribute("href"),
      ).toBe(`/agents/${budgetAgent}?tab=settings`);
    },
  );

  test.each([
    ["listed for its cost", [{ key: budgetAgent, label: "배포 지기" }]],
    ["with no cost yet", []],
  ])(
    "an agent %s whose budget refused a call is one to-do though it has room",
    async (_what, rows) => {
      renderAt("/", {
        ...routes(),
        "GET /v1/usage/breakdown": () => json(200, breakdown(rows)),
        "GET /v1/agent-budget-alerts": budgetAlerts(100),
        [`GET /v1/agents/${budgetAgent}/budget-limit`]: budget(20, false),
      });
      const todo = await region("할 일");
      expect(
        await within(todo).findAllByText(
          "배포 지기가 이번 달 예산을 다 썼습니다",
        ),
      ).toHaveLength(1);
      expect(within(todo).getByText(/^다음 달 1일까지/)).toBeTruthy();
    },
  );

  test.each([
    [
      "for anyone",
      100,
      budget(90, false),
      "배포 지기가 이번 달 남은 예산이 모델을 한 번 부르기에는 모자라 멈췄습니다",
      "다음 달 1일에 풀리고, 그 전에는 월 예산을 올리면 풀립니다.",
    ],
    [
      "for its own work",
      80,
      budget(60, false),
      "배포 지기가 이번 달 남은 예산이 모델을 한 번 부르기에는 모자라 스스로 하는 일을 멈췄습니다",
      "다음 달 1일에 풀리고, 그 전에는 월 예산을 올리면 풀립니다.",
    ],
    [
      "for anyone, and is used up since",
      100,
      budget(100, true),
      "배포 지기가 이번 달 예산을 다 썼습니다",
      "다음 달 1일까지 새 호출을 시작하지 않습니다.",
    ],
  ] as const)(
    "an agent whose budget was too short for one call %s says so, and is told as used up only when it is",
    async (_what, percent, answer, title, note) => {
      renderAt("/", {
        ...routes(),
        "GET /v1/usage/breakdown": () => json(200, breakdown([])),
        "GET /v1/agent-budget-alerts": budgetAlerts(percent, true),
        [`GET /v1/agents/${budgetAgent}/budget-limit`]: answer,
      });
      const todo = await region("할 일");
      expect(await within(todo).findByText(title)).toBeTruthy();
      expect(within(todo).getByText(note)).toBeTruthy();
      expect(
        within(todo).getAllByRole("link", { name: "예산 보기" }),
      ).toHaveLength(1);
    },
  );

  test.each([
    ["its own work's line, since raised", 80, budget(20, false)],
    ["a budget of 0", 100, budget(20, true, 0)],
  ] as const)("%s is no to-do", async (_what, percent, answer) => {
    const { api } = renderAt("/", {
      ...routes(),
      "GET /v1/usage/breakdown": () =>
        json(200, breakdown([{ key: budgetAgent, label: "배포 지기" }])),
      "GET /v1/agent-budget-alerts": budgetAlerts(percent),
      [`GET /v1/agents/${budgetAgent}/budget-limit`]: answer,
    });
    const todo = await region("할 일");
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.path.endsWith("/budget-limit")),
      ).toBe(true),
    );
    await Bun.sleep(50);
    absent(within(todo).queryByRole("link", { name: "예산 보기" }));
  });

  // The words name the day once it is another one: midday, so it never is.
  const midday = new Date(2026, 11, 19, 12);
  const beforeMidday = (hours: number) =>
    new Date(midday.getTime() - hours * 3_600_000).toISOString();
  afterEach(() => {
    setSystemTime();
  });

  test.each([
    [
      "its key",
      [
        { model: "claude-sonnet-5", since: beforeMidday(5) },
        { model: null, since: beforeMidday(3) },
      ],
      "anthropic-main 연결의 키가 거절되고 있습니다",
    ],
    [
      "two models",
      [
        { model: "claude-sonnet-5", since: beforeMidday(2) },
        { model: "claude-opus-5", since: beforeMidday(3) },
      ],
      "anthropic-main 연결에서 이 모델이 거절되고 있습니다: claude-sonnet-5, claude-opus-5",
    ],
  ])(
    "a connection refused %s is one to-do, since when, that opens the connections",
    async (_what, refusals, title) => {
      setSystemTime(midday);
      renderAt("/", {
        ...routes(),
        ...settingsReads([
          { ...CONNECTION, refusals },
          { ...CONNECTION, id: "fine", refusals: [] },
          { ...CONNECTION, id: "off", state: "disabled", refusals },
          { ...CONNECTION, id: "older-api" },
        ]),
      });
      const todo = await region("할 일");
      expect(await within(todo).findByText(title)).toBeTruthy();
      expect(
        within(todo).getByText("3시간 전부터 거절되고 있습니다."),
      ).toBeTruthy();
      expect(
        within(todo)
          .getAllByRole("link", { name: "AI 모델에서 보기" })
          .map((link) => link.getAttribute("href")),
      ).toEqual(["/settings/workspace/model-connections"]);
    },
  );

  const keyTrouble = () => ({
    "GET /v1/installation-status": () =>
      json(200, {
        profile: "production",
        no_disk_quota: false,
        key_service_trouble: {
          reason: "key_disabled",
          since: beforeMidday(3),
        },
      }),
  });

  test.each([
    [
      "ko",
      "할 일",
      "저장한 비밀 값을 여는 AWS KMS 키를 쓸 수 없습니다",
      "3시간 전부터 쓸 수 없습니다.",
    ],
    [
      "en",
      "To do",
      "The AWS KMS key that opens stored credentials cannot be used",
      "First seen 3 hr ago.",
    ],
    [
      "ja",
      "やること",
      "保存した認証情報を開く AWS KMS のキーを使えません",
      "3 時間前から使えません。",
    ],
  ] as const)(
    "[보안] a key service that cannot be used is a to-do of an admin above the refused keys, in %s",
    async (locale, name, title, since) => {
      setSystemTime(midday);
      renderAt(
        "/",
        {
          ...routes(),
          ...settingsReads([
            {
              ...CONNECTION,
              refusals: [{ model: null, since: beforeMidday(5) }],
            },
          ]),
          ...keyTrouble(),
        },
        locale,
      );
      const todo = await region(name);
      expect(await within(todo).findByText(title)).toBeTruthy();
      expect(within(todo).getByText(since)).toBeTruthy();
      await waitFor(() =>
        expect(
          within(todo)
            .getAllByRole("listitem")
            .map((item) => [
              item.textContent?.includes(title),
              item.querySelector("a")?.getAttribute("href"),
            ]),
        ).toEqual([
          [true, "/settings/workspace/model-connections"],
          [false, "/settings/workspace/model-connections"],
        ]),
      );
    },
  );

  test("[보안] an admin who becomes a member is no longer told of the key service", async () => {
    let signedIn = me(undefined, "admin");
    const { services } = renderAt("/", {
      ...routes(),
      "GET /v1/auth/me": () => json(200, signedIn),
      ...keyTrouble(),
    });
    await screen.findByText(
      "저장한 비밀 값을 여는 AWS KMS 키를 쓸 수 없습니다",
    );
    signedIn = memberMe();
    await act(() => services.queryClient.invalidateQueries());
    await waitFor(() => expect(document.body.textContent).not.toContain("KMS"));
  });

  test("[보안] a member is not told of the key service, and the status is not asked for", async () => {
    const { api, services } = renderAt("/", {
      ...routes(),
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...keyTrouble(),
    });
    await screen.findByRole("heading", { name: "현황" });
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    expect(document.body.textContent).not.toContain("KMS");
    expect(
      api.calls.some((call) => call.path === "/v1/installation-status"),
    ).toBe(false);
  });

  test("an agent under its own-work stop is no to-do", async () => {
    const { api } = renderAt("/", {
      ...routes(),
      "GET /v1/usage/breakdown": () =>
        json(200, breakdown([{ key: budgetAgent, label: "배포 지기" }])),
      [`GET /v1/agents/${budgetAgent}/budget-limit`]: budget(79, false),
    });
    const todo = await region("할 일");
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.path.endsWith("/budget-limit")),
      ).toBe(true),
    );
    await Bun.sleep(50);
    absent(within(todo).queryByRole("link", { name: "예산 보기" }));
  });

  test.each([
    ["a key far from expiry", { ...expiringKey, expires_at: inDays(60) }, null],
    [
      "a far expiry an admin applied",
      {
        ...expiringKey,
        expires_at: inDays(60),
        lifetime_applied_at: "2026-10-23T09:00:00.000Z",
      },
      /최대 수명 적용/,
    ],
    [
      "a revoked key",
      { ...expiringKey, revoked_at: "2026-10-23T09:00:00.000Z" },
      null,
    ],
  ])("the key to-do for %s", async (_, key, note) => {
    const { api } = renderAt("/", {
      ...routes(),
      "GET /v1/api-keys": () => json(200, { items: [key], next_cursor: null }),
    });
    const todo = await region("할 일");
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === "/v1/api-keys")).toBe(true),
    );
    await Bun.sleep(50);
    if (note) expect(todo.textContent).toMatch(note);
    else absent(within(todo).queryByRole("link", { name: "배포 키" }));
  });

  test.each([
    [2, /2개가 받은 지 2분이 지나도록.*가장 오래된 글은/],
    [1, /1개가 받은 지 2분이 지나도록/],
  ])("%d mentions waiting are a to-do", async (count, text) => {
    renderAt("/", {
      ...routes(),
      "GET /v1/limits": () =>
        json(
          200,
          limits({
            mentions_waiting: { count, oldest_received_at: ago(5) },
          }),
        ),
    });
    const todo = await region("할 일");
    expect(await within(todo).findByText(text)).toBeTruthy();
  });

  test("a waiting list longer than one page names no stale wait", async () => {
    renderAt("/", {
      ...routes(),
      ...waits([125]),
      "GET /v1/sessions?status=needs_input": () =>
        json(200, { items: [waiting(0)], next_cursor: "next" }),
    });
    const todo = await region("할 일");
    await Bun.sleep(50);
    expect(todo.textContent).not.toContain("30분 넘게");
  });

  test("the cost card draws 30 days and the agents' cost and sessions", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/usage/series": () =>
        json(
          200,
          series([
            {
              date: "2026-10-22",
              session_count: 200,
              cost_usd: "400",
              conversation_cost_usd: "2.5",
            },
            {
              date: "2026-10-23",
              session_count: 112,
              cost_usd: "86.2",
              conversation_cost_usd: "9.98",
            },
          ]),
        ),
      "GET /v1/usage/summary": () =>
        json(200, { ...recorded("/v1/usage/summary"), cost_usd: "132.75" }),
      "GET /v1/usage/breakdown": () => {
        const answer = breakdown([
          {
            key: AGENT_ID,
            label: "문의 분류",
            session_count: 89,
            cost_usd: "180",
          },
          { key: null, label: null },
        ]);
        answer.rows[0].conversation.cost_usd = "5.75";
        return json(200, answer);
      },
    });
    const cost = await region("30일 비용");
    expect(await within(cost).findByText("$498.68")).toBeTruthy();
    expect(cost.textContent).toContain("추정 · 세션 $486.20 · 대화 $12.48");
    expect(
      within(cost)
        .getAllByRole("row")
        .map((row) => row.textContent),
    ).toEqual(["10/22$402.50", "10/23$96.18"]);
    const agents = within(cost).getByRole("list", {
      name: "에이전트별 비용과 세션 수",
    });
    await waitFor(() =>
      expect(
        within(agents)
          .getAllByRole("listitem")
          .map((row) => row.textContent),
      ).toEqual(["문분문의 분류$185.7589"]),
    );
    expect(
      await within(cost).findByText("세션 312개 · 내가 시작한 것 $132.75"),
    ).toBeTruthy();
    expect(
      within(cost).getByRole("link", { name: "사용량" }).getAttribute("href"),
    ).toBe("/operations/usage");
  });

  test.each([
    [
      "a waiting session's requests",
      `GET /v1/sessions/${waiting(0).id}/pending-requests`,
    ],
    ["the agents' Slack asks", "GET /v1/agents"],
    ["the keys", "GET /v1/api-keys"],
  ])("the to-dos wait for %s", async (_, route) => {
    const gate = Promise.withResolvers<void>();
    const answers = {
      ...routes(),
      ...waits([125]),
      "GET /v1/api-keys": () => json(200, { items: [], next_cursor: null }),
    } as Record<string, (request: Request) => Response | Promise<Response>>;
    const held = answers[route];
    const { api } = renderAt("/", {
      ...answers,
      [route]: async (request: Request) => {
        await gate.promise;
        return held?.(request) ?? json(500, {});
      },
    });
    await waitFor(() => expect(api.calls.length).toBeGreaterThan(3));
    await Bun.sleep(50);
    absent(screen.queryByRole("list", { name: "할 일" }));
    gate.resolve();
    expect(await screen.findByRole("list", { name: "할 일" })).toBeTruthy();
  });

  test("a stored size alone is no to-do", async () => {
    renderAt("/", { ...routes(), "GET /v1/limits": () => json(200, limits()) });
    const todo = await region("할 일");
    await waitFor(() =>
      expect(todo.textContent).toContain("지금 볼 일이 없습니다."),
    );
    expect(todo.textContent).not.toContain("300 MB");
  });

  test("a to-do list with rows has no empty line", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/limits": forbidden,
      "GET /v1/api-keys": () =>
        json(200, { items: [expiringKey], next_cursor: null }),
    });
    const todo = await region("할 일");
    await within(todo).findByRole("link", { name: "배포 키" });
    expect(todo.textContent).not.toContain("지금 볼 일이 없습니다.");
  });

  test("an agent's admin sees that agent's Slack and budget to-dos only", async () => {
    const other = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c81";
    const { api } = renderAt("/", {
      ...routes(),
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/administered-agents": async () => {
        const all = await listed(["install"])().json();
        // The list's card fields are not part of an administered agent.
        return json(200, {
          items: all.items.map(({ summary, ...agent }: AgentListItem) => agent),
        });
      },
      "GET /v1/agents": listed(["install"]),
      "GET /v1/limits": forbidden,
      "GET /v1/usage/breakdown": () =>
        json(
          200,
          breakdown([
            { key: budgetAgent, label: "배포 지기" },
            { key: other, label: "문서 지기" },
            { key: null, label: null },
          ]),
        ),
      [`GET /v1/agents/${budgetAgent}/budget-limit`]: budget(100, true),
    });
    const todo = await region("할 일");
    expect(
      await within(todo).findByText("배포 지기가 이번 달 예산을 다 썼습니다"),
    ).toBeTruthy();
    expect(await within(todo).findByText("Slack 앱 설치 대기")).toBeTruthy();
    expect(
      api.calls
        .map((call) => call.path)
        .filter((path) => path.endsWith("/budget-limit")),
    ).toEqual([`/v1/agents/${budgetAgent}/budget-limit`]);
  });

  test.each([
    ["never used", [], 85, 1],
    ["used too", [{ key: budgetAgent, label: "배포 지기" }], 85, 1],
    ["never used, its budget raised since", [], 20, 0],
  ] as const)(
    "an agent's admin sees its own work stopped, of an agent they %s",
    async (_what, rows, spent, times) => {
      const { api } = renderAt("/", {
        ...routes(),
        "GET /v1/auth/me": () => json(200, memberMe()),
        "GET /v1/administered-agents": () =>
          json(200, {
            items: [{ id: budgetAgent, name: "배포 지기", via: "user" }],
          }),
        "GET /v1/limits": forbidden,
        "GET /v1/usage/breakdown": () => json(200, breakdown([...rows])),
        "GET /v1/agent-budget-alerts": budgetAlerts(80),
        [`GET /v1/agents/${budgetAgent}/budget-limit`]: budget(spent, false),
      });
      const todo = await region("할 일");
      await waitFor(() =>
        expect(
          api.calls.filter((call) => call.path.endsWith("/budget-limit")),
        ).toHaveLength(1),
      );
      await Bun.sleep(50);
      expect(
        within(todo).queryAllByText(
          `배포 지기가 이번 달 예산의 ${spent}%를 써서 스스로 하는 일이 멈췄습니다`,
        ),
      ).toHaveLength(times);
      expect(
        within(todo).queryAllByRole("link", { name: "예산 보기" }),
      ).toHaveLength(times);
    },
  );

  test("an admin asks no budget for spend no agent made", async () => {
    const { api } = renderAt("/", {
      ...routes(),
      "GET /v1/usage/breakdown": () =>
        json(
          200,
          breakdown([
            { key: null, label: null },
            { key: budgetAgent, label: "배포 지기" },
          ]),
        ),
      [`GET /v1/agents/${budgetAgent}/budget-limit`]: budget(100, true),
    });
    const todo = await region("할 일");
    await within(todo).findByRole("link", { name: "예산 보기" });
    expect(api.calls.some((call) => call.path.includes("/null/"))).toBe(false);
    // With no expiring key there is no name to look up.
    expect(
      api.calls.some(
        (call) => call.path === "/v1/agents" && call.search.includes("ids="),
      ),
    ).toBe(false);
  });

  test("unnamed keys read as their agent's name or their kind", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/agents": listed([null]),
      "GET /v1/api-keys": () =>
        json(200, {
          items: [
            { ...expiringKey, name: null, agent_id: budgetAgent },
            {
              ...expiringKey,
              id: "8c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
              kind: "personal",
              name: null,
              agent_id: null,
            },
          ],
          next_cursor: null,
        }),
    });
    const todo = await region("할 일");
    const link = await within(todo).findByRole("link", { name: "에이전트 0" });
    expect(within(todo).getByRole("link", { name: "개인 키" })).toBeTruthy();
    const note = link.closest("p")?.textContent ?? "";
    expect(note.startsWith("에이전트 0 ")).toBe(true);
    expect(note.split(" · ")).toHaveLength(2);
  });

  test("someone who manages no agent looks no key's agent up by id", async () => {
    const { api } = renderAt("/", {
      ...routes(),
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/administered-agents": () => json(200, { items: [] }),
      "GET /v1/limits": forbidden,
      "GET /v1/api-keys": () =>
        json(200, {
          items: [{ ...expiringKey, name: null }],
          next_cursor: null,
        }),
    });
    const todo = await region("할 일");
    expect(
      await within(todo).findByRole("link", { name: /에이전트/ }),
    ).toBeTruthy();
    await Bun.sleep(50);
    expect(
      api.calls.some(
        (call) => call.path === "/v1/agents" && call.search.includes("ids="),
      ),
    ).toBe(false);
  });

  test("the invite to-do names the agent as Korean writes an object", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/agents": listed(["managing_channel_invite_needed"]),
    });
    const todo = await region("할 일");
    await waitFor(() =>
      expect(todo.textContent).toContain("/invite @에이전트 0을(를) 하면"),
    );
  });

  test("sessions parked on an approval are a to-do with their count", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/agents": listed([null, null, null], [], [1, 0, 2]),
    });
    await waitFor(async () =>
      expect(await todoRows()).toEqual([
        ["승인을 기다리며 멈춘 세션 3개", "/sessions?status=needs_input"],
      ]),
    );
    expect((await region("할 일")).textContent).toContain(
      "에이전트 0, 에이전트 2",
    );
  });

  test.each([
    ["events_failed", "이벤트 주소 다시 확인"],
    ["events_unverified", "이벤트 주소 확인"],
    ["install", "앱 설치"],
    ["reinstall", "앱 다시 설치"],
    ["home_unset", "홈 채널 고르기"],
    ["channel_pending", "Slack 탭 열기"],
    ["managing_channel_invite_needed", "초대 방법 보기"],
    // A value from a newer server than this page.
    ["some_future_action", "Slack 탭 열기"],
  ])("the %s to-do opens the agent's Slack tab", async (action, label) => {
    renderAt(
      "/",
      { ...routes(), "GET /v1/agents": listed([action]) },
      "ko",
      "warn",
    );
    const link = await within(await region("할 일")).findByRole("link", {
      name: `${label}: 에이전트 0`,
    });
    expect(link.textContent).toBe(label);
    expect(link.getAttribute("href")).toBe(`/agents/${budgetAgent}?tab=slack`);
  });

  test("a missing managing channel is fixed on the team's page", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/agents": listed(["managing_channel_unset"]),
    });
    const link = await within(await region("할 일")).findByRole("link", {
      name: "관리 채널 고르기: 에이전트 0",
    });
    expect(link.getAttribute("href")).toBe(
      `/members/teams/${agentServer().detail().agent.managing_team_id}`,
    );
  });

  test.each([
    ["en", "To-do", /Run \/invite @에이전트 0 there and the/],
    ["ja", "やること", /\/invite @에이전트 0 を実行すると/],
  ] as const)(
    "the %s invite line puts no Korean particle on the name",
    async (locale, _, text) => {
      renderAt(
        "/",
        {
          ...routes(),
          "GET /v1/agents": listed(["managing_channel_invite_needed"]),
        },
        locale,
      );
      expect(await screen.findByText(text)).toBeTruthy();
    },
  );

  test("a member's cost card says it is their own", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    expect(await region("내가 쓴 30일 비용")).toBeTruthy();
    absent(screen.queryByRole("region", { name: "30일 비용" }));
  });

  test("a cost series that failed draws no amount", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/usage/series": () => apiError(500, "INTERNAL", "boom"),
    });
    const cost = await region("30일 비용");
    // The agents' costs are unread here too, so there are two retries.
    await within(cost).findAllByRole("button", { name: "다시 시도" });
    expect(cost.textContent).not.toContain("$0.00");
  });

  const down = () => apiError(500, "INTERNAL", "boom");
  const never = () => new Promise<Response>(() => {});

  test.each([
    ["the waiting sessions", { "GET /v1/sessions?status=needs_input": down }],
    [
      "a waiting session's requests",
      {
        ...waits([125]),
        [`GET /v1/sessions/${waiting(0).id}/pending-requests`]: down,
      },
    ],
    ["the agents", { "GET /v1/agents": down }],
    ["the API keys", { "GET /v1/api-keys": down }],
    ["the skills", { "GET /v1/workspace/skills": down }],
    [
      "the egress requests",
      { "GET /v1/workspace/egress-allow-requests?state=open&limit=1": down },
    ],
    ["the limits", { "GET /v1/limits": down }],
  ])("to-dos with %s unread say so and offer a retry", async (_, failing) => {
    renderAt("/", { ...routes(), ...failing });
    const todo = await region("할 일");
    await waitFor(() =>
      expect(todo.textContent).toContain("읽지 못한 할 일이 있을 수 있습니다."),
    );
    expect(
      within(todo).getByRole("button", { name: "다시 시도" }),
    ).toBeTruthy();
    expect(todo.textContent).not.toContain("지금 볼 일이 없습니다.");
  });

  test("found to-dos do not hide that another read failed", async () => {
    let fail = true;
    const { api } = renderAt("/", {
      ...routes(),
      "GET /v1/agents": listed(["install"]),
      "GET /v1/api-keys": () =>
        fail ? down() : json(200, { items: [], next_cursor: null }),
    });
    const todo = await region("할 일");
    await within(todo).findByText("Slack 앱 설치 대기");
    await within(todo).findByText("읽지 못한 할 일이 있을 수 있습니다.");
    // The count beside the title stops short.
    expect(todo.querySelector("h2 + span")?.textContent).toContain("1+");
    fail = false;
    const asked = () =>
      api.calls.filter((call) => call.path === "/v1/api-keys").length;
    const before = asked();
    within(todo).getByRole("button", { name: "다시 시도" }).click();
    await waitFor(() => expect(asked()).toBeGreaterThan(before));
    await waitFor(() =>
      expect(todo.textContent).not.toContain("읽지 못한 할 일"),
    );
  });

  test("a to-do read still out is not an empty list", async () => {
    renderAt("/", { ...routes(), "GET /v1/workspace/skills": never });
    const todo = await region("할 일");
    await within(todo).findByText("할 일을 확인하는 중입니다.");
    expect(todo.textContent).not.toContain("지금 볼 일이 없습니다.");
  });

  test("found to-dos draw no count while a read is still out", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/agents": listed(["install"]),
      "GET /v1/workspace/skills": never,
    });
    const todo = await region("할 일");
    await within(todo).findByText("Slack 앱 설치 대기");
    expect(todo.querySelector("h2 + span")?.textContent ?? "").toBe("");
  });

  test.each([
    [
      "waiting sessions",
      {
        "GET /v1/agents": listed(["install"]),
        "GET /v1/sessions?status=needs_input": () =>
          json(200, { items: [], next_cursor: "next" }),
      },
    ],
    ["agents", { "GET /v1/agents": listed(["install"], [], [], "next") }],
  ])(
    "the count over a list of %s cut short stops short",
    async (_, partial) => {
      renderAt("/", { ...routes(), ...partial });
      const todo = await region("할 일");
      await waitFor(() =>
        expect(todo.querySelector("h2 + span")?.textContent).toContain("1+"),
      );
    },
  );

  test.each([
    [
      "waiting sessions",
      {
        "GET /v1/sessions?status=needs_input": () =>
          json(200, { items: [], next_cursor: "next" }),
      },
      "기다리는 세션이 더 있어 다 확인하지 못했습니다.",
      "/sessions?status=needs_input",
    ],
    [
      "agents",
      { "GET /v1/agents": listed([null], [], [], "next") },
      "에이전트가 더 있어 다 확인하지 못했습니다.",
      "/agents",
    ],
  ])("a list of %s cut short is not an empty list", async (...row) => {
    const [, partial, text, href] = row;
    renderAt("/", { ...routes(), ...partial });
    const todo = await region("할 일");
    const line = await within(todo).findByText(text);
    expect(line.closest("li")?.querySelector("a")?.getAttribute("href")).toBe(
      href,
    );
    expect(todo.textContent).not.toContain("지금 볼 일이 없습니다.");
  });

  test.each([
    ["failed", down],
    ["is still out", never],
  ])(
    "an operator's limits that %s draw no count of their own",
    async (_, limits) => {
      renderAt("/", {
        ...routes(),
        "GET /v1/limits": limits,
        "GET /v1/sessions/counts": () =>
          json(200, {
            counts: {
              queued: 0,
              running: 7,
              needs_input: 0,
              idle: 0,
              failed: 0,
              stopped: 0,
            },
            total: 7,
          }),
      });
      const now = await region("지금");
      await Bun.sleep(50);
      expect(
        within(now).getAllByRole("link")[0]?.querySelector("span.mt-1")
          ?.textContent,
      ).toBe("—");
      expect(now.textContent).not.toContain("볼 수 있는 세션만 센 수입니다.");
    },
  );

  test("an older server's counts are said to be of what the reader may view", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/limits": () => {
        const answer = limits();
        delete answer.usage.sessions;
        return json(200, answer);
      },
    });
    const now = await region("지금");
    await within(now).findByText("볼 수 있는 세션만 센 수입니다.");
  });

  test("a failed refetch of the limits drops the operator's figures", async () => {
    let down = false;
    const { services } = renderAt("/", {
      ...routes(),
      "GET /v1/limits": () =>
        down ? apiError(500, "INTERNAL", "down") : json(200, limits()),
      "GET /v1/sessions/counts": () =>
        json(200, {
          counts: {
            queued: 0,
            running: 7,
            needs_input: 0,
            idle: 0,
            failed: 0,
            stopped: 0,
          },
          total: 7,
        }),
    });
    const now = await region("지금");
    await waitFor(() => expect(now.textContent).toContain("4 / 10"));
    down = true;
    await services.queryClient.refetchQueries();
    await waitFor(() => expect(now.textContent).not.toContain("4 / 10"));
    // The reader's own 7 must not stand in for the installation's count.
    await waitFor(() =>
      expect(
        within(now).getAllByRole("link")[0]?.querySelector("span.mt-1")
          ?.textContent,
      ).toBe("—"),
    );
    expect(within(now).getByRole("button", { name: "다시 시도" })).toBeTruthy();
  });

  test("the cost note and bars hold while my own cost is unread", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/usage/summary": () => new Promise<Response>(() => {}),
      "GET /v1/usage/series": () => json(200, series([])),
      "GET /v1/usage/breakdown": () =>
        json(
          200,
          breakdown([{ key: AGENT_ID, label: "문의 분류", cost_usd: "180" }]),
        ),
    });
    const cost = await region("30일 비용");
    const list = await within(cost).findByRole("list", {
      name: "에이전트별 비용과 세션 수",
    });
    expect(list.querySelector<HTMLElement>("[style]")?.style.width).toBe(
      "100%",
    );
    await waitFor(() => expect(cost.textContent).toMatch(/세션 [\d,]+개/));
    expect(cost.textContent).not.toContain("내가 시작한 것");
  });

  test("a period of unpriced calls does not read as $0.00", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/usage/series": () => json(200, series([], 3)),
    });
    const cost = await region("30일 비용");
    await waitFor(() => expect(cost.textContent).toContain("금액 미상"));
    expect(cost.querySelector("p")?.textContent).not.toContain("$0.00");
  });
});

describe("홈의 대기 시간", () => {
  test("응답이 그대로여도 분마다 움직인다", () => {
    const at = "2026-10-23T09:00:00.000Z";
    jest.useFakeTimers({ now: new Date(at) });
    try {
      const { result, unmount } = renderHook(() => useMinute(true));
      expect(formatElapsed(at, "ko", result.current)).toBe("0분");
      act(() => jest.advanceTimersByTime(12 * 60_000));
      expect(formatElapsed(at, "ko", result.current)).toBe("12분");
      unmount();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("내가 속한 팀", () => {
  const TEAM = {
    id: "9e0f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b",
    name: "결제팀",
    role: "member",
  };
  const forbidden = () => apiError(403, "FORBIDDEN", "not allowed");
  const memberRoutes = {
    "GET /v1/auth/me": () => json(200, memberMe()),
    "GET /v1/members": forbidden,
    "GET /v1/invites": forbidden,
    "GET /v1/agents": forbidden,
  };

  test("구성원도 홈에서 속한 팀 이름으로 팀 화면을 연다", async () => {
    renderAt("/", {
      ...memberRoutes,
      "GET /v1/my-teams": () => json(200, { items: [TEAM], next_cursor: null }),
    });
    const section = await screen.findByRole("region", {
      name: "내가 속한 팀",
    });
    const link = within(section).getByRole("link", { name: "결제팀" });
    expect(link.getAttribute("href")).toBe(`/members/teams/${TEAM.id}`);
    // A member has no 구성원 item in the sidebar; this is their way to the list.
    expect(
      within(section)
        .getByRole("link", { name: "모든 팀" })
        .getAttribute("href"),
    ).toBe("/members/teams");
  });

  test("팀이 없는 구성원에게도 홈에서 팀 목록으로 가는 길이 남고, 설정의 모델 연결은 읽지 않는다", async () => {
    const { api } = renderAt("/", {
      ...memberRoutes,
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    const section = await screen.findByRole("region", {
      name: "내가 속한 팀",
    });
    expect(within(section).getByText("아직 속한 팀이 없습니다.")).toBeDefined();
    expect(
      within(section)
        .getByRole("link", { name: "모든 팀" })
        .getAttribute("href"),
    ).toBe("/members/teams");
    await Bun.sleep(50);
    expect(
      api.calls.filter((call) => call.path.includes("/settings/connections")),
    ).toEqual([]);
  });

  test("워크스페이스 관리자의 홈에는 팀 섹션이 없다", async () => {
    renderAt("/", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      "GET /v1/invites": () => json(200, { items: [] }),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/my-teams": () => json(200, { items: [TEAM], next_cursor: null }),
    });
    await screen.findByRole("region", { name: "지금" });
    await Bun.sleep(50);
    expect(screen.queryByRole("heading", { name: "내가 속한 팀" })).toBeNull();
  });
});

describe("내가 관리하는 에이전트", () => {
  const forbidden = () => apiError(403, "FORBIDDEN", "not allowed");
  const memberRoutes = {
    "GET /v1/auth/me": () => json(200, memberMe()),
    "GET /v1/members": forbidden,
    "GET /v1/invites": forbidden,
    "GET /v1/agents": forbidden,
  };

  test("관리자로 지정된 에이전트를 상세 링크로 보인다", async () => {
    const agent = agentServer().detail().agent;
    renderAt("/", {
      ...memberRoutes,
      "GET /v1/administered-agents": () => json(200, { items: [agent] }),
    });
    await screen.findByRole("heading", { name: "내가 관리하는 에이전트" });
    expect(
      screen.getByRole("link", { name: agent.name }).getAttribute("href"),
    ).toBe(`/agents/${AGENT_ID}`);
  });

  test("관리하는 에이전트가 없으면 섹션을 보이지 않는다", async () => {
    const { api } = renderAt("/", {
      ...memberRoutes,
      "GET /v1/administered-agents": () => json(200, { items: [] }),
    });
    await screen.findByRole("heading", { name: "현황" });
    await waitFor(() =>
      expect(api.calls.some((c) => c.path === "/v1/administered-agents")).toBe(
        true,
      ),
    );
    expect(
      screen.queryByRole("heading", { name: "내가 관리하는 에이전트" }),
    ).toBeNull();
  });

  test("모든 에이전트를 관리하는 소유자에게는 묻지도 보이지도 않는다", async () => {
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
    expect(api.calls.some((c) => c.path === "/v1/administered-agents")).toBe(
      false,
    );
    expect(
      screen.queryByRole("heading", { name: "내가 관리하는 에이전트" }),
    ).toBeNull();
  });
});
