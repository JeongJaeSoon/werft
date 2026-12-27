import { describe, expect, test } from "bun:test";
import type { components } from "@werft-ai/client";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { agentAdminReads } from "../../test-support/agent-admins.ts";
import {
  AGENT_ID,
  agentServer,
  asReader,
} from "../../test-support/fake-agents.ts";
import {
  apiError,
  GITHUB_SETTINGS,
  githubConnection,
  githubInstallation,
  githubSettings,
  json,
  me,
  memberMe,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";
import { githubAppState } from "../workspace-github-access.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PATH = `/v1/agents/${AGENT_ID}`;
const DETAIL = `/agents/${AGENT_ID}`;
const AT = "2026-12-01T00:00:00.000Z";
const open = { available: true, reason: null } as const;

// The agent's GitHub tab with its switch on or off and nothing chosen yet.
function githubTab(
  enabled: boolean,
): components["schemas"]["AgentGitHubResponse"] {
  return {
    enabled,
    active_settings_id: null,
    github: null,
    settings_revision: null,
    selected_repositories: [],
    start_repository_id: null,
    push_attached: "deny",
    legacy_defaults: null,
    options: {
      repository_ceiling_unset: false,
      repositories: [],
      features: {
        workflows: open,
        actions: open,
        checks: open,
        issues: open,
        review: open,
        merge: open,
      },
    },
  };
}

const BOT = {
  id: "00000000-0000-4000-8000-0000000000b1",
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
} as const;

const NO_APP = githubSettings();
const APP_INSTALLED = {
  ...githubSettings(),
  connections: [githubConnection({ installations: [githubInstallation()] })],
};

function routes({
  bot = false,
  github = true,
  settings = NO_APP,
}: {
  readonly bot?: boolean;
  readonly github?: boolean;
  readonly settings?: typeof NO_APP;
} = {}) {
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${PATH}/identities`]: () => json(200, { items: bot ? [BOT] : [] }),
    [`GET ${PATH}/github`]: () => json(200, githubTab(github)),
    [`GET ${GITHUB_SETTINGS}`]: () => json(200, settings),
  };
}

const box = () => screen.queryByText(/^게시 전에 남은 것 \d/);
const lines = async () => {
  const title = await screen.findByText(/^게시 전에 남은 것 \d/);
  const alert = title.closest("[data-slot=missing-connections]") as HTMLElement;
  return within(alert)
    .getAllByRole("listitem")
    .map((line) => line.textContent);
};

describe("githubAppState", () => {
  test("한 App은 설치되어 있고 다른 App은 확인에 실패해도 GitHub가 빠졌다고 하지 않는다", () => {
    const failed = githubConnection({
      check: {
        state: "failed",
        reason_code: "github_unavailable",
        checked_at: AT,
      },
    });
    const installed = githubConnection({
      installations: [githubInstallation()],
    });
    for (const connections of [
      [installed, failed],
      [failed, installed],
    ]) {
      expect(githubAppState({ ...githubSettings(), connections })).toBe("done");
    }
  });
});

describe("에이전트 상세의 게시 전에 남은 것 칸", () => {
  test("Slack 앱이 없고, GitHub를 켰는데 워크스페이스에 App이 없으면 두 줄이 보인다", async () => {
    renderAt(DETAIL, routes());
    await waitFor(async () =>
      expect(await lines()).toEqual([
        "Slack이 아직 연결되지 않았습니다연결하기: Slack",
        "GitHub가 아직 연결되지 않았습니다연결하기: GitHub",
      ]),
    );
    expect(screen.getByText("게시 전에 남은 것 2")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: /^연결하기 ?: GitHub$/ })
        .getAttribute("href"),
    ).toBe("/settings/workspace/integrations/github");
  });

  test("어드민이 아닌 에이전트 관리자의 GitHub 줄은 설정 화면 링크 대신 어드민에게 요청하라고 한다", async () => {
    const who = memberMe();
    renderAt(DETAIL, {
      ...routes(),
      "GET /v1/auth/me": () => json(200, who),
      ...agentAdminReads(PATH, () => ({
        users: [
          {
            user_id: who.user?.id ?? "",
            display_name: "Kim",
            email: "kim@example.com",
            created_by: null,
            created_at: "2026-10-01T00:00:00.000Z",
          },
        ],
        teams: [],
      })),
    });
    await waitFor(async () =>
      expect(await lines()).toEqual([
        "Slack이 아직 연결되지 않았습니다연결하기: Slack",
        "GitHub가 아직 연결되지 않았습니다어드민에게 요청하세요.",
      ]),
    );
  });

  test("Slack의 연결하기는 그 에이전트의 Slack 탭을 연다", async () => {
    const user = await setupUser();
    const { history } = renderAt(DETAIL, routes());
    await user.click(
      await screen.findByRole("button", { name: /^연결하기 ?: Slack$/ }),
    );
    await waitFor(() =>
      expect(new URLSearchParams(history.location.search).get("tab")).toBe(
        "slack",
      ),
    );
  });

  test("GitHub를 꺼 둔 에이전트에는 GitHub 줄이 없다", async () => {
    const { api } = renderAt(DETAIL, routes({ github: false }));
    await waitFor(async () =>
      expect(await lines()).toEqual([
        "Slack이 아직 연결되지 않았습니다연결하기: Slack",
      ]),
    );
    expect(screen.getByText("게시 전에 남은 것 1")).toBeTruthy();
    expect(api.calls.some((c) => c.path === GITHUB_SETTINGS)).toBe(false);
  });

  test("Slack 봇은 있고 GitHub만 빠졌으면 한 줄이고 이름 끝 수는 1이다", async () => {
    renderAt(DETAIL, routes({ bot: true }));
    await waitFor(async () =>
      expect(await lines()).toEqual([
        "GitHub가 아직 연결되지 않았습니다연결하기: GitHub",
      ]),
    );
    expect(screen.getByText("게시 전에 남은 것 1")).toBeTruthy();
  });

  test("설치 목록을 읽지 못한 App이 있으면 GitHub가 빠졌다고 하지 않는다", async () => {
    const unread = {
      ...githubSettings(),
      connections: [
        githubConnection({
          check: {
            state: "failed",
            reason_code: "github_unavailable",
            checked_at: AT,
          },
        }),
      ],
    };
    renderAt(DETAIL, routes({ settings: unread }));
    await waitFor(async () =>
      expect(await lines()).toEqual([
        "Slack이 아직 연결되지 않았습니다연결하기: Slack",
      ]),
    );
  });

  test("보관된 에이전트에는 연결이 빠져 있어도 칸이 없다", async () => {
    const base = routes();
    renderAt(DETAIL, {
      ...base,
      [`GET ${PATH}`]: async () => {
        const body = await (base[`GET ${PATH}`] as () => Response)().json();
        return json(200, {
          ...body,
          agent: { ...body.agent, status: "archived" },
        });
      },
    });
    const connections = await screen.findByRole("list", { name: "연결" });
    await waitFor(() =>
      expect(within(connections).getAllByText("연결 안 됨")).toHaveLength(2),
    );
    expect(box()).toBeNull();
  });

  test("App이 어디든 설치되어 있으면 GitHub 줄이 없다", async () => {
    renderAt(DETAIL, routes({ settings: APP_INSTALLED }));
    await waitFor(async () =>
      expect(await lines()).toEqual([
        "Slack이 아직 연결되지 않았습니다연결하기: Slack",
      ]),
    );
  });

  test("Slack 봇이 설치되어 있고 GitHub도 이어져 있으면 칸이 없다", async () => {
    const { api } = renderAt(
      DETAIL,
      routes({ bot: true, settings: APP_INSTALLED }),
    );
    await screen.findByRole("tablist", { name: "에이전트 상세" });
    await waitFor(() =>
      expect(api.calls.some((c) => c.path === GITHUB_SETTINGS)).toBe(true),
    );
    expect(box()).toBeNull();
  });

  test("읽지 못한 연결은 빠졌다고 하지 않는다", async () => {
    const { api } = renderAt(DETAIL, {
      ...routes(),
      [`GET ${PATH}/identities`]: () => apiError(500, "INTERNAL", "boom"),
      [`GET ${GITHUB_SETTINGS}`]: () => apiError(500, "INTERNAL", "boom"),
    });
    await screen.findByRole("tablist", { name: "에이전트 상세" });
    await waitFor(() =>
      expect(api.calls.some((c) => c.path === GITHUB_SETTINGS)).toBe(true),
    );
    expect(box()).toBeNull();
  });

  test.each([
    ["Slack 연결 목록", `${PATH}/identities`, [`${PATH}/github`]],
    ["에이전트의 GitHub 탭", `${PATH}/github`, [`${PATH}/identities`]],
    [
      "워크스페이스의 GitHub 설정",
      GITHUB_SETTINGS,
      [`${PATH}/identities`, `${PATH}/github`],
    ],
  ])(
    "%s을 읽는 중이면 다른 읽기가 다 답해도 칸을 그리지 않는다",
    async (_, slow, others) => {
      const { api } = renderAt(DETAIL, {
        ...routes(),
        [`GET ${slow}`]: () => new Promise<Response>(() => {}),
      });
      await screen.findByRole("tablist", { name: "에이전트 상세" });
      await waitFor(() => {
        for (const path of [slow, ...others]) {
          expect(api.calls.some((c) => c.path === path)).toBe(true);
        }
      });
      expect(box()).toBeNull();
    },
  );

  test("서버가 설정을 보여 주지 않는 구성원에게는 칸도 개요의 연결 구역도 없다", async () => {
    const refused = () => apiError(404, "NOT_FOUND", "no such agent");
    const { api } = renderAt(DETAIL, {
      ...routes(),
      [`GET ${PATH}/identities`]: refused,
      [`GET ${PATH}/github`]: refused,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/assigned-agents": () => json(200, { items: [] }),
      ...asReader(agentServer()),
    });
    await screen.findByText(/보기만 할 수 있습니다/);
    expect(box()).toBeNull();
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: "연결" }) === null).toBe(true),
    );
    expect(api.calls.some((c) => c.path === GITHUB_SETTINGS)).toBe(false);
  });
});
