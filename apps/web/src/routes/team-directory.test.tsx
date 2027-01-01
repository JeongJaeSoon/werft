import { describe, expect, test } from "bun:test";
import type { TeamListItem } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { atWidth } from "../test-support/at-width.ts";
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
  { id: platform.id, name: platform.name, role: "manager" as const },
];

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
        "워크스페이스의 모든 팀과 멤버입니다. 에이전트는 팀이 맡고, 한 사람은 여러 팀에 속할 수 있습니다.",
      ),
    ).toBeDefined();
    expect(
      screen.getByText(
        "팀은 오너가 만듭니다. 사람을 넣고 빼는 일은 오너와 그 팀의 팀 관리자가 합니다.",
      ),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "팀 만들기" })).toBeNull();
  });

  test("a member is told the owners by name under the note, a team manager is not", async () => {
    const mine = () =>
      json(200, {
        items: [],
        next_cursor: null,
        owners: [
          { display_name: "Ada", primary_owner: true },
          { display_name: null, primary_owner: false },
        ],
      });
    const member = renderAt("/teams", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": mine,
    });
    expect(await screen.findByText(/오너: Ada, 이름 없음/)).toBeDefined();
    member.container.remove();

    renderAt("/teams", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/my-teams": mine,
    });
    await screen.findByRole("button", { name: "팀 만들기" });
    expect(screen.queryByText(/오너: Ada/)).toBeNull();
  });

  test("whoever manages teams makes one from the same page, and reads no note", async () => {
    renderAt("/teams", { "GET /v1/auth/me": () => json(200, me()) });
    await screen.findByRole("button", { name: "팀 만들기" });
    expect(
      screen.queryByText(
        "팀은 오너가 만듭니다. 사람을 넣고 빼는 일은 오너와 그 팀의 팀 관리자가 합니다.",
      ),
    ).toBeNull();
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
      settings_label: null,
      settings_model: null,
      managers: [],
      needs_input_count: 0,
      parked_wait_count: 0,
      slack_action: null,
      pending_channel_count: 0,
      running_count: 0,
      engine: "claude_agent_sdk" as const,
      channels: [],
    },
  });
  const full = (userId: string, name: string, role: "manager" | "member") => ({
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
      actions: ["team.channel.manage"],
      // By name from the server, so a member can come before a lead.
      members: [
        full(OTHER, "이서준", "member"),
        { ...full(LEAD, "박하린", "manager"), photo_url: "/photo?v=1" },
        full(USER_ID, "김도현", "manager"),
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

  // The list names each team's managers; the details below are read one at a time.
  const lead = (userId: string, name: string) => ({
    user_id: userId,
    display_name: name,
  });
  const LISTED: TeamListItem[] = [
    { ...support, managers: [] },
    { ...docs, managers: [] },
    { ...platform, managers: [lead(LEAD, "박하린"), lead(USER_ID, "김도현")] },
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
  // An avatar's initials are decoration beside the name.
  const said = (element: Element) => {
    const copy = element.cloneNode(true) as Element;
    for (const avatar of copy.querySelectorAll("[data-slot=avatar]"))
      avatar.remove();
    return copy.textContent;
  };
  const cells = (row: HTMLElement) => [...row.querySelectorAll("td")].map(said);

  test("my teams come first, then the rest, with team managers, people and agents", async () => {
    open("/teams");
    const table = await screen.findByRole("table");
    await within(table).findByTitle("박하린, 김도현");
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
      said(row.querySelector("[data-slot=table-summary]") as Element);
    expect(summary(await rowOf("플랫폼 팀"))).toBe(
      "팀 관리자 박하린, 김도현 · 멤버 4명 · 담당 에이전트 1",
    );
    expect(summary(await rowOf("고객지원 팀"))).toBe(
      "멤버 3명 · 담당 에이전트 0",
    );
    // Another team's agents are not counted for whoever may not see them.
    expect(summary(await rowOf("문서 팀"))).toBe("멤버 1명");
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
              managers: [{ user_id: OTHER, display_name: null }],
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

  test("the table's heads name the team manager column and no count of teams", async () => {
    open("/teams");
    const table = await screen.findByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["팀", "팀 관리자", "멤버", "담당 에이전트"]);
  });

  test("a member sees neither the names nor the count of another team's agents", async () => {
    open(`/teams?team=${docs.id}`);
    const row = await rowOf("문서 팀");
    await screen.findByText("이서준");
    expect(cells(row).slice(1)).toEqual([
      "없음",
      "1",
      "—이 팀이 맡은 에이전트는 그 팀 사람, 그 에이전트의 관리자, 오너에게만 보입니다.",
    ]);
    const panel = screen.getByRole("complementary", { name: "팀 정보" });
    expect(said(panel)).toBe(
      "문서 팀멤버 1이서준담당 에이전트이 팀이 맡은 에이전트는 그 팀 사람, 그 에이전트의 관리자, 오너에게만 보입니다.",
    );
    expect(within(panel).queryByRole("link", { name: "팀 설정" })).toBeNull();
    const page = document.body.textContent ?? "";
    expect(page).not.toContain("정산 도우미");
    expect(page).not.toContain("문서 지기");
    expect(page).not.toContain("담당 에이전트 2");
  });

  test("my team's detail names its people, the team managers, me, and its agents with their state", async () => {
    open(`/teams?team=${platform.id}`);
    const panel = await screen.findByRole("complementary", { name: "팀 정보" });
    await within(panel).findByText("박하린");
    const people = [...panel.querySelectorAll("ul")][0] as HTMLElement;
    expect([...people.querySelectorAll("li")].map(said)).toEqual([
      "박하린팀 관리자",
      "김도현 (나)팀 관리자",
      "이서준",
      "최유나",
    ]);
    // Only the one who has a photo is drawn with one.
    expect(
      [...people.querySelectorAll("li")].map(
        (person) => person.querySelector("img")?.getAttribute("src") ?? null,
      ),
    ).toEqual(["/photo?v=1", null, null, null]);
    expect(within(panel).getByText("나는 팀 관리자")).toBeDefined();
    // How many people and agents is told once, by the two headings.
    expect(
      within(panel)
        .getAllByRole("heading", { level: 3 })
        .map((head) => head.textContent),
    ).toEqual(["멤버 4", "담당 에이전트 1"]);
    expect(within(panel).getByText("내 팀")).toBeDefined();
    const agentLink = within(panel).getByRole("link", { name: "리뷰 도우미" });
    expect(agentLink.getAttribute("href")).toBe(
      `/agents/${AGENTS[0]?.id ?? ""}`,
    );
    expect(said(agentLink.closest("li") as Element)).toBe("리뷰 도우미게시 전");
    // Where its people pick the managing channel.
    expect(
      within(panel).getByRole("link", { name: "팀 설정" }).getAttribute("href"),
    ).toBe(`/teams/${platform.id}`);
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
        "이 팀이 맡은 에이전트는 그 팀 사람, 그 에이전트의 관리자, 오너에게만 보입니다.",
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
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("table") === null).toBe(true);
    expect(screen.getAllByText("불러오는 중입니다").length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: "플랫폼 팀" })).toBeNull();
    expect(
      screen.queryByText("팀을 고르면 멤버와 맡은 에이전트가 보입니다."),
    ).toBeNull();
  });

  describe("more teams than one page holds", () => {
    const others = Array.from({ length: 14 }, (_, n) =>
      team(`나 ${String(n + 1).padStart(2, "0")} 팀`, 1),
    );
    const early = team("가 팀", 2);
    const late = team("하 팀", 3);
    // By name, as the server lists them: mine are its first and its last.
    const EVERY = [early, ...others, late];
    const HELD = [
      { id: early.id, name: early.name, role: "member" as const },
      { id: late.id, name: late.name, role: "manager" as const },
    ];
    const theirs = others[0] as TeamListItem;
    const AT_WORK = [
      agent("일하는 에이전트", late.id),
      { ...agent("보관한 에이전트", late.id), status: "archived" as const },
      agent("남의 에이전트", theirs.id),
    ];

    /** The server's own paging and search by name. */
    const listed = (request: Request) => {
      const params = new URL(request.url).searchParams;
      const q = params.get("q") ?? "";
      const at = Number(params.get("cursor") ?? 0);
      const found = EVERY.filter(({ name }) => name.includes(q));
      return json(200, {
        items: found.slice(at, at + 10),
        next_cursor: at + 10 < found.length ? String(at + 10) : null,
        total: found.length,
      });
    };
    const openMany = (who = memberMe(), mine = HELD) => {
      const every: Record<string, (request: Request) => Response> = {
        "GET /v1/auth/me": () => json(200, who),
        "GET /v1/teams": listed,
        "GET /v1/teams?cursor=10": listed,
        "GET /v1/my-teams": () => json(200, { items: mine, next_cursor: null }),
        "GET /v1/agents": () =>
          json(200, { items: AT_WORK, next_cursor: null }),
      };
      for (const q of ["나 01", "팀"])
        every[`GET /v1/teams?q=${encodeURIComponent(q)}`] = listed;
      for (const one of EVERY)
        every[`GET /v1/teams/${one.id}`] = () =>
          json(200, {
            ...one,
            members: [],
            actions: who.permissions.includes("team.manage")
              ? ["team.channel.manage"]
              : [],
          });
      return renderAt("/teams", every);
    };
    const names = () =>
      [...screen.getByRole("table").querySelectorAll("tbody tr a")].map(
        (link) => link.textContent,
      );
    const agentsOf = async (name: string) =>
      (await rowOf(name)).querySelectorAll("td")[3]?.textContent;
    const lines = (from: number, to: number) =>
      others.slice(from, to).map(({ name }) => name);

    test("my teams stand first on the first page alone, on no page of the rest, and are counted", async () => {
      openMany();
      await rowOf("하 팀");
      expect(names()).toEqual(["가 팀", "하 팀", ...lines(0, 10)]);
      expect(screen.getAllByText("내 팀").length).toBeGreaterThanOrEqual(2);
      await screen.findByText("16개 가운데 1–12");
      // What my last team is, no page read so far says.
      await waitFor(async () =>
        expect(
          (await rowOf("하 팀")).querySelectorAll("td")[2]?.textContent,
        ).toBe("3"),
      );
      const user = await setupUser();
      await user.click(screen.getByRole("button", { name: "다음" }));
      await rowOf("나 11 팀");
      expect(names()).toEqual(lines(10, 14));
      await screen.findByText("16개 가운데 13–16");
    });

    test("who is in no team reads the plain list, with nothing said of teams of theirs", async () => {
      openMany(memberMe(), []);
      await rowOf("가 팀");
      expect(names()).toEqual(["가 팀", ...lines(0, 9)]);
      await screen.findByText("16개 가운데 1–10");
      expect(
        within(screen.getByRole("main")).queryAllByText(/내 팀/).length,
      ).toBe(0);
    });

    test("[보안] a name searched for on the server keeps another team's agents from a member", async () => {
      openMany();
      await rowOf("하 팀");
      const user = await setupUser();
      const box = screen.getByRole("searchbox", { name: "이름으로 팀 찾기" });
      await user.type(box, "나 01");
      await waitFor(() => expect(names()).toEqual(["나 01 팀"]), {
        timeout: 3000,
      });
      const HIDDEN =
        "이 팀이 맡은 에이전트는 그 팀 사람, 그 에이전트의 관리자, 오너에게만 보입니다.";
      expect(await agentsOf("나 01 팀")).toBe(`—${HIDDEN}`);
      await screen.findByText(HIDDEN, { selector: "p" });
      expect(screen.queryByText("남의 에이전트")).toBeNull();
      // By name then, mine among them and still marked as mine.
      await user.clear(box);
      await user.type(box, "팀");
      await waitFor(() => expect(names()).toEqual(["가 팀", ...lines(0, 9)]), {
        timeout: 3000,
      });
      expect(within(await rowOf("가 팀")).queryByText("내 팀") !== null).toBe(
        true,
      );
    });

    test("whoever manages teams reads every team's agents, archived ones left out", async () => {
      openMany(me());
      await rowOf("하 팀");
      await waitFor(async () => {
        expect(await agentsOf("하 팀")).toBe("1");
        expect(await agentsOf("나 01 팀")).toBe("1");
        expect(await agentsOf("나 02 팀")).toBe("0");
      });
    });

    test("the list, the panel beside it and the team's settings count the same agents", async () => {
      openMany(me());
      await waitFor(async () => expect(await agentsOf("하 팀")).toBe("1"));
      const user = await setupUser();
      await user.click(await rowOf("하 팀"));
      await waitFor(() =>
        expect(
          screen
            .getAllByRole("heading", { name: /^담당 에이전트/ })
            .map((heading) => heading.textContent),
        ).toEqual(["담당 에이전트 1"]),
      );
      await user.click(screen.getByRole("link", { name: "팀 설정" }));
      const held = await screen.findByRole("table", { name: "담당 에이전트" });
      within(held).getByRole("link", { name: "일하는 에이전트" });
      const settings = screen
        .getByRole("heading", { name: /^담당 에이전트/ })
        .closest("section") as HTMLElement;
      expect(within(settings).queryByText("보관한 에이전트") === null).toBe(
        true,
      );
      expect(
        settings.querySelector("[data-slot=item-count]")?.textContent,
      ).toBe("1");
    });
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
    expect(said(panel)).not.toContain("멤버 0");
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
    expect(said(panel)).not.toContain("멤버 0");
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
