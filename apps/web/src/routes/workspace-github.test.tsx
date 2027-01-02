import { describe, expect, test } from "bun:test";
import type { GitHubSettingsResponse } from "@werft-ai/contracts";
import { refusalNote, setupUser, whyNot } from "@werft-ai/ui/test-support/dom";
import {
  AUTHOR_CONNECTION,
  GITHUB_SETTINGS,
  githubConnection,
  githubInstallation,
  githubSettings,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  me,
  memberMe,
  REVIEWER_CONNECTION,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { expectPaneGap, expectStackGap } from "../test-support/stack-gap.ts";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const PATH = "/settings/workspace/integrations/github";
/** The part that holds the Apps and how to disconnect them. */
const APPS_PART = `${PATH}#github-app`;
const APPS = `/v1/workspaces/${WORKSPACE_ID}/github-apps`;
const REPOSITORIES = `/v1/workspaces/${WORKSPACE_ID}/github-repositories`;
const PERMISSIONS_URL =
  "https://github.com/organizations/acme/settings/apps/werft-agent/permissions";

const reviewer = githubConnection({
  connection_id: REVIEWER_CONNECTION,
  role: "reviewer",
  name: "werft-review",
  app_id: 202,
  html_url: "https://github.com/apps/werft-review",
  permissions: { contents: "read", pull_requests: "write", metadata: "read" },
});

const settingsWith = (
  connections: GitHubSettingsResponse["connections"],
  over: Partial<GitHubSettingsResponse> = {},
): GitHubSettingsResponse => ({
  ...githubSettings(),
  connections,
  ...over,
});

const twoAccounts = () =>
  settingsWith([
    githubConnection({
      installations: [
        githubInstallation({
          id: 11,
          account: "acme",
          detail: {
            connected: {
              by: {
                user_id: "5f0c2c1e-8a4b-4c1d-9e2f-3a4b5c6d7e8f",
                display_name: "Kim",
              },
              at: "2026-10-20T00:00:00.000Z",
            },
          },
        }),
        githubInstallation({
          id: 12,
          account: "jae",
          account_type: "user",
          detail: {
            repository_selection: "all",
            repository_count: 3,
            html_url: "https://github.com/settings/installations/12",
          },
        }),
      ],
    }),
  ]);

const repositoryPage = (over: object = {}) => ({
  installations: [],
  installation_id: null,
  page: 1,
  per_page: 20,
  total_count: 0,
  repositories: [],
  unavailable: "no_installation",
  catalog: [],
  ...over,
});

const routes = (
  settings: GitHubSettingsResponse,
  extra: Record<string, () => Response> = {},
  who = me(),
) => ({
  "GET /v1/auth/me": () => json(200, who),
  [`GET ${GITHUB_SETTINGS}`]: () => json(200, settings),
  [`GET ${APPS}`]: () => json(200, { github_apps: [] }),
  [`GET ${REPOSITORIES}`]: () => json(200, repositoryPage()),
  ...extra,
});

const installationTable = () =>
  screen.findByRole("table", {
    name: "GitHub App을 설치한 조직과 개인 계정",
  });
const cellsOf = (row: HTMLElement) => Array.from(row.children);

/** Every link destination visible now, menus included only while open. */
const hrefs = () =>
  Array.from(document.querySelectorAll("a[href]"), (link) =>
    link.getAttribute("href"),
  ).filter((href): href is string => href?.startsWith("https://") ?? false);

describe("GitHub 연결 › 카드와 설치 표", () => {
  test("설치 표의 머리와 본문은 칸 수가 같다", async () => {
    renderAt(PATH, routes(twoAccounts()));
    const rows = within(await installationTable()).getAllByRole("row");
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(cellsOf(row)).toHaveLength(7);
    expect(
      within(rows[0] as HTMLElement)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["이름", "유형", "저장소", "App", "연결", "상태", "메뉴"]);
  });

  test("연결한 사람을 모두 알면 칸이 그 이름이고, 이름이 없는 줄이 있으면 연결한 때를 말하는 칸이 된다", async () => {
    const at = "2026-10-20T00:00:00.000Z";
    const by = { user_id: crypto.randomUUID(), display_name: "Kim" };
    for (const [connected, column, value] of [
      [{ by, at }, "연결한 사람", /^Kim · 2026/],
      [{ by: null, at }, "연결", /^연결 2026/],
    ] as const) {
      renderAt(
        PATH,
        routes(
          settingsWith([
            githubConnection({
              installations: [githubInstallation({ detail: { connected } })],
            }),
          ]),
        ),
      );
      const table = within(await installationTable());
      expect(table.getAllByRole("columnheader")[4]?.textContent).toBe(column);
      const row = table.getAllByRole("row")[1] as HTMLElement;
      expect(cellsOf(row)[4]?.textContent).toMatch(value);
      cleanup();
    }
  });

  test("멤버가 주소로 열면 볼 권한이 없다고 하고 아무것도 읽지 않는다", async () => {
    const { api } = renderAt(PATH, routes(twoAccounts(), {}, memberMe()));
    await screen.findByText("이 화면을 볼 권한이 없습니다");
    expect(api.calls.filter((call) => call.path.includes("/github-"))).toEqual(
      [],
    );
  });

  test("좁은 폭에서 접히는 칸의 내용은 이름 칸 안에 들어 있다", async () => {
    renderAt(PATH, routes(twoAccounts()));
    const table = await installationTable();
    const first = within(table).getAllByRole("row")[1] as HTMLElement;
    // The menu stays beside the name; the rest folds under it, state first.
    expect(first.querySelectorAll("[data-keep]")).toHaveLength(1);
    expect(
      first.querySelector("[data-slot=table-summary]")?.textContent,
    ).toMatch(/^\S.* · 조직 · 12개 선택 · werft-agent · 연결: Kim · 2026/);
  });

  test("연결한 사람이 없으면 설치 날짜를 보인다", async () => {
    renderAt(PATH, routes(twoAccounts()));
    const rows = within(await installationTable()).getAllByRole("row");
    // In its column, and under the name where the columns fold.
    const row = rows[2] as HTMLElement;
    expect(within(row).getByText(/^설치 2026/)).toBeDefined();
    expect(row.querySelector("[data-slot=table-summary]")?.textContent).toMatch(
      / · 설치 2026/,
    );
  });

  test("확인 못 한 설치는 승인 대기로 보이지 않는다", async () => {
    const unread = settingsWith([
      githubConnection({
        key_status: "unknown",
        check: {
          state: "failed",
          reason_code: "github_unavailable",
          checked_at: "2026-11-01T00:00:00.000Z",
        },
        installations: [
          githubInstallation({
            status: "unknown",
            detail: { permissions: { metadata: "read" }, approval: "unknown" },
          }),
        ],
      }),
    ]);
    renderAt(PATH, routes(unread));
    const table = await installationTable();
    // Its cell, and a phone's line.
    expect(within(table).getAllByText("확인 못 함")).toHaveLength(2);
    await screen.findByRole("heading", { level: 2, name: "기능" });
    expect(screen.queryByText(/승인 대기/) === null).toBe(true);
    expect(screen.queryByText("GitHub에서 승인") === null).toBe(true);
  });

  type App = NonNullable<Parameters<typeof githubConnection>[0]>;
  const KEY_UNREAD: App = {
    key_status: "unknown",
    check: {
      state: "failed",
      reason_code: "github_app_auth_failed",
      checked_at: "2026-11-01T00:00:00.000Z",
    },
  };
  const SHORT: App = { permissions: { metadata: "read" } };
  const WAITING: App = {
    installations: [githubInstallation({ status: "approval_pending" })],
  };
  const WORKS: App = { connection_id: crypto.randomUUID(), name: "other" };
  test.each<[string, App[], string]>([
    ["확인하지 못한 App뿐", [KEY_UNREAD], "확인 못 함"],
    ["권한이 모자란 App뿐", [SHORT], "권한 추가 필요"],
    ["승인을 기다리는 App뿐", [WAITING], "승인 대기 1곳"],
    ["확인된 App도 있음", [KEY_UNREAD, WORKS], "연결됨"],
    [
      "GitHub가 키를 거절한 App이 있음",
      [{ key_status: "rejected" }, WORKS],
      "GitHub 인증 실패",
    ],
  ])(
    "머리의 상태는 확인된 App이 있을 때만 연결됨이다: %s",
    async (_, apps, says) => {
      renderAt(
        PATH,
        routes(settingsWith(apps.map((app) => githubConnection(app)))),
      );
      await screen.findByRole("heading", { level: 2, name: "기능" });
      const head = screen
        .getByRole("heading", { level: 1, name: "저장소와 기능" })
        .closest("[data-slot=page-header]");
      const states = Array.from(
        head?.querySelectorAll("[data-slot=status-text]") ?? [],
        (state) => state.textContent,
      );
      expect(states).toEqual([says]);
    },
  );

  test("없애야 할 것이 화면에 없다", async () => {
    renderAt(PATH, routes(twoAccounts()));
    await installationTable();
    // The installation table, and the App list in the other part.
    expect(screen.getAllByRole("table", { hidden: true })).toHaveLength(2);
    for (const gone of [/repositories\.yaml/, /키 교체/, /최대 권한/]) {
      expect(screen.queryByText(gone) === null).toBe(true);
    }
    expect(screen.queryByRole("alert") === null).toBe(true);
  });
});

describe("GitHub 연결 › App 목록과 GitHub 링크", () => {
  test("권한이 모자란 App 행에만 권한 추가 링크가 하나 있고, 같은 App의 두 기능도 링크는 하나다", async () => {
    const short = settingsWith([githubConnection()], {
      ceiling: { ...githubSettings().ceiling, actions: true, workflows: true },
    });
    renderAt(APPS_PART, routes(short));
    const need = await screen.findByText(
      /workflow 수정·CI 조회, workflow 실행 기능을 쓰려면 이 App에 Actions 쓰기, Checks 읽기, Workflows 쓰기 권한이 필요합니다/,
    );
    expect(need).toBeDefined();
    expect(
      screen.getAllByRole("link", { name: /GitHub에서 권한 추가/ }),
    ).toHaveLength(1);
    expect(hrefs()).toEqual([PERMISSIONS_URL]);
    // At the head, in the App's cell, and on a phone's line.
    expect(screen.getAllByText("권한 추가 필요")).toHaveLength(3);
  });

  test("PR 소식을 바로 받는 데 빠진 권한과 이벤트가 App 행에 보이고, 고칠 곳은 한 번만 링크한다", async () => {
    const app = githubConnection({ events: ["push"] });
    const hooked = {
      [`GET ${APPS}`]: () =>
        json(200, {
          github_apps: [
            {
              connection_id: app.connection_id,
              app_id: 101,
              slug: "werft-agent",
              name: "werft-agent",
              html_url: app.html_url,
              webhook: {
                url: "https://werft.example.com/v1/github/webhook",
                secret_set: true,
              },
              private_key: {
                updated_at: "2026-11-01T00:00:00.000Z",
                updated_by: null,
              },
              created_at: "2026-11-01T00:00:00.000Z",
              updated_at: "2026-11-01T00:00:00.000Z",
            },
          ],
        }),
    };
    renderAt(PATH, routes(settingsWith([app]), hooked));
    expect(
      await screen.findByText("권한: Checks 쓰기, Issues 쓰기"),
    ).toBeDefined();
    expect(
      await screen.findByText(
        "이벤트: Check suite, Issue comment, Issues, Pull request, Pull request review, Pull request review comment",
      ),
    ).toBeDefined();
    expect(hrefs()).toEqual([PERMISSIONS_URL]);
    // It works without them: the App is not marked as short.
    expect(screen.queryByText("권한 추가 필요") === null).toBe(true);
    cleanup();

    const short = settingsWith([app], {
      ceiling: { ...githubSettings().ceiling, actions: true },
    });
    renderAt(PATH, routes(short, hooked));
    expect(
      await screen.findByText("권한: Checks 쓰기, Issues 쓰기"),
    ).toBeDefined();
    expect(hrefs()).toEqual([PERMISSIONS_URL]);
  });

  test("권한이 맞으면 GitHub 링크는 설치 행 메뉴의 관리뿐이고, 화면의 링크 목적지는 겹치지 않는다", async () => {
    renderAt(PATH, routes(twoAccounts()));
    await installationTable();
    expect(hrefs()).toEqual([]);
    const user = await setupUser();
    for (const name of ["acme · werft-agent 메뉴", "jae · werft-agent 메뉴"]) {
      await user.click(screen.getByRole("button", { name }));
      const menu = await screen.findByRole("menu", { name });
      const items = within(menu).getAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual([
        "GitHub에서 관리(새 탭에서 열림)",
      ]);
      const seen = hrefs();
      expect(new Set(seen).size).toBe(seen.length);
      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("menu", { name }) === null).toBe(true),
      );
    }
  });

  test("기능과 상관없는 권한의 승인 대기는 기능 배지를 더하지 않고 App 행에만 보인다", async () => {
    const pending = settingsWith(
      [
        githubConnection({
          permissions: {
            actions: "write",
            issues: "write",
            metadata: "read",
            contents: "write",
            pull_requests: "write",
          },
          installations: [
            githubInstallation({
              status: "approval_pending",
              detail: {
                approval: "pending",
                permissions: {
                  actions: "write",
                  metadata: "read",
                  contents: "write",
                  pull_requests: "write",
                },
              },
            }),
          ],
        }),
      ],
      { ceiling: { ...githubSettings().ceiling, actions: true } },
    );
    renderAt(PATH, routes(pending));
    // At the head, in the App's cell, and on a phone's line.
    expect(await screen.findAllByText("승인 대기 1곳")).toHaveLength(3);
    expect(
      screen.getByText(/acme의 owner가 승인하면 .*기다리는 승인: Issues 쓰기/),
    ).toBeDefined();
    expect(screen.queryByText("일부 계정 승인 대기") === null).toBe(true);
    expect(screen.queryByText("App 권한 필요") === null).toBe(true);
  });

  test("⋯ 새 키 등록은 같은 연결에 같은 App ID로 키를 저장한다", async () => {
    const { api } = renderAt(
      APPS_PART,
      routes(twoAccounts(), {
        [`PUT ${APPS}/${AUTHOR_CONNECTION}`]: () =>
          json(200, {
            github_app: {
              role: "author",
              connection_id: AUTHOR_CONNECTION,
              app_id: 101,
              slug: "werft-agent",
              name: "werft-agent",
              html_url: "https://github.com/apps/werft-agent",
              private_key: {
                updated_at: "2026-11-03T00:00:00.000Z",
                updated_by: null,
              },
              created_at: "2026-10-01T00:00:00.000Z",
              updated_at: "2026-11-03T00:00:00.000Z",
            },
            receipt_id: "5f0c2c1e-8a4b-4c1d-9e2f-3a4b5c6d7e8f",
          }),
      }),
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "werft-agent 메뉴" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "새 키 등록" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "werft-agent의 새 키 등록",
    });
    expect(within(dialog).queryByLabelText("App ID") === null).toBe(true);
    const pem = new File(
      [
        "-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----\n",
      ],
      "key.pem",
    );
    await user.upload(within(dialog).getByLabelText("Private key (.pem)"), pem);
    await user.click(
      within(dialog).getByRole("button", { name: "확인하고 저장" }),
    );
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.method === "PUT").map((c) => c.path),
      ).toEqual([`${APPS}/${AUTHOR_CONNECTION}`]),
    );
    const body = api.calls.find((call) => call.method === "PUT")?.body as {
      app_id?: unknown;
    };
    expect(body.app_id).toBe(101);
    expect(await screen.findByText("새 키를 저장했습니다.")).toBeDefined();
  });

  test("리뷰 승인용으로 연결할 때만 작성·승인 위험 안내를 보인다", async () => {
    renderAt(APPS_PART, routes(settingsWith([githubConnection()])));
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "App 추가" }));
    await user.click(
      await screen.findByRole("button", { name: "이미 있는 App 연결" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이미 있는 App 연결",
    });
    expect(
      within(dialog).queryByText("같은 에이전트의 작성과 승인") === null,
    ).toBe(true);
    await user.click(
      within(dialog).getByRole("radio", { name: /리뷰 승인용/ }),
    );
    expect(
      await within(dialog).findByText("같은 에이전트의 작성과 승인"),
    ).toBeDefined();
  });

  test("App ID가 숫자만이 아니거나 계약의 최대치를 넘으면 연결이 꺼져 있고 그 이유를 말한다", async () => {
    const { api } = renderAt(
      APPS_PART,
      routes(settingsWith([githubConnection()])),
    );
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "App 추가" }));
    await user.click(
      await screen.findByRole("button", { name: "이미 있는 App 연결" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이미 있는 App 연결",
    });
    const id = within(dialog).getByLabelText("App ID");
    // The App ID is checked before the key, so no key file is needed.
    for (const [typed, reason] of [
      ["12.5", "App ID를 숫자로 넣어 주세요."],
      [
        "2147483648",
        "App ID가 올바르지 않습니다. GitHub App 설정 페이지의 'App ID' 숫자를 넣어 주세요.",
      ],
    ] as const) {
      await user.clear(id);
      await user.type(id, typed);
      const connect = within(dialog).getByRole("button", { name: "연결" });
      await user.click(connect);
      expect(await whyNot(user, connect)).toBe(reason);
    }
    expect(api.calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  test("client secret이 계약의 형식이 아니면 칸에 이유를 붙이고 보내지 않는다", async () => {
    const { api } = renderAt(PATH, routes(settingsWith([githubConnection()])));
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", {
        name: "멤버 계정 연결 메뉴",
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "client secret 바꾸기" }),
    );
    const dialog = await screen.findByRole("dialog");
    const input = dialog.querySelector(
      'input[name="client_secret"]',
    ) as HTMLInputElement;
    const reason =
      "client secret은 공백 없는 영문·숫자·기호 8~4096자입니다. GitHub에서 복사한 값을 그대로 넣어 주세요.";
    for (const typed of ["short", "fake value with spaces"]) {
      await user.clear(input);
      await user.type(input, typed);
      await user.click(within(dialog).getByRole("button", { name: "저장" }));
      expect((await refusalNote()).textContent).toBe(reason);
      // Kept for a fix, not reset as a sent value is.
      expect(input.value).toBe(typed);
    }
    expect(api.calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  test("App마다 역할 배지가 붙고 역할별 구획은 없다", async () => {
    renderAt(APPS_PART, routes(settingsWith([githubConnection(), reviewer])));
    const table = await screen.findByRole("table", {
      name: "워크스페이스에 연결한 GitHub App",
    });
    // The header row, then one row per App.
    const items = within(table).getAllByRole("row").slice(1);
    expect(items).toHaveLength(2);
    expect(within(items[0] as HTMLElement).getByText("작성용")).toBeDefined();
    expect(
      within(items[1] as HTMLElement).getByText("리뷰 승인용"),
    ).toBeDefined();
  });
});

describe("GitHub 연결 › App 연결 해제", () => {
  const OTHER = "1a2b3c4d-0000-4000-8000-00000000000c";
  const usage =
    (userLink: boolean, over: object = {}) =>
    () =>
      json(200, {
        github_app: null,
        check: null,
        installations: [],
        repositories: [],
        manifest_blocked: null,
        usage: {
          pinned_repository_count: 3,
          agent_count: 2,
          active_session_count: 1,
          user_link: userLink,
          ...over,
        },
      });

  test.each([
    [{ agent_count: 0, agent_count_exact: true }, "에이전트 0개,"],
    [{ agent_count: 2, agent_count_exact: true }, "에이전트 2개,"],
    [{ agent_count: 2, agent_count_exact: false }, "에이전트 적어도 2개,"],
    [{ agent_count: 0, agent_count_exact: false }, "에이전트 (다 세지 못함),"],
    // An API older than the field.
    [{ agent_count: 0 }, "에이전트 (다 세지 못함),"],
  ])(
    "적어도는 다 세지 못한 때에만 쓰고, 0개에는 쓰지 않는다 (%j)",
    async (over, says) => {
      renderAt(
        APPS_PART,
        routes(settingsWith([githubConnection()]), {
          [`GET ${APPS}/${AUTHOR_CONNECTION}`]: usage(false, over),
        }),
      );
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: "werft-agent 연결 해제" }),
      );
      const dialog = await screen.findByRole("dialog");
      await waitFor(() => expect(dialog.textContent).toContain(says));
    },
  );

  test("멤버 계정 연결에 쓰는 App은 다른 작성용 App이 있으면 해제하지 않게 한다", async () => {
    const { api } = renderAt(
      APPS_PART,
      routes(
        settingsWith([
          githubConnection(),
          githubConnection({ connection_id: OTHER, name: "werft-agent-2" }),
        ]),
        { [`GET ${APPS}/${AUTHOR_CONNECTION}`]: usage(true) },
      ),
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "werft-agent 연결 해제" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "App 연결을 해제할까요?",
    });
    expect(
      await within(dialog).findByText(/다른 작성용 App으로 바꾼 뒤 해제할 수/),
    ).toBeDefined();
    const confirm = within(dialog).getByRole("button", { name: "연결 해제" });
    expect(
      (confirm as HTMLButtonElement).disabled ||
        confirm.getAttribute("aria-disabled") === "true",
    ).toBe(true);
    await user.click(confirm);
    expect(api.calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  test("영향을 읽지 못하면 해제하지 않게 한다", async () => {
    const { api } = renderAt(
      APPS_PART,
      routes(settingsWith([githubConnection()]), {
        [`GET ${APPS}/${AUTHOR_CONNECTION}`]: () =>
          json(503, {
            error: {
              code: "BACKEND_UNAVAILABLE",
              message: "down",
              retryable: false,
              request_id: "req-1",
            },
          }),
      }),
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "werft-agent 연결 해제" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "App 연결을 해제할까요?",
    });
    expect(
      await within(dialog).findByText(/읽지 못해 해제할 수 없습니다/),
    ).toBeDefined();
    const confirm = within(dialog).getByRole("button", { name: "연결 해제" });
    await user.click(confirm);
    expect(api.calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  test("마지막 작성용 App은 영향을 보이고 해제한다", async () => {
    const { api } = renderAt(
      APPS_PART,
      routes(settingsWith([githubConnection()]), {
        [`GET ${APPS}/${AUTHOR_CONNECTION}`]: usage(true),
        [`DELETE ${APPS}/${AUTHOR_CONNECTION}`]: () =>
          json(200, { receipt_id: "5f0c2c1e-8a4b-4c1d-9e2f-3a4b5c6d7e8f" }),
      }),
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "werft-agent 연결 해제" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "App 연결을 해제할까요?",
    });
    expect(
      await within(dialog).findByText(
        /고정된 저장소 3개, 지금 설정에서 쓰는 에이전트 적어도 2개, 끝나지 않은 세션 1개.*새로 GitHub 계정을 연결할 수 없게.*다시 더하면 이 고정이 되살아납니다/,
      ),
    ).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "연결 해제" }));
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.method === "DELETE").map((c) => c.path),
      ).toEqual([`${APPS}/${AUTHOR_CONNECTION}`]),
    );
  });
});

describe("GitHub 연결 › 구역의 추가 버튼 위치", () => {
  // The heading's row holds the section's main action; a button elsewhere
  // would read as belonging to another list.
  const titleRowOf = (name: string) =>
    screen.getByRole("heading", { level: 3, name, hidden: true }).parentElement
      ?.parentElement as HTMLElement;

  test("App 추가와 조직 추가는 각 목록의 제목 줄에 있다", async () => {
    renderAt(PATH, routes(twoAccounts()));
    await screen.findByRole("table", {
      name: "GitHub App을 설치한 조직과 개인 계정",
    });
    expect(
      within(titleRowOf("GitHub App")).getByRole("button", {
        name: "App 추가",
        hidden: true,
      }),
    ).toBeDefined();
    expect(
      within(titleRowOf("설치된 계정")).getByRole("button", {
        name: "조직 추가",
      }),
    ).toBeDefined();
    expect(
      within(titleRowOf("설치된 계정")).queryByRole("button", {
        name: "App 추가",
      }),
    ).toBeNull();
  });

  test("App만 있으면 App 만들기가 끝난 단계이고, 다음 단계에서 그 App을 설치한다", async () => {
    const { api } = renderAt(PATH, routes(settingsWith([githubConnection()])));
    const user = await setupUser();
    const install = await screen.findByRole("button", {
      name: "조직에 설치하기",
    });
    expect(install.textContent).toBe("설치");
    expect(
      screen.queryByRole("button", { name: "GitHub App 만들기" }) === null,
    ).toBe(true);
    expect(
      screen.queryByRole("heading", { name: "설치된 계정" }) === null,
    ).toBe(true);
    await user.click(install);
    await waitFor(() =>
      expect(
        api.calls.filter(({ path }) => path.endsWith("/installations/start"))
          .length,
      ).toBe(1),
    );
  });
});

describe("GitHub 연결 › 저장소 관리", () => {
  test("설치가 모두 사라져도 저장소 관리로 들어갈 수 있다", async () => {
    renderAt(
      PATH,
      routes(settingsWith([githubConnection()]), {
        [`GET ${REPOSITORIES}`]: () =>
          json(
            200,
            repositoryPage({
              catalog: [
                {
                  id: "sandbox",
                  github_repository_id: 7,
                  full_name: "acme/sandbox",
                  url: "https://github.com/acme/sandbox.git",
                  branch: "main",
                  source: "selection",
                  version: 1,
                  installed: false,
                  updated_at: "2026-11-03T00:00:00.000Z",
                  agent_count: 2,
                  agents: [],
                  last_used_at: null,
                  pins: { author: null, reviewer: null },
                },
              ],
            }),
          ),
      }),
    );
    await screen.findByRole("button", { name: "조직에 설치하기" });
    const held = await screen.findByRole("table", {
      name: "저장소",
    });
    expect(within(held).getByText("acme/sandbox")).toBeDefined();
    expect(within(held).getByText("설치 밖")).toBeDefined();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "저장소 관리" }));
    const sheet = await screen.findByRole("dialog", { name: "저장소" });
    const outside = within(sheet).getByRole("table", {
      name: "접근할 수 없는 저장소",
    });
    expect(within(outside).getByText("acme/sandbox")).toBeDefined();
    expect(within(outside).getAllByText("설치 밖").length).toBeGreaterThan(0);
  });
});

describe("GitHub 연결 › 설치를 마치고 돌아오면", () => {
  test("연결한 사람을 한 번 기록하고 주소에서 지운다", async () => {
    const { api, history } = renderAt(
      `${PATH}?installation_id=11&setup_action=install&state=st4te`,
      routes(twoAccounts(), {
        [`POST ${APPS}/installations/complete`]: () =>
          json(200, {
            connection_id: AUTHOR_CONNECTION,
            installation_id: 11,
            recorded: true,
          }),
      }),
    );
    expect(
      await screen.findByText("GitHub 설치를 연결했습니다."),
    ).toBeDefined();
    expect(
      api.calls.filter((call) => call.method === "POST").map((c) => c.body),
    ).toEqual([{ installation_id: 11, state: "st4te" }]);
    await waitFor(() => expect(history.location.search).toBe(""));
  });

  test("키 서비스를 쓸 수 없어 기록하지 못하면 그 까닭을 알린다", async () => {
    renderAt(
      `${PATH}?installation_id=11&state=st4te`,
      routes(twoAccounts(), {
        [`POST ${APPS}/installations/complete`]: () => keyServiceError(),
      }),
    );
    expect(await screen.findByText(KEY_SERVICE_SAID)).toBeDefined();
  });

  test("state가 만료되면 연결한 사람을 기록하지 못했다고 알린다", async () => {
    renderAt(
      `${PATH}?installation_id=11&state=old`,
      routes(twoAccounts(), {
        [`POST ${APPS}/installations/complete`]: () =>
          json(400, {
            error: {
              code: "BAD_REQUEST",
              message: "state",
              retryable: false,
              request_id: "req-1",
              details: { reason_code: "state_invalid" },
            },
          }),
      }),
    );
    expect(
      await screen.findByText(/1시간이 지났거나 이미 쓰인 링크/),
    ).toBeDefined();
  });
});

describe("GitHub 연결 › 위험 구역", () => {
  test("App 연결 해제는 행 메뉴가 아니라 페이지 맨 아래 위험 구역에 App마다 있다", async () => {
    renderAt(APPS_PART, routes(settingsWith([githubConnection(), reviewer])));
    const zone = await screen.findByRole("region", { name: "위험 구역" });
    expectStackGap(zone, "var(--werft-space-section)");
    expectPaneGap(zone);
    expect(
      within(zone)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["werft-agent 연결 해제", "werft-review 연결 해제"]);
    // Nothing follows the danger zone on the page.
    const sections = Array.from(
      document.querySelectorAll("main section, main [data-slot=danger-zone]"),
    ).filter((element) => element.parentElement?.closest("section") === null);
    expect(sections.at(-1)).toBe(zone);
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "werft-agent 메뉴" }));
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["새 키 등록"]);
  });
});
