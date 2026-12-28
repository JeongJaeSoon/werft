import { describe, expect, test } from "bun:test";
import { ApiError, type components } from "@werft-ai/client";
import { putAgentGitHubSettingsRequestSchema } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { agentAdminReads } from "../../test-support/agent-admins.ts";
import {
  AGENT_ID,
  agentServer,
  asReader,
} from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";
import { expectStackGap } from "../../test-support/stack-gap.ts";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();
// After the harness: the screen pulls in @werft-ai/ui, which must load
// against the test DOM.
const { retryUnlessUnusable } = await import("../installed-repositories.tsx");
// The tab loads on its first open: see slack.test.tsx.
await import("./github.tsx");
const PATH = `/v1/agents/${AGENT_ID}`;
const DETAIL = `/agents/${AGENT_ID}?tab=github`;
const SESSION = "00000000-0000-4000-8000-0000000000c1";

type Tab = components["schemas"]["AgentGitHubResponse"];
type Settings = NonNullable<Tab["github"]>;

const SETTINGS: Settings = {
  repositories: ["werft-sandbox"],
  features: {
    workflows: false,
    actions: true,
    checks: false,
    issues: false,
    review: false,
  },
  actions_allow: [{ workflow: "ci.yml", ref: "release/*" }],
};
const open = { available: true, reason: null } as const;
const UNKNOWN = { author: null, reviewer: null };
const TAB: Tab = {
  enabled: true,
  active_settings_id: null,
  github: SETTINGS,
  settings_revision: 3,
  selected_repositories: [
    {
      id: "werft-sandbox",
      repository: "acme/werft-sandbox",
      private: null,
      ref: "r1.werft-sandbox",
    },
  ],
  start_repository_id: null,
  push_attached: "allow",
  legacy_defaults: null,
  options: {
    repository_ceiling_unset: false,
    repositories: [
      {
        id: "werft-sandbox",
        url: "https://github.com/acme/werft-sandbox.git",
        repository: "acme/werft-sandbox",
        ref: "r1.werft-sandbox",
        available: true,
        reason: null,
        installed: UNKNOWN,
      },
      {
        id: "docs-site",
        url: "https://github.com/acme/docs-site.git",
        repository: "acme/docs-site",
        ref: "r1.docs-site",
        available: true,
        reason: null,
        installed: UNKNOWN,
      },
    ],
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

/** An agent whose v1 is saved under claude-coding-local and active. */
async function activeAgent({
  repository = "werft-sandbox",
  github = SETTINGS,
}: {
  repository?: string | null;
  github?: Settings | null;
} = {}) {
  const server = agentServer();
  const versionId = server.versions[0]?.id ?? "";
  await server.routes[`PATCH ${PATH}`](
    new Request("http://test", {
      method: "PATCH",
      body: JSON.stringify({
        card: server.versions[0]?.card,
        connection_id: "anthropic-main",
      }),
    }),
  );
  const settings = server.history[0];
  if (!settings) throw new Error("no settings");
  settings.repository_id = repository;
  settings.policy_pins = github === null ? {} : { github };
  return { server, settings, versionId };
}

function routesFor(
  server: ReturnType<typeof agentServer>,
  tab: Tab,
  extra: Record<
    string,
    (request: Request) => Response | Promise<Response>
  > = {},
) {
  return {
    "GET /v1/auth/me": () => json(200, me()),
    ...server.routes,
    [`GET ${PATH}/github`]: () =>
      json(200, {
        ...tab,
        active_settings_id: server.detail().agent.active_settings_id,
      }),
    [`GET ${PATH}/github/activity`]: () => json(200, { items: [] }),
    [`GET ${PATH}/github/repositories`]: () =>
      json(200, {
        installations: [],
        installation_id: null,
        page: 1,
        per_page: 30,
        total_count: 0,
        repositories: [],
        unavailable: "ceiling_listed",
      }),
    ...extra,
  };
}

type SettingsPut = components["schemas"]["PutAgentGitHubSettingsRequest"];

/** Saves the tab's settings like the server, a revision a save. */
function settingsServer(tab: Tab = TAB) {
  let live = tab;
  const sent: SettingsPut[] = [];
  return {
    sent,
    /** Another person's save, which no read has shown yet. */
    change: (next: Partial<Tab>) => {
      live = { ...live, ...next };
    },
    routes: {
      [`GET ${PATH}/github`]: () => json(200, live),
      [`PUT ${PATH}/github/settings`]: async (request: Request) => {
        const body = (await request.json()) as SettingsPut;
        sent.push(body);
        if (body.expected_revision !== live.settings_revision)
          return apiError(409, "REVISION_CONFLICT", "stale");
        live = {
          ...live,
          github: body.settings,
          settings_revision: (live.settings_revision ?? 0) + 1,
          push_attached: body.push_attached ?? live.push_attached,
        };
        return json(200, {
          settings_revision: live.settings_revision,
          receipt_id: RECEIPT_ID,
        });
      },
    },
  };
}
const isOn = (name: string) =>
  switchNamed(name).getAttribute("aria-checked") === "true";
const rowNamed = (name: string) =>
  switchNamed(name).closest('[data-slot="setting-row"]') as HTMLElement;

// Off in SETTINGS: a click on it is the simplest change to the settings.
const WORKFLOWS = "workflow 파일 고치고 CI 결과 보기";
const ACTIONS = "workflow 실행";
const ALLOWLIST = "실행할 수 있는 workflow";
const BLOCKED = "이 에이전트의 push는 모든 저장소에서 막혀 있습니다.";
const switchNamed = (name: string) =>
  screen.getByRole("switch", { name }) as HTMLButtonElement;
const repoSwitch = (repo: string) => switchNamed(`acme/${repo} 사용`);
const describedBy = (element: HTMLElement) =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
const ACCESS = `PUT ${PATH}/github/repository-access`;
const accessed = (revision = 4) =>
  json(200, {
    settings_revision: revision,
    receipt_id: RECEIPT_ID,
    enabled: true,
    repository: { ref: "r1.x", repository: "acme/x", private: null },
  });
async function openSection(
  user: Awaited<ReturnType<typeof setupUser>>,
  name: string,
) {
  Element.prototype.scrollIntoView ??= () => {};
  const nav = screen.getAllByRole("navigation", { name: "GitHub 구역" })[0];
  if (!nav) throw new Error("no section nav");
  await user.click(within(nav).getByRole("link", { name }));
}

/** The title row's add button opens the dialog; its own button adds. */
async function addWorkflow(
  user: Awaited<ReturnType<typeof setupUser>>,
  workflow: string,
  ref = "",
) {
  await user.click(screen.getByRole("button", { name: "workflow 추가" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText("workflow 파일"), workflow);
  if (ref !== "") {
    await user.type(within(dialog).getByLabelText("ref 패턴 (선택)"), ref);
  }
  await user.click(within(dialog).getByRole("button", { name: "추가" }));
}

describe("에이전트 GitHub 탭", () => {
  test("받은 설정이 있는 중 다시 읽기가 실패하면 설정을 남기고 위에 알린다", async () => {
    const { server } = await activeAgent();
    const base: Record<
      string,
      (request: Request) => Response | Promise<Response>
    > = routesFor(server, TAB);
    const key = `GET ${PATH}/github`;
    let down = false;
    renderAt(DETAIL, {
      ...base,
      [key]: (request: Request) =>
        down
          ? apiError(500, "INTERNAL_ERROR", "down")
          : (base[key] as NonNullable<(typeof base)[string]>)(request),
    });
    await screen.findByRole("switch", { name: "acme/werft-sandbox 사용" });
    down = true;
    window.dispatchEvent(new Event("visibilitychange"));
    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-variant")).toBe("red");
    expect(repoSwitch("werft-sandbox") !== null).toBe(true);
  });

  for (const read of ["github", "github/activity"]) {
    test(`${read} 읽기가 실패하면 그 query만 다시 읽고 저장하지 않는다`, async () => {
      const { server } = await activeAgent();
      const base: Record<
        string,
        (request: Request) => Response | Promise<Response>
      > = routesFor(server, TAB);
      const key = `GET ${PATH}/${read}`;
      let failed = false;
      const user = await setupUser();
      const { api } = renderAt(DETAIL, {
        ...base,
        [key]: (request: Request) => {
          if (failed)
            return (base[key] as NonNullable<(typeof base)[string]>)(request);
          failed = true;
          return apiError(500, "INTERNAL_ERROR", "down");
        },
      });
      if (read === "github/activity") {
        await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
        await openSection(user, "최근 기록");
      }
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("불러오지 못했습니다");
      await user.click(
        within(alert).getByRole("button", { name: "다시 시도" }),
      );
      await waitFor(() =>
        expect(screen.queryByRole("alert") === null).toBe(true),
      );
      const reads = api.calls.filter(
        (c) => c.method === "GET" && c.path === `${PATH}/${read}`,
      );
      expect(reads).toHaveLength(2);
      expect(
        api.calls.filter(
          (c) => c.method !== "GET" && c.path.startsWith(`${PATH}/github`),
        ),
      ).toEqual([]);
    });
  }

  test("상한이 App 저장소 전체를 허용하면 설치 목록의 저장소도 한 목록에 보이고, 켜면 바로 저장한다", async () => {
    const { server } = await activeAgent();
    const tab = structuredClone(TAB);
    const { api } = renderAt(
      DETAIL,
      routesFor(server, tab, {
        [`GET ${PATH}/github/repositories`]: () =>
          json(200, {
            installations: [
              {
                id: 77,
                account: "acme",
                connection_id: "app-author",
                role: "author",
                permissions: { contents: "write" },
                repository_count: 2,
              },
            ],
            installation_id: 77,
            page: 1,
            per_page: 30,
            total_count: 2,
            repositories: [
              {
                github_repository_id: 11,
                full_name: "acme/werft-sandbox",
                default_branch: "main",
                private: true,
                catalog_id: "werft-sandbox",
              },
              {
                github_repository_id: 12,
                full_name: "acme/api",
                default_branch: "main",
                private: false,
                catalog_id: tab.options.repositories.some((r) => r.id === "api")
                  ? "api"
                  : null,
              },
            ],
            unavailable: null,
          }),
        [ACCESS]: () => {
          tab.options.repositories.push({
            id: "api",
            url: "https://github.com/acme/api.git",
            repository: "acme/api",
            ref: "r1.api",
            available: true,
            reason: null,
            installed: UNKNOWN,
          });
          tab.github = { ...SETTINGS, repositories: ["werft-sandbox", "api"] };
          return accessed();
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("switch", { name: "acme/werft-sandbox 사용" });
    expect(repoSwitch("werft-sandbox").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(repoSwitch("docs-site").getAttribute("aria-checked")).toBe("false");
    const api77 = await screen.findByRole("switch", { name: "acme/api 사용" });
    expect(api77.getAttribute("aria-checked")).toBe("false");
    expect(
      within(
        repoSwitch("werft-sandbox").closest(
          '[role="row"], tr, li',
        ) as HTMLElement,
      ).getByText("비공개"),
    ).toBeTruthy();
    expect(
      within(api77.closest('[role="row"], tr, li') as HTMLElement).queryByText(
        "비공개",
      ),
    ).toBeNull();
    expect(screen.queryByText("목록에 있음")).toBeNull();
    expect(screen.queryByRole("button", { name: /고르기/ })).toBeNull();
    await user.click(api77);
    await waitFor(() =>
      expect(
        api.calls.filter(
          (c) => c.method === "PUT" && c.path.endsWith("/repository-access"),
        ),
      ).toHaveLength(1),
    );
    expect(
      api.calls.find((c) => c.path.endsWith("/repository-access"))?.body,
    ).toEqual({
      repository: { installation_id: 77, github_repository_id: 12 },
      enabled: true,
    });
    expect(
      api.calls.filter((c) => c.path.endsWith("/github/settings")),
    ).toEqual([]);
    await waitFor(() =>
      expect(switchNamed("acme/api 사용").getAttribute("aria-checked")).toBe(
        "true",
      ),
    );
  });

  test("an unusable installation is not asked for again, another fault is", () => {
    expect(
      retryUnlessUnusable(
        0,
        new ApiError(409, "INSTALLATION_SUSPENDED", "suspended"),
      ),
    ).toBe(false);
    expect(
      retryUnlessUnusable(0, new ApiError(500, "INTERNAL_ERROR", "down")),
    ).toBe(true);
  });

  test("a refused repository list is asked for once", async () => {
    const { server } = await activeAgent();
    const { api } = renderAt(
      DETAIL,
      routesFor(server, structuredClone(TAB), {
        [`GET ${PATH}/github/repositories`]: () =>
          apiError(403, "FORBIDDEN", "Forbidden"),
      }),
    );
    const asked = () =>
      api.calls.filter((call) => call.path === `${PATH}/github/repositories`)
        .length;
    await waitFor(() => expect(asked()).toBe(1));
    // react-query's first retry would come after one second.
    await new Promise((done) => setTimeout(done, 1_500));
    expect(asked()).toBe(1);
  });

  test("설치 목록에만 있던 저장소를 켠 요청이 끝나기 전에 끄면, 끄기는 켜기 응답의 ref로 나간다", async () => {
    const { server } = await activeAgent();
    let release: () => void = () => {};
    const gate = new Promise<void>((open) => {
      release = open;
    });
    let calls = 0;
    const { api } = renderAt(
      DETAIL,
      routesFor(server, structuredClone(TAB), {
        [`GET ${PATH}/github/repositories`]: () =>
          json(200, {
            installations: [
              {
                id: 77,
                account: "acme",
                connection_id: "app-author",
                role: "author",
                permissions: { contents: "write" },
                repository_count: 1,
              },
            ],
            installation_id: 77,
            page: 1,
            per_page: 30,
            total_count: 1,
            repositories: [
              {
                github_repository_id: 12,
                full_name: "acme/api",
                default_branch: "main",
                private: false,
                catalog_id: null,
              },
            ],
            unavailable: null,
          }),
        [ACCESS]: async () => {
          calls += 1;
          if (calls === 1) {
            await gate;
            return json(200, {
              settings_revision: 5,
              receipt_id: RECEIPT_ID,
              enabled: true,
              repository: {
                ref: "r1.api",
                repository: "acme/api",
                private: null,
              },
            });
          }
          return json(200, {
            settings_revision: 6,
            receipt_id: RECEIPT_ID,
            enabled: false,
            repository: {
              ref: "r1.api",
              repository: "acme/api",
              private: null,
            },
          });
        },
      }),
    );
    const user = await setupUser();
    const api12 = await screen.findByRole("switch", { name: "acme/api 사용" });
    await user.click(api12);
    await user.click(api12);
    release();
    await waitFor(() =>
      expect(
        api.calls.filter((c) => c.path.endsWith("/repository-access")),
      ).toHaveLength(2),
    );
    const bodies = api.calls
      .filter((c) => c.path.endsWith("/repository-access"))
      .map((c) => c.body);
    expect(bodies).toEqual([
      {
        repository: { installation_id: 77, github_repository_id: 12 },
        enabled: true,
      },
      { repository: { ref: "r1.api" }, enabled: false },
    ]);
  });

  test("행이 이미 ref를 가졌으면 이전 응답의 ref가 아니라 행의 ref로 보낸다", async () => {
    const { server } = await activeAgent();
    const { api } = renderAt(
      DETAIL,
      // accessed() always answers with ref "r1.x", whatever was asked.
      routesFor(server, TAB, { [ACCESS]: () => accessed() }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    const puts = () =>
      api.calls.filter((c) => c.path.endsWith("/repository-access"));
    await user.click(repoSwitch("werft-sandbox"));
    await waitFor(() => expect(puts()).toHaveLength(1));
    await waitFor(() =>
      expect(repoSwitch("werft-sandbox").getAttribute("aria-checked")).toBe(
        "true",
      ),
    );
    await user.click(repoSwitch("werft-sandbox"));
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts().map((c) => c.body)).toEqual([
      { repository: { ref: "r1.werft-sandbox" }, enabled: false },
      { repository: { ref: "r1.werft-sandbox" }, enabled: false },
    ]);
  });

  test("워크스페이스에 저장소 상한이 아직 없으면, 저장소를 범위 밖으로 막지 않고 저장 시 기본 허용 목록이 적용된다고 안내한다", async () => {
    const { server } = await activeAgent();
    renderAt(
      DETAIL,
      routesFor(server, {
        ...TAB,
        options: { ...TAB.options, repository_ceiling_unset: true },
      }),
    );
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    expect(screen.getByText(/저장하면 기본 허용 목록/)).toBeTruthy();
    expect(repoSwitch("werft-sandbox").disabled).toBe(false);
    expect(screen.queryByText(/저장소 범위 밖/)).toBeNull();
  });

  test("쓸 수 없는 저장소와 권한은 그 이유를 행에 적고 스위치를 잠근다", async () => {
    const { server } = await activeAgent();
    const reason = <R,>(r: R) => ({ available: false, reason: r });
    renderAt(
      DETAIL,
      routesFor(server, {
        ...TAB,
        github: {
          ...SETTINGS,
          features: { ...SETTINGS.features, actions: false },
        },
        options: {
          repository_ceiling_unset: false,
          repositories: [
            ...TAB.options.repositories,
            {
              id: "billing-api",
              url: "https://github.com/acme/billing-api",
              repository: "acme/billing-api",
              ref: "r1.billing-api",
              ...reason("repository_not_allowed" as const),
              installed: UNKNOWN,
            },
            {
              id: "legacy-pat",
              url: "https://github.com/acme/legacy-pat",
              repository: "acme/legacy-pat",
              ref: "r1.legacy-pat",
              ...reason("app_required" as const),
              installed: UNKNOWN,
            },
          ],
          features: {
            workflows: reason("over_workspace_ceiling" as const),
            actions: reason("github_host_unsupported" as const),
            // Not offered on the tab; the contract still carries them.
            checks: reason("app_permission_missing" as const),
            issues: open,
            review: reason("no_reviewer_app" as const),
            merge: reason("over_workspace_ceiling" as const),
          },
        },
      }),
    );
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    const rowOf = (name: string) =>
      switchNamed(name).closest('[role="row"], tr, li') as HTMLElement;
    const expectLocked = (name: string, text: RegExp) => {
      expect(switchNamed(name).disabled).toBe(true);
      expect(within(rowOf(name)).getByText(text)).toBeTruthy();
    };
    expectLocked(
      "acme/billing-api 사용",
      /워크스페이스가 허용한 저장소 범위 밖/,
    );
    expectLocked("acme/legacy-pat 사용", /PAT로 연결된 저장소라/);
    // A person who tabs to the locked switch hears why it is locked.
    expect(describedBy(switchNamed("acme/billing-api 사용"))).toMatch(
      /워크스페이스가 허용한 저장소 범위 밖/,
    );
    expectLocked(WORKFLOWS, /워크스페이스에서 꺼져 있어/);
    expectLocked(ACTIONS, /GitHub Enterprise에 있어/);
    expectLocked("리뷰 승인", /리뷰용 App이 없습니다/);
    // No repository is pinned by the settings any more: those with no reason
    // may change, the one in use included.
    expect(repoSwitch("werft-sandbox").disabled).toBe(false);
    expect(repoSwitch("docs-site").disabled).toBe(false);
    // Checks and issues have no work behind them, so they are not offered.
    expect(screen.queryByRole("switch", { name: "검사 결과 쓰기" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "이슈 쓰기" })).toBeNull();
    // A ceiling reason links to where it is lifted; the host one does not.
    expect(
      within(rowOf(WORKFLOWS))
        .getByRole("link", { name: "앱 연동 > GitHub" })
        .getAttribute("href"),
    ).toBe("/settings/workspace/integrations/github");
    expect(
      within(rowOf(ACTIONS)).queryByRole("link", {
        name: "앱 연동 > GitHub",
      }) === null,
    ).toBe(true);
  });

  test("막힌 까닭 뒤에 어드민에게는 설정 화면 링크가, 어드민이 아닌 에이전트 관리자에게는 요청하라는 말이 온다", async () => {
    const { server } = await activeAgent();
    const reason = <R,>(r: R) => ({ available: false, reason: r });
    const [sandbox] = TAB.options.repositories;
    if (!sandbox) throw new Error("fixture");
    const manager = memberMe();
    const refused: components["schemas"]["Receipt"] = {
      id: RECEIPT_ID,
      operation: "review_pull_request",
      target_ref: {
        resource: { kind: "agent", id: AGENT_ID },
        workspace_id: null,
      },
      status: "failed",
      result: { reason_code: "ambiguous_app" },
      error: null,
      created_at: "2026-10-30T00:00:00.000Z",
      updated_at: "2026-10-30T00:00:00.000Z",
    };
    const show = (who: ReturnType<typeof me>, unavailable: string) =>
      renderAt(
        DETAIL,
        routesFor(
          server,
          {
            ...TAB,
            github: { ...SETTINGS, repositories: [] },
            selected_repositories: [],
            options: {
              ...TAB.options,
              repositories: [],
              features: {
                ...TAB.options.features,
                workflows: reason("app_permission_missing" as const),
                merge: reason("over_workspace_ceiling" as const),
                review: reason("no_reviewer_app" as const),
              },
            },
          },
          {
            "GET /v1/auth/me": () => json(200, who),
            ...agentAdminReads(PATH, () => ({
              users: [
                {
                  user_id: manager.user?.id ?? "",
                  display_name: "Kim",
                  email: "kim@example.com",
                  created_by: null,
                  created_at: "2026-10-01T00:00:00.000Z",
                },
              ],
              teams: [],
            })),
            [`GET ${PATH}/github/activity`]: () =>
              json(200, { items: [refused], receipt_repositories: [] }),
            [`GET ${PATH}/github/repositories`]: () =>
              json(200, {
                installations: [],
                installation_id: null,
                page: 1,
                per_page: 30,
                total_count: 0,
                repositories: [],
                unavailable,
              }),
          },
        ),
      );
    const links = () =>
      screen
        .queryAllByRole("link")
        .filter(
          (link) =>
            link.getAttribute("href") ===
            "/settings/workspace/integrations/github",
        ).length;

    for (const [unavailable, why] of [
      ["no_author_app", "GitHub가 아직 연결되지 않았습니다."],
      ["no_installation", "GitHub App이 아직 어디에도 설치되지 않았습니다."],
      [
        "installation_suspended",
        "GitHub App의 설치가 GitHub에서 중지됐습니다.",
      ],
    ] as const) {
      show(manager, unavailable);
      await screen.findByText(`${why} 어드민에게 요청하세요.`);
      cleanup();
    }

    const user = await setupUser();
    const activity = async () => {
      await openSection(user, "최근 기록");
      const table = await screen.findByRole("table", { name: "최근 기록" });
      return table.textContent;
    };
    show(manager, "no_author_app");
    await screen.findByText(/^GitHub가 아직 연결되지 않았습니다\. /);
    expect(rowNamed(WORKFLOWS).textContent).toContain(
      "App에 이 권한이 없습니다. 어드민에게 요청하세요.",
    );
    expect(rowNamed("리뷰 승인").textContent).toContain(
      "어드민에게 요청하세요.",
    );
    expect(links()).toBe(0);
    expect(await activity()).toContain(
      "App 선택 필요 · 어드민에게 요청하세요.",
    );
    cleanup();

    show(me(), "no_author_app");
    await screen.findByText("작성용 App을 먼저 연결하세요.");
    expect(rowNamed(WORKFLOWS).textContent).toContain(
      "설치를 다시 승인하세요. 앱 연동 > GitHub",
    );
    expect(document.body.textContent).not.toContain("어드민에게 요청하세요");
    // The three locked features and the note under them.
    expect(links()).toBe(4);
    expect(await activity()).toContain("저장소 관리에서");
  });

  test("작성용 App이 없는 저장소와, 고른 저장소에 리뷰용 App이 없는 리뷰 승인에 App 미설치를 단다", async () => {
    const { server } = await activeAgent();
    const [sandbox, docs] = TAB.options.repositories;
    if (!sandbox || !docs) throw new Error("fixture");
    renderAt(
      DETAIL,
      routesFor(server, {
        ...TAB,
        options: {
          ...TAB.options,
          repositories: [
            { ...sandbox, installed: { author: true, reviewer: false } },
            { ...docs, installed: { author: false, reviewer: true } },
          ],
        },
      }),
    );
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    const rowOf = (name: string) =>
      switchNamed(name).closest('[role="row"], tr, li') as HTMLElement;
    expect(
      within(rowOf("acme/docs-site 사용")).getByText("App 미설치"),
    ).toBeTruthy();
    expect(
      within(rowOf("acme/werft-sandbox 사용")).queryByText("App 미설치"),
    ).toBeNull();
    const review = rowOf("리뷰 승인");
    expect(within(review).getByText("App 미설치")).toBeTruthy();
    expect(
      within(review).getByText(
        /리뷰용 App이 설치되지 않은 저장소: acme\/werft-sandbox\./,
      ),
    ).toBeTruthy();
    expect(
      within(review)
        .getByRole("link", { name: "앱 연동 > GitHub" })
        .getAttribute("href"),
    ).toBe("/settings/workspace/integrations/github");
    // A warning, not a lock: GitHub decides per repository.
    expect(switchNamed("리뷰 승인").disabled).toBe(false);
  });

  test("구역 목차의 링크는 같은 id의 구역으로 포커스를 옮기고, 구역 이름은 제목이다", async () => {
    const { server } = await activeAgent();
    renderAt(DETAIL, routesFor(server, TAB));
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    Element.prototype.scrollIntoView ??= () => {};

    const nav = screen.getAllByRole("navigation", { name: "GitHub 구역" })[0];
    if (!nav) throw new Error("no section nav");
    // The workspace's App integrations > GitHub names and order, then what only
    // an agent has; the danger zone sits under "manage" with the receipts.
    const sections = [
      ["GitHub", "github-overview"],
      ["에이전트가 쓰는 저장소", "github-repositories"],
      ["에이전트가 쓸 수 있는 기능", "github-features"],
      ["최근 기록", "github-activity"],
      ["위험 구역", "github-danger"],
    ] as const;
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(sections.map(([name]) => name));
    for (const [name, id] of sections) {
      await user.click(within(nav).getByRole("link", { name }));
      const section = document.getElementById(id) as HTMLElement;
      expect(section.id).toBe(id);
      // The DOM shim focuses any element and reports tabIndex -1 by default; only the attribute shows the section is focusable.
      expect(section.getAttribute("tabindex")).toBe("-1");
      expect(document.activeElement === section).toBe(true);
    }
  });

  test("구역은 워크스페이스 연동 화면의 순서대로 펼쳐져 있고, 위험한 동작은 맨 아래 위험 구역에 있다", async () => {
    const { server } = await activeAgent();
    renderAt(DETAIL, routesFor(server, TAB));
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    const ids = [
      "github-overview",
      "github-repositories",
      "github-features",
      "github-allowlist",
      "github-activity",
      "github-danger",
    ];
    const nodes = ids.map((id) => document.getElementById(id) as HTMLElement);
    for (const [i, node] of nodes.entries()) {
      const next = nodes[i + 1];
      if (!next) break;
      expect(
        (node.compareDocumentPosition(next) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0,
      ).toBe(true);
    }
    // Nothing is folded away any more.
    expect(nodes.map((node) => node.tagName)).not.toContain("DETAILS");
    // The repositories sit under GitHub, as on the workspace screen.
    expect(nodes[0]?.contains(nodes[1] as Node)).toBe(true);
    // Lists are tables. The 사용 switch is the last column, at the end with
    // its header, so the two end at one x; the repository starts.
    const repositories = screen.getByRole("table", {
      name: "에이전트가 쓰는 저장소",
    });
    for (const row of within(repositories).getAllByRole("row"))
      expect(
        [...row.querySelectorAll<HTMLElement>("th, td")].map(
          (cell) => cell.dataset.variant,
        ),
      ).toEqual(["default", "switch"]);
    expect(screen.getByRole("table", { name: ALLOWLIST })).toBeTruthy();
    // The add button is on its own section's title row.
    const allowlist = screen
      .getByRole("heading", { name: ALLOWLIST })
      .closest("section") as HTMLElement;
    expect(
      within(allowlist).getByRole("button", { name: "workflow 추가" }),
    ).toBeTruthy();
    // Turning GitHub off is in the danger zone, not a switch at the top.
    expect(screen.queryByRole("switch", { name: "GitHub 사용" })).toBeNull();
    const danger = screen
      .getByRole("heading", { name: "위험 구역" })
      .closest("section") as HTMLElement;
    expectStackGap(danger, "var(--werft-space-section)");
    expect(
      within(danger).getByRole("button", { name: "GitHub 사용 끄기" }),
    ).toBeTruthy();
    expect(screen.queryByText("다음 세션부터")).toBeNull();
  });

  test("최근 기록은 한 번 읽어 표로 보인다", async () => {
    const { server } = await activeAgent();
    const { api } = renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`GET ${PATH}/github/activity`]: () =>
          json(200, {
            items: [
              {
                id: RECEIPT_ID,
                operation: "set_agent_github",
                target_ref: {
                  resource: { kind: "agent", id: AGENT_ID },
                  workspace_id: null,
                },
                status: "succeeded",
                result: { change: "settings", enabled: true },
                error: null,
                created_at: "2026-10-30T00:00:00.000Z",
                updated_at: "2026-10-30T00:00:00.000Z",
              },
            ],
          }),
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    await openSection(user, "최근 기록");
    const table = await screen.findByRole("table", { name: "최근 기록" });
    expect(within(table).getByText("GitHub 설정 저장")).toBeTruthy();
    expect(
      [...table.querySelectorAll("th")].map((head) => head.textContent),
    ).toEqual(["시각", "한 일", "저장소", "세션"]);
    // A receipt about no repository or session says so with a dash.
    expect(
      [...table.querySelectorAll("tbody td")]
        .slice(2)
        .map((cell) => cell.textContent),
    ).toEqual(["—", "—"]);
    expect(table.querySelector("time")?.className).toContain(
      "whitespace-nowrap",
    );
    expect(
      within(table).getByText("에이전트 관리자가 변경").className,
    ).toContain("inline-block");
    for (const cell of table.querySelectorAll<HTMLElement>("th, td"))
      expect(/\b(text-end|text-right)\b/.test(cell.className)).toBe(false);
    expect(
      api.calls.filter((c) => c.path === `${PATH}/github/activity`),
    ).toHaveLength(1);
  });

  test("이 콘솔이 모르는 거절 이유 code는 code 그대로 보인다 (94S-2492)", async () => {
    const { server } = await activeAgent();
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`GET ${PATH}/github/activity`]: () =>
          json(200, {
            items: [
              {
                id: RECEIPT_ID,
                operation: "review_pull_request",
                target_ref: {
                  resource: { kind: "agent", id: AGENT_ID },
                  workspace_id: null,
                },
                status: "failed",
                // A reason a later server added.
                result: { purpose: "review", reason_code: "later_reason" },
                error: null,
                created_at: "2026-10-30T00:00:00.000Z",
                updated_at: "2026-10-30T00:00:00.000Z",
              },
            ],
          }),
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    await openSection(user, "최근 기록");
    expect(await screen.findByText("later_reason")).toBeTruthy();
  });

  describe("a setting saves as it is changed", () => {
    async function open(
      tab: Tab = TAB,
      extra: Parameters<typeof routesFor>[2] = {},
      contract?: "warn",
    ) {
      const { server } = await activeAgent();
      const settings = settingsServer(tab);
      const rendered = renderAt(
        DETAIL,
        routesFor(server, tab, { ...settings.routes, ...extra }),
        "ko",
        contract,
      );
      const user = await setupUser();
      await screen.findByRole("heading", {
        name: "에이전트가 쓸 수 있는 기능",
      });
      return { ...rendered, ...settings, user };
    }

    test("sends one change on the revision read, saves no settings, and passes an API from before too", async () => {
      const { user, sent, api } = await open({
        ...TAB,
        start_repository_id: "werft-sandbox",
      });
      await user.click(switchNamed(WORKFLOWS));
      await screen.findByText("GitHub 설정을 저장했습니다.");
      expect(sent).toEqual([
        {
          expected_revision: 3,
          settings: {
            ...SETTINGS,
            features: { ...SETTINGS.features, workflows: true, checks: true },
          },
          start_repository_id: null,
          // No push_attached: the server keeps the saved policy.
        },
      ]);
      expect(isOn(WORKFLOWS)).toBe(true);
      expect(
        api.calls.filter(
          (c) => c.path === `${PATH}/settings` || c.path.endsWith("/activate"),
        ),
      ).toEqual([]);
      // Strict, with the start repository required, as that API checks it.
      const before = putAgentGitHubSettingsRequestSchema.required({
        start_repository_id: true,
      });
      expect(before.safeParse(sent[0]).success).toBe(true);
      const { start_repository_id: _left, ...without } = sent[0] ?? {};
      expect(before.safeParse(without).success).toBe(false);
      // Only turning off running workflows empties their list.
      await user.click(switchNamed(WORKFLOWS));
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]?.settings).toEqual(SETTINGS);
    });

    test("a refused change goes back to the saved value and says why on its own row", async () => {
      const { user } = await open(TAB, {
        [`PUT ${PATH}/github/settings`]: () =>
          apiError(403, "FORBIDDEN", "not yours"),
      });
      await user.click(switchNamed(WORKFLOWS));
      await within(rowNamed(WORKFLOWS)).findByText(/^저장하지 못했습니다: /);
      expect(isOn(WORKFLOWS)).toBe(false);
      expect(screen.getAllByText(/^저장하지 못했습니다: /)).toHaveLength(1);
    });

    test("a change over someone else's save is refused, shows theirs, and goes through when made again", async () => {
      const { user, sent, change } = await open();
      const theirs = {
        ...SETTINGS,
        features: { ...SETTINGS.features, review: true },
      };
      change({ settings_revision: 4, github: theirs });
      await user.click(switchNamed(WORKFLOWS));
      await within(rowNamed(WORKFLOWS)).findByText(
        /다른 곳에서 먼저 바꿨습니다/,
      );
      expect(isOn(WORKFLOWS)).toBe(false);
      expect(isOn("리뷰 승인")).toBe(true);
      await user.click(switchNamed(WORKFLOWS));
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]).toMatchObject({
        expected_revision: 4,
        settings: { features: { review: true, workflows: true } },
      });
    });

    test("while one saves nothing else is sent, and a save left by leaving the tab still lands", async () => {
      let answer = () => {};
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const put = `PUT ${PATH}/github/settings` as const;
      const settings = settingsServer();
      const { user, history } = await open(TAB, {
        ...settings.routes,
        [put]: async (request) => {
          await held;
          return (settings.routes[put] as (r: Request) => Promise<Response>)(
            request,
          );
        },
      });
      await user.click(switchNamed(WORKFLOWS));
      await waitFor(() => expect(isOn(WORKFLOWS)).toBe(true));
      const remove = screen.getByRole("button", { name: "ci.yml 빼기" });
      expect(remove.getAttribute("aria-disabled")).toBe("true");
      await user.click(remove);
      await user.click(switchNamed(WORKFLOWS));
      await user.click(switchNamed("리뷰 승인"));
      expect(screen.queryAllByRole("dialog")).toHaveLength(0);
      history.push(`/agents/${AGENT_ID}?tab=settings`);
      await waitFor(() =>
        expect(
          screen.queryAllByRole("switch", { name: WORKFLOWS }),
        ).toHaveLength(0),
      );
      answer();
      history.push(DETAIL);
      await screen.findByRole("switch", { name: WORKFLOWS });
      await waitFor(() => expect(isOn(WORKFLOWS)).toBe(true));
      expect(settings.sent).toHaveLength(1);
    });

    test("waits for a repository switch in flight, and saves over the revision it left", async () => {
      let answer = () => {};
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const repositories = ["werft-sandbox", "docs-site"];
      const settings = settingsServer();
      const { user } = await open(TAB, {
        ...settings.routes,
        [ACCESS]: async () => {
          await held;
          settings.change({
            settings_revision: 4,
            github: { ...SETTINGS, repositories },
          });
          return accessed();
        },
      });
      await user.click(repoSwitch("docs-site"));
      await user.click(switchNamed(WORKFLOWS));
      expect(settings.sent).toEqual([]);
      answer();
      await waitFor(() => expect(settings.sent).toHaveLength(1));
      expect(settings.sent[0]).toMatchObject({
        expected_revision: 4,
        settings: { repositories, features: { workflows: true } },
      });
    });

    test("with no settings saved yet, the first change saves them all as they apply now", async () => {
      const { user, sent } = await open({
        ...TAB,
        github: null,
        settings_revision: null,
        legacy_defaults: SETTINGS,
      });
      expect(
        screen.getAllByText(/이 에이전트에는 저장한 GitHub 설정이 아직/),
      ).toHaveLength(1);
      expect(sent).toEqual([]);
      await user.click(switchNamed(WORKFLOWS));
      await waitFor(() =>
        expect(
          screen.queryAllByText(/이 에이전트에는 저장한 GitHub 설정이 아직/),
        ).toHaveLength(0),
      );
      expect(sent).toEqual([
        {
          expected_revision: null,
          settings: {
            ...SETTINGS,
            features: { ...SETTINGS.features, workflows: true, checks: true },
          },
          start_repository_id: null,
          // No push_attached: the server reads the settings active as it saves.
        },
      ]);
    });

    test.each([
      ["리뷰 승인", "review", /사람 대신 PR을 승인합니다/],
      ["PR 병합", "merge", /누가 연 PR이든 됩니다.*기다리지 않고 병합합니다/],
    ] as const)(
      "%s starts off and is turned on only once confirmed, and off at once",
      async (name, feature, says) => {
        const { user, sent } = await open();
        expect(isOn(name)).toBe(false);
        await user.click(switchNamed(name));
        const dialog = await screen.findByRole("dialog");
        expect(dialog.textContent).toMatch(says);
        await user.click(within(dialog).getByRole("button", { name: "취소" }));
        expect(isOn(name)).toBe(false);
        expect(sent).toEqual([]);

        await user.click(switchNamed(name));
        await user.click(
          within(await screen.findByRole("dialog")).getByRole("button", {
            name: "켜기",
          }),
        );
        await waitFor(() =>
          expect(screen.queryAllByRole("dialog")).toHaveLength(0),
        );
        expect(sent.map((body) => body.settings.features)).toEqual([
          { ...SETTINGS.features, [feature]: true },
        ]);
        await user.click(switchNamed(name));
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1]?.settings.features[feature]).toBe(false);
      },
    );

    test("a switch that is off for the workspace is locked, and says why and where it is turned on", async () => {
      const off = {
        available: false,
        reason: "over_workspace_ceiling",
      } as const;
      const { user, sent } = await open({
        ...TAB,
        github: {
          ...SETTINGS,
          features: { ...SETTINGS.features, actions: false },
        },
        options: {
          ...TAB.options,
          features: {
            ...TAB.options.features,
            review: off,
            merge: off,
            actions: off,
          },
        },
      });
      for (const name of ["리뷰 승인", "PR 병합", ACTIONS]) {
        const locked = switchNamed(name);
        expect(locked.disabled).toBe(true);
        expect(describedBy(locked)).toContain(
          "워크스페이스에서 꺼져 있어 이 에이전트는 쓸 수 없습니다. 어드민이 앱 연동 > GitHub에서 먼저 켜야 합니다.",
        );
        expect(
          within(rowNamed(name))
            .getByRole("link", { name: "앱 연동 > GitHub" })
            .getAttribute("href"),
        ).toBe("/settings/workspace/integrations/github");
        await user.click(locked);
        expect(isOn(name)).toBe(false);
      }
      expect(screen.queryAllByRole("dialog")).toHaveLength(0);
      expect(sent).toEqual([]);
    });

    test("a refusal after confirming closes the dialog and leaves the reason on the row", async () => {
      const { user } = await open(TAB, {
        [`PUT ${PATH}/github/settings`]: () =>
          apiError(403, "FORBIDDEN", "not yours"),
      });
      await user.click(switchNamed("PR 병합"));
      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "켜기",
        }),
      );
      await within(rowNamed("PR 병합")).findByText(/^저장하지 못했습니다: /);
      expect(screen.queryAllByRole("dialog")).toHaveLength(0);
      expect(isOn("PR 병합")).toBe(false);
    });

    test("turning off running workflows says the list goes with it, and asks nothing once the list is empty", async () => {
      const { user, sent } = await open();
      await user.click(switchNamed(ACTIONS));
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain("workflow 1개도 목록에서");
      await user.click(within(dialog).getByRole("button", { name: "취소" }));
      expect(isOn(ACTIONS)).toBe(true);
      expect(sent).toEqual([]);

      await user.click(screen.getByRole("button", { name: "ci.yml 빼기" }));
      await screen.findByText("목록에 없는 workflow는 실행하지 않습니다.");
      await waitFor(() =>
        expect(switchNamed(ACTIONS).hasAttribute("aria-disabled")).toBe(false),
      );
      await user.click(switchNamed(ACTIONS));
      await waitFor(() => expect(isOn(ACTIONS)).toBe(false));
      expect(screen.queryAllByRole("dialog")).toHaveLength(0);
    });

    test("turned off with entries on the list, running workflows empties it in the same save", async () => {
      const { user, sent } = await open();
      await user.click(switchNamed(ACTIONS));
      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "끄기",
        }),
      );
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]?.settings).toMatchObject({
        features: { actions: false },
        actions_allow: [],
      });
      await waitFor(() =>
        expect(
          screen.queryAllByRole("heading", { name: ALLOWLIST }),
        ).toHaveLength(0),
      );
    });

    test("a workflow is added and taken off the list one save at a time, and the keyboard stays by the list", async () => {
      const { user, sent } = await open();
      await addWorkflow(user, "deploy.yml", "main");
      await screen.findByText("GitHub 설정을 저장했습니다.");
      const added = { workflow: "deploy.yml", ref: "main" };
      expect(sent[0]?.settings.actions_allow).toEqual([
        ...SETTINGS.actions_allow,
        added,
      ]);
      await waitFor(() =>
        expect(switchNamed(ACTIONS).hasAttribute("aria-disabled")).toBe(false),
      );
      await user.click(screen.getByRole("button", { name: "ci.yml 빼기" }));
      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[1]?.settings.actions_allow).toEqual([added]);
      expect(document.activeElement?.id).toBe("github-allowlist");
    });

    test("an agent whose pushes go through says nothing of a block", async () => {
      await open();
      expect(screen.queryAllByText(BLOCKED)).toHaveLength(0);
      expect(screen.queryAllByText("push 막힘")).toHaveLength(0);
    });

    // The last two are an older server's: both refuse a push now, and
    // production only warns on an answer outside the contract.
    test.each([
      ["deny", { push_attached: "deny" }, undefined],
      ["the retired ask", { push_attached: "ask" }, "deny"],
      [
        "the retired approval switch",
        { github: { ...SETTINGS, push_approval: true } },
        "deny",
      ],
    ])(
      "pushes blocked by %s stay blocked through another save, and are unblocked once confirmed",
      async (_name, held, kept) => {
        const { user, sent } = await open(
          { ...TAB, ...held } as Tab,
          {},
          "warn",
        );
        expect(screen.getAllByText(BLOCKED)).toHaveLength(1);
        expect(screen.getAllByText("push 막힘")).toHaveLength(1);
        await user.click(switchNamed(WORKFLOWS));
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0]?.push_attached).toBe(kept as "deny");
        expect("push_approval" in (sent[0]?.settings ?? {})).toBe(false);
        await waitFor(() =>
          expect(switchNamed(WORKFLOWS).hasAttribute("aria-disabled")).toBe(
            false,
          ),
        );
        expect(screen.getAllByText(BLOCKED)).toHaveLength(1);

        await user.click(screen.getByRole("button", { name: "막음 풀기" }));
        const dialog = await screen.findByRole("dialog");
        expect(dialog.textContent).toMatch(
          /사람의 승인 없이 .*이 화면에서는 다시 막을 수 없습니다/,
        );
        await user.click(
          within(dialog).getByRole("button", { name: "막음 풀기" }),
        );
        await screen.findByText("push 막음을 풀었습니다.");
        expect(sent[1]).toMatchObject({
          expected_revision: 4,
          settings: { features: { workflows: true } },
          push_attached: "allow",
        });
        await waitFor(() =>
          expect(document.activeElement?.id).toBe("github-features"),
        );
        expect(screen.queryAllByText(BLOCKED)).toHaveLength(0);
        expect(screen.queryAllByText("push 막힘")).toHaveLength(0);
      },
    );

    test("cancelling keeps pushes blocked and sends nothing", async () => {
      const { user, sent } = await open({ ...TAB, push_attached: "deny" });
      await user.click(screen.getByRole("button", { name: "막음 풀기" }));
      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "취소",
        }),
      );
      expect(sent).toEqual([]);
      expect(screen.getAllByText(BLOCKED)).toHaveLength(1);
    });
  });

  test("허용 목록은 agent/ 브랜치와 경로·중복을 받지 않는다", async () => {
    const { server } = await activeAgent();
    const { api } = renderAt(DETAIL, routesFor(server, TAB));
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "workflow 추가" }),
    );
    const dialog = await screen.findByRole("dialog");
    const file = within(dialog).getByLabelText("workflow 파일");
    const ref = within(dialog).getByLabelText("ref 패턴 (선택)");
    const add = within(dialog).getByRole("button", { name: "추가" });

    await user.type(file, ".github/workflows/ci.yml");
    await user.click(add);
    await screen.findByText(/\.yml이나 \.yaml로 끝나는 파일 이름만/);
    await user.clear(file);
    await user.type(file, "ci.yml");
    await user.type(ref, "agent/*");
    await user.click(add);
    await screen.findByText(/agent\/ 브랜치는 에이전트가 내용을 정하므로/);
    await user.clear(ref);
    await user.type(ref, "release/*");
    await user.click(add);
    await screen.findByText("이미 목록에 있는 항목입니다.");
    expect(api.calls.filter((c) => c.method === "PUT")).toEqual([]);
  });

  test("저장소 스위치 하나는 요청 하나이고, 저장 버튼 없이 바로 반영된다", async () => {
    const { server } = await activeAgent();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { api } = renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [ACCESS]: async () => {
          await held;
          return accessed();
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    expect(repoSwitch("werft-sandbox").getAttribute("aria-checked")).toBe(
      "true",
    );
    await user.click(repoSwitch("werft-sandbox"));
    await waitFor(() =>
      expect(repoSwitch("werft-sandbox").getAttribute("aria-checked")).toBe(
        "false",
      ),
    );
    const puts = () =>
      api.calls.filter((c) => c.method === "PUT" && c.path.endsWith("-access"));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]?.body).toEqual({
      repository: { ref: "r1.werft-sandbox" },
      enabled: false,
    });
    release();
    await waitFor(() =>
      expect(
        api.calls.filter((c) => c.path === `${PATH}/github`).length,
      ).toBeGreaterThan(1),
    );
    expect(puts()).toHaveLength(1);
    expect(
      api.calls.filter((c) => c.path.endsWith("/github/settings")),
    ).toEqual([]);
  });

  test("저장소 스위치가 거절되면 행이 원래대로 돌아가고 이유가 행에 보인다", async () => {
    const { server } = await activeAgent();
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [ACCESS]: () => apiError(403, "FORBIDDEN", "not yours"),
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    await user.click(repoSwitch("docs-site"));
    const row = repoSwitch("docs-site").closest(
      '[role="row"], tr, li',
    ) as HTMLElement;
    expect(
      await within(row).findByText(/저장소를 바꾸지 못했습니다/),
    ).toBeTruthy();
    expect(repoSwitch("docs-site").getAttribute("aria-checked")).toBe("false");
    expect(
      within(
        repoSwitch("werft-sandbox").closest(
          '[role="row"], tr, li',
        ) as HTMLElement,
      ).queryByText(/저장소를 바꾸지 못했습니다/),
    ).toBeNull();
    // The refusal stays reachable from the switch after the alert is read.
    expect(repoSwitch("docs-site").getAttribute("aria-invalid")).toBe("true");
    expect(describedBy(repoSwitch("docs-site"))).toMatch(
      /저장소를 바꾸지 못했습니다/,
    );
    expect(repoSwitch("werft-sandbox").getAttribute("aria-invalid")).toBeNull();
  });

  test("게시 전이라 저장된 설정이 없으면 게시를 안내하고 충돌 문구는 쓰지 않는다", async () => {
    const { server } = await activeAgent();
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [ACCESS]: () =>
          apiError(409, "REVISION_CONFLICT", "no seed", false, {
            reason_code: "settings_seed_unavailable",
          }),
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    await user.click(repoSwitch("docs-site"));
    const row = repoSwitch("docs-site").closest(
      '[role="row"], tr, li',
    ) as HTMLElement;
    expect(
      await within(row).findByText(
        "저장소를 바꾸지 못했습니다: 먼저 에이전트를 게시해야 GitHub 저장소를 켤 수 있습니다.",
      ),
    ).toBeTruthy();
    expect(within(row).queryByText(/다른 곳에서 먼저 바꿨습니다/)).toBeNull();
  });

  test("진짜 revision 충돌은 그대로 다른 곳에서 먼저 바꿨다고 알린다", async () => {
    const { server } = await activeAgent();
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [ACCESS]: () => apiError(409, "REVISION_CONFLICT", "stale"),
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    await user.click(repoSwitch("docs-site"));
    const row = repoSwitch("docs-site").closest(
      '[role="row"], tr, li',
    ) as HTMLElement;
    expect(
      await within(row).findByText(
        "저장소를 바꾸지 못했습니다: 다른 곳에서 먼저 바꿨습니다 — 다시 불러온 뒤 시도하세요.",
      ),
    ).toBeTruthy();
  });

  test("연속한 스위치는 겹치지 않고 클릭한 값 그대로 차례로 보낸다", async () => {
    const { server } = await activeAgent();
    const bodies: unknown[] = [];
    let running = 0;
    let overlapped = false;
    const gates: (() => void)[] = [];
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [ACCESS]: async (request) => {
          running += 1;
          if (running > 1) overlapped = true;
          bodies.push(await request.json());
          await new Promise<void>((resolve) => gates.push(resolve));
          running -= 1;
          return accessed();
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    await user.click(repoSwitch("werft-sandbox"));
    await waitFor(() => expect(bodies).toHaveLength(1));
    await user.click(repoSwitch("werft-sandbox"));
    expect(repoSwitch("werft-sandbox").getAttribute("aria-checked")).toBe(
      "true",
    );
    await waitFor(() => expect(gates).toHaveLength(1));
    gates[0]?.();
    await waitFor(() => expect(gates).toHaveLength(2));
    // The first is over; one pressed now still waits for the second.
    await user.click(repoSwitch("docs-site"));
    expect(repoSwitch("docs-site").getAttribute("aria-checked")).toBe("true");
    gates[1]?.();
    await waitFor(() => expect(gates).toHaveLength(3));
    gates[2]?.();
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(overlapped).toBe(false);
    expect(bodies).toEqual([
      { repository: { ref: "r1.werft-sandbox" }, enabled: false },
      { repository: { ref: "r1.werft-sandbox" }, enabled: true },
      { repository: { ref: "r1.docs-site" }, enabled: true },
    ]);
  });

  test("앞 요청이 거절돼도 다음 요청은 그대로 나간다", async () => {
    const { server } = await activeAgent();
    const bodies: unknown[] = [];
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [ACCESS]: async (request) => {
          bodies.push(await request.json());
          return bodies.length === 1
            ? apiError(500, "INTERNAL_ERROR", "down")
            : accessed();
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    await user.click(repoSwitch("werft-sandbox"));
    await user.click(repoSwitch("docs-site"));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toEqual({
      repository: { ref: "r1.docs-site" },
      enabled: true,
    });
  });

  test("저장은 됐는데 다시 읽기가 실패해도 스위치 오류로 세지 않는다", async () => {
    const { server } = await activeAgent();
    const base: Record<
      string,
      (request: Request) => Response | Promise<Response>
    > = routesFor(server, TAB);
    const key = `GET ${PATH}/github`;
    let saved = false;
    renderAt(DETAIL, {
      ...base,
      [key]: (request: Request) =>
        saved
          ? apiError(500, "INTERNAL_ERROR", "down")
          : (base[key] as NonNullable<(typeof base)[string]>)(request),
      [ACCESS]: () => {
        saved = true;
        return accessed();
      },
    });
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    await user.click(repoSwitch("docs-site"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("불러오지 못했습니다");
    expect(screen.queryByText(/저장소를 바꾸지 못했습니다/)).toBeNull();
    expect(repoSwitch("docs-site").getAttribute("aria-checked")).toBe("true");
    saved = false;
    await user.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await waitFor(() =>
      expect(repoSwitch("docs-site").getAttribute("aria-checked")).toBe(
        "false",
      ),
    );
  });

  test("저장은 됐는데 다시 읽기가 실패한 뒤 끄기가 거절되면 저장된 켠 상태로 돌아간다", async () => {
    const { server } = await activeAgent();
    const base: Record<
      string,
      (request: Request) => Response | Promise<Response>
    > = routesFor(server, TAB);
    const key = `GET ${PATH}/github`;
    let saved = false;
    let calls = 0;
    renderAt(DETAIL, {
      ...base,
      [key]: (request: Request) =>
        saved
          ? apiError(500, "INTERNAL_ERROR", "down")
          : (base[key] as NonNullable<(typeof base)[string]>)(request),
      [ACCESS]: () => {
        calls += 1;
        saved = true;
        return calls === 1 ? accessed() : apiError(403, "FORBIDDEN", "no");
      },
    });
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    await user.click(repoSwitch("docs-site"));
    await screen.findByRole("alert");
    expect(repoSwitch("docs-site").getAttribute("aria-checked")).toBe("true");
    await user.click(repoSwitch("docs-site"));
    const row = repoSwitch("docs-site").closest(
      '[role="row"], tr, li',
    ) as HTMLElement;
    expect(
      await within(row).findByText(/저장소를 바꾸지 못했습니다/),
    ).toBeTruthy();
    // The server still holds "on": the failed re-read must not show "off".
    expect(repoSwitch("docs-site").getAttribute("aria-checked")).toBe("true");
  });

  test("다시 읽기가 실패하는 동안 끄기는 저장되고 이어진 켜기만 거절되면 꺼진 채로 돌아간다", async () => {
    const { server } = await activeAgent();
    const base: Record<
      string,
      (request: Request) => Response | Promise<Response>
    > = routesFor(server, TAB);
    const key = `GET ${PATH}/github`;
    let saved = false;
    let calls = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((open) => {
      release = open;
    });
    renderAt(DETAIL, {
      ...base,
      [key]: (request: Request) =>
        saved
          ? apiError(500, "INTERNAL_ERROR", "down")
          : (base[key] as NonNullable<(typeof base)[string]>)(request),
      [ACCESS]: async () => {
        calls += 1;
        saved = true;
        if (calls === 1) return accessed();
        if (calls === 2) {
          await gate;
          return accessed();
        }
        return apiError(403, "FORBIDDEN", "no");
      },
    });
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    await user.click(repoSwitch("docs-site"));
    await screen.findByRole("alert");
    await user.click(repoSwitch("docs-site"));
    await user.click(repoSwitch("docs-site"));
    release();
    const row = repoSwitch("docs-site").closest(
      '[role="row"], tr, li',
    ) as HTMLElement;
    expect(
      await within(row).findByText(/저장소를 바꾸지 못했습니다/),
    ).toBeTruthy();
    // The second request (off) went through, so the server holds "off".
    expect(repoSwitch("docs-site").getAttribute("aria-checked")).toBe("false");
  });

  test("설치 목록에만 있던 저장소를 켠 뒤 설치 목록만 새로 읽혀도 켠 채로 보인다", async () => {
    const { server } = await activeAgent();
    const base: Record<
      string,
      (request: Request) => Response | Promise<Response>
    > = routesFor(server, TAB);
    const tabKey = `GET ${PATH}/github`;
    let saved = false;
    renderAt(DETAIL, {
      ...base,
      [tabKey]: (request: Request) =>
        saved
          ? apiError(500, "INTERNAL_ERROR", "down")
          : (base[tabKey] as NonNullable<(typeof base)[string]>)(request),
      [`GET ${PATH}/github/repositories`]: () =>
        json(200, {
          installations: [
            {
              id: 77,
              account: "acme",
              connection_id: "app-author",
              role: "author",
              permissions: { contents: "write" },
              repository_count: 1,
            },
          ],
          installation_id: 77,
          page: 1,
          per_page: 30,
          total_count: 1,
          repositories: [
            {
              github_repository_id: 12,
              full_name: "acme/api",
              default_branch: "main",
              private: false,
              catalog_id: saved ? "api" : null,
            },
          ],
          unavailable: null,
        }),
      [ACCESS]: () => {
        saved = true;
        return accessed();
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("switch", { name: "acme/api 사용" }),
    );
    await screen.findByRole("alert");
    expect(switchNamed("acme/api 사용").getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  test("행의 키는 카탈로그가 받아도 그대로고, 이름이 같은 두 행만 id로 가른다", async () => {
    const { repositoryRows } = await import("./github-repositories.tsx");
    const listed = {
      github_repository_id: 12,
      full_name: "acme/api",
      default_branch: "main",
      private: false,
    };
    const before = repositoryRows(
      TAB,
      [],
      [{ ...listed, catalog_id: null }],
      77,
    );
    const taken = structuredClone(TAB);
    taken.options.repositories.push({
      id: "api",
      url: "https://github.com/acme/api.git",
      repository: "acme/api",
      ref: "r1.api",
      available: true,
      reason: null,
      installed: UNKNOWN,
    });
    const after = repositoryRows(
      taken,
      [],
      [{ ...listed, catalog_id: "api" }],
      77,
    );
    const rowOf = (rows: typeof before) =>
      rows.find((row) => row.name === "acme/api");
    expect(rowOf(before)?.key).toBe("gh:12");
    expect(rowOf(after)?.anchor).toBe(rowOf(before)?.anchor ?? "");
    expect(rowOf(after)?.anchor).toBe("acme/api");
    expect(rowOf(repositoryRows(taken, [], [], null))?.anchor).toBe("acme/api");
    expect(rowOf(before)?.anchor).toBe("acme/api");

    const twins = structuredClone(taken);
    twins.selected_repositories = [
      {
        id: "api-old",
        repository: "acme/api",
        private: null,
        ref: "r1.api-old",
      },
    ];
    const anchors = repositoryRows(twins, ["api-old"], [], null)
      .filter((row) => row.name === "acme/api")
      .map((row) => row.anchor);
    expect(anchors).toHaveLength(2);
    expect(new Set(anchors).size).toBe(2);
  });

  test("카탈로그가 받은 뒤에도 옛 설치 목록이 catalog_id 없이 오면 같은 이름의 행에 합친다", async () => {
    const { repositoryRows } = await import("./github-repositories.tsx");
    const rows = repositoryRows(
      TAB,
      ["werft-sandbox"],
      [
        {
          github_repository_id: 11,
          full_name: "Acme/Werft-Sandbox",
          default_branch: "main",
          private: true,
          catalog_id: null,
        },
      ],
      77,
    );
    expect(rows.filter((row) => /werft-sandbox/i.test(row.name))).toHaveLength(
      1,
    );
    expect(rows.find((row) => row.key === "werft-sandbox")?.on).toBe(true);
  });

  test("에이전트를 맡지 않은 구성원에게는 저장소 스위치, 허용 목록의 빼기 칸, 막음 풀기가 없다", async () => {
    const { server } = await activeAgent();
    renderAt(
      DETAIL,
      routesFor(
        server,
        { ...TAB, push_attached: "deny" },
        {
          "GET /v1/auth/me": () => json(200, memberMe()),
          ...asReader(server),
        },
      ),
    );
    await screen.findByText(/보기만 할 수 있습니다/);
    const repositories = await screen.findByRole("table", {
      name: "에이전트가 쓰는 저장소",
    });
    expect(within(repositories).queryByRole("switch")).toBeNull();
    const allowlist = screen.getByRole("table", { name: ALLOWLIST });
    expect(within(allowlist).getAllByRole("columnheader")).toHaveLength(2);
    expect(within(allowlist).queryByRole("button")).toBeNull();
    // Told of the block, but the server would refuse the way out.
    expect(screen.queryAllByText(BLOCKED)).toHaveLength(1);
    expect(screen.queryAllByRole("button", { name: "막음 풀기" })).toHaveLength(
      0,
    );
    expect(switchNamed(WORKFLOWS).disabled).toBe(true);
  });

  test("저장소 행은 owner/repo 링크와 스위치 하나뿐이다", async () => {
    const { server } = await activeAgent();
    renderAt(DETAIL, routesFor(server, TAB));
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    const row = repoSwitch("docs-site").closest(
      '[role="row"], tr, li',
    ) as HTMLElement;
    const link = within(row).getByRole("link", { name: "acme/docs-site" });
    expect(link.getAttribute("href")).toBe("https://github.com/acme/docs-site");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(row.textContent).toBe("acme/docs-site");
    expect(within(row).getAllByRole("switch")).toHaveLength(1);
    expect(within(row).queryByText("사용 중")).toBeNull();
    expect(within(row).queryByText("안 씀")).toBeNull();
    // Repository URLs are not shown; the feature hints may name .github/.
    expect(
      within(
        screen.getByRole("table", { name: "에이전트가 쓰는 저장소" }),
      ).queryByText(/\.git/),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /고르기/ })).toBeNull();
  });

  test("머지 option이 없는 응답(이 스위치가 없던 서버)에서도 탭이 그려지고 머지 스위치는 잠긴다 (94S-2492)", async () => {
    const { server } = await activeAgent();
    const { merge: _merge, ...before } = TAB.options.features;
    renderAt(
      DETAIL,
      routesFor(server, {
        ...TAB,
        options: { ...TAB.options, features: before },
      }),
    );
    await screen.findByRole("heading", { name: ALLOWLIST });
    const merge = switchNamed("PR 병합");
    expect(merge.getAttribute("aria-checked")).toBe("false");
    expect(merge.hasAttribute("disabled")).toBe(true);
    expect(switchNamed("리뷰 승인").hasAttribute("disabled")).toBe(false);
  });

  test("GitHub 사용을 끄려면 확인을 거치고, 꺼지면 설정은 읽기만 한다", async () => {
    const { server } = await activeAgent();
    let enabled = true;
    const puts: unknown[] = [];
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`GET ${PATH}/github`]: () => json(200, { ...TAB, enabled }),
        [`PUT ${PATH}/github/enabled`]: async (request) => {
          const body = (await request.json()) as { enabled: boolean };
          puts.push(body);
          enabled = body.enabled;
          return json(200, { enabled, receipt_id: RECEIPT_ID });
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    const danger = screen
      .getByRole("heading", { name: "위험 구역" })
      .closest("section") as HTMLElement;
    await user.click(
      within(danger).getByRole("button", { name: "GitHub 사용 끄기" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/끝나지 않은 세션도 다음 GitHub 요청부터/),
    ).toBeTruthy();
    expect(puts).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "끄기" }));
    await screen.findByText(
      "GitHub 사용이 꺼져 있어 아래 설정은 읽기만 할 수 있습니다.",
    );
    expect(puts).toEqual([{ enabled: false }]);
    expect(repoSwitch("docs-site").disabled).toBe(true);
    expect(switchNamed(WORKFLOWS).disabled).toBe(true);
    // Off, there is nothing dangerous left; turning on is in the header.
    expect(screen.queryByRole("heading", { name: "위험 구역" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "GitHub 켜기" }));
    await waitFor(() =>
      expect(puts).toEqual([{ enabled: false }, { enabled: true }]),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "GitHub 켜기" })).toBeNull(),
    );
  });

  test("기록은 세션으로 잇고, 설정 저장 기록은 따로 이름 붙인다", async () => {
    const { server } = await activeAgent();
    const receipt: components["schemas"]["Receipt"] = {
      id: RECEIPT_ID,
      operation: "dispatch_workflow",
      target_ref: { session_id: SESSION, turn_id: null, request_id: null },
      status: "failed",
      result: {
        session_id: SESSION,
        repository_id: "werft-sandbox",
        purpose: "dispatch",
        workflow: "deploy.yml",
        ref: "main",
        reason_code: "workflow_not_allowed",
      },
      error: { code: "GITHUB_REFUSED", message: "GitHub work refused" },
      created_at: "2026-10-30T00:00:00.000Z",
      updated_at: "2026-10-30T00:00:00.000Z",
    };
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`GET ${PATH}/github/activity`]: () =>
          json(200, {
            items: [
              receipt,
              {
                ...receipt,
                id: "00000000-0000-4000-8000-0000000000d2",
                operation: "set_agent_github",
                target_ref: {
                  resource: { kind: "agent", id: AGENT_ID },
                  workspace_id: null,
                },
                status: "succeeded",
                result: { change: "settings", enabled: true },
                error: null,
              },
            ],
            receipt_repositories: [
              { receipt_id: RECEIPT_ID, repository: "acme/werft-sandbox" },
            ],
          }),
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    await openSection(user, "최근 기록");
    const rows = await screen.findByRole("table", { name: "최근 기록" });
    expect(within(rows).getByText("GitHub 설정 저장")).toBeTruthy();
    expect(within(rows).getByText("워크플로 실행 거절")).toBeTruthy();
    const [, did, repository, session] =
      within(rows).getAllByRole("row")[1]?.querySelectorAll("td") ?? [];
    expect(did?.textContent).toBe(
      "워크플로 실행 거절거절deploy.yml @ main · 허용 목록 밖",
    );
    expect(repository?.textContent).toBe("acme/werft-sandbox");
    expect(session?.querySelector("a")?.getAttribute("href")).toBe(
      `/sessions/${SESSION}`,
    );
  });

  test("[보안] 머리의 GitHub App 이름은 어드민에게만 읽어 보이고, 에이전트 관리자는 App 목록을 부르지 않는다", async () => {
    const { server } = await activeAgent();
    const AT = "2026-10-30T00:00:00.000Z";
    const app = (role: "author" | "reviewer", name: string) => ({
      role,
      app_id: 1,
      slug: name,
      name,
      html_url: `https://github.com/apps/${name}`,
      private_key: { updated_at: AT, updated_by: null },
      created_at: AT,
      updated_at: AT,
    });
    for (const [who, shown] of [
      [me(), true],
      [memberMe(), false],
    ] as const) {
      const path = `/v1/workspaces/${who.workspace?.id}/github-apps`;
      const { api } = renderAt(
        DETAIL,
        routesFor(server, TAB, {
          "GET /v1/auth/me": () => json(200, who),
          [`GET ${path}`]: () =>
            json(200, {
              github_apps: [
                app("author", "werft-hanbit"),
                app("reviewer", "werft-reviewer"),
              ],
            }),
        }),
      );
      const head = await screen.findByRole("region", { name: "GitHub" });
      await within(head).findByText(
        shown ? "GitHub App werft-hanbit · 저장소 1개" : "저장소 1개",
      );
      expect(head.textContent).not.toContain("werft-reviewer");
      expect(api.calls.some((call) => call.path === path)).toBe(shown);
      cleanup();
    }
  });

  test("[보안] 화면을 보는 중에 어드민에서 빠지면 이미 읽은 App 이름도 사라진다", async () => {
    const { server } = await activeAgent();
    const AT = "2026-10-30T00:00:00.000Z";
    let who = me();
    const { services } = renderAt(
      DETAIL,
      routesFor(server, TAB, {
        "GET /v1/auth/me": () => json(200, who),
        [`GET /v1/workspaces/${who.workspace?.id}/github-apps`]: () =>
          json(200, {
            github_apps: [
              {
                role: "author",
                app_id: 1,
                slug: "werft-hanbit",
                name: "werft-hanbit",
                html_url: "https://github.com/apps/werft-hanbit",
                private_key: { updated_at: AT, updated_by: null },
                created_at: AT,
                updated_at: AT,
              },
            ],
          }),
      }),
    );
    await screen.findByText("GitHub App werft-hanbit · 저장소 1개");
    who = { ...memberMe(), workspace: who.workspace };
    await services.queryClient.refetchQueries({ type: "active" });
    await screen.findByText("저장소 1개");
    expect(document.body.textContent).not.toContain("werft-hanbit");
  });

  test("설정을 읽는 동안 자리표시 셋 중 하나만 불러오는 중이라고 읽는다", async () => {
    const { server } = await activeAgent();
    renderAt(DETAIL, {
      ...routesFor(server, TAB),
      [`GET ${PATH}/github`]: () => new Promise<Response>(() => {}),
    });
    const busy = await waitFor(() => {
      const found = document.querySelector('main div[aria-busy="true"]');
      if (!found) throw new Error("no loading block");
      return found;
    });
    expect(busy.querySelectorAll("output.werft-skeleton")).toHaveLength(3);
    expect(
      busy.querySelectorAll('output.werft-skeleton:not([aria-hidden="true"])'),
    ).toHaveLength(1);
  });
});
