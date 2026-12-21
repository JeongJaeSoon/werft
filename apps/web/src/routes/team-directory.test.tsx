import { describe, expect, test } from "bun:test";
import type { TeamListItem } from "@werft-ai/contracts";
import { agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import {
  directoryTeams,
  MENU_TEAMS,
  menuTeams,
  teamAgents,
  teamDirectorySearch,
} from "./team-directory.tsx";

const { renderAt, screen, within } = await appHarness();

const WORKSPACE = crypto.randomUUID();
const ME = crypto.randomUUID();

function team(name: string, memberCount: number): TeamListItem {
  return {
    id: crypto.randomUUID(),
    workspace_id: WORKSPACE,
    name,
    member_count: memberCount,
    created_by: ME,
    created_at: "2026-12-01T00:00:00.000Z",
    revision: 1,
  };
}

const docs = team("문서 팀", 1);
const support = team("고객지원 팀", 3);
const platform = team("플랫폼 팀", 4);
// The list comes by name from the server; the page keeps that order.
const ALL = [support, docs, platform];
const MINE = [
  { id: support.id, name: support.name, role: "member" as const },
  { id: platform.id, name: platform.name, role: "lead" as const },
];

describe("directoryTeams", () => {
  test("my teams come first, each part in the list's order, with my role", () => {
    expect(
      directoryTeams(ALL, MINE).map((row) => [row.name, row.myRole]),
    ).toEqual([
      ["고객지원 팀", "member"],
      ["플랫폼 팀", "lead"],
      ["문서 팀", null],
    ]);
  });

  test("a team I am not in carries no role", () => {
    expect(directoryTeams([docs], []).map((row) => row.myRole)).toEqual([null]);
  });
});

describe("teamAgents", () => {
  const agents = [
    { name: "리뷰 도우미", managing_team_id: platform.id },
    { name: "배포 지기", managing_team_id: platform.id },
    // Readable to the viewer (say, its own admin) though its team is not theirs.
    { name: "문서 지기", managing_team_id: docs.id },
  ];
  const row = (name: string) => {
    const found = directoryTeams(ALL, MINE).find((r) => r.name === name);
    if (!found) throw new Error(`no row ${name}`);
    return found;
  };

  test("another team's agents are left out for a member, even when the list holds them", () => {
    expect(teamAgents(row("문서 팀"), agents, false)).toBeNull();
  });

  test("my team's agents show, and only that team's", () => {
    expect(
      teamAgents(row("플랫폼 팀"), agents, false)?.map((a) => a.name),
    ).toEqual(["리뷰 도우미", "배포 지기"]);
  });

  test("whoever manages teams sees another team's agents", () => {
    expect(
      teamAgents(row("문서 팀"), agents, true)?.map((a) => a.name),
    ).toEqual(["문서 지기"]);
  });

  test("a team of mine with no agents reads as an empty list, not as hidden", () => {
    expect(teamAgents(row("고객지원 팀"), agents, false)).toEqual([]);
  });
});

describe("menuTeams", () => {
  const named = (names: readonly string[]) =>
    names.map((name) => ({
      id: crypto.randomUUID(),
      name,
      role: "member" as const,
    }));

  test("the menu names three teams", () => {
    expect(MENU_TEAMS).toBe(3);
  });

  test("three teams: all named, nothing more", () => {
    const { shown, more } = menuTeams(named(["가 팀", "나 팀", "다 팀"]));
    expect(shown.map((t) => t.name)).toEqual(["가 팀", "나 팀", "다 팀"]);
    expect(more).toBe(0);
  });

  test("from the fourth team on, the rest are counted", () => {
    expect(menuTeams(named(["가 팀", "나 팀", "다 팀", "라 팀"])).more).toBe(1);
    const six = menuTeams(
      named(["가 팀", "나 팀", "다 팀", "라 팀", "마 팀", "바 팀"]),
    );
    expect(six.shown.map((t) => t.name)).toEqual(["가 팀", "나 팀", "다 팀"]);
    expect(six.more).toBe(3);
  });

  test("no team: nothing named", () => {
    expect(menuTeams([])).toEqual({ shown: [], more: 0 });
  });
});

describe("teamDirectorySearch", () => {
  test("keeps a picked team and drops anything else", () => {
    expect(teamDirectorySearch({ team: "a-team", tab: "x" })).toEqual({
      team: "a-team",
    });
    expect(teamDirectorySearch({ team: "" })).toEqual({});
    expect(teamDirectorySearch({ team: 3 })).toEqual({});
  });
});

describe("the team page's head", () => {
  test("a member reads every team's page with the note on who changes teams, and no way to change them", async () => {
    renderAt("/teams", { "GET /v1/auth/me": () => json(200, memberMe()) });
    await screen.findByRole("heading", { level: 1, name: "팀" });
    expect(
      screen.getByText(
        "워크스페이스의 모든 팀과 팀원입니다. 에이전트는 팀이 맡고, 한 사람은 여러 팀에 속할 수 있습니다.",
      ),
    ).toBeDefined();
    expect(
      screen.getByText("팀을 만들거나 사람을 넣고 빼는 일은 관리자가 합니다."),
    ).toBeDefined();
    expect(screen.queryByRole("link", { name: "관리에서 바꾸기" })).toBeNull();
  });

  test("whoever manages teams gets the one way to the admin side", async () => {
    renderAt("/teams", { "GET /v1/auth/me": () => json(200, me()) });
    const link = await screen.findByRole("link", { name: "관리에서 바꾸기" });
    expect(link.getAttribute("href")).toBe("/members/teams");
  });
});

describe("the team page", () => {
  const LEAD = crypto.randomUUID();
  const OTHER = crypto.randomUUID();
  const base = agentServer().detail().agent;
  const agent = (name: string, teamId: string) => ({
    ...base,
    id: crypto.randomUUID(),
    name,
    managing_team_id: teamId,
    summary: {
      version: {
        version_no: 1,
        role: null,
        instructions: null,
        mcp_servers: [],
        credential_refs: [],
      },
      connection_id: null,
      release_label: null,
      release_model: null,
      bound_credential_refs: [],
      admins: [],
      needs_input_count: 0,
      parked_wait_count: 0,
      slack_action: null,
      pending_channel_count: 0,
      running_count: 0,
      engine: "claude_agent_sdk" as const,
      channels: [],
    },
  });
  const full = (userId: string, name: string, role: "lead" | "member") => ({
    user_id: userId,
    email: `${name}@example.com`,
    display_name: name,
    role,
    added_by: null,
    added_at: "2026-12-01T00:00:00.000Z",
    disabled_at: null,
  });
  const DETAILS: Record<string, unknown> = {
    [platform.id]: {
      ...platform,
      members: [
        full(LEAD, "박하린", "lead"),
        full(USER_ID, "김도현", "lead"),
        full(OTHER, "이서준", "member"),
        full(crypto.randomUUID(), "최유나", "member"),
      ],
    },
    [support.id]: {
      ...support,
      members: [
        full(USER_ID, "김도현", "member"),
        full(OTHER, "이서준", "member"),
        full(crypto.randomUUID(), "한지우", "member"),
      ],
    },
    // Not my team: the public view, names and roles only.
    [docs.id]: {
      ...docs,
      members: [{ user_id: OTHER, display_name: "이서준", role: "member" }],
    },
  };
  // The list may hold another team's agent the viewer administers on its own.
  const AGENTS = [
    agent("리뷰 도우미", platform.id),
    agent("정산 도우미", docs.id),
    agent("문서 지기", docs.id),
  ];

  // The list names each team's leads; the details below are read one at a time.
  const lead = (userId: string, name: string) => ({
    user_id: userId,
    display_name: name,
  });
  const LISTED: TeamListItem[] = [
    { ...support, leads: [] },
    { ...docs, leads: [] },
    { ...platform, leads: [lead(LEAD, "박하린"), lead(USER_ID, "김도현")] },
  ];

  function open(path: string, who = memberMe()) {
    const routes: Record<string, (request: Request) => Response> = {
      "GET /v1/auth/me": () => json(200, who),
      "GET /v1/teams": () => json(200, { items: LISTED, next_cursor: null }),
      "GET /v1/my-teams": () => json(200, { items: MINE, next_cursor: null }),
      "GET /v1/agents": () => json(200, { items: AGENTS, next_cursor: null }),
    };
    for (const [id, detail] of Object.entries(DETAILS))
      routes[`GET /v1/teams/${id}`] = () => json(200, detail);
    return renderAt(path, routes);
  }

  const rowOf = async (name: string) =>
    (await screen.findByRole("link", { name })).closest("tr") as HTMLElement;
  const cells = (row: HTMLElement) =>
    [...row.querySelectorAll("td")].map((cell) => cell.textContent);
  // An avatar's initials are decoration beside the name.
  const said = (element: Element) => {
    const copy = element.cloneNode(true) as Element;
    for (const avatar of copy.querySelectorAll("[data-slot=avatar]"))
      avatar.remove();
    return copy.textContent;
  };

  test("my teams come first, then the rest, with lead, people and agents", async () => {
    open("/teams");
    const table = await screen.findByRole("table");
    await within(table).findByText("박하린, 김도현");
    const rows = [...table.querySelectorAll("tbody tr")].map(
      (row) => row.querySelector("a")?.textContent,
    );
    expect(rows).toEqual(["고객지원 팀", "플랫폼 팀", "문서 팀"]);
    expect(cells(await rowOf("플랫폼 팀")).slice(1)).toEqual([
      "박하린, 김도현",
      "4",
      "1",
    ]);
    expect(cells(await rowOf("고객지원 팀")).slice(1)).toEqual([
      "없음",
      "3",
      "0",
    ]);
  });

  test("an api that names no leads leaves the cell empty, not reading as none", async () => {
    renderAt("/teams", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/teams": () => json(200, { items: ALL, next_cursor: null }),
      "GET /v1/my-teams": () => json(200, { items: MINE, next_cursor: null }),
      "GET /v1/agents": () => json(200, { items: AGENTS, next_cursor: null }),
      [`GET /v1/teams/${support.id}`]: () => json(200, DETAILS[support.id]),
    });
    expect(cells(await rowOf("플랫폼 팀"))[1]).toBe("");
  });

  test("the table's heads name the lead column and no count of teams", async () => {
    open("/teams");
    const table = await screen.findByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["팀", "리드", "구성원", "맡은 에이전트"]);
  });

  test("a member sees neither the names nor the count of another team's agents", async () => {
    open(`/teams?team=${docs.id}`);
    const row = await rowOf("문서 팀");
    await screen.findByText("이서준");
    expect(cells(row).slice(1)).toEqual([
      "없음",
      "1",
      "—이 팀이 맡은 에이전트는 그 팀 사람과 관리자에게만 보입니다.",
    ]);
    const panel = screen.getByRole("complementary", { name: "팀 정보" });
    expect(said(panel)).toBe(
      "문서 팀구성원 1명구성원 1이서준맡은 에이전트이 팀이 맡은 에이전트는 그 팀 사람과 관리자에게만 보입니다.",
    );
    const page = document.body.textContent ?? "";
    expect(page).not.toContain("정산 도우미");
    expect(page).not.toContain("문서 지기");
    expect(page).not.toContain("맡은 에이전트 2");
  });

  test("my team's detail names its people, the leads, me, and its agents with their state", async () => {
    open(`/teams?team=${platform.id}`);
    const panel = await screen.findByRole("complementary", { name: "팀 정보" });
    await within(panel).findByText("박하린");
    const people = [...panel.querySelectorAll("ul")][0] as HTMLElement;
    expect([...people.querySelectorAll("li")].map(said)).toEqual([
      "박하린리드",
      "김도현 (나)리드",
      "이서준",
      "최유나",
    ]);
    expect(
      within(panel).getByText("나는 리드 · 구성원 4명 · 맡은 에이전트 1"),
    ).toBeDefined();
    const agentLink = within(panel).getByRole("link", { name: "리뷰 도우미" });
    expect(agentLink.getAttribute("href")).toBe(
      `/agents/${AGENTS[0]?.id ?? ""}`,
    );
    expect(said(agentLink.closest("li") as Element)).toBe("리뷰 도우미초안");
  });

  test("an agent list that fails to load is not read as no agents", async () => {
    renderAt(`/teams?team=${platform.id}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/teams": () => json(200, { items: ALL, next_cursor: null }),
      "GET /v1/my-teams": () => json(200, { items: MINE, next_cursor: null }),
      "GET /v1/agents": () => apiError(500, "INTERNAL", "down"),
      [`GET /v1/teams/${platform.id}`]: () => json(200, DETAILS[platform.id]),
    });
    const panel = await screen.findByRole("complementary", { name: "팀 정보" });
    await within(panel).findByRole("button", { name: "다시 시도" });
    expect(cells(await rowOf("플랫폼 팀"))[3]).toBe("");
    expect(within(panel).queryByText("맡은 에이전트가 없습니다.")).toBeNull();
  });

  test("a failed read of my teams says so, and no team of mine reads as someone else's", async () => {
    renderAt(`/teams?team=${platform.id}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/teams": () => json(200, { items: ALL, next_cursor: null }),
      "GET /v1/my-teams": () => apiError(500, "INTERNAL", "down"),
      "GET /v1/agents": () => json(200, { items: AGENTS, next_cursor: null }),
    });
    await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(
      screen.queryByText(
        "이 팀이 맡은 에이전트는 그 팀 사람과 관리자에게만 보입니다.",
      ),
    ).toBeNull();
  });

  test("no row is drawn until my teams are read", async () => {
    const answered = Promise.withResolvers<void>();
    renderAt("/teams", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/teams": () => {
        answered.resolve();
        return json(200, { items: LISTED, next_cursor: null });
      },
      "GET /v1/my-teams": () => new Promise<Response>(() => {}),
      "GET /v1/agents": () => json(200, { items: AGENTS, next_cursor: null }),
    });
    await answered.promise;
    await screen.findByRole("table");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("table")).toBeDefined();
    expect(screen.queryByRole("link", { name: "플랫폼 팀" })).toBeNull();
    expect(
      screen.queryByText("팀을 고르면 팀원과 맡은 에이전트가 보입니다."),
    ).toBeNull();
  });

  test("a team named in the address opens as a sheet where there is no column", async () => {
    // happy-dom lays nothing out: say the layout is too narrow for a column.
    const real = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(private readonly tell: ResizeObserverCallback) {}
      observe() {
        queueMicrotask(() =>
          this.tell(
            [{ contentRect: { width: 400 } } as ResizeObserverEntry],
            this,
          ),
        );
      }
      unobserve() {}
      disconnect() {}
    };
    try {
      open(`/teams?team=${platform.id}`);
      expect(await screen.findByRole("dialog")).toBeDefined();
    } finally {
      globalThis.ResizeObserver = real;
    }
  });

  test("the picked team's row alone is marked current", async () => {
    open(`/teams?team=${platform.id}`);
    expect((await rowOf("플랫폼 팀")).getAttribute("aria-current")).toBe(
      "true",
    );
    expect((await rowOf("문서 팀")).getAttribute("aria-current")).toBeNull();
  });

  test("someone who left the workspace is not listed in my team", async () => {
    renderAt(`/teams?team=${support.id}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/teams": () => json(200, { items: ALL, next_cursor: null }),
      "GET /v1/my-teams": () => json(200, { items: MINE, next_cursor: null }),
      "GET /v1/agents": () => json(200, { items: AGENTS, next_cursor: null }),
      [`GET /v1/teams/${support.id}`]: () =>
        json(200, {
          ...support,
          members: [
            full(USER_ID, "김도현", "member"),
            {
              ...full(crypto.randomUUID(), "한지우", "member"),
              disabled_at: "2026-12-10T00:00:00.000Z",
            },
          ],
        }),
    });
    const panel = await screen.findByRole("complementary", { name: "팀 정보" });
    await within(panel).findByText("김도현");
    expect(within(panel).queryByText("한지우")).toBeNull();
  });

  test("whoever manages teams sees another team's agents", async () => {
    open(`/teams?team=${docs.id}`, me());
    const panel = await screen.findByRole("complementary", { name: "팀 정보" });
    await within(panel).findByRole("link", { name: "정산 도우미" });
    expect(
      within(panel).getByRole("link", { name: "문서 지기" }),
    ).toBeDefined();
    expect(cells(await rowOf("문서 팀"))[3]).toBe("2");
  });
});
