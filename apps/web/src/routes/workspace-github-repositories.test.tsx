import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  AUTHOR_CONNECTION,
  apiError,
  GITHUB_SETTINGS,
  githubConnection,
  githubInstallation,
  githubSettings,
  json,
  me,
  REVIEWER_CONNECTION,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within, fireEvent } = await appHarness();

const PATH = "/settings/workspace/integrations/github";
const BASE = `/v1/workspaces/${WORKSPACE_ID}`;
const LIST = `${BASE}/github-repositories`;
const RECEIPT = "5f0c2c1e-8a4b-4c1d-9e2f-3a4b5c6d7e8f";
const OTHER_AUTHOR = "1a2b3c4d-0000-4000-8000-00000000000c";

const SETTINGS = {
  ...githubSettings(),
  connections: [
    githubConnection({
      installations: [
        githubInstallation({ id: 77, account: "acme" }),
        githubInstallation({ id: 78, account: "beta" }),
      ],
    }),
  ],
};

const catalogRow = (fields: Record<string, unknown>) => ({
  id: "api",
  github_repository_id: 11,
  full_name: "acme/api",
  url: "https://github.com/acme/api.git",
  branch: "main",
  source: "selection",
  version: 3,
  installed: true,
  updated_at: "2026-11-01T00:00:00.000Z",
  agent_count: 1,
  agents: [],
  last_used_at: null,
  pins: { author: AUTHOR_CONNECTION, reviewer: null },
  ...fields,
});

const installations = [
  {
    id: 77,
    account: "acme",
    connection_id: AUTHOR_CONNECTION,
    role: "author",
    permissions: {},
    repository_count: 21,
  },
  {
    id: 78,
    account: "beta",
    connection_id: AUTHOR_CONNECTION,
    role: "author",
    permissions: {},
    repository_count: 1,
  },
];

const repository = (id: number, name: string, catalogId: string | null) => ({
  github_repository_id: id,
  full_name: name,
  default_branch: "main",
  private: id % 2 === 0,
  catalog_id: catalogId,
  agent_count: catalogId === null ? 0 : 1,
});

const page = (installation: number, number: number) => ({
  installations,
  installation_id: installation,
  page: number,
  per_page: 10,
  total_count: installation === 77 ? 11 : 1,
  repositories:
    installation === 78
      ? [repository(90, "beta/site", null)]
      : number === 1
        ? [
            repository(11, "acme/api", "api"),
            ...Array.from({ length: 9 }, (_, at) =>
              repository(100 + at, `acme/r${at}`, null),
            ),
          ]
        : [repository(200, "acme/last", null)],
  unavailable: null,
  catalog: [
    catalogRow({}),
    catalogRow({
      id: "gone",
      github_repository_id: 12,
      full_name: "acme/gone",
      url: "https://github.com/acme/gone.git",
      installed: false,
      agent_count: 2,
    }),
  ],
});

const routes = (
  extra: Record<string, (request: Request) => Response> = {},
) => ({
  "GET /v1/auth/me": () => json(200, me()),
  [`GET ${GITHUB_SETTINGS}`]: () => json(200, SETTINGS),
  [`GET ${BASE}/github-apps`]: () => json(200, { github_apps: [] }),
  [`GET ${LIST}`]: (request: Request) => {
    const query = new URL(request.url).searchParams;
    return json(
      200,
      page(
        Number(query.get("installation_id") ?? 77),
        Number(query.get("page") ?? 1),
      ),
    );
  },
  ...extra,
});

const usedTable = () => screen.findByRole("table", { name: "저장소" });

async function openSheet() {
  const user = await setupUser();
  await user.click(await screen.findByRole("button", { name: "저장소 관리" }));
  const sheet = await screen.findByRole("dialog", { name: "저장소" });
  return { user, sheet };
}

describe("GitHub 연결 › 저장소", () => {
  const withCatalog = (catalog: object[]) =>
    routes({
      [`GET ${LIST}`]: () => json(200, { ...page(77, 1), catalog }),
    });
  const agent = (n: number) => ({ id: crypto.randomUUID(), name: `봇 ${n}` });

  test("repositories lead to their own page and list the agents using them, how their environment stands and the last use", async () => {
    const [first, second, third] = [agent(1), agent(2), agent(3)];
    renderAt(PATH, {
      ...withCatalog([
        catalogRow({
          agents: [first, second, third],
          last_used_at: "2026-11-02T00:00:00.000Z",
        }),
        catalogRow({
          id: "idle",
          full_name: "acme/idle",
          agents: [],
          last_used_at: null,
        }),
      ]),
      "GET /v1/repository-environments": () =>
        json(200, { items: [{ repository_id: "api", state: "failed" }] }),
    });
    const [, used, idle] = within(await usedTable()).getAllByRole("row");
    const cells = (row: HTMLElement | undefined) =>
      Array.from(row?.children ?? []) as HTMLElement[];
    expect(
      within(cells(used)[1] as HTMLElement)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["봇 1", `/agents/${first?.id}`],
      ["봇 2", `/agents/${second?.id}`],
    ]);
    expect(cells(used)[1]?.textContent).toContain("외 1개");
    const name = within(cells(used)[0] as HTMLElement).getByRole("link");
    expect(name.getAttribute("href")).toBe(`${PATH}/repositories/api`);
    expect(
      used?.querySelector("[data-slot=table-summary]")?.textContent,
    ).toContain("·환경 준비 실패·");
    expect(cells(used)[2]?.textContent).toBe("환경 준비 실패");
    expect(cells(used)[3]?.querySelector("time")?.dateTime).toBe(
      "2026-11-02T00:00:00.000Z",
    );
    expect(
      cells(idle)
        .slice(1)
        .map((cell) => cell.textContent),
    ).toEqual(["—", "", "없음"]);
    // The line a phone shows instead of the hidden cells.
    expect(idle?.querySelector("[data-slot=table-summary]")?.textContent).toBe(
      "없음·마지막 사용 없음",
    );
  });

  test("고른 저장소가 없으면 그렇다고 말한다", async () => {
    renderAt(PATH, withCatalog([]));
    expect(
      await screen.findByText("에이전트가 고른 저장소가 없습니다."),
    ).toBeDefined();
  });

  test("읽지 못하면 다시 읽을 수 있고, 고를 설치가 없으면 까닭을 말한다", async () => {
    let answer = () => apiError(409, "INSTALLATION_SUSPENDED", "suspended");
    renderAt(PATH, routes({ [`GET ${LIST}`]: () => answer() }));
    const user = await setupUser();
    const area = await waitFor(() => {
      const part = document.getElementById("github-repositories");
      if (!part) throw new Error("not drawn yet");
      return part;
    });
    const retry = await within(area).findByRole("button", {
      name: "다시 시도",
    });
    answer = () =>
      apiError(400, "BAD_REQUEST", "choose", false, {
        reason_code: "installation_required",
      });
    await user.click(retry);
    expect(
      await within(area).findByText(
        "App이 아직 어디에도 설치되지 않았습니다. GitHub에서 App을 설치하세요.",
      ),
    ).toBeDefined();
  });
});

describe("GitHub 연결 › 저장소 시트", () => {
  test("설치의 저장소를 한 쪽씩 읽고, 설치를 바꾸면 첫 쪽부터 읽는다", async () => {
    const { api } = renderAt(PATH, routes());
    const { user, sheet } = await openSheet();
    const table = await within(sheet).findByRole("table", {
      name: "acme · werft-agent 설치의 저장소",
    });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(11);
    for (const row of rows) {
      expect(row.children).toHaveLength(4);
    }
    expect(within(sheet).getByText("11개 가운데 1–10")).toBeDefined();
    await user.click(within(sheet).getByRole("button", { name: "다음" }));
    expect(await within(sheet).findByText("acme/last")).toBeDefined();

    await user.selectOptions(
      within(sheet).getByLabelText("설치된 계정"),
      "beta · werft-agent (1개)",
    );
    expect(await within(sheet).findByText("beta/site")).toBeDefined();
    const lists = api.calls
      .filter((call) => call.method === "GET" && call.path === LIST)
      .map((call) => call.search);
    expect(lists.at(-1)).toBe("?installation_id=78&page=1&per_page=10");
  });

  test("좁은 폭에서 접히는 기본 브랜치·상태와 에이전트 수는 이름 칸 안에 들어 있다", async () => {
    renderAt(PATH, routes());
    const { sheet } = await openSheet();
    const table = await within(sheet).findByRole("table", {
      name: "acme · werft-agent 설치의 저장소",
    });
    const outside = within(sheet).getByRole("table", {
      name: "접근할 수 없는 저장소",
    });
    const moved = (each: HTMLElement) =>
      each.querySelector("[data-slot=table-summary]")?.textContent;
    expect(moved(table)).toMatch(/^main · 에이전트 \d+$/);
    expect(moved(outside)).toMatch(/^설치 밖 · 에이전트 \d+$/);
  });

  test("닫기 버튼으로 시트를 닫으면 저장소 관리로 포커스가 돌아온다", async () => {
    renderAt(PATH, routes());
    const { user, sheet } = await openSheet();
    await user.click(within(sheet).getByRole("button", { name: "닫기" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "저장소" }) === null).toBe(
        true,
      ),
    );
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("button", { name: "저장소 관리" }),
      ).toBe(true),
    );
  });

  test("행 메뉴로 연 창을 닫으면 그 행의 메뉴 버튼으로 포커스가 돌아온다", async () => {
    renderAt(PATH, routes());
    const { user, sheet } = await openSheet();
    const menu = await within(sheet).findByRole("button", {
      name: "acme/api 메뉴",
    });
    await user.click(menu);
    await user.click(
      await screen.findByRole("menuitem", { name: "기본 브랜치 바꾸기" }),
    );
    await screen.findByRole("dialog", { name: "acme/api의 기본 브랜치" });
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "acme/api의 기본 브랜치" }) ===
          null,
      ).toBe(true),
    );
    await waitFor(() => expect(document.activeElement === menu).toBe(true));
  });

  test("서버가 거절할 브랜치 이름은 칸에 이유를 붙이고 보내지 않는다", async () => {
    const { api } = renderAt(PATH, routes());
    const { user, sheet } = await openSheet();
    await user.click(
      await within(sheet).findByRole("button", { name: "acme/api 메뉴" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "기본 브랜치 바꾸기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "acme/api의 기본 브랜치",
    });
    const input = within(dialog).getByLabelText("기본 브랜치");
    for (const typed of ["feature..x", "-x", "a.lock", "b".repeat(256)]) {
      await user.clear(input);
      await user.type(input, typed);
      await user.click(within(dialog).getByRole("button", { name: "저장" }));
      expect(
        await within(dialog).findByText((text) =>
          text.startsWith("브랜치 이름이 올바르지 않습니다."),
        ),
      ).toBeDefined();
      expect(input.getAttribute("aria-invalid")).toBe("true");
    }
    expect(api.calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  test("같은 역할 App이 여럿이면 정지·확인 못 함이 아닌 첫 설치를 이름으로 읽는다", async () => {
    const twoApps = {
      ...SETTINGS,
      connections: [
        githubConnection({
          installations: [
            githubInstallation({ id: 76, account: "aaa", status: "suspended" }),
            githubInstallation({ id: 75, account: "aab", status: "unknown" }),
            githubInstallation({ id: 78, account: "beta" }),
          ],
        }),
        githubConnection({
          connection_id: OTHER_AUTHOR,
          name: "werft-agent-2",
          installations: [githubInstallation({ id: 77, account: "acme" })],
        }),
      ],
    };
    const { api } = renderAt(PATH, {
      ...routes(),
      [`GET ${GITHUB_SETTINGS}`]: () => json(200, twoApps),
      [`GET ${LIST}`]: (request: Request) => {
        const query = new URL(request.url).searchParams;
        const id = query.get("installation_id");
        return id === null
          ? json(400, {
              error: {
                code: "BAD_REQUEST",
                message: "name it",
                retryable: false,
                request_id: "req-1",
                details: { reason_code: "installation_required" },
              },
            })
          : json(200, page(Number(id), 1));
      },
    });
    await usedTable();
    const { sheet } = await openSheet();
    expect(
      await within(sheet).findByRole("table", {
        name: "acme · werft-agent 설치의 저장소",
      }),
    ).toBeDefined();
    const searches = api.calls
      .filter((call) => call.method === "GET" && call.path === LIST)
      .map((call) => call.search);
    expect(new Set(searches)).toEqual(
      new Set(["?installation_id=77&page=1&per_page=10"]),
    );
  });

  test("작성용 App 설치가 모두 사라지면 리뷰 승인용 App 설치를 이름으로 읽는다", async () => {
    const authorsGone = {
      ...SETTINGS,
      connections: [
        githubConnection({ installations: [] }),
        githubConnection({
          connection_id: OTHER_AUTHOR,
          name: "werft-agent-2",
          installations: [],
        }),
        githubConnection({
          connection_id: REVIEWER_CONNECTION,
          role: "reviewer",
          name: "werft-review",
          app_id: 202,
          installations: [githubInstallation({ id: 78, account: "beta" })],
        }),
      ],
    };
    const { api } = renderAt(PATH, {
      ...routes(),
      [`GET ${GITHUB_SETTINGS}`]: () => json(200, authorsGone),
    });
    await usedTable();
    const searches = api.calls
      .filter((call) => call.method === "GET" && call.path === LIST)
      .map((call) => call.search);
    expect(new Set(searches)).toEqual(
      new Set(["?installation_id=78&page=1&per_page=10"]),
    );
  });

  test("접근할 수 없는 저장소는 따로 모여 남는다", async () => {
    renderAt(PATH, routes());
    await usedTable();
    const { sheet } = await openSheet();
    const outside = await within(sheet).findByRole("table", {
      name: "접근할 수 없는 저장소",
    });
    const rows = within(outside).getAllByRole("row");
    expect(rows).toHaveLength(2);
    expect(within(rows[1] as HTMLElement).getByText("acme/gone")).toBeDefined();
    expect(
      within(rows[1] as HTMLElement).getAllByText("설치 밖").length,
    ).toBeGreaterThan(0);
  });

  test("기본 브랜치를 바꾸면 읽은 version과 함께 보낸다", async () => {
    const { api } = renderAt(
      PATH,
      routes({
        [`PATCH ${LIST}/api`]: () =>
          json(200, {
            repository: { ...catalogRow({ branch: "develop", version: 4 }) },
            receipt_id: RECEIPT,
          }),
      }),
    );
    const { user, sheet } = await openSheet();
    await user.click(
      await within(sheet).findByRole("button", { name: "acme/api 메뉴" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "기본 브랜치 바꾸기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "acme/api의 기본 브랜치",
    });
    const input = within(dialog).getByLabelText("기본 브랜치");
    await user.clear(input);
    await user.type(input, "develop");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.method === "PATCH").map((c) => c.body),
      ).toEqual([{ branch: "develop", version: 3 }]),
    );
  });

  test("GitHub에 없는 브랜치는 저장되지 않고 창이 그렇게 말한다", async () => {
    renderAt(
      PATH,
      routes({
        [`PATCH ${LIST}/api`]: () =>
          json(400, {
            error: {
              code: "BAD_REQUEST",
              message: "no such branch",
              retryable: false,
              request_id: "req_1",
              details: { reason_code: "branch_not_found" },
            },
          }),
      }),
    );
    const { user, sheet } = await openSheet();
    await user.click(
      await within(sheet).findByRole("button", { name: "acme/api 메뉴" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "기본 브랜치 바꾸기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "acme/api의 기본 브랜치",
    });
    const input = within(dialog).getByLabelText("기본 브랜치");
    await user.clear(input);
    await user.type(input, "no-such-branch");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(
      (await within(dialog).findByText(/그런 브랜치가 없습니다/)).textContent,
    ).toContain("GitHub");
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });

  test("기본 브랜치의 저장을 두 번 눌러도 한 번만 보낸다", async () => {
    const { api } = renderAt(
      PATH,
      routes({ [`PATCH ${LIST}/api`]: () => json(500, {}) }),
    );
    const { user, sheet } = await openSheet();
    await user.click(
      await within(sheet).findByRole("button", { name: "acme/api 메뉴" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "기본 브랜치 바꾸기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "acme/api의 기본 브랜치",
    });
    const input = within(dialog).getByLabelText("기본 브랜치");
    await user.clear(input);
    await user.type(input, "develop");
    // Both clicks in one tick, before the busy state can reach the button.
    const button = within(dialog).getByRole("button", { name: "저장" });
    fireEvent.click(button, { detail: 1 });
    fireEvent.click(button, { detail: 2 });
    // A second request would reach the fake API a few ticks later.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
  });

  test("맡을 App을 바꾸면 바뀐 역할만 보낸다", async () => {
    const { api } = renderAt(
      PATH,
      routes({
        [`GET ${LIST}/api/app-pins`]: () =>
          json(200, {
            catalog_id: "api",
            pins: { author: AUTHOR_CONNECTION, reviewer: null },
            candidates: [
              {
                connection_id: AUTHOR_CONNECTION,
                role: "author",
                name: "werft-agent",
                app_id: 101,
                installed: true,
              },
              {
                connection_id: OTHER_AUTHOR,
                role: "author",
                name: "werft-agent-2",
                app_id: 103,
                installed: false,
              },
              {
                connection_id: REVIEWER_CONNECTION,
                role: "reviewer",
                name: "werft-review",
                app_id: 202,
                installed: true,
              },
            ],
          }),
        [`PUT ${LIST}/api/app-pins/author`]: () =>
          json(200, {
            catalog_id: "api",
            role: "author",
            connection_id: OTHER_AUTHOR,
            receipt_id: RECEIPT,
          }),
      }),
    );
    const { user, sheet } = await openSheet();
    await user.click(
      await within(sheet).findByRole("button", { name: "acme/api 메뉴" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "맡을 App 바꾸기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "acme/api 저장소를 맡을 App",
    });
    await user.selectOptions(
      await within(dialog).findByLabelText("작성용"),
      "werft-agent-2 (이 저장소에 설치 안 됨)",
    );
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(
        api.calls
          .filter((call) => call.method === "PUT")
          .map((call) => [call.path, call.body]),
      ).toEqual([
        [`${LIST}/api/app-pins/author`, { connection_id: OTHER_AUTHOR }],
      ]),
    );
    expect(
      await screen.findByText("acme/api 저장소를 맡을 App을 바꿨습니다."),
    ).toBeDefined();
  });
});
