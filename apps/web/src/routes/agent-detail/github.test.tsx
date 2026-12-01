import { describe, expect, test } from "bun:test";
import type { components } from "@werft-ai/client";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, me, RECEIPT_ID } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();
// After the harness: the screen pulls in @werft-ai/ui, which must load
// against the test DOM.
const { pendingCount, refusesAgentRef } = await import("./github.tsx");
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
  active_release_id: null,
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
  push_attached: "deny",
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

/** An agent whose v1 is released under claude-coding-local and active. */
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
  const release = server.releases[0];
  if (!release) throw new Error("no release");
  release.repository_id = repository;
  release.policy_pins = github === null ? {} : { github };
  return { server, release, versionId };
}

const PULL_REQUEST = {
  pull_request: { formatting: "inherit", template: null, template_name: null },
  pull_request_revision: 0,
};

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
        active_release_id: server.detail().agent.active_release_id,
      }),
    [`GET ${PATH}/github/activity`]: () => json(200, { items: [] }),
    [`GET ${PATH}/github/pull-request`]: () => json(200, PULL_REQUEST),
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

// Off in SETTINGS: a click on it is the simplest change to the settings.
const WORKFLOWS = "workflow 파일 수정과 CI 결과 보기";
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
  await user.click(screen.getByRole("button", { name: "워크플로 추가" }));
  const dialog = await screen.findByRole("dialog");
  await user.type(within(dialog).getByLabelText("워크플로 파일"), workflow);
  if (ref !== "") {
    await user.type(within(dialog).getByLabelText("ref 패턴 (선택)"), ref);
  }
  await user.click(within(dialog).getByRole("button", { name: "추가" }));
  return dialog;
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
      const { api } = renderAt(DETAIL, {
        ...base,
        [key]: (request: Request) => {
          if (failed)
            return (base[key] as NonNullable<(typeof base)[string]>)(request);
          failed = true;
          return apiError(500, "INTERNAL_ERROR", "down");
        },
      });
      const user = await setupUser();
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
        repoSwitch("werft-sandbox").closest('[role="row"], li') as HTMLElement,
      ).getByText("비공개"),
    ).toBeTruthy();
    expect(
      within(api77.closest('[role="row"], li') as HTMLElement).queryByText(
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
    expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull();
    expect(
      api.calls.filter((c) => c.path.endsWith("/github/settings")),
    ).toEqual([]);
    await waitFor(() =>
      expect(switchNamed("acme/api 사용").getAttribute("aria-checked")).toBe(
        "true",
      ),
    );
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
      switchNamed(name).closest('[role="row"], li') as HTMLElement;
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
    expectLocked(
      "workflow 파일 수정과 CI 결과 보기",
      /워크스페이스 상한 밖입니다/,
    );
    expectLocked(
      "workflow 직접 실행 (실행·재실행·취소)",
      /GitHub Enterprise에 있어/,
    );
    expectLocked("리뷰 승인", /리뷰용 App이 없습니다/);
    // No repository is pinned by a release any more: those with no reason
    // may change, the one in use included.
    expect(repoSwitch("werft-sandbox").disabled).toBe(false);
    expect(repoSwitch("docs-site").disabled).toBe(false);
    // Checks and issues have no work behind them, so they are not offered.
    expect(screen.queryByRole("switch", { name: "검사 결과 쓰기" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "이슈 쓰기" })).toBeNull();
    // A ceiling reason links to where it is lifted; the host one does not.
    expect(
      within(rowOf("workflow 파일 수정과 CI 결과 보기"))
        .getByRole("link", { name: "연동 > GitHub" })
        .getAttribute("href"),
    ).toBe("/settings/workspace/integrations/github");
    expect(
      within(rowOf("workflow 직접 실행 (실행·재실행·취소)")).queryByRole(
        "link",
        {
          name: "연동 > GitHub",
        },
      ),
    ).toBeNull();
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
      switchNamed(name).closest('[role="row"], li') as HTMLElement;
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
        .getByRole("link", { name: "연동 > GitHub" })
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
    // The workspace's Integrations > GitHub names and order, then what only
    // an agent has; the danger zone sits under "manage" with the receipts.
    const sections = [
      ["GitHub", "github-overview"],
      ["에이전트가 쓰는 저장소", "github-repositories"],
      ["에이전트가 쓸 수 있는 기능", "github-features"],
      ["Pull request", "github-pull-request"],
      ["push 규칙", "github-push"],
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
    await screen.findByRole("heading", { name: "Pull request" });
    const ids = [
      "github-overview",
      "github-repositories",
      "github-features",
      "github-allowlist",
      "github-pull-request",
      "github-push",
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
        [
          ...row.querySelectorAll<HTMLElement>(
            "[role=columnheader], [role=cell]",
          ),
        ].map((cell) => [
          cell.dataset.align,
          /\bjustify-end\b/.test(cell.className),
        ]),
      ).toEqual([
        ["start", false],
        ["end", true],
      ]);
    expect(
      screen.getByRole("table", { name: "Actions 허용 목록" }),
    ).toBeTruthy();
    // The add button is on its own section's title row.
    const allowlist = screen
      .getByRole("heading", { name: "Actions 허용 목록" })
      .closest("section") as HTMLElement;
    expect(
      within(allowlist).getByRole("button", { name: "워크플로 추가" }),
    ).toBeTruthy();
    // Turning GitHub off is in the danger zone, not a switch at the top.
    expect(screen.queryByRole("switch", { name: "GitHub 사용" })).toBeNull();
    const danger = screen
      .getByRole("heading", { name: "위험 구역" })
      .closest("section") as HTMLElement;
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
    expect(await screen.findByText("GitHub 설정 저장")).toBeTruthy();
    const table = screen.getByRole("table", { name: "최근 기록" });
    // 시각 is as wide as the longest relative time, unwrapped; 기록 takes
    // the rest, and each part of its detail line wraps whole.
    expect(table.style.getPropertyValue("--grid-table-columns")).toBe(
      "minmax(0,1fr) max-content",
    );
    expect(table.querySelector("time")?.className).toContain(
      "whitespace-nowrap",
    );
    expect(screen.getByText("에이전트 관리자가 변경").className).toContain(
      "inline-block",
    );
    for (const cell of table.querySelectorAll<HTMLElement>(
      "[role=columnheader], [role=cell]",
    ))
      expect(
        cell.dataset.align === "start" &&
          !/\b(justify-end|text-end|text-right)\b/.test(cell.className),
      ).toBe(true);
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

  test("바꾼 것은 저장 전 상자에 세고, 되돌리면 상자가 사라진다", async () => {
    const { server } = await activeAgent();
    renderAt(DETAIL, routesFor(server, TAB));
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull();
    expect(screen.queryByRole("button", { name: "저장" })).toBeNull();

    await user.click(switchNamed(WORKFLOWS));
    await screen.findByText("저장하지 않은 변경 1건");
    await addWorkflow(user, "deploy.yml", "main");
    await screen.findByText("저장하지 않은 변경 2건");
    const added = screen
      .getByText("deploy.yml")
      .closest('[role="row"], li') as HTMLElement;
    expect(within(added).getByText("저장 전")).toBeTruthy();
    // A held entry carries no such badge.
    const held = screen
      .getByText("ci.yml")
      .closest('[role="row"], li') as HTMLElement;
    expect(within(held).queryByText("저장 전")).toBeNull();

    await user.click(screen.getByRole("button", { name: "되돌리기" }));
    await waitFor(() =>
      expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull(),
    );
    expect(screen.queryByText("deploy.yml")).toBeNull();
    expect(switchNamed(WORKFLOWS).getAttribute("aria-checked")).toBe("false");
  });

  test("저장하지 않은 변경이 있는 동안 저장 상자는 탭 끝에서 화면 아래에 붙고, 이름과 키보드로 닿는다", async () => {
    const { server } = await activeAgent();
    const sent: unknown[] = [];
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`PUT ${PATH}/github/settings`]: async (request) => {
          sent.push(await request.json());
          return json(200, { settings_revision: 4, receipt_id: RECEIPT_ID });
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    // Each section says how it saves: the push section in the bar, the
    // repository switches at once, with the other settings on the first one.
    expect(
      screen.getByText(/화면 아래에 붙는 저장 막대에서 함께 저장/),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /처음 켜면 나머지 GitHub 설정도 지금 적용 중인 값으로 함께 저장됩니다/,
      ),
    ).toBeTruthy();

    const push = switchNamed(WORKFLOWS);
    await user.click(push);
    const region = await screen.findByRole("region", {
      name: "저장하지 않은 변경 1건",
    });
    const bar = region.parentElement as HTMLElement;
    expect(bar.className.split(" ")).toEqual(
      expect.arrayContaining(["sticky", "bottom-0", "bg-background"]),
    );
    // Below every section, the push section included, so it is in view there.
    expect(
      push.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen
        .getByRole("heading", { name: "최근 기록" })
        .compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // From the switch, Tab reaches the bar's save and Enter saves.
    const save = within(region).getByRole("button", { name: "저장" });
    push.focus();
    for (let step = 0; step < 80 && document.activeElement !== save; step++)
      await user.tab();
    expect(document.activeElement === save).toBe(true);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      settings: { features: { workflows: true, checks: true } },
    });
  });

  test("저장 막대가 있는 동안만 문서가 막대 높이만큼 아래 scroll 여백을 두어, 초점이 막대 뒤로 숨지 않는다", async () => {
    const { server } = await activeAgent();
    renderAt(DETAIL, routesFor(server, TAB));
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    const root = document.documentElement;
    expect(root.style.scrollPaddingBottom).toBe("");

    await user.click(switchNamed(WORKFLOWS));
    await screen.findByRole("region", { name: "저장하지 않은 변경 1건" });
    expect(root.style.scrollPaddingBottom).toMatch(/^\d+px$/);

    await user.click(screen.getByRole("button", { name: "되돌리기" }));
    await waitFor(() =>
      expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull(),
    );
    expect(root.style.scrollPaddingBottom).toBe("");
  });

  test("첫 변경을 만든 스위치가 새로 뜬 저장 막대 아래에 있으면 화면이 겹친 만큼 올라간다", async () => {
    const { server } = await activeAgent();
    renderAt(DETAIL, routesFor(server, TAB));
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    const push = switchNamed(WORKFLOWS);
    // happy-dom lays nothing out: put the switch 30px into where the bar
    // starts, as at the foot of a phone screen.
    const rect = (top: number, bottom: number) =>
      ({
        top,
        bottom,
        left: 0,
        right: 0,
        width: 0,
        height: bottom - top,
        x: 0,
        y: top,
      }) as DOMRect;
    const original = HTMLElement.prototype.getBoundingClientRect;
    const scrolled: number[] = [];
    const originalScrollBy = window.scrollBy;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this === push) return rect(700, 730);
      if (this.className.includes("sticky")) return rect(700, 850);
      return original.call(this);
    };
    window.scrollBy = ((_x: number, y: number) => {
      scrolled.push(y);
    }) as typeof window.scrollBy;
    try {
      await user.click(push);
      await screen.findByRole("region", { name: "저장하지 않은 변경 1건" });
      expect(document.activeElement === push).toBe(true);
      expect(scrolled).toEqual([30]);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
      window.scrollBy = originalScrollBy;
    }
  });

  test("저장 막대가 뜰 때 초점이 탭 밖(다이얼로그 등)이면 화면을 움직이지 않고, 큰 초점 영역은 제 위쪽 끝까지만 올린다", async () => {
    const { server } = await activeAgent();
    renderAt(DETAIL, routesFor(server, TAB));
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    const push = switchNamed(WORKFLOWS);
    const outside = document.createElement("button");
    document.body.append(outside);
    const rect = (top: number, bottom: number) =>
      ({
        top,
        bottom,
        left: 0,
        right: 0,
        width: 0,
        height: bottom - top,
        x: 0,
        y: top,
      }) as DOMRect;
    const original = HTMLElement.prototype.getBoundingClientRect;
    const scrolled: number[] = [];
    const originalScrollBy = window.scrollBy;
    let pushTop = 700;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this === push) return rect(pushTop, 1400);
      if (this === outside) return rect(900, 930);
      if (this.className.includes("sticky")) return rect(700, 850);
      return original.call(this);
    };
    window.scrollBy = ((_x: number, y: number) => {
      scrolled.push(y);
    }) as typeof window.scrollBy;
    try {
      // A change made while focus stays outside the tab: click() moves no focus.
      outside.focus();
      push.click();
      expect(document.activeElement === outside).toBe(true);
      await screen.findByRole("region", { name: "저장하지 않은 변경 1건" });
      await user.click(screen.getByRole("button", { name: "되돌리기" }));
      await waitFor(() =>
        expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull(),
      );
      expect(scrolled).toEqual([]);

      // A focused box taller than the room above the bar keeps its top.
      pushTop = 200;
      push.focus();
      await user.keyboard(" ");
      await screen.findByRole("region", { name: "저장하지 않은 변경 1건" });
      expect(scrolled).toEqual([200]);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
      window.scrollBy = originalScrollBy;
      outside.remove();
    }
  });

  test("머리글 요약과 push 구역에 push 전 사람 승인은 없다", async () => {
    const { server } = await activeAgent();
    renderAt(DETAIL, routesFor(server, TAB));
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    expect(screen.queryByText(/push 전 승인/)).toBeNull();
    expect(
      screen.queryByRole("switch", { name: "push 전 사람 승인" }),
    ).toBeNull();
  });

  test("설정이 없으면 바꾼 것이 없어도 기본값을 PUT으로 저장하고 새 릴리스는 만들지 않는다", async () => {
    const { server } = await activeAgent({ github: null });
    const defaults = SETTINGS;
    const sent: unknown[] = [];
    let row = false;
    const tab = {
      ...TAB,
      github: null,
      settings_revision: null,
      push_attached: "allow" as const,
      legacy_defaults: defaults,
    };
    const { api } = renderAt(
      DETAIL,
      routesFor(server, tab, {
        // The tab follows the row once it is saved.
        [`GET ${PATH}/github`]: () =>
          json(
            200,
            row
              ? { ...TAB, github: defaults, settings_revision: 0 }
              : { ...tab, active_release_id: null },
          ),
        [`PUT ${PATH}/github/settings`]: async (request) => {
          sent.push(await request.json());
          row = true;
          return json(200, { settings_revision: 0, receipt_id: RECEIPT_ID });
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    await screen.findByText("GitHub 설정을 아직 저장하지 않았습니다");
    // Nothing drafted yet, so there is nothing to revert.
    expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();

    const save = screen.getByRole("button", {
      name: "저장",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    await user.click(save);
    await screen.findByText(
      "GitHub 설정을 저장했습니다. 새 릴리스는 만들지 않았습니다.",
    );
    expect(sent).toEqual([
      {
        expected_revision: null,
        settings: defaults,
        start_repository_id: null,
        // An untouched push rule is left to the server, which reads the
        // release active when it saves, not the one this tab loaded.
      },
    ]);
    expect(api.calls.filter((c) => c.path.endsWith("/releases"))).toEqual([]);
    await waitFor(() =>
      expect(
        screen.queryByText("GitHub 설정을 아직 저장하지 않았습니다"),
      ).toBeNull(),
    );
    expect(screen.queryByRole("button", { name: "저장" })).toBeNull();
  });

  test("설정이 없을 때 첫 저장에서 push 규칙을 바꿨으면 그 값을 보낸다", async () => {
    const { server } = await activeAgent({ github: null });
    const sent: unknown[] = [];
    renderAt(
      DETAIL,
      routesFor(
        server,
        {
          ...TAB,
          github: null,
          settings_revision: null,
          push_attached: "allow" as const,
          legacy_defaults: SETTINGS,
        },
        {
          [`PUT ${PATH}/github/settings`]: async (request) => {
            sent.push(await request.json());
            return json(200, { settings_revision: 0, receipt_id: RECEIPT_ID });
          },
        },
      ),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    await user.selectOptions(screen.getByLabelText("첨부 저장소 push"), "deny");
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await screen.findByText(
      "GitHub 설정을 저장했습니다. 새 릴리스는 만들지 않았습니다.",
    );
    expect(sent).toEqual([
      {
        expected_revision: null,
        settings: SETTINGS,
        start_repository_id: null,
        push_attached: "deny",
      },
    ]);
  });

  test("설정이 없으면 되돌려도 첫 저장을 남기고, 되돌리기를 누르면 포커스를 저장 상자로 옮긴다", async () => {
    const { server } = await activeAgent({ github: null });
    let made = 0;
    renderAt(
      DETAIL,
      routesFor(
        server,
        {
          ...TAB,
          github: null,
          settings_revision: null,
          legacy_defaults: SETTINGS,
        },
        {
          [`PUT ${PATH}/github/settings`]: () => {
            made += 1;
            return apiError(409, "REVISION_CONFLICT", "saved by someone else");
          },
        },
      ),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    const region = () =>
      screen.getByRole("region", {
        name: "GitHub 설정을 아직 저장하지 않았습니다",
      });

    // Undone by hand still leaves the first save.
    await user.click(switchNamed(WORKFLOWS));
    await user.click(switchNamed(WORKFLOWS));
    expect(region() !== null).toBe(true);
    expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull();

    await user.click(switchNamed(WORKFLOWS));
    const revert = await screen.findByRole("button", { name: "되돌리기" });
    revert.focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "되돌리기" })).toBeNull(),
    );
    expect(document.activeElement === region()).toBe(true);
    expect(switchNamed(WORKFLOWS).getAttribute("aria-checked")).toBe("false");

    // A conflict on a save without a draft keeps the first save on offer.
    await user.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText(/다른 곳에서 GitHub 설정이 먼저 바뀌어/);
    expect(made).toBe(1);
    expect(region().getAttribute("data-variant")).toBe("red");
    await user.click(screen.getByRole("button", { name: "버리고 새로 읽기" }));
    expect(document.activeElement === region()).toBe(true);
    expect(
      screen.queryByText(/다른 곳에서 GitHub 설정이 먼저 바뀌어/),
    ).toBeNull();
  });

  test("설정이 없는 릴리스라도 GitHub 사용이 꺼져 있으면 첫 저장을 내밀지 않는다", async () => {
    const { server } = await activeAgent({ github: null });
    renderAt(
      DETAIL,
      routesFor(server, {
        ...TAB,
        enabled: false,
        github: null,
        legacy_defaults: SETTINGS,
      }),
    );
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    expect(screen.queryByRole("button", { name: "저장" })).toBeNull();
    expect(
      screen.queryByText("GitHub 설정을 아직 저장하지 않았습니다"),
    ).toBeNull();
  });

  test("허용 목록은 agent/ 브랜치와 경로·중복을 받지 않는다", async () => {
    const { server } = await activeAgent();
    renderAt(DETAIL, routesFor(server, TAB));
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "워크플로 추가" }),
    );
    const dialog = await screen.findByRole("dialog");
    const file = within(dialog).getByLabelText("워크플로 파일");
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
    expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull();
  });

  test("저장하면 현재 revision과 함께 PUT하고 릴리스는 만들지 않는다", async () => {
    const { server } = await activeAgent();
    const sent: unknown[] = [];
    const { api } = renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`PUT ${PATH}/github/settings`]: async (request) => {
          sent.push(await request.json());
          return json(200, { settings_revision: 4, receipt_id: RECEIPT_ID });
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    await user.click(switchNamed(WORKFLOWS));
    await user.click(await screen.findByRole("button", { name: "저장" }));

    await screen.findByText(
      "GitHub 설정을 저장했습니다. 새 릴리스는 만들지 않았습니다.",
    );
    expect(sent).toEqual([
      {
        expected_revision: 3,
        settings: {
          ...SETTINGS,
          features: { ...SETTINGS.features, workflows: true, checks: true },
        },
        start_repository_id: null,
        // Untouched, so the server keeps the row's policy.
      },
    ]);
    expect(
      api.calls.filter(
        (c) => c.path.endsWith("/releases") || c.path.endsWith("/activate"),
      ),
    ).toEqual([]);
    await waitFor(() =>
      expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull(),
    );
  });

  test("첨부 저장소 push는 저장된 값을 보여 주고, 바꾸면 한 칸만 PUT하며, 되돌리면 초안이 사라진다", async () => {
    const { server } = await activeAgent();
    const sent: unknown[] = [];
    const { api } = renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`PUT ${PATH}/github/settings`]: async (request) => {
          sent.push(await request.json());
          return json(200, { settings_revision: 4, receipt_id: RECEIPT_ID });
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    const select = screen.getByLabelText(
      "첨부 저장소 push",
    ) as HTMLSelectElement;
    expect(select.value).toBe("deny");
    // No person approves a push, so there is no option asking one.
    expect(Array.from(select.options, (option) => option.value)).toEqual([
      "allow",
      "deny",
    ]);

    await user.selectOptions(select, "allow");
    await screen.findByText(/저장하지 않은 변경 1건/);
    await user.selectOptions(select, "deny");
    await waitFor(() =>
      expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull(),
    );

    await user.selectOptions(select, "allow");
    await screen.findByText(/첨부 저장소는 사람 승인 없이 붙으므로/);
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await screen.findByText(
      "GitHub 설정을 저장했습니다. 새 릴리스는 만들지 않았습니다.",
    );
    expect(sent).toEqual([
      {
        expected_revision: 3,
        settings: SETTINGS,
        start_repository_id: null,
        push_attached: "allow",
      },
    ]);
    expect(
      api.calls.filter(
        (c) => c.path.endsWith("/releases") || c.path.endsWith("/activate"),
      ),
    ).toEqual([]);
    await waitFor(() =>
      expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull(),
    );
  });

  test("이전 서버가 첨부 저장소 push를 ask로 주면 허용하지 않음으로 읽고, 저장하면 deny를 보낸다", async () => {
    const { server } = await activeAgent();
    const sent: unknown[] = [];
    // Production only warns on an answer outside the contract.
    renderAt(
      DETAIL,
      routesFor(
        server,
        { ...TAB, push_attached: "ask" as never },
        {
          [`PUT ${PATH}/github/settings`]: async (request) => {
            sent.push(await request.json());
            return json(200, { settings_revision: 4, receipt_id: RECEIPT_ID });
          },
        },
      ),
      "ko",
      "warn",
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    const select = screen.getByLabelText(
      "첨부 저장소 push",
    ) as HTMLSelectElement;
    expect(select.value).toBe("deny");
    expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull();
    await user.click(switchNamed(WORKFLOWS));
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ push_attached: "deny" });
  });

  test("이전 서버가 push 전 사람 승인을 켠 설정을 주면 허용하지 않음으로 읽고, 그 칸은 저장에 보내지 않는다", async () => {
    const { server } = await activeAgent();
    const sent: { push_attached?: string; settings?: object }[] = [];
    renderAt(
      DETAIL,
      routesFor(
        server,
        {
          ...TAB,
          github: { ...TAB.github, push_approval: true } as never,
          push_attached: "allow",
        },
        {
          [`PUT ${PATH}/github/settings`]: async (request) => {
            sent.push((await request.json()) as (typeof sent)[number]);
            return json(200, { settings_revision: 4, receipt_id: RECEIPT_ID });
          },
        },
      ),
      "ko",
      "warn",
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    const select = screen.getByLabelText(
      "첨부 저장소 push",
    ) as HTMLSelectElement;
    expect(select.value).toBe("deny");
    await user.click(switchNamed(WORKFLOWS));
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.push_attached).toBe("deny");
    expect(sent[0]?.settings).not.toHaveProperty("push_approval");
  });

  test("시작 저장소 칸은 없고, 저장은 서버가 가진 시작 저장소를 그대로 보낸다", async () => {
    const { server } = await activeAgent();
    const sent: { start_repository_id: string | null }[] = [];
    renderAt(
      DETAIL,
      routesFor(
        server,
        { ...TAB, start_repository_id: "werft-sandbox" },
        {
          [`PUT ${PATH}/github/settings`]: async (request) => {
            sent.push(
              (await request.json()) as { start_repository_id: string | null },
            );
            return json(200, { settings_revision: 4, receipt_id: RECEIPT_ID });
          },
        },
      ),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    expect(screen.queryByRole("heading", { name: "시작 저장소" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "시작 저장소" })).toBeNull();
    await user.click(switchNamed(WORKFLOWS));
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.start_repository_id).toBe("werft-sandbox");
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
    expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull();
    expect(screen.queryByRole("button", { name: "저장" })).toBeNull();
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
      '[role="row"], li',
    ) as HTMLElement;
    expect(
      await within(row).findByText(/저장소를 바꾸지 못했습니다/),
    ).toBeTruthy();
    expect(repoSwitch("docs-site").getAttribute("aria-checked")).toBe("false");
    expect(
      within(
        repoSwitch("werft-sandbox").closest('[role="row"], li') as HTMLElement,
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
      '[role="row"], li',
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
      '[role="row"], li',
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
    await user.click(repoSwitch("docs-site"));
    expect(repoSwitch("werft-sandbox").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(repoSwitch("docs-site").getAttribute("aria-checked")).toBe("true");
    for (let sent = 1; sent <= 3; sent += 1) {
      await waitFor(() => expect(gates).toHaveLength(sent));
      gates[sent - 1]?.();
    }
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
      '[role="row"], li',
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
      '[role="row"], li',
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

  test("세부 설정 초안이 있어도 켠 저장소는 켜진 채로 보인다", async () => {
    const { server } = await activeAgent();
    const tab = structuredClone(TAB);
    renderAt(
      DETAIL,
      routesFor(server, tab, {
        [ACCESS]: () => {
          tab.github = {
            ...SETTINGS,
            repositories: ["werft-sandbox", "docs-site"],
          };
          return accessed();
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    await user.selectOptions(
      screen.getByLabelText("첨부 저장소 push"),
      "allow",
    );
    await screen.findByText(/저장하지 않은 변경 1건/);
    await user.click(repoSwitch("docs-site"));
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("switch", { name: "acme/docs-site 사용" })[0]
          ?.getAttribute("aria-checked"),
      ).toBe("true"),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(repoSwitch("docs-site").getAttribute("aria-checked")).toBe("true");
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

  test("저장소 행은 owner/repo 링크와 스위치 하나뿐이다", async () => {
    const { server } = await activeAgent();
    renderAt(DETAIL, routesFor(server, TAB));
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    const row = repoSwitch("docs-site").closest(
      '[role="row"], li',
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

  test("저장소 스위치가 대기 중이면 세부 설정 저장은 잠깐 막는다", async () => {
    const { server } = await activeAgent();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [ACCESS]: async () => {
          await held;
          return accessed();
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    await user.click(switchNamed(WORKFLOWS));
    const save = (await screen.findByRole("button", {
      name: "저장",
    })) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    await user.click(repoSwitch("docs-site"));
    await waitFor(() => expect(save.disabled).toBe(true));
    release();
    await waitFor(() => expect(save.disabled).toBe(false));
  });

  test("시작 저장소가 없던 초안은, 다른 곳에서 시작 저장소를 정해도 손으로 되돌리면 사라진다", async () => {
    const { server } = await activeAgent();
    let live: Tab = TAB;
    const { services } = renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`GET ${PATH}/github`]: () => json(200, live),
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    await user.click(switchNamed(WORKFLOWS));
    await screen.findByText("저장하지 않은 변경 1건");
    live = {
      ...TAB,
      settings_revision: 4,
      start_repository_id: "werft-sandbox",
    };
    await services.queryClient.invalidateQueries();
    await screen.findByText(/다른 곳에서 GitHub 설정이 바뀌어/);
    await user.click(switchNamed(WORKFLOWS));
    await waitFor(() =>
      expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull(),
    );
    expect(screen.queryByText(/다른 곳에서 GitHub 설정이 바뀌어/)).toBeNull();
  });

  test("저장소 없이 시작한 설정도 첫 저장은 바로 낼 수 있다", async () => {
    const { server } = await activeAgent({ repository: null, github: null });
    const sent: unknown[] = [];
    const empty: Settings = {
      repositories: [],
      features: {
        workflows: false,
        actions: false,
        checks: false,
        issues: false,
        review: false,
      },
      actions_allow: [],
    };
    renderAt(
      DETAIL,
      routesFor(
        server,
        {
          ...TAB,
          github: null,
          settings_revision: null,
          push_attached: "allow" as const,
          legacy_defaults: empty,
        },
        {
          [`PUT ${PATH}/github/settings`]: async (request) => {
            sent.push(await request.json());
            return json(200, { settings_revision: 0, receipt_id: RECEIPT_ID });
          },
        },
      ),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓰는 저장소" });
    expect(
      screen.getByText(/이 에이전트에는 저장한 GitHub 설정이 아직/),
    ).toBeTruthy();
    for (const id of ["werft-sandbox", "docs-site"]) {
      expect(repoSwitch(id).getAttribute("aria-checked")).toBe("false");
      expect(repoSwitch(id).disabled).toBe(false);
    }

    expect(switchNamed(WORKFLOWS).getAttribute("aria-checked")).toBe("false");
    // The first save is on offer before any change, even with no repository.
    await screen.findByText("GitHub 설정을 아직 저장하지 않았습니다");
    const save = screen.getByRole("button", {
      name: "저장",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);

    await user.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText(
      "GitHub 설정을 저장했습니다. 새 릴리스는 만들지 않았습니다.",
    );
    expect(sent).toEqual([
      {
        expected_revision: null,
        settings: empty,
        start_repository_id: null,
      },
    ]);
  });

  test("다른 곳에서 먼저 저장했으면 덮어쓰지 않고 알리며, 초안은 남겨 둔다", async () => {
    const { server } = await activeAgent();
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`PUT ${PATH}/github/settings`]: () =>
          json(409, {
            error: {
              code: "REVISION_CONFLICT",
              message: "The settings changed",
              retryable: false,
              request_id: "req-1",
            },
          }),
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    await user.click(switchNamed(WORKFLOWS));
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await screen.findByText(/다른 곳에서 GitHub 설정이 먼저 바뀌어/);
    // The draft stays until it is discarded.
    expect(screen.getByText("저장하지 않은 변경 1건")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "버리고 새로 읽기" }),
    ).toBeTruthy();
  });

  test("다른 곳에서 저장한 뒤 다시 읽어도, 그 전에 만든 초안은 저장하지 않는다", async () => {
    const { server } = await activeAgent();
    let live: Tab = TAB;
    let puts = 0;
    const { services } = renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`GET ${PATH}/github`]: () => json(200, live),
        [`PUT ${PATH}/github/settings`]: () => {
          puts += 1;
          return json(200, { settings_revision: 5, receipt_id: RECEIPT_ID });
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    await user.click(switchNamed(WORKFLOWS));
    // Someone else saves while the draft is open.
    live = {
      ...TAB,
      settings_revision: 4,
      github: {
        ...SETTINGS,
        features: { ...SETTINGS.features, workflows: true, checks: true },
      },
    };
    await services.queryClient.invalidateQueries();
    await screen.findByText(/다른 곳에서 GitHub 설정이 바뀌어/);
    const save = screen.getByRole("button", {
      name: "저장",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.click(save);
    expect(puts).toBe(0);

    await user.click(screen.getByRole("button", { name: "버리고 새로 읽기" }));
    await waitFor(() =>
      expect(screen.queryByText(/다른 곳에서 GitHub 설정이 바뀌어/)).toBeNull(),
    );
    expect(switchNamed(WORKFLOWS).getAttribute("aria-checked")).toBe("true");
  });

  test("손으로 되돌린 변경은 초안을 남기지 않아, 다른 곳에서 저장한 뒤의 새 변경이 새 revision으로 저장된다", async () => {
    const { server } = await activeAgent();
    let live: Tab = TAB;
    const sent: { expected_revision: number | null }[] = [];
    const { services } = renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`GET ${PATH}/github`]: () => json(200, live),
        [`PUT ${PATH}/github/settings`]: async (request) => {
          sent.push(
            (await request.json()) as { expected_revision: number | null },
          );
          return json(200, { settings_revision: 5, receipt_id: RECEIPT_ID });
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "에이전트가 쓸 수 있는 기능" });
    await user.click(switchNamed(WORKFLOWS));
    await user.click(switchNamed(WORKFLOWS));
    expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull();

    live = { ...TAB, settings_revision: 4 };
    await services.queryClient.invalidateQueries();
    await waitFor(() =>
      expect(screen.queryByText(/저장하지 않은 변경/)).toBeNull(),
    );

    await user.click(switchNamed(WORKFLOWS));
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.expected_revision).toBe(4);
    expect(screen.queryByText(/다른 곳에서 GitHub 설정이 바뀌어/)).toBeNull();
  });

  describe("저장소 스위치가 revision을 올린 뒤의 세부 설정 초안", () => {
    const STALE = /다른 곳에서 GitHub 설정이 바뀌어/;
    const withDocs = (revision: number): Tab => ({
      ...TAB,
      settings_revision: revision,
      github: { ...SETTINGS, repositories: ["werft-sandbox", "docs-site"] },
    });
    // The switch handler really moves the server: the next GET shows it.
    async function setup(
      answered: number,
      held?: Promise<void>,
      receipt: string | null = RECEIPT_ID,
    ) {
      const { server } = await activeAgent();
      let live: Tab = TAB;
      const sent: { expected_revision: number | null; settings: Settings }[] =
        [];
      const { services } = renderAt(
        DETAIL,
        routesFor(server, TAB, {
          [`GET ${PATH}/github`]: () => json(200, live),
          [ACCESS]: async () => {
            await held;
            live = withDocs(answered);
            return json(200, {
              settings_revision: answered,
              receipt_id: receipt,
              enabled: true,
              repository: {
                ref: "r1.docs-site",
                repository: "acme/docs-site",
                private: null,
              },
            });
          },
          [`PUT ${PATH}/github/settings`]: async (request) => {
            sent.push((await request.json()) as (typeof sent)[number]);
            return json(200, { settings_revision: 9, receipt_id: RECEIPT_ID });
          },
        }),
      );
      const user = await setupUser();
      await screen.findByRole("heading", {
        name: "에이전트가 쓸 수 있는 기능",
      });
      return { user, sent, services };
    }

    test("초안을 만든 뒤 스위치를 켜도 저장이 막히지 않고 켠 저장소를 싣는다", async () => {
      const { user, sent } = await setup(4);
      await user.click(switchNamed(WORKFLOWS));
      await user.click(repoSwitch("docs-site"));
      await waitFor(() =>
        expect(repoSwitch("docs-site").getAttribute("aria-checked")).toBe(
          "true",
        ),
      );
      const save = (await screen.findByRole("button", {
        name: "저장",
      })) as HTMLButtonElement;
      await waitFor(() => expect(save.disabled).toBe(false));
      expect(screen.queryByText(STALE)).toBeNull();
      await user.click(save);
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]?.expected_revision).toBe(4);
      expect(sent[0]?.settings.repositories).toEqual([
        "werft-sandbox",
        "docs-site",
      ]);
    });

    test("설정이 없을 때 스위치가 첫 행을 만들면 초안의 push 규칙은 그 행의 값을 따르고, 저장은 그 값을 보내지 않는다", async () => {
      const { server } = await activeAgent({ github: null });
      const first: Tab = {
        ...TAB,
        github: null,
        settings_revision: null,
        push_attached: "deny",
        legacy_defaults: SETTINGS,
      };
      let live: Tab = first;
      const sent: Record<string, unknown>[] = [];
      renderAt(
        DETAIL,
        routesFor(server, first, {
          [`GET ${PATH}/github`]: () => json(200, live),
          [ACCESS]: async () => {
            // The release active when the row was made allows the push.
            live = { ...withDocs(1), push_attached: "allow" };
            return json(200, {
              settings_revision: 1,
              receipt_id: RECEIPT_ID,
              enabled: true,
              repository: {
                ref: "r1.docs-site",
                repository: "acme/docs-site",
                private: null,
              },
            });
          },
          [`PUT ${PATH}/github/settings`]: async (request) => {
            sent.push((await request.json()) as Record<string, unknown>);
            return json(200, { settings_revision: 2, receipt_id: RECEIPT_ID });
          },
        }),
      );
      const user = await setupUser();
      await screen.findByRole("heading", {
        name: "에이전트가 쓸 수 있는 기능",
      });
      const select = screen.getByLabelText(
        "첨부 저장소 push",
      ) as HTMLSelectElement;
      expect(select.value).toBe("deny");
      await user.click(switchNamed(WORKFLOWS));
      await user.click(repoSwitch("docs-site"));
      await waitFor(() => expect(select.value).toBe("allow"));
      const save = (await screen.findByRole("button", {
        name: "저장",
      })) as HTMLButtonElement;
      await waitFor(() => expect(save.disabled).toBe(false));
      await user.click(save);
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]?.expected_revision).toBe(1);
      expect(sent[0]).not.toHaveProperty("push_attached");
    });

    test("설정이 없을 때 첫 행을 만든 스위치 뒤 다시 읽기가 실패해도, 다음 읽기가 성공하면 초안이 그 행으로 옮겨 간다", async () => {
      const { server } = await activeAgent({ github: null });
      const first: Tab = {
        ...TAB,
        github: null,
        settings_revision: null,
        push_attached: "deny",
        legacy_defaults: SETTINGS,
      };
      let live: Tab = first;
      let failing = false;
      const sent: Record<string, unknown>[] = [];
      renderAt(
        DETAIL,
        routesFor(server, first, {
          [`GET ${PATH}/github`]: () =>
            failing ? apiError(500, "INTERNAL_ERROR", "down") : json(200, live),
          [ACCESS]: () => {
            failing = true;
            live = { ...withDocs(1), push_attached: "allow" };
            return json(200, {
              settings_revision: 1,
              receipt_id: RECEIPT_ID,
              enabled: true,
              repository: {
                ref: "r1.docs-site",
                repository: "acme/docs-site",
                private: null,
              },
            });
          },
          [`PUT ${PATH}/github/settings`]: async (request) => {
            sent.push((await request.json()) as Record<string, unknown>);
            return json(200, { settings_revision: 2, receipt_id: RECEIPT_ID });
          },
        }),
      );
      const user = await setupUser();
      await screen.findByRole("heading", {
        name: "에이전트가 쓸 수 있는 기능",
      });
      await user.click(switchNamed(WORKFLOWS));
      await user.click(repoSwitch("docs-site"));
      await new Promise((resolve) => setTimeout(resolve, 100));
      failing = false;
      await user.click(
        await screen.findByRole("button", { name: "다시 시도" }),
      );
      const select = screen.getByLabelText(
        "첨부 저장소 push",
      ) as HTMLSelectElement;
      await waitFor(() => expect(select.value).toBe("allow"));
      const save = (await screen.findByRole("button", {
        name: "저장",
      })) as HTMLButtonElement;
      await waitFor(() => expect(save.disabled).toBe(false));
      expect(screen.queryByText(STALE)).toBeNull();
      await user.click(save);
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]?.expected_revision).toBe(1);
      expect(sent[0]).not.toHaveProperty("push_attached");
    });

    test("스위치 응답을 기다리는 사이에 만든 초안도 응답 뒤에 옮겨 받는다", async () => {
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { user, sent } = await setup(4, held);
      await user.click(repoSwitch("docs-site"));
      await user.click(switchNamed(WORKFLOWS));
      release();
      const save = (await screen.findByRole("button", {
        name: "저장",
      })) as HTMLButtonElement;
      await waitFor(() => expect(save.disabled).toBe(false));
      expect(screen.queryByText(STALE)).toBeNull();
      await user.click(save);
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]?.expected_revision).toBe(4);
      expect(sent[0]?.settings.repositories).toContain("docs-site");
    });

    test("이미 그 상태라 바뀐 게 없는 스위치(receipt 없음)는, 다른 곳 저장이 만든 +1을 옮기지 않는다", async () => {
      const { user, sent } = await setup(4, undefined, null);
      await user.click(switchNamed(WORKFLOWS));
      await user.click(repoSwitch("docs-site"));
      await screen.findByText(STALE);
      const save = screen.getByRole("button", {
        name: "저장",
      }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      await user.click(save);
      expect(sent).toHaveLength(0);
    });

    test("다시 읽기가 실패해 새 ref의 id를 모르면, 다음 읽기가 성공한 뒤에 옮겨 받는다", async () => {
      const { server } = await activeAgent();
      let live: Tab = TAB;
      let failing = false;
      const sent: { expected_revision: number | null; settings: Settings }[] =
        [];
      renderAt(
        DETAIL,
        routesFor(server, TAB, {
          [`GET ${PATH}/github`]: () =>
            failing ? apiError(500, "INTERNAL_ERROR", "down") : json(200, live),
          [ACCESS]: () => {
            failing = true;
            // The row's ref is one the page has not read yet.
            return json(200, {
              settings_revision: 4,
              receipt_id: RECEIPT_ID,
              enabled: true,
              repository: {
                ref: "r1.docs-site-moved",
                repository: "acme/docs-site",
                private: null,
              },
            });
          },
          [`PUT ${PATH}/github/settings`]: async (request) => {
            sent.push((await request.json()) as (typeof sent)[number]);
            return json(200, { settings_revision: 9, receipt_id: RECEIPT_ID });
          },
        }),
      );
      const user = await setupUser();
      await screen.findByRole("heading", {
        name: "에이전트가 쓸 수 있는 기능",
      });
      await user.click(switchNamed(WORKFLOWS));
      await user.click(repoSwitch("docs-site"));
      await new Promise((resolve) => setTimeout(resolve, 100));
      const next = withDocs(4);
      live = {
        ...next,
        options: {
          ...next.options,
          repositories: next.options.repositories.map((option) =>
            option.id === "docs-site"
              ? { ...option, ref: "r1.docs-site-moved" }
              : option,
          ),
        },
      };
      failing = false;
      await user.click(
        await screen.findByRole("button", { name: "다시 시도" }),
      );
      // The re-read has landed once the switch shows the saved row.
      await waitFor(() =>
        expect(
          screen
            .getAllByRole("switch", { name: "acme/docs-site 사용" })[0]
            ?.getAttribute("aria-checked"),
        ).toBe("true"),
      );
      const save = (await screen.findByRole("button", {
        name: "저장",
      })) as HTMLButtonElement;
      await waitFor(() => expect(save.disabled).toBe(false));
      expect(screen.queryByText(STALE)).toBeNull();
      await user.click(save);
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]?.expected_revision).toBe(4);
      expect(sent[0]?.settings.repositories).toContain("docs-site");
    });

    test("id를 모르는 스위치 뒤에 온 스위치도 순서대로 이어 받는다", async () => {
      const { server } = await activeAgent();
      let live: Tab = TAB;
      let failing = false;
      const sent: { expected_revision: number | null; settings: Settings }[] =
        [];
      renderAt(
        DETAIL,
        routesFor(server, TAB, {
          [`GET ${PATH}/github`]: () =>
            failing ? apiError(500, "INTERNAL_ERROR", "down") : json(200, live),
          [ACCESS]: async (request) => {
            failing = true;
            const { enabled } = (await request.json()) as { enabled: boolean };
            // The first answer names a ref the page has not read yet.
            return json(200, {
              settings_revision: enabled ? 4 : 5,
              receipt_id: RECEIPT_ID,
              enabled,
              repository: enabled
                ? {
                    ref: "r1.docs-site-moved",
                    repository: "acme/docs-site",
                    private: null,
                  }
                : {
                    ref: "r1.werft-sandbox",
                    repository: "acme/werft-sandbox",
                    private: null,
                  },
            });
          },
          [`PUT ${PATH}/github/settings`]: async (request) => {
            sent.push((await request.json()) as (typeof sent)[number]);
            return json(200, { settings_revision: 9, receipt_id: RECEIPT_ID });
          },
        }),
      );
      const user = await setupUser();
      await screen.findByRole("heading", {
        name: "에이전트가 쓸 수 있는 기능",
      });
      await user.click(switchNamed(WORKFLOWS));
      await user.click(repoSwitch("docs-site"));
      await screen.findByRole("button", { name: "다시 시도" });
      await user.click(repoSwitch("werft-sandbox"));
      await new Promise((resolve) => setTimeout(resolve, 100));
      live = {
        ...TAB,
        settings_revision: 5,
        github: { ...SETTINGS, repositories: ["docs-site"] },
        options: {
          ...TAB.options,
          repositories: TAB.options.repositories.map((option) =>
            option.id === "docs-site"
              ? { ...option, ref: "r1.docs-site-moved" }
              : option,
          ),
        },
      };
      failing = false;
      await user.click(
        await screen.findByRole("button", { name: "다시 시도" }),
      );
      await waitFor(() =>
        expect(repoSwitch("docs-site").getAttribute("aria-checked")).toBe(
          "true",
        ),
      );
      const save = (await screen.findByRole("button", {
        name: "저장",
      })) as HTMLButtonElement;
      await waitFor(() => expect(save.disabled).toBe(false));
      expect(screen.queryByText(STALE)).toBeNull();
      await user.click(save);
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]?.expected_revision).toBe(5);
      expect(sent[0]?.settings.repositories).toEqual(["docs-site"]);
    });

    test("사이에 다른 곳 저장이 끼었으면(+2) 옮기지 않고 stale로 둔다", async () => {
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { user, sent } = await setup(5, held);
      await user.click(repoSwitch("docs-site"));
      await user.click(switchNamed(WORKFLOWS));
      release();
      await screen.findByText(STALE);
      const save = screen.getByRole("button", {
        name: "저장",
      }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      await user.click(save);
      expect(sent).toHaveLength(0);
    });
  });

  test("workflow 스위치 둘과 직접 실행의 도움말이 보이고, 파일 수정 스위치는 checks도 같이 저장한다", async () => {
    const { server } = await activeAgent();
    const sent: { settings: Settings }[] = [];
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`PUT ${PATH}/github/settings`]: async (request) => {
          sent.push((await request.json()) as { settings: Settings });
          return json(200, { settings_revision: 4, receipt_id: RECEIPT_ID });
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "Actions 허용 목록" });
    const edits = switchNamed("workflow 파일 수정과 CI 결과 보기");
    const runs = switchNamed("workflow 직접 실행 (실행·재실행·취소)");
    expect(
      edits.compareDocumentPosition(runs) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByRole("switch", { name: /Checks/ }) === null).toBe(
      true,
    );
    expect(
      screen.getByText(
        "켜면 에이전트가 스스로 workflow를 실행하고, 다시 돌리고, 취소합니다. push와 PR로 도는 CI는 이 스위치와 상관없이 GitHub가 돌립니다.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "켜면 에이전트가 스스로 workflow 파일을 고쳐 push하고, PR의 CI 결과를 읽습니다.",
      ),
    ).toBeTruthy();
    await user.click(edits);
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.settings.features).toMatchObject({
      workflows: true,
      checks: true,
      actions: true,
    });
  });

  test("머지·리뷰 승인은 꺼진 채로 보이고, 켜는 것이 무엇인지와 저장소 규칙 안내가 늘 보이며, 머지를 켜면 merge를 실어 저장한다 (94S-2492)", async () => {
    const { server } = await activeAgent();
    const sent: { settings: Settings }[] = [];
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`PUT ${PATH}/github/settings`]: async (request) => {
          sent.push((await request.json()) as { settings: Settings });
          return json(200, { settings_revision: 4, receipt_id: RECEIPT_ID });
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "Actions 허용 목록" });
    const review = switchNamed("리뷰 승인");
    const merge = switchNamed("자기 PR 머지");
    // A row saved before the key has no `merge`: it reads as off.
    expect(SETTINGS.features.merge).toBeUndefined();
    expect(merge.getAttribute("aria-checked")).toBe("false");
    expect(review.getAttribute("aria-checked")).toBe("false");
    expect(
      review.compareDocumentPosition(merge) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByText("켜면 에이전트가 스스로 리뷰를 남기고 승인합니다."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "켜면 에이전트가 스스로 자기 PR을 머지합니다. 필수 check와 리뷰 조건은 저장소 규칙이 정합니다. 규칙이 없는 저장소에서는 check나 리뷰를 기다리지 않습니다. 충돌이 있거나 draft인 PR은 병합하지 않습니다.",
      ),
    ).toBeTruthy();
    await user.click(merge);
    expect(screen.getByText("저장하지 않은 변경 1건")).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.settings.features.merge).toBe(true);
    // The other switches go as they were.
    expect(sent[0]?.settings.features).toMatchObject(SETTINGS.features);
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
    await screen.findByRole("heading", { name: "Actions 허용 목록" });
    const merge = switchNamed("자기 PR 머지");
    expect(merge.getAttribute("aria-checked")).toBe("false");
    expect(merge.hasAttribute("disabled")).toBe(true);
    expect(switchNamed("리뷰 승인").hasAttribute("disabled")).toBe(false);
  });

  test("Actions를 끄면 허용 목록도 비워서 저장한다", async () => {
    const { server } = await activeAgent();
    const sent: { settings: Settings }[] = [];
    renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [`PUT ${PATH}/github/settings`]: async (request) => {
          sent.push((await request.json()) as { settings: Settings });
          return json(200, { settings_revision: 4, receipt_id: RECEIPT_ID });
        },
      }),
    );
    const user = await setupUser();
    await screen.findByRole("heading", { name: "Actions 허용 목록" });
    await user.click(switchNamed("workflow 직접 실행 (실행·재실행·취소)"));
    expect(
      screen.queryByRole("heading", { name: "Actions 허용 목록" }),
    ).toBeNull();
    expect(screen.getByText("저장하지 않은 변경 2건")).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.settings.features.actions).toBe(false);
    expect(sent[0]?.settings.actions_allow).toEqual([]);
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
      within(dialog).getByText(/진행 중인 세션도 다음 GitHub 요청부터/),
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
    // Each part wraps whole, so the repository never splits at its hyphen.
    const repository = within(rows).getByText("acme/werft-sandbox");
    expect(repository.className).toContain("inline-block");
    expect(repository.parentElement?.textContent).toMatch(
      /^deploy\.yml @ main · acme\/werft-sandbox · 허용 목록 밖 · 세션/,
    );
    expect(within(rows).queryByText(/(^| )werft-sandbox( |$)/)).toBeNull();
    expect(
      within(rows).getByRole("link", { name: /세션/ }).getAttribute("href"),
    ).toBe(`/sessions/${SESSION}`);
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

describe("에이전트 GitHub 탭 › Pull request 서식", () => {
  const PUT = `PUT ${PATH}/github/pull-request`;
  const saved = (over: object = {}) => ({
    pull_request: {
      formatting: "on",
      template: null,
      template_name: "feature.md",
      ...over,
    },
    pull_request_revision: 1,
    receipt_id: RECEIPT_ID,
  });

  test("화면의 템플릿 최대치는 계약의 최대치와 같다", async () => {
    const { PULL_REQUEST_TEMPLATE_MAX_BYTES } = await import(
      "@werft-ai/contracts"
    );
    const { AGENT_TEMPLATE_MAX_BYTES } = await import(
      "./github-pull-request.tsx"
    );
    expect(AGENT_TEMPLATE_MAX_BYTES).toBe(PULL_REQUEST_TEMPLATE_MAX_BYTES);
  });

  // The vertical Field stretches the select's wrapper, so a select narrower
  // than its wrapper leaves the chevron at the far edge, off the box.
  test("서식 select는 칸을 채워 화살표가 상자 안에 있다", async () => {
    const { server } = await activeAgent();
    renderAt(
      DETAIL,
      routesFor(server, TAB, { [PUT]: () => json(200, saved()) }),
    );
    const select = await screen.findByLabelText("서식");
    expect(select.className).not.toContain("w-auto");
  });

  test("자기 버튼으로 자기 경로에만 저장한다: GitHub 설정 PUT은 부르지 않는다", async () => {
    const { server } = await activeAgent();
    const { api } = renderAt(
      DETAIL,
      routesFor(server, TAB, { [PUT]: () => json(200, saved()) }),
    );
    const user = await setupUser();
    await user.selectOptions(await screen.findByLabelText("서식"), "on");
    await user.type(
      screen.getByLabelText("저장소 템플릿 파일 이름"),
      "feature.md",
    );
    const card = screen
      .getByRole("heading", { name: "Pull request" })
      .closest("section") as HTMLElement;
    await user.click(within(card).getByRole("button", { name: "서식 저장" }));
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "PUT")).toHaveLength(1),
    );
    const put = api.calls.find((c) => c.method === "PUT");
    expect(put?.path).toBe(`${PATH}/github/pull-request`);
    expect(put?.body).toEqual({
      pull_request: {
        formatting: "on",
        template: null,
        template_name: "feature.md",
      },
      revision: 0,
    });
  });

  test("다른 곳에서 먼저 바꿨으면 그 문장을 보이고 값을 다시 읽는다", async () => {
    const { server } = await activeAgent();
    const { api } = renderAt(
      DETAIL,
      routesFor(server, TAB, {
        [PUT]: () => apiError(409, "REVISION_CONFLICT", "stale"),
      }),
    );
    const user = await setupUser();
    await user.selectOptions(await screen.findByLabelText("서식"), "off");
    const card = screen
      .getByRole("heading", { name: "Pull request" })
      .closest("section") as HTMLElement;
    await user.click(within(card).getByRole("button", { name: "서식 저장" }));
    expect(
      await screen.findByText(/다른 곳에서 먼저 바꿨습니다/),
    ).toBeDefined();
    await waitFor(() =>
      expect(
        api.calls.filter(
          (c) => c.method === "GET" && c.path === `${PATH}/github/pull-request`,
        ).length,
      ).toBeGreaterThan(1),
    );
  });
});

describe("GitHub 탭 계산", () => {
  test("agent/ 브랜치를 가리킬 수 있는 ref 패턴을 알아본다", () => {
    expect(refusesAgentRef("agent/*")).toBe(true);
    expect(refusesAgentRef("ag*/x")).toBe(true);
    expect(refusesAgentRef("*/x")).toBe(true);
    expect(refusesAgentRef("release/*")).toBe(false);
    expect(refusesAgentRef("main")).toBe(false);
    expect(refusesAgentRef("agent")).toBe(false);
  });

  test("바뀐 권한·허용 목록 항목을 하나씩 세고, 저장소는 세지 않는다", () => {
    expect(pendingCount(SETTINGS, SETTINGS)).toBe(0);
    expect(
      pendingCount(SETTINGS, {
        ...SETTINGS,
        features: { ...SETTINGS.features, review: true },
        actions_allow: [{ workflow: "ci.yml" }],
      }),
    ).toBe(3);
    expect(
      pendingCount(SETTINGS, { ...SETTINGS, repositories: ["docs-site"] }),
    ).toBe(0);
    expect(pendingCount(SETTINGS, SETTINGS, "allow", "deny")).toBe(1);
    // `merge` left out and `merge: false` are the same saved state.
    const off = { ...SETTINGS.features, merge: false };
    const on = { ...SETTINGS.features, merge: true };
    expect(pendingCount(SETTINGS, { ...SETTINGS, features: off })).toBe(0);
    expect(pendingCount(SETTINGS, { ...SETTINGS, features: on })).toBe(1);
  });
});
