import { describe, expect, test } from "bun:test";
import type { TeamView } from "@werft-ai/contracts";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import {
  directoryTeams,
  MENU_TEAMS,
  menuTeams,
  teamAgents,
  teamDirectorySearch,
  teamLeads,
} from "./team-directory.tsx";

const { renderAt, screen } = await appHarness();

const WORKSPACE = crypto.randomUUID();
const ME = crypto.randomUUID();

function team(name: string, memberCount: number): TeamView {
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

describe("teamLeads", () => {
  test("the leads only, in the team's order", () => {
    const lead = { user_id: crypto.randomUUID(), display_name: "박하린" };
    const member = { user_id: ME, display_name: "김도현" };
    expect(
      teamLeads({
        ...platform,
        members: [
          { ...member, role: "member" },
          { ...lead, role: "lead" },
        ],
      }).map((person) => person.display_name),
    ).toEqual(["박하린"]);
  });

  test("a team with no lead has none", () => {
    expect(teamLeads({ ...docs, members: [] })).toEqual([]);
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
