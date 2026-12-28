import { beforeEach, describe, expect, test } from "bun:test";
import type {
  AuthMeResponse,
  ManagingTeamChangePreview,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  type AgentAdminsHeld,
  agentAdminReads,
} from "../test-support/agent-admins.ts";
import { agentMenu } from "../test-support/agent-menu.ts";
import {
  AGENT_ID,
  agentServer,
  asReader,
  TEAM,
  TEAM_ID,
} from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { act, renderAt, screen, waitFor, within } = await appHarness();

// The words of the floating toast, once it has any.
const toast = () =>
  document.querySelector('[data-slot="toast"]')?.textContent || undefined;

const DETAIL = `/agents/${AGENT_ID}`;
const ADMINS_TAB = `${DETAIL}?tab=admins`;
const OTHER_TEAM = { ...TEAM, id: crypto.randomUUID(), name: "영업" };
const AT = "2026-10-01T00:00:00.000Z";

const meAs = (who: AuthMeResponse) => ({
  "GET /v1/auth/me": () => json(200, who),
});
const adminsOf = (over: Partial<AgentAdminsHeld> = {}): AgentAdminsHeld => ({
  users: [],
  teams: [],
  ...over,
});
const myTeams = (role: "manager" | "member" | null) =>
  json(200, {
    items: role === null ? [] : [{ id: TEAM_ID, name: TEAM.name, role }],
    next_cursor: null,
  });

// Lead of the current team, so the viewer manages; "영업" is another team they are in.
const leadOfBoth = () =>
  json(200, {
    items: [
      { id: TEAM_ID, name: TEAM.name, role: "manager" },
      { id: OTHER_TEAM.id, name: OTHER_TEAM.name, role: "member" },
    ],
    next_cursor: null,
  });

const PREVIEW = `GET /v1/agents/${AGENT_ID}/managing-team/change`;
const NOTHING_CUT: ManagingTeamChangePreview = {
  from: { team_id: TEAM_ID, name: TEAM.name },
  to: { team_id: OTHER_TEAM.id, name: OTHER_TEAM.name, member_count: 3 },
  connections: {
    secrets: [],
    addresses: [],
    mcp_servers: [],
    repositories: [],
  },
  routines_on: 0,
  waiting_requests: 0,
  managers: [],
  additional_teams: [],
  api_keys: [],
  from_team_may_use: true,
  memory_file_count: 0,
};

/** The window the [변경] button opens, before a team is picked in it. */
async function opened() {
  const user = await setupUser();
  await user.click(await screen.findByRole("button", { name: "변경" }));
  const select = (await screen.findByLabelText(
    "담당 팀으로 정할 팀",
  )) as HTMLSelectElement;
  return { user, select };
}

async function managedServer() {
  const server = agentServer();
  await server.routes[`PUT /v1/agents/${AGENT_ID}/managing-team`](
    new Request("https://console.test/", {
      method: "PUT",
      body: JSON.stringify({ team_id: TEAM_ID }),
    }),
  );
  return server;
}

describe("관리자 탭의 담당 팀", () => {
  test("고를 수 없는 팀은 목록에 없고, 지금 담당 팀도 다시 고를 수 없다", async () => {
    const server = await managedServer();
    renderAt(ADMINS_TAB, {
      ...meAs(memberMe()),
      ...server.routes,
      "GET /v1/my-teams": () =>
        json(200, {
          items: [
            { id: TEAM_ID, name: TEAM.name, role: "manager" },
            { id: OTHER_TEAM.id, name: OTHER_TEAM.name, role: "member" },
          ],
          next_cursor: null,
        }),
    });
    const { select } = await opened();
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "새 담당 팀 선택",
      "영업",
    ]);
  });

  test("담당 팀 이름은 팀 상세로 가는 링크다", async () => {
    const server = await managedServer();
    renderAt(ADMINS_TAB, {
      ...meAs(me()),
      ...server.routes,
    });
    expect(
      (await screen.findByRole("link", { name: "재무" })).getAttribute("href"),
    ).toBe(`/members/teams/${TEAM_ID}`);
  });

  test("팀을 골라 확인하면 반영하고, 반영하는 동안 잠그고, 토스트로 알린다", async () => {
    const server = await managedServer();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let current: { id: string; name: string } = TEAM;
    const agentNow = () => ({
      ...server.detail().agent,
      managing_team_id: current.id,
      managing_team_name: current.name,
    });
    const { api } = renderAt(ADMINS_TAB, {
      ...meAs(memberMe()),
      ...server.routes,
      "GET /v1/my-teams": leadOfBoth,
      [`GET /v1/agents/${AGENT_ID}`]: () =>
        json(200, { ...server.detail(), agent: agentNow() }),
      [PREVIEW]: () => json(200, NOTHING_CUT),
      [`PUT /v1/agents/${AGENT_ID}/managing-team`]: async () => {
        await held;
        current = OTHER_TEAM;
        return json(200, {
          agent: agentNow(),
          receipt_id: crypto.randomUUID(),
        });
      },
    });
    const { user, select } = await opened();
    await user.selectOptions(select, OTHER_TEAM.id);
    await user.click(
      await screen.findByRole("button", { name: "담당 팀 바꾸기" }),
    );
    // Locked while the request is out, and it says so.
    await waitFor(() => expect(select.disabled).toBe(true));
    expect(screen.getByRole("button", { name: "저장하는 중…" })).toBeDefined();
    expect(toast()).toBeUndefined();
    act(() => release());
    await waitFor(() => expect(toast()).toBe("담당 팀을 정했습니다: 영업"));
    expect(
      (await screen.findByRole("link", { name: "영업" })).getAttribute("href"),
    ).toBe(`/members/teams/${OTHER_TEAM.id}`);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      api.calls.find((c) => c.method === "PUT" && c.path.endsWith("team"))
        ?.body,
    ).toEqual({
      team_id: OTHER_TEAM.id,
      keep: {
        secret_ids: [],
        address_ids: [],
        mcp_server_ids: [],
        repository_ids: [],
        manager_user_ids: [],
        additional_team_ids: [],
        api_key_ids: [],
      },
    });
  });

  test("거절되면 창에 이유가 남고 토스트는 뜨지 않는다", async () => {
    const server = await managedServer();
    renderAt(ADMINS_TAB, {
      ...meAs(memberMe()),
      ...server.routes,
      "GET /v1/my-teams": leadOfBoth,
      [PREVIEW]: () => json(200, NOTHING_CUT),
      [`PUT /v1/agents/${AGENT_ID}/managing-team`]: () =>
        json(403, {
          error: {
            code: "FORBIDDEN",
            message: "This team cannot hold the agent",
            retryable: false,
            request_id: "req-1",
            details: { reason_code: "team_holding" },
          },
        }),
    });
    const { user, select } = await opened();
    await user.selectOptions(select, OTHER_TEAM.id);
    await user.click(
      await screen.findByRole("button", { name: "담당 팀 바꾸기" }),
    );
    expect(
      await screen.findByText(
        "보관용으로 만들어진 팀이라 담당 팀으로 고를 수 없습니다. 다른 팀을 고르세요.",
      ),
    ).toBeDefined();
    expect(select.disabled).toBe(false);
    expect(toast()).toBeUndefined();
    await user.click(screen.getByRole("button", { name: "취소" }));
    expect(await screen.findByRole("link", { name: "재무" })).toBeDefined();
  });

  test("관리자는 한 줄에 하나씩 어떻게 관리자인지와 함께 보이고, 담당 팀에서 온 사람은 뺄 수 없다", async () => {
    const server = await managedServer();
    renderAt(ADMINS_TAB, {
      ...meAs(me()),
      ...server.routes,
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () =>
        adminsOf({
          users: [
            {
              user_id: USER_ID,
              email: "owner@example.com",
              display_name: "Owner",
              created_by: USER_ID,
              created_at: AT,
            },
          ],
          teams: [
            {
              team_id: OTHER_TEAM.id,
              name: OTHER_TEAM.name,
              created_by: USER_ID,
              created_at: AT,
              manager_names: ["서연"],
            },
            {
              team_id: AGENT_ID,
              name: "운영",
              manager_names: [],
              created_by: USER_ID,
              created_at: AT,
            },
          ],
          managing_team: {
            team_id: TEAM_ID,
            name: TEAM.name,
            manager_names: ["지우", null],
          },
        }),
      ),
    });
    const table = await screen.findByRole("table", { name: "에이전트 관리자" });
    const rows = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => [
        ...[...row.querySelectorAll("th, td")].map((cell) => cell.textContent),
        within(row).queryByRole("button") !== null,
      ]);
    expect(rows).toEqual([
      ["담당 팀", false],
      [expect.stringContaining("지우"), "재무의 팀 관리자", "", false],
      [
        expect.stringContaining("이름 없는 멤버"),
        "재무의 팀 관리자",
        "",
        false,
      ],
      ["추가한 팀", false],
      [expect.stringContaining("영업팀"), "팀 관리자 1명", "빼기", true],
      [expect.stringContaining("서연"), "영업의 팀 관리자", "", false],
      [expect.stringContaining("운영팀"), "팀 관리자 0명", "빼기", true],
      ["따로 지정한 에이전트 관리자", false],
      [expect.stringContaining("Owner"), "따로 지정", "빼기", true],
    ]);
    // Only the team nobody active is in is warned about.
    expect(
      screen
        .getAllByText(/팀에 활성 팀 관리자가 없습니다/)
        .map((n) => n.textContent),
    ).toEqual([
      "운영 팀에 활성 팀 관리자가 없습니다. 다른 관리자를 추가하세요.",
    ]);
  });

  for (const [who, reads, ask] of [
    [
      "관리할 수 있는 사람에게는 추가하라고",
      false,
      "다른 관리자를 추가하세요.",
    ],
    [
      "보기만 하는 사람에게는 누구에게 부탁할지",
      true,
      "에이전트 관리자나 오너에게 정해 달라고 부탁하세요.",
    ],
  ] as const)
    test(`담당 팀에 활성 팀 관리자가 없으면 그렇다고 알리고 ${who} 말한다`, async () => {
      const server = await managedServer();
      renderAt(ADMINS_TAB, {
        ...meAs(reads ? memberMe() : me()),
        ...server.routes,
        ...(reads && asReader(server)),
        ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () =>
          adminsOf({
            managing_team: {
              team_id: TEAM_ID,
              name: TEAM.name,
              manager_names: [],
            },
          }),
        ),
      });
      expect(
        await screen.findByText(`재무 팀에 활성 팀 관리자가 없습니다. ${ask}`),
      ).toBeDefined();
    });
});

describe("담당 팀의 사람과 바깥 멤버", () => {
  test("담당 팀 밖에서 에이전트를 읽는 멤버는 설정을 읽기만 하고 바꾸는 버튼은 보지 못한다", async () => {
    const server = await managedServer();
    const routes = {
      ...meAs(memberMe()),
      ...server.routes,
      ...asReader(server),
    };
    const { api } = renderAt(`${DETAIL}?tab=card`, routes);
    expect(await screen.findByText(/^보기만 할 수 있습니다\./)).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "이름 변경", hidden: true }),
    ).toBeNull();
    const user = await setupUser();
    const menu = agentMenu(screen);
    await menu.ready();
    expect(
      screen.queryByRole("button", { name: "새 릴리스", hidden: true }),
    ).toBeNull();
    await user.click(menu.row("사람과 권한"));
    const team = await screen.findByRole("region", { name: "담당 팀" });
    expect(within(team).getByText("재무")).toBeDefined();
    expect(within(team).queryByRole("button", { name: "변경" })).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: "관리자로 추가할 사람이나 팀" }),
    ).toBeNull();
    expect(api.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  // What the server says decides, not the role in the team: the people of the
  // team that holds agents nobody took read them, and its managers manage.
  for (const role of ["manager", "member"] as const) {
    for (const manages of [true, false]) {
      test(`담당 팀이 정해지지 않은 에이전트를 그 팀의 ${role}가 열면, 서버가 관리할 수 ${manages ? "있다고 할 때 관리 화면이다" : "없다고 할 때 읽기 화면이고 실패 글이 없다"}`, async () => {
        const server = await managedServer();
        const detail = server.detail();
        const { api } = renderAt(`${DETAIL}?tab=card`, {
          ...meAs(memberMe()),
          ...server.routes,
          [`GET /v1/agents/${AGENT_ID}`]: () =>
            json(200, {
              ...detail,
              agent: {
                ...detail.agent,
                managing_team_name: "Unassigned agents",
                audience_limited: false,
              },
              ...(manages ? {} : { actions: [] }),
            }),
          [`GET /v1/agents/${AGENT_ID}/skills`]: () => json(200, { items: [] }),
          "GET /v1/my-teams": () => myTeams(role),
        });
        const rename = { name: "이름 변경", hidden: true };
        if (manages) {
          expect(await screen.findByRole("button", rename)).toBeDefined();
          expect(screen.queryByText(/보기만 할 수/)).toBeNull();
          return;
        }
        expect(
          await screen.findByText(
            /^보기만 할 수 있습니다\. 설정은 에이전트 관리자와 오너만/,
          ),
        ).toBeDefined();
        expect(screen.queryAllByRole("button", rename)).toHaveLength(0);
        expect(screen.queryAllByRole("alert")).toHaveLength(0);
        expect(api.calls.filter((call) => call.method !== "GET")).toEqual([]);
      });
    }
  }

  test("개인 관리자는 내 팀 목록을 못 읽어도 설정을 고칠 수 있다", async () => {
    const server = await managedServer();
    renderAt(`${DETAIL}?tab=card`, {
      ...meAs(memberMe()),
      ...server.routes,
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () =>
        adminsOf({
          users: [
            {
              user_id: USER_ID,
              email: "member@example.com",
              display_name: "Member",
              created_by: USER_ID,
              created_at: AT,
            },
          ],
        }),
      ),
      "GET /v1/my-teams": () => apiError(503, "BACKEND_UNAVAILABLE", "down"),
    });
    expect(
      await screen.findByRole("button", {
        name: "이름 변경",
        hidden: true,
      }),
    ).toBeDefined();
  });

  test("바깥 멤버에게는 에이전트가 없는 것처럼 찾을 수 없음 화면만 보인다", async () => {
    const server = await managedServer();
    const { api } = renderAt(DETAIL, {
      ...meAs(memberMe()),
      ...server.routes,
      "GET /v1/my-teams": () => myTeams(null),
      [`GET /v1/agents/${AGENT_ID}`]: () =>
        apiError(404, "NOT_FOUND", "Agent not found"),
    });
    expect(
      await screen.findByRole("heading", {
        name: "에이전트를 찾을 수 없습니다",
      }),
    ).toBeDefined();
    expect(document.body.textContent).not.toContain("결제 담당");
    expect(document.body.textContent).not.toContain("재무");
    expect(screen.queryByRole("tab") === null).toBe(true);
    // Only the shell reads the list, for the characters it draws.
    expect(
      api.calls.filter((c) => c.path === "/v1/agents").length,
    ).toBeLessThanOrEqual(1);
  });
});

describe("새 에이전트의 담당 팀", () => {
  beforeEach(() => sessionStorage.clear());

  test("속한 팀이 없는 멤버는 만들 수 없다는 안내만 본다", async () => {
    renderAt("/agents/new", {
      ...meAs(memberMe()),
      ...agentServer().routes,
      "GET /v1/my-teams": () => myTeams(null),
    });
    expect(
      await screen.findByText(
        "속한 팀이 없어 에이전트를 만들 수 없습니다. 오너나 팀 관리자에게 팀에 넣어 달라고 요청하세요.",
      ),
    ).toBeDefined();
    expect(screen.queryByLabelText("이름")).toBeNull();
    expect(screen.queryByRole("button", { name: "다음" })).toBeNull();
  });

  test("팀이 여럿이면 고르기 전에는 넘어가지 않고, 고른 팀으로 만든다", async () => {
    const { api } = renderAt("/agents/new", {
      ...meAs(memberMe()),
      ...agentServer().routes,
      "GET /v1/my-teams": () =>
        json(200, {
          items: [
            { id: OTHER_TEAM.id, name: OTHER_TEAM.name, role: "member" },
            { id: TEAM_ID, name: TEAM.name, role: "member" },
          ],
          next_cursor: null,
        }),
    });
    const user = await setupUser();
    await user.type(await screen.findByLabelText("이름"), "결제 담당");
    await user.clear(screen.getByLabelText("식별자"));
    await user.type(screen.getByLabelText("식별자"), "billing");
    await user.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByText("담당 팀을 고르세요.")).toBeDefined();
    const select = screen.getByLabelText("담당 팀") as HTMLSelectElement;
    expect(document.activeElement === select).toBe(true);

    await user.selectOptions(select, TEAM_ID);
    await user.click(screen.getByRole("button", { name: "다음" }));
    await user.selectOptions(
      await screen.findByLabelText("모델"),
      "claude-sonnet-5",
    );
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await waitFor(() =>
      expect(
        (
          api.calls.find((c) => c.method === "POST" && c.path === "/v1/agents")
            ?.body as { managing_team_id?: string } | undefined
        )?.managing_team_id,
      ).toBe(TEAM_ID),
    );
  });

  test("빈 채로 다음을 누르면 이름·식별자와 함께 담당 팀 오류도 한 번에 보인다", async () => {
    const { api } = renderAt("/agents/new", {
      ...meAs(memberMe()),
      ...agentServer().routes,
      "GET /v1/my-teams": () =>
        json(200, {
          items: [
            { id: OTHER_TEAM.id, name: OTHER_TEAM.name, role: "member" },
            { id: TEAM_ID, name: TEAM.name, role: "member" },
          ],
          next_cursor: null,
        }),
    });
    const user = await setupUser();
    await screen.findByLabelText("이름");
    await user.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByText("담당 팀을 고르세요.")).toBeDefined();
    expect(screen.getAllByText("필수 항목입니다.")).toHaveLength(2);
    expect(
      (screen.getByLabelText("담당 팀") as HTMLSelectElement).getAttribute(
        "aria-invalid",
      ),
    ).toBe("true");
    expect(api.calls.some((c) => c.method === "POST")).toBe(false);
  });
});

describe("목록의 담당 팀", () => {
  beforeEach(() => localStorage.clear());

  test("설정을 읽지 못하는 에이전트도 목록 행에 보이고, 목록은 에이전트를 따로 읽지 않는다", async () => {
    const server = await managedServer();
    const { api } = renderAt("/agents", {
      ...meAs(memberMe()),
      ...server.routes,
      "GET /v1/assigned-agents": () => json(200, { items: [] }),
    });
    const row = (
      await screen.findByRole("link", { name: "결제 담당" })
    ).closest("tr");
    // Its managing team in its own column, from the list item alone.
    expect(row?.querySelector("td:nth-child(5)")?.textContent).toBe(TEAM.name);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      api.calls.some((c) => /^\/v1\/agents\/(?!counts$)[^/]+/.test(c.path)),
    ).toBe(false);
  });
});
