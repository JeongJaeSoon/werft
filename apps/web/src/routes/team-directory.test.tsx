import { describe, expect, test } from "bun:test";
import type { TeamListItem } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { teamDirectorySearch } from "./team-directory.tsx";

const { fireEvent, renderAt, screen, waitFor, within } = await appHarness();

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

/**
 * happy-dom lays nothing out, so the layout has no width until a test says
 * one: under 1120px the panel is a sheet, from there a column.
 */
async function atWidth(width: number, run: () => Promise<void>) {
  const real = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(private readonly tell: ResizeObserverCallback) {}
    observe() {
      queueMicrotask(() =>
        this.tell(
          [{ contentRect: { width } } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        ),
      );
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  try {
    await run();
  } finally {
    globalThis.ResizeObserver = real;
  }
}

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
    expect(
      screen.queryByRole("link", { name: "관리 > 구성원 > 팀" }),
    ).toBeNull();
  });

  test("a member is told the admins by name under the note, a team manager is not", async () => {
    const mine = () =>
      json(200, {
        items: [],
        next_cursor: null,
        workspace_admins: [
          { display_name: "Ada", primary_owner: true },
          { display_name: null, primary_owner: false },
        ],
      });
    const member = renderAt("/teams", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": mine,
    });
    expect(await screen.findByText(/관리자: Ada, 이름 없음/)).toBeDefined();
    member.container.remove();

    renderAt("/teams", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/my-teams": mine,
    });
    await screen.findByRole("link", { name: "관리에서 바꾸기" });
    expect(screen.queryByText(/관리자: Ada/)).toBeNull();
  });

  test("whoever manages teams gets an outlined button and a note that both lead to the admin side", async () => {
    renderAt("/teams", { "GET /v1/auth/me": () => json(200, me()) });
    const link = await screen.findByRole("link", { name: "관리에서 바꾸기" });
    expect(link.getAttribute("href")).toBe("/members/teams");
    expect(link.className).toContain("border-border");
    const place = screen.getByRole("link", { name: "관리 > 구성원 > 팀" });
    expect(place.getAttribute("href")).toBe("/members/teams");
    expect(place.parentElement?.textContent).toBe(
      "팀원 이메일과 팀의 이번 달 사용액은 관리 > 구성원 > 팀에서 봅니다.",
    );
  });

  test("a failed read of the teams says so, and trying again draws them", async () => {
    let failing = true;
    renderAt("/teams", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/teams": () =>
        failing
          ? apiError(500, "INTERNAL", "down")
          : json(200, { items: ALL, next_cursor: null }),
      "GET /v1/my-teams": () => json(200, { items: MINE, next_cursor: null }),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
    });
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryByRole("table")).toBeNull();
    failing = false;
    const user = await setupUser();
    await user.click(retry);
    await screen.findByRole("link", { name: "문서 팀" });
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
      },
      connection_id: null,
      release_label: null,
      release_model: null,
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
      // By name from the server, so a member can come before a lead.
      members: [
        full(OTHER, "이서준", "member"),
        { ...full(LEAD, "박하린", "lead"), photo_url: "/photo?v=1" },
        full(USER_ID, "김도현", "lead"),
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
    // A phone stacks each row into the name and one line under it.
    expect(table.getAttribute("data-stack")).toBe("true");
    const summary = (row: HTMLElement) =>
      row.querySelector("[data-slot=table-summary]")?.textContent;
    expect(summary(await rowOf("플랫폼 팀"))).toBe(
      "리드 박하린, 김도현 · 구성원 4명",
    );
    expect(summary(await rowOf("고객지원 팀"))).toBe("구성원 3명");
    const mine = (row: HTMLElement) =>
      within(row).queryByText("내 팀") !== null;
    expect(mine(await rowOf("플랫폼 팀"))).toBe(true);
    expect(mine(await rowOf("문서 팀"))).toBe(false);
  });

  test("a lead without a name is listed as unnamed", async () => {
    renderAt("/teams", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/teams": () =>
        json(200, {
          items: [
            {
              ...docs,
              leads: [{ user_id: OTHER, display_name: null }],
            },
          ],
          next_cursor: null,
        }),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      [`GET /v1/teams/${docs.id}`]: () => json(200, DETAILS[docs.id]),
    });
    expect(cells(await rowOf("문서 팀"))[1]).toBe("이름 없음");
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
    // Only the one who has a photo is drawn with one.
    expect(
      [...people.querySelectorAll("li")].map(
        (person) => person.querySelector("img")?.getAttribute("src") ?? null,
      ),
    ).toEqual(["/photo?v=1", null, null, null]);
    expect(
      within(panel).getByText("나는 리드 · 구성원 4명 · 맡은 에이전트 1"),
    ).toBeDefined();
    expect(within(panel).getByText("내 팀")).toBeDefined();
    const agentLink = within(panel).getByRole("link", { name: "리뷰 도우미" });
    expect(agentLink.getAttribute("href")).toBe(
      `/agents/${AGENTS[0]?.id ?? ""}`,
    );
    expect(said(agentLink.closest("li") as Element)).toBe("리뷰 도우미게시 전");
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

  test("a team named in the address opens as a sheet where there is no column", () =>
    atWidth(400, async () => {
      open(`/teams?team=${platform.id}`);
      expect(await screen.findByRole("dialog")).toBeDefined();
    }));

  test("an address naming no team opens nothing", () =>
    atWidth(400, async () => {
      open("/teams?team=");
      await screen.findByRole("link", { name: "플랫폼 팀" });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.queryByRole("dialog")).toBeNull();
    }));

  test("where there is no column a pressed row opens its sheet, and no row reads as picked", () =>
    atWidth(400, async () => {
      open("/teams");
      const link = await screen.findByRole("link", { name: "플랫폼 팀" });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.querySelector("tr[aria-current]")).toBeNull();
      const user = await setupUser();
      await user.click(link);
      const sheet = await screen.findByRole("dialog");
      await within(sheet).findByText("박하린");
      await user.click(within(sheet).getByRole("button", { name: "닫기" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(document.querySelector("tr[aria-current]")).toBeNull();
    }));

  test("beside the column the picked team's row alone is marked and painted", () =>
    atWidth(1200, async () => {
      const { history } = open(`/teams?team=${platform.id}`);
      const picked = await rowOf("플랫폼 팀");
      await waitFor(() =>
        expect(picked.getAttribute("aria-current")).toBe("true"),
      );
      expect(picked.getAttribute("data-selected")).toBe("true");
      const other = await rowOf("문서 팀");
      expect(other.getAttribute("aria-current")).toBeNull();
      expect(other.getAttribute("data-selected")).toBeNull();
      // A new-tab press on another name does not move this page.
      fireEvent.click(screen.getByRole("link", { name: "문서 팀" }), {
        metaKey: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(history.location.search).toBe(`?team=${platform.id}`);
    }));

  test("a press anywhere on a row opens it, and closing hands the keyboard to its name", () =>
    atWidth(400, async () => {
      const { history } = open("/teams");
      const link = await screen.findByRole("link", { name: "플랫폼 팀" });
      const user = await setupUser();
      await user.click(
        (await rowOf("플랫폼 팀")).querySelectorAll("td")[2] as HTMLElement,
      );
      const sheet = await screen.findByRole("dialog");
      await within(sheet).findByText("박하린");
      expect(history.location.search).toBe(`?team=${platform.id}`);
      await user.click(within(sheet).getByRole("button", { name: "닫기" }));
      await waitFor(() => expect(document.activeElement).toBe(link));
    }));

  test("a team still being read shows as loading, not as a team of nobody", async () => {
    renderAt(`/teams?team=${platform.id}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/teams": () => json(200, { items: ALL, next_cursor: null }),
      "GET /v1/my-teams": () => json(200, { items: MINE, next_cursor: null }),
      "GET /v1/agents": () => new Promise<Response>(() => {}),
      [`GET /v1/teams/${platform.id}`]: () => new Promise<Response>(() => {}),
    });
    const panel = await screen.findByRole("complementary", { name: "팀 정보" });
    await waitFor(() =>
      expect(within(panel).getAllByRole("status")).toHaveLength(2),
    );
    expect(said(panel)).not.toContain("구성원 0");
    expect(
      within(panel).queryByRole("button", { name: "다시 시도" }),
    ).toBeNull();
  });

  test("a team that fails to load says so, and trying again lists its people", async () => {
    let failing = true;
    renderAt(`/teams?team=${platform.id}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/teams": () => json(200, { items: ALL, next_cursor: null }),
      "GET /v1/my-teams": () => json(200, { items: MINE, next_cursor: null }),
      "GET /v1/agents": () => json(200, { items: AGENTS, next_cursor: null }),
      [`GET /v1/teams/${platform.id}`]: () =>
        failing
          ? apiError(500, "INTERNAL", "down")
          : json(200, DETAILS[platform.id]),
    });
    const panel = await screen.findByRole("complementary", { name: "팀 정보" });
    const retry = await within(panel).findByRole("button", {
      name: "다시 시도",
    });
    expect(said(panel)).not.toContain("구성원 0");
    failing = false;
    const user = await setupUser();
    await user.click(retry);
    await within(panel).findByText("박하린");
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
