import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import {
  agentAdditionalTeamsViewSchema,
  agentManagersViewSchema,
  type MemberView,
  TEAM_LIST_LIMIT,
  type TeamDetail,
  teamDetailSchema,
} from "@werft-ai/contracts";
import { refusalNote, setupUser, whyNot } from "@werft-ai/ui/test-support/dom";
import {
  type AgentAdminsHeld,
  additionalTeamsOf,
  agentAdminReads,
  assignedAgents,
  managersOf,
} from "../test-support/agent-admins.ts";
import { agentMenu } from "../test-support/agent-menu.ts";
import {
  AGENT_ID,
  agentServer,
  TEAM_ID as MANAGING_TEAM_ID,
} from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  keys,
  me,
  memberMe,
  memberPage,
  RECEIPT_ID,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { expectStackGap } from "../test-support/stack-gap.ts";

const { act, cleanup, renderAt, screen, waitFor, within } = await appHarness();
// After the DOM exists, like every module that loads Radix.
const { ADMINISTERED_LIST_LIMIT } = await import(
  "../components/assigned-agents.ts"
);

/** A row's cells, without the line a phone shows under the first one. */
const cellTexts = (row: Element) =>
  [...row.querySelectorAll("td")].map((cell) => {
    const copy = cell.cloneNode(true) as Element;
    copy.querySelector("[data-slot=table-summary]")?.remove();
    return copy.textContent;
  });

const TEAM_ID = "9e0f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b";
const MATE_ID = "2c7e1d4a-5b6f-4a8e-9d0c-1e2f3a4b5c6d";
const DANA_ID = "5d6e7f8a-9b0c-4d1e-8f2a-3b4c5d6e7f80";
const GONE_ID = "6e7f8a9b-0c1d-4e2f-9a3b-4c5d6e7f8a91";
const PEOPLE_ONLY_HINT =
  "워크스페이스의 사람을 이름으로 찾습니다. 팀은 오너만 추가할 수 있습니다.";
const AT = "2026-10-11T00:00:00.000Z";
// A clock in the year of AT: a date of another year is written with its year.
const SAME_YEAR = new Date("2026-10-31T00:00:00.000Z");
const MEMBERS_WITHHELD = "멤버 초대와 관리는 워크스페이스 오너가 합니다.";

const mate: MemberView = {
  user_id: MATE_ID,
  email: "mate@example.com",
  display_name: "Mate",
  role: "member",
  disabled_at: null,
  created_at: AT,
};
const owner: MemberView = {
  ...mate,
  user_id: USER_ID,
  email: "owner@example.com",
  display_name: "Owner",
  role: "owner",
};

const people = new Map([owner, mate].map((m) => [m.user_id, m]));

/** Every polite status on screen: the picker's count and any toast. */
const said = () => screen.getAllByRole("status").map((s) => s.textContent);

const toastRegion = () =>
  document.querySelector<HTMLElement>('[data-slot="toast"]');

// The toast's region mounts empty and is filled a beat later (so a screen
// reader announces it): wait for the words, not just the region.
async function toastSaid(): Promise<string> {
  const region = await waitFor(() => {
    const found = toastRegion();
    expect(found === null).toBe(false);
    return found as HTMLElement;
  });
  await waitFor(() => expect(region.textContent).not.toBe(""));
  return region.textContent ?? "";
}

const optionTexts = () =>
  screen
    .queryAllByRole("option")
    .filter((o) => o.tagName !== "OPTION")
    .map((o) => o.textContent);

/** Types into a server-searched picker and takes the one match once the search settles. */
async function pick(
  user: Awaited<ReturnType<typeof setupUser>>,
  picker: HTMLElement,
  text: string,
) {
  await user.type(picker, text);
  await waitFor(() => expect(optionTexts()).toHaveLength(1), {
    timeout: 3000,
  });
  await user.keyboard("{ArrowDown}{Enter}");
}

/** Opens the agent's manager picker, which takes the focus. */
async function openAdminPicker() {
  const user = await setupUser();
  await user.click(await screen.findByRole("button", { name: "관리자 추가" }));
  const picker = await screen.findByRole("combobox", {
    name: "관리자로 추가할 사람이나 팀",
  });
  expect(document.activeElement === picker).toBe(true);
  return picker as HTMLInputElement;
}

async function openAdd(user: Awaited<ReturnType<typeof setupUser>>) {
  await user.click(await screen.findByRole("button", { name: "멤버 추가" }));
  const dialog = await screen.findByRole("dialog", {
    name: "결제팀에 멤버 추가",
  });
  const picker = within(dialog).getByRole("combobox", { name: "추가할 사람" });
  await waitFor(() => expect(document.activeElement === picker).toBe(true));
  return { dialog, picker };
}

/** An agent of the workspace, as the agents list names it. */
const agentRow = (over: object) => ({
  id: AGENT_ID,
  workspace_id: WORKSPACE_ID,
  slug: "billing-bot",
  name: "결제 봇",
  description: null,
  managing_team_id: TEAM_ID,
  managing_team_name: "결제팀",
  status: "active",
  agent_account_public_channels: false,
  active_settings_id: null,
  activation_revision: 0,
  packages_enabled: false,
  security_level: "standard",
  docker_policy: "repository",
  dm_enabled: true,
  without_manager: false,
  without_manager_since: null,
  created_by: USER_ID,
  created_at: AT,
  updated_at: AT,
  ...over,
});

async function openRename(user: Awaited<ReturnType<typeof setupUser>>) {
  await user.click(
    await screen.findByRole("button", { name: "팀 이름 바꾸기" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "팀 이름 바꾸기" });
  const name = within(dialog).getByLabelText("팀 이름");
  return { dialog, name };
}

/** On the team itself an owner is answered no more: `team.manage` is the workspace's. */
const TEAM_MANAGER_ACTIONS = [
  "team.members.manage",
  "team.channel.manage",
] as const satisfies TeamDetail["actions"];

/** The teams API as one stateful server, as the real routes answer. */
function teamServer({
  refuse = {},
  members = [],
  actions = TEAM_MANAGER_ACTIONS,
  hasAssignment = false,
  deleteRefusal,
  publicChannels = null,
  agents = [],
}: {
  /** The agents the caller may see. */
  agents?: readonly object[];
  refuse?: Record<string, () => Response>;
  members?: TeamDetail["members"];
  /** What the viewer may do on the team. */
  actions?: NonNullable<TeamDetail["actions"]>;
  hasAssignment?: boolean;
  deleteRefusal?: () => Response;
  /** The public channels of the installed Slack app; null: no app is installed. */
  publicChannels?: Readonly<Record<string, string>> | null;
} = {}) {
  let team: TeamDetail | null = {
    id: TEAM_ID,
    workspace_id: WORKSPACE_ID,
    name: "결제팀",
    member_count: members.length,
    created_by: USER_ID,
    created_at: AT,
    revision: 1,
    actions,
    has_assignment: hasAssignment,
    members,
  };
  const view = () => {
    if (!team) throw new Error("deleted");
    const {
      members: _members,
      actions: _actions,
      has_assignment: _held,
      ...rest
    } = team;
    return { ...rest, member_count: team.members.length };
  };
  const change = () => json(200, { team: view(), receipt_id: RECEIPT_ID });
  const path = `/v1/teams/${TEAM_ID}`;
  return {
    get team() {
      return team;
    },
    routes: {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": (request: Request) => {
        const params = new URL(request.url).searchParams;
        const q = params.get("q")?.toLowerCase();
        const ids = params.get("user_ids")?.split(",");
        const items = [owner, mate].filter(
          (m) =>
            (!q || `${m.display_name} ${m.email}`.toLowerCase().includes(q)) &&
            (!ids || ids.includes(m.user_id)),
        );
        return json(200, memberPage({ items, next_cursor: null }));
      },
      "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/teams": () =>
        json(200, { items: team ? [view()] : [], next_cursor: null }),
      "POST /v1/teams": async (request: Request) => {
        const { name } = (await request.json()) as { name: string };
        if (name === team?.name)
          return apiError(409, "ALREADY_EXISTS", "A team by that name exists");
        return json(201, { team: { ...view(), name }, receipt_id: RECEIPT_ID });
      },
      [`GET ${path}`]: () =>
        team
          ? json(200, team)
          : apiError(404, "NOT_FOUND", "Resource not found"),
      [`PATCH ${path}`]: async (request: Request) => {
        const { name } = (await request.json()) as { name: string };
        if (team) team = { ...team, name, revision: team.revision + 1 };
        return change();
      },
      // The server lists public channels only; the fake holds just those.
      [`GET ${path}/slack-channels`]: (request: Request) => {
        if (publicChannels === null)
          return apiError(409, "SLACK_NOT_INSTALLED", "No Slack app");
        const q = new URL(request.url).searchParams.get("q") ?? "";
        return json(200, {
          items: Object.entries(publicChannels)
            .filter(([, name]) => name.includes(q.replace(/^#/, "")))
            .map(([id, name]) => ({
              id,
              name,
              is_private: false,
              is_member: true,
            })),
          next_cursor: null,
          truncated: false,
          stale: false,
        });
      },
      [`PUT ${path}/managing-slack-channel`]: async (request: Request) => {
        const { channel_id } = (await request.json()) as {
          channel_id: string | null;
        };
        // As the server tells them: no id with a channel it has no name for.
        const { managing_slack_channel_id: _, ...rest } = team as TeamDetail;
        const name = publicChannels?.[channel_id ?? ""];
        team = {
          ...rest,
          ...(channel_id === null || name
            ? { managing_slack_channel_id: channel_id }
            : {}),
          managing_slack_channel:
            channel_id === null
              ? null
              : { name: name ?? null, is_private: name ? false : null },
          revision: rest.revision + 1,
        };
        return change();
      },
      [`DELETE ${path}`]: () => {
        if (deleteRefusal) return deleteRefusal();
        team = null;
        return json(200, { receipt_id: RECEIPT_ID });
      },
      ...Object.fromEntries(
        [MATE_ID, USER_ID, DANA_ID].map((id) => [
          `PATCH ${path}/members/${id}`,
          async (request: Request) => {
            const { role } = (await request.json()) as {
              role: TeamDetail["members"][number]["role"];
            };
            if (team)
              team = {
                ...team,
                members: team.members.map((m) =>
                  m.user_id === id ? { ...m, role } : m,
                ),
              };
            return change();
          },
        ]),
      ),
      [`GET ${path}/member-candidates`]: () =>
        json(200, {
          items: [
            { user_id: DANA_ID, display_name: "Dana" },
            { user_id: GONE_ID, display_name: null },
          ],
          next_cursor: null,
        }),
      [`POST ${path}/members`]: async (request: Request) => {
        const { user_id, role = "member" } = (await request.json()) as {
          user_id: string;
          role?: TeamDetail["members"][number]["role"];
        };
        const refusal = refuse[user_id];
        if (refusal) return refusal();
        const person = people.get(user_id);
        if (team && person)
          team = {
            ...team,
            members: [
              ...team.members,
              {
                user_id,
                email: person.email,
                display_name: person.display_name,
                role,
                added_by: USER_ID,
                added_at: AT,
                disabled_at: null,
              },
            ],
          };
        return change();
      },
      [`DELETE ${path}/members/${MATE_ID}`]: () => {
        if (team)
          team = {
            ...team,
            members: team.members.filter((m) => m.user_id !== MATE_ID),
          };
        return change();
      },
    },
  };
}

describe("팀 화면", () => {
  afterEach(() => {
    setSystemTime();
  });

  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    expect(teamDetailSchema.safeParse(teamServer().team).success).toBe(true);
  });

  // The owners' two rows; a member's teams are in the account menu.
  test("설정 메뉴의 멤버와 팀은 저마다 한 줄이고 오너에게만 보인다", async () => {
    for (const [who, shows] of [
      [me(), true],
      [memberMe(), false],
    ] as const) {
      const shown = renderAt("/settings/workspace", {
        "GET /v1/auth/me": () => json(200, who),
      });
      const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
      await within(nav).findByRole("link", {
        name: shows ? "일반" : /^수신함/,
      });
      const address = (name: string) =>
        screen.queryByRole("link", { name })?.getAttribute("href") ?? null;
      expect([address("멤버"), address("팀")]).toEqual(
        shows ? ["/members", "/teams"] : [null, null],
      );
      shown.container.remove();
    }
  });

  test("팀 표는 팀 관리자와 멤버 수, 담당 에이전트 수를 보이고 보관한 에이전트는 세지 않는다", async () => {
    const lead = (name: string | null) => ({
      user_id: crypto.randomUUID(),
      display_name: name,
    });
    const team = (over: object) => ({
      id: crypto.randomUUID(),
      workspace_id: WORKSPACE_ID,
      member_count: 3,
      created_by: USER_ID,
      created_at: AT,
      revision: 1,
      ...over,
    });
    const other = {
      id: crypto.randomUUID(),
      managing_team_id: crypto.randomUUID(),
    };
    const server = teamServer({
      agents: [
        agentRow({}),
        agentRow({ id: crypto.randomUUID(), status: "paused" }),
        agentRow({ id: crypto.randomUUID(), status: "archived" }),
        agentRow(other),
      ],
    });
    renderAt("/teams", {
      ...server.routes,
      "GET /v1/teams": () =>
        json(200, {
          items: [
            team({
              id: TEAM_ID,
              name: "결제팀",
              managers: [lead("Mate"), lead(null)],
            }),
            team({ name: "새 팀", member_count: 0, managers: [] }),
            // An older API names no managers: the cell does not claim "none".
            team({ name: "옛 팀" }),
          ],
          next_cursor: null,
        }),
    });
    await screen.findByRole("link", { name: "결제팀" });
    const teams = screen.getByRole("table", { name: "모든 팀" });
    const rows = [...teams.querySelectorAll("tbody tr")];
    await waitFor(() =>
      expect(rows.map(cellTexts)).toEqual([
        // Without a photo, a lead's letters stand before the name.
        ["결제팀", "MAMate, 이없이름 없음", "3", "2"],
        ["새 팀", "없음", "0", "0"],
        ["옛 팀", "", "3", "0"],
      ]),
    );
    expect(
      rows[0]?.querySelector("[data-slot=table-summary]")?.textContent,
    ).toBe("멤버 3명 · 담당 에이전트 2 · 팀 관리자 Mate, 이름 없음");
  });

  test("에이전트를 못 읽으면 팀 표는 그대로 두고 그 칸만 비운다", async () => {
    renderAt("/teams", {
      ...teamServer().routes,
      "GET /v1/agents": () => apiError(500, "INTERNAL", "boom"),
    });
    const link = await screen.findByRole("link", { name: "결제팀" });
    expect(cellTexts(link.closest("tr") as HTMLElement).at(-1)).toBe("");
    expect(
      within(screen.getByRole("table")).queryByRole("alert") === null,
    ).toBe(true);
  });

  test("팀을 바꿀 수 있는 사람이 팀 표의 행을 누르면 팀 설정이 열린다", async () => {
    const server = teamServer({
      members: [
        {
          user_id: MATE_ID,
          email: mate.email,
          display_name: mate.display_name,
          role: "member",
          added_by: USER_ID,
          added_at: AT,
          disabled_at: null,
        },
      ],
    });
    const { history } = renderAt("/teams", server.routes);
    const link = await screen.findByRole("link", { name: "결제팀" });
    const user = await setupUser();
    await user.click(
      within(link.closest("tr") as HTMLElement).getByText("1", {
        selector: "td",
      }),
    );
    await screen.findByRole("table", { name: "팀에 있는 사람" });
    expect(history.location.pathname).toBe(`/teams/${TEAM_ID}`);
  });

  test("헤더의 팀 만들기가 대화상자를 열어 만든다. 같은 이름은 대화상자 안에서 말한다", async () => {
    const server = teamServer();
    const { api } = renderAt("/teams", server.routes);
    const link = await screen.findByRole("link", { name: "결제팀" });
    expect(link.getAttribute("href")).toBe(`/teams/${TEAM_ID}`);
    // Same table as 멤버: a header row, and one link per row.
    const table = screen.getByRole("table", { name: "모든 팀" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["팀", "팀 관리자", "멤버", "담당 에이전트"]);
    // Keyboard reachable, and a list link is not the current page.
    expect(link.getAttribute("tabindex")).toBeNull();
    expect(link.getAttribute("aria-current")).toBeNull();
    const row = link.closest("tr") as HTMLElement;
    expect(row.querySelectorAll("a").length).toBe(1);
    expect(row.textContent).toContain("결제팀");
    // The tab carries no form of its own.
    expect(screen.queryByLabelText("팀 이름")).toBeNull();
    expect(screen.queryByRole("button", { name: "초대" })).toBeNull();
    const user = await setupUser();
    const open = await waitFor(() => {
      const button = screen.getByRole("button", { name: "팀 만들기" });
      expect(button.hasAttribute("disabled")).toBe(false);
      return button;
    });
    await user.click(open);
    const dialog = await screen.findByRole("dialog", { name: "팀 만들기" });
    await waitFor(() =>
      expect(
        document.activeElement === within(dialog).getByLabelText("팀 이름"),
      ).toBe(true),
    );
    await user.keyboard("지원팀{Enter}");
    expect(await toastSaid()).toBe("팀을 만들었습니다: 지원팀");
    // A confirmation is polite: a screen reader waits for a pause to read it.
    expect(toastRegion()?.tagName).toBe("OUTPUT");
    expect(toastRegion()?.getAttribute("aria-live")).toBe("polite");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({
      name: "지원팀",
    });
    await waitFor(() => expect(document.activeElement === open).toBe(true));

    await user.click(open);
    const again = await screen.findByRole("dialog", { name: "팀 만들기" });
    // Each opening starts empty.
    expect(
      (within(again).getByLabelText("팀 이름") as HTMLInputElement).value,
    ).toBe("");
    await user.keyboard("결제팀{Enter}");
    // A taken name is said by the button pressed, and is the box's own reason.
    const TAKEN = "같은 이름의 팀이 이미 있습니다 — 다른 이름을 쓰세요.";
    expect((await refusalNote()).textContent).toBe(TAKEN);
    const nameBox = within(again).getByLabelText("팀 이름");
    expect(nameBox.getAttribute("aria-invalid")).toBe("true");
    expect(
      nameBox
        .getAttribute("aria-describedby")
        ?.split(" ")
        .map((id) => document.getElementById(id)?.textContent),
    ).toContain(TAKEN);
    // Editing the name drops the mark; the refusal was about the old one.
    await user.type(nameBox, "2");
    expect(nameBox.getAttribute("aria-invalid")).toBeNull();
    await user.keyboard("{Backspace}");
    expect(nameBox.getAttribute("aria-invalid")).toBe("true");
    // Closing and reopening starts clean.
    await user.click(within(again).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(open);
    const reopened = await screen.findByRole("dialog", { name: "팀 만들기" });
    expect(
      within(reopened).getByLabelText("팀 이름").getAttribute("aria-invalid"),
    ).toBeNull();
    await user.keyboard("결제팀{Enter}");
    expect((await refusalNote()).textContent).toBe(TAKEN);
    // Refused, the dialog stays with the name to fix.
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(
      (within(reopened).getByLabelText("팀 이름") as HTMLInputElement).value,
    ).toBe("결제팀");
  });

  test("팀 목록을 못 불러오면 헤더에 팀 만들기 대신 목록 자리에 다시 시도를 보인다", async () => {
    const server = teamServer();
    renderAt("/teams", {
      ...server.routes,
      "GET /v1/teams": () => apiError(500, "INTERNAL", "boom"),
    });
    expect(
      await screen.findByRole("button", { name: "다시 시도" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "팀 만들기" })).toBeNull();
  });

  test("팀 만들기는 페이지 머리에 있고, 팀이 없으면 빈 상태만 둔다", async () => {
    const server = teamServer();
    renderAt("/teams", {
      ...server.routes,
      "GET /v1/teams": () => json(200, { items: [], next_cursor: null }),
    });
    const create = await screen.findByRole("button", { name: "팀 만들기" });
    expect(create.closest("[data-slot='page-header']") === null).toBe(false);
    expect(document.querySelector("main h2") === null).toBe(true);
    const empty = await screen.findByText(/아직 팀이 없습니다/);
    expect(empty.closest(".werft-state--empty") === null).toBe(false);
    // No search box over a list that is empty to begin with.
    expect(screen.queryByRole("searchbox") === null).toBe(true);
    expect(screen.getAllByRole("button", { name: "팀 만들기" })).toHaveLength(
      1,
    );
  });

  test("검색 결과를 읽는 동안에도 팀 만들기는 잠기지 않는다", async () => {
    const server = teamServer();
    // A search is answered with a request that never settles.
    const { api } = renderAt("/teams", {
      ...server.routes,
      "GET /v1/teams": (request: Request) =>
        new URL(request.url).searchParams.has("q")
          ? new Promise<Response>(() => {})
          : server.routes["GET /v1/teams"](),
    });
    const user = await setupUser();
    const box = await screen.findByRole("searchbox", {
      name: "이름으로 팀 찾기",
    });
    await user.type(box, "결제");
    await waitFor(() =>
      expect(api.calls.some((c) => c.search.startsWith("?q="))).toBe(true),
    );
    // A reason locks a button with aria-disabled, not `disabled`.
    for (const create of screen.getAllByRole("button", { name: "팀 만들기" })) {
      expect(create.hasAttribute("disabled")).toBe(false);
      expect(create.getAttribute("aria-disabled") === "true").toBe(false);
    }
  });

  test("관리 권한이 없는 멤버에게도 팀 상세는 초대와 관리의 안내를 보이지 않는다", async () => {
    const detail = teamServer();
    renderAt(`/teams/${TEAM_ID}`, {
      ...detail.routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await screen.findByRole("heading", { level: 1, name: "결제팀" });
    expect(screen.queryByText(MEMBERS_WITHHELD)).toBeNull();
  });

  test("/members/teams 로 시작할 뿐인 경로는 팀 페이지로 읽지 않는다", async () => {
    renderAt("/members/teams-x", {
      ...teamServer().routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    expect(await screen.findByText(MEMBERS_WITHHELD)).toBeDefined();
  });

  test("팀 이름 칸은 페이지에 없고, 이름 줄의 [변경]이 이름 바꾸기 대화상자를 연다", async () => {
    const server = teamServer();
    renderAt(`/teams/${TEAM_ID}`, server.routes);
    const user = await setupUser();
    await screen.findByRole("heading", { level: 1, name: "결제팀" });
    expect(screen.queryByRole("textbox")).toBeNull();
    const change = screen.getByRole("button", { name: "팀 이름 바꾸기" });
    expect(change.textContent).toBe("변경");
    await user.click(change);
    const dialog = await screen.findByRole("dialog", {
      name: "팀 이름 바꾸기",
    });
    const box = within(dialog).getByLabelText("팀 이름") as HTMLInputElement;
    expect(box.value).toBe("결제팀");
    expect(within(dialog).getByRole("button", { name: "저장" })).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement === change).toBe(true));
  });

  test("팀 이름이 비었거나 공백뿐이면 저장이 꺼져 있고 그 이유를 말하며, 아무것도 보내지 않는다", async () => {
    const server = teamServer();
    const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "팀 이름 바꾸기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "팀 이름 바꾸기",
    });
    const name = within(dialog).getByLabelText("팀 이름");
    await user.clear(name);
    await user.type(name, "   {Enter}");
    const save = within(dialog).getByRole("button", { name: "저장" });
    expect(await whyNot(user, save)).toBe("팀 이름을 입력하세요.");
    await user.clear(name);
    await user.click(save);
    expect(screen.queryByRole("dialog") === dialog).toBe(true);
    expect(api.calls.some((c) => c.method === "PATCH")).toBe(false);
    await user.type(name, "지원팀");
    expect(save.getAttribute("aria-disabled")).toBeNull();
  });

  test("이름을 그대로 두고 저장하면 보내지 않고 닫는다", async () => {
    const server = teamServer();
    const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "팀 이름 바꾸기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "팀 이름 바꾸기",
    });
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  test("끝에 / 가 붙은 팀 목록 주소에서도 헤더에 팀 만들기가 있다", async () => {
    const server = teamServer();
    renderAt("/teams/", server.routes);
    await screen.findByRole("link", { name: "결제팀" });
    expect(
      await screen.findByRole("button", { name: "팀 만들기" }),
    ).toBeDefined();
  });

  test("만드는 중에 다른 탭으로 갔다 돌아와도 늦게 온 성공은 토스트로 알린다", async () => {
    const server = teamServer();
    let answer: ((response: Response) => void) | undefined;
    const { api, history } = renderAt("/teams", {
      ...server.routes,
      "POST /v1/teams": () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    await screen.findByRole("link", { name: "결제팀" });
    const user = await setupUser();
    const open = await waitFor(() => {
      const button = screen.getByRole("button", { name: "팀 만들기" });
      expect(button.hasAttribute("disabled")).toBe(false);
      return button;
    });
    await user.click(open);
    const dialog = await screen.findByRole("dialog", { name: "팀 만들기" });
    await user.type(within(dialog).getByLabelText("팀 이름"), "지원팀{Enter}");
    await within(dialog).findByRole("button", { name: "만드는 중…" });
    // Settled before polling: the dialog leaves with the teams screen, and
    // Bun's DOM crashes when the poll runs while it unmounts.
    await act(async () => history.push("/members"));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "팀 만들기" })).toBeNull(),
    );
    act(() => history.back());
    await screen.findByRole("link", { name: "결제팀" });
    answer?.(
      json(201, {
        team: {
          ...server.team,
          members: undefined,
          actions: undefined,
          has_assignment: undefined,
          name: "지원팀",
          member_count: 0,
        },
        receipt_id: RECEIPT_ID,
      }),
    );
    // The success handler ends by refreshing the list: once that request
    // goes out, the handler has run.
    const lists = api.calls.filter(
      (c) => c.method === "GET" && c.path === "/v1/teams",
    ).length;
    await waitFor(() =>
      expect(
        api.calls.filter((c) => c.method === "GET" && c.path === "/v1/teams")
          .length,
      ).toBeGreaterThan(lists),
    );
    // The team exists whichever tab asked: the toast says so.
    expect(await toastSaid()).toBe("팀을 만들었습니다: 지원팀");
  });

  test("멤버 추가는 팀의 사람 구역의 머리에 하나이고 팀 만들기·초대는 없다", async () => {
    const server = teamServer();
    renderAt(`/teams/${TEAM_ID}`, server.routes);
    await screen.findByRole("heading", { level: 1, name: "결제팀" });
    const add = await screen.findByRole("button", { name: "멤버 추가" });
    expect(
      screen.getByRole("region", { name: "팀에 있는 사람" }).contains(add),
    ).toBe(true);
    expect(screen.getAllByRole("button", { name: "멤버 추가" })).toHaveLength(
      1,
    );
    expect(screen.queryByRole("button", { name: "팀 만들기" })).toBeNull();
    expect(screen.queryByRole("button", { name: "초대" })).toBeNull();
  });

  test("오너의 팀 상세에도 월 예산 한도 구역이 없고 팀 예산을 묻지 않는다", async () => {
    const { api } = renderAt(`/teams/${TEAM_ID}`, teamServer().routes);
    await screen.findByRole("heading", { name: "위험 구역" });
    expect(screen.queryByRole("heading", { name: "월 예산 한도" })).toBeNull();
    expect(api.calls.some((c) => c.path.endsWith("/budget-limit"))).toBe(false);
  });

  test("팀 상세를 읽지 못하면 멤버 추가 버튼도 없다", async () => {
    const server = teamServer();
    renderAt(`/teams/${TEAM_ID}`, {
      ...server.routes,
      [`GET /v1/teams/${TEAM_ID}`]: () =>
        apiError(404, "NOT_FOUND", "Resource not found"),
    });
    await screen.findByRole("heading", { level: 1, name: "팀" });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "멤버 추가" })).toBeNull(),
    );
  });

  test("팀 상세에서 돌아가는 길은 길 안내의 팀이고, 메뉴의 팀이 지금 자리다", async () => {
    const server = teamServer();
    const { history } = renderAt(`/teams/${TEAM_ID}`, server.routes);
    await screen.findByRole("heading", { level: 1, name: "결제팀" });
    const row = within(
      screen.getByRole("navigation", { name: "주요 메뉴" }),
    ).getByRole("link", { name: "팀" });
    expect(row.getAttribute("aria-current")).toBe("page");
    const crumb = within(
      screen.getByRole("navigation", { name: "위치" }),
    ).getByRole("link", { name: "팀" });
    expect(crumb.getAttribute("aria-current")).toBeNull();
    await (await setupUser()).click(crumb);
    await waitFor(() => expect(history.location.pathname).toBe("/teams"));
  });

  test("Esc로 닫으면 포커스가 헤더의 팀 만들기로 돌아오고 아무것도 보내지 않는다", async () => {
    const server = teamServer();
    const { api } = renderAt("/teams", server.routes);
    await screen.findByRole("link", { name: "결제팀" });
    const user = await setupUser();
    const open = await waitFor(() => {
      const button = screen.getByRole("button", { name: "팀 만들기" });
      expect(button.hasAttribute("disabled")).toBe(false);
      return button;
    });
    open.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "팀 만들기" });
    await waitFor(() =>
      expect(
        document.activeElement === within(dialog).getByLabelText("팀 이름"),
      ).toBe(true),
    );
    await user.keyboard("지원팀{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement === open).toBe(true);
    expect(api.calls.some((c) => c.method === "POST")).toBe(false);
  });

  test("만드는 중에는 저장 버튼이 aria-disabled로 포커스를 지키고 다시 보내지 않는다", async () => {
    const server = teamServer();
    let answer: ((response: Response) => void) | undefined;
    const { api } = renderAt("/teams", {
      ...server.routes,
      "POST /v1/teams": () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    await screen.findByRole("link", { name: "결제팀" });
    const user = await setupUser();
    const open = await waitFor(() => {
      const button = screen.getByRole("button", { name: "팀 만들기" });
      expect(button.hasAttribute("disabled")).toBe(false);
      return button;
    });
    await user.click(open);
    const dialog = await screen.findByRole("dialog", { name: "팀 만들기" });
    await user.type(within(dialog).getByLabelText("팀 이름"), "지원팀");
    const save = within(dialog).getByRole("button", { name: "팀 만들기" });
    save.focus();
    await user.keyboard("{Enter}");
    const busy = await within(dialog).findByRole("button", {
      name: "만드는 중…",
    });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement === busy).toBe(true);
    await user.keyboard("{Enter}");
    // Neither Escape nor 취소 drops a request on its way.
    await user.keyboard("{Escape}");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(screen.queryByRole("dialog", { name: "팀 만들기" })).not.toBeNull();
    answer?.(
      json(201, {
        team: {
          ...server.team,
          members: undefined,
          actions: undefined,
          has_assignment: undefined,
          name: "지원팀",
          member_count: 0,
        },
        receipt_id: RECEIPT_ID,
      }),
    );
    expect(await toastSaid()).toBe("팀을 만들었습니다: 지원팀");
    expect(api.calls.filter((c) => c.method === "POST")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("팀의 옛 주소는 새 주소로 바뀌고, 되돌아갈 자리를 남기지 않는다", async () => {
    for (const [who, makes] of [
      [me(), true],
      [memberMe(), false],
    ] as const) {
      const list = renderAt("/members/teams", {
        ...teamServer().routes,
        "GET /v1/auth/me": () => json(200, who),
      });
      await screen.findByRole("link", { name: "결제팀" });
      expect(list.history.location.pathname).toBe("/teams");
      expect(list.history.length).toBe(1);
      expect(screen.queryByRole("button", { name: "팀 만들기" }) !== null).toBe(
        makes,
      );
      cleanup();
    }
    const one = renderAt(`/members/teams/${TEAM_ID}`, teamServer().routes);
    await screen.findByRole("heading", { level: 1, name: "결제팀" });
    expect(one.history.location.pathname).toBe(`/teams/${TEAM_ID}`);
    expect(one.history.length).toBe(1);
  });

  test("멤버가 연 자기 팀 상세는 읽기 전용이고 멤버 목록을 묻지 않는다", async () => {
    setSystemTime(SAME_YEAR);
    const detail: TeamDetail = {
      id: TEAM_ID,
      workspace_id: WORKSPACE_ID,
      name: "결제팀",
      created_by: USER_ID,
      created_at: AT,
      revision: 1,
      member_count: 1,
      members: [
        {
          user_id: MATE_ID,
          email: mate.email,
          display_name: mate.display_name,
          role: "member",
          added_by: USER_ID,
          added_at: AT,
          disabled_at: null,
        },
      ],
    };
    const { api } = renderAt(`/teams/${TEAM_ID}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET /v1/teams/${TEAM_ID}`]: () => json(200, detail),
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "결제팀" }),
    ).toBeDefined();
    const table = screen.getByRole("table", { name: "팀에 있는 사람" });
    expect(within(table).getByText("Mate")).toBeDefined();
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["이름", "상태", "이메일", "추가일"]);
    expect(
      cellTexts(within(table).getAllByRole("row")[1] as HTMLElement),
    ).toEqual([
      "MAMate",
      "활성",
      "mate@example.com",
      "10월 11일 09:0010월 11일",
    ]);
    // Neither a manager nor in the team: not told which agents it has.
    expect(screen.queryByRole("region", { name: "담당 에이전트" })).toBeNull();
    // The shell reads 100, for the characters it draws; the team reads none.
    expect(
      api.calls.some(
        (c) => c.path === "/v1/agents" && !c.search.includes("limit=100"),
      ),
    ).toBe(false);
    for (const control of ["팀 이름 바꾸기", "멤버 추가", "팀 삭제"])
      expect(
        screen.queryByRole("button", { name: control }),
        control,
      ).toBeNull();
    expect(screen.queryByRole("button", { name: /제외/ })).toBeNull();
    expect(within(table).queryByRole("button")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByLabelText("팀 이름")).toBeNull();
    expect(screen.queryByLabelText("추가할 사람")).toBeNull();
    expect(api.calls.some((c) => c.path === "/v1/members")).toBe(false);
  });

  test("관리자의 팀 상세 표는 ⋯ 열이 머리글과 모든 행의 끝에 서고, 폰에서도 남는다", async () => {
    const teamMember = (person: MemberView): TeamDetail["members"][number] => ({
      user_id: person.user_id,
      email: person.email,
      display_name: person.display_name,
      role: "member",
      added_by: USER_ID,
      added_at: AT,
      disabled_at: null,
    });
    const server = teamServer({
      members: [teamMember(owner), teamMember(mate)],
    });
    renderAt(`/teams/${TEAM_ID}`, {
      ...server.routes,
    });
    const table = await screen.findByRole("table", { name: "팀에 있는 사람" });
    await waitFor(() =>
      expect(within(table).getAllByRole("row")).toHaveLength(3),
    );
    for (const row of table.querySelectorAll("tr")) {
      const cells = [...row.querySelectorAll<HTMLElement>("th, td")];
      expect(cells).toHaveLength(5);
      expect(cells.at(-1)?.dataset.variant).toBe("actions");
    }
    for (const row of table.querySelectorAll("tbody tr"))
      expect(
        row.querySelector<HTMLElement>("td:last-child")?.dataset.keep,
      ).toBe("true");
  });

  test("팀 상세를 볼 수 없는 사람에게도 화면 제목이 있다", async () => {
    renderAt(`/teams/${TEAM_ID}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET /v1/teams/${TEAM_ID}`]: () =>
        apiError(403, "FORBIDDEN", "This principal does not hold team.manage"),
    });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "이 화면을 볼 권한이 없습니다",
    );
    expect(screen.getByRole("heading", { level: 1, name: "팀" })).toBeDefined();
  });

  test("팀 목록은 한 쪽씩 읽고 다음을 누르면 다음 쪽을 읽으며 검색은 서버에 맡긴다. 내 팀은 다음 쪽까지 모두 읽는다", async () => {
    const SECOND_ID = "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";
    const server = teamServer();
    const [first] = (await server.routes["GET /v1/teams"]().json()).items;
    const items = [
      first,
      ...Array.from({ length: 9 }, (_, n) => ({
        ...first,
        id: crypto.randomUUID(),
        name: `팀 ${n}`,
      })),
    ];
    const second = { ...first, id: SECOND_ID, name: "지원팀" };
    const { api, history } = renderAt("/teams", {
      ...server.routes,
      "GET /v1/teams": () => json(200, { items, next_cursor: "c2" }),
      "GET /v1/teams?cursor=c2": () =>
        json(200, { items: [second], next_cursor: null }),
      "GET /v1/teams?q=%EC%A7%80%EC%9B%90": () =>
        json(200, { items: [second], next_cursor: null }),
    });
    await screen.findByRole("link", { name: "결제팀" });
    const shown = (name: string) =>
      screen.queryByRole("link", { name }) !== null;
    expect(shown("지원팀")).toBe(false);
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByRole("link", { name: "지원팀" })).toBeDefined();
    expect(shown("결제팀")).toBe(false);
    expect(history.location.search).toBe("?from=11");
    await user.type(
      screen.getByRole("searchbox", { name: "이름으로 팀 찾기" }),
      "지원",
    );
    await waitFor(
      () =>
        expect(
          api.calls.some((c) => c.search.startsWith("?q=") && !shown("결제팀")),
        ).toBe(true),
      { timeout: 3000 },
    );
    expect(await screen.findByRole("link", { name: "지원팀" })).toBeDefined();
    expect(
      api.calls
        .filter((c) => c.path === "/v1/teams")
        .map((c) => decodeURIComponent(c.search)),
    ).toEqual(["", "?cursor=c2", "?q=지원"]);
    api.calls.length = 0;
    cleanup();

    renderAt("/teams", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/teams": () =>
        json(200, { items: [first, second], next_cursor: null }),
      "GET /v1/my-teams?limit=100": () =>
        json(200, {
          items: [{ id: TEAM_ID, name: "결제팀", role: "manager" }],
          next_cursor: "c2",
        }),
      "GET /v1/my-teams?cursor=c2&limit=100": () =>
        json(200, {
          items: [{ id: SECOND_ID, name: "지원팀", role: "member" }],
          next_cursor: null,
        }),
    });
    const row = (await screen.findByRole("link", { name: "지원팀" })).closest(
      "tr",
    ) as HTMLElement;
    expect(within(row).getByText("내 팀")).toBeDefined();
  });

  test("관리자는 이름이나 이메일로 찾아 여러 명을 고른 뒤 한 번에 추가하고, 표에서 본다", async () => {
    setSystemTime(SAME_YEAR);
    const server = teamServer();
    const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
    const user = await setupUser();
    const memberReads = () =>
      api.calls.filter((c) => c.path === "/v1/members").map((c) => c.search);
    await screen.findByRole("button", { name: "멤버 추가" });
    expect(screen.queryByRole("combobox")).toBeNull();
    // The team page asks for no member list until the dialog's picker does.
    expect(memberReads()).toEqual([]);
    const { dialog, picker } = await openAdd(user);
    await waitFor(() => expect(memberReads()).toEqual([""]));
    expect(dialog.textContent).toContain(
      "추가하면 수락 없이 바로 멤버가 됩니다.",
    );
    const submit = within(dialog).getByRole("button", { name: "멤버 추가" });
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    await user.click(submit);
    expect(
      api.calls.some((c) => c.method === "POST" && c.path.endsWith("/members")),
    ).toBe(false);

    await user.click(picker);
    await pick(user, picker, "mate@");
    // The server did the search.
    expect(
      api.calls
        .filter((c) => c.path === "/v1/members")
        .map((c) => decodeURIComponent(c.search)),
    ).toContain("?q=mate@");
    // The search box empties and keeps the keyboard for the next one.
    expect((picker as HTMLInputElement).value).toBe("");
    expect(document.activeElement === picker).toBe(true);
    await pick(user, picker, "own");
    const chosen = screen.getByRole("list", { name: "추가할 사람" });
    expect(
      within(chosen)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Mate", "Owner"]);
    // Nobody is offered twice.
    await user.click(picker);
    await waitFor(
      () => expect(said()).toContain("추가할 수 있는 활성 멤버가 없습니다."),
      { timeout: 3000 },
    );
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeDefined();

    // Taking one off hands the keyboard back to the search box.
    await user.click(
      within(chosen).getByRole("button", {
        name: "Owner님을 추가할 사람에서 빼기",
      }),
    );
    expect(document.activeElement === picker).toBe(true);
    await pick(user, picker, "Own");

    await user.click(within(dialog).getByRole("button", { name: "2명 추가" }));
    await waitFor(() => expect(said()).toContain("2명을 팀에 추가했습니다."));
    expect(
      api.calls
        .filter((c) => c.method === "POST" && c.path.endsWith("/members"))
        .map((c) => c.body),
    ).toEqual([
      { user_id: MATE_ID, role: "manager" },
      { user_id: USER_ID, role: "manager" },
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      document.activeElement ===
        screen.getByRole("button", { name: "멤버 추가" }),
    ).toBe(true);

    const table = await screen.findByRole("table", { name: "팀에 있는 사람" });
    await waitFor(() =>
      expect(within(table).getAllByRole("row")).toHaveLength(3),
    );
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["이름", "상태", "이메일", "추가일", "관리"]);
    // The workspace role is 멤버's; the team page shows only the team role
    // and so never reads the workspace's member list for it.
    expect(within(table).queryByText("워크스페이스 역할")).toBeNull();
    expect(
      api.calls.some(
        (c) => c.path === "/v1/members" && c.search.includes("user_ids"),
      ),
    ).toBe(false);
    const mateRow = within(table).getAllByRole("row")[1] as HTMLElement;
    // Every header and cell starts its column; only the row menu sits at the end.
    for (const row of table.querySelectorAll("tr")) {
      const cells = [...row.querySelectorAll<HTMLElement>("th, td")];
      expect(cells.map((cell) => cell.dataset.variant)).toEqual([
        "default",
        "default",
        "default",
        "nowrap",
        "actions",
      ]);
      for (const cell of cells.slice(0, -1))
        expect(cell.className).not.toMatch(
          /\b(justify-end|text-end|text-right|ml-auto)\b/,
        );
    }
    // One line per cell, as on 멤버; only a team manager has a badge by the name.
    expect(cellTexts(mateRow)).toEqual([
      "MAMate팀 관리자",
      "활성",
      "mate@example.com",
      "10월 11일 09:0010월 11일",
      "관리",
    ]);
    expect(within(mateRow).queryByRole("combobox")).toBeNull();
    // The row's only button is its ⋯ menu.
    expect(
      within(mateRow)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Mate 관리"]);
    const filter = screen.getByRole("group", { name: "팀 역할로 보기" });
    expect(
      within(filter)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["전체 2", "팀 관리자 2", "팀 멤버 0"]);
    await user.click(within(filter).getByRole("button", { name: /팀 멤버/ }));
    expect(
      screen.getByText("팀 역할이 팀 멤버인 사람이 없습니다."),
    ).toBeDefined();
    await user.click(within(filter).getByRole("button", { name: /전체/ }));

    // The list's own search narrows the table, and says when nobody matches.
    const [search, ...more] = screen.getAllByRole("searchbox");
    expect(more).toHaveLength(0);
    expect(search?.getAttribute("aria-label")).toBe(
      "이름이나 이메일로 멤버 찾기",
    );
    if (!search) throw new Error("no search box");
    await user.type(search, "OWNER@");
    // The role filter's empty state unmounted the first table.
    const refreshed = screen.getByRole("table", { name: "팀에 있는 사람" });
    expect(within(refreshed).getAllByRole("row")).toHaveLength(2);
    expect(within(refreshed).getByText("Owner")).toBeDefined();
    await user.type(search, "nobody");
    expect(screen.getByText("검색어에 맞는 멤버가 없습니다")).toBeDefined();
    expect(
      screen.getByText("다른 이름이나 이메일로 찾아 보세요."),
    ).toBeDefined();
    await user.click(screen.getByRole("button", { name: "검색어 지우기" }));
    expect((search as HTMLInputElement).value).toBe("");
    expect(document.activeElement === search).toBe(true);
    expect(
      within(
        screen.getByRole("table", { name: "팀에 있는 사람" }),
      ).getAllByRole("row"),
    ).toHaveLength(3);
  });

  test("한 번에 추가하다 거절된 사람은 대화상자에 고른 채로 남고, 누가 왜 안 됐는지 이유마다 말한다", async () => {
    const server = teamServer({
      refuse: { [USER_ID]: () => apiError(403, "FORBIDDEN", "Not permitted") },
    });
    renderAt(`/teams/${TEAM_ID}`, server.routes);
    const user = await setupUser();
    const { dialog, picker } = await openAdd(user);
    for (const name of ["Mate", "Owner"]) await pick(user, picker, name);
    await user.click(within(dialog).getByRole("button", { name: "2명 추가" }));
    const alert = await refusalNote();
    // Who joined is the toast's to say; the dialog keeps only who was refused.
    expect(alert.textContent).toStartWith("Owner님을 추가하지 못했습니다.");
    expect(await toastSaid()).toBe("Mate님을 팀에 추가했습니다.");
    expect(
      within(within(dialog).getByRole("list", { name: "추가할 사람" }))
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Owner"]);
    expect(
      within(dialog).getByRole("button", { name: "멤버 추가" }),
    ).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(said()).toContain("Mate님을 팀에 추가했습니다.");
    await waitFor(() =>
      expect(server.team?.members.map((m) => m.user_id)).toEqual([MATE_ID]),
    );
  });

  test("거절 이유가 다르면 이유마다 한 문장으로 말한다", async () => {
    const server = teamServer({
      refuse: {
        [MATE_ID]: () => apiError(403, "FORBIDDEN", "Not permitted"),
        [USER_ID]: () =>
          apiError(409, "REVISION_CONFLICT", "Changed meanwhile"),
      },
    });
    renderAt(`/teams/${TEAM_ID}`, server.routes);
    const user = await setupUser();
    const { dialog, picker } = await openAdd(user);
    for (const name of ["Mate", "Owner"]) await pick(user, picker, name);
    await user.click(within(dialog).getByRole("button", { name: "2명 추가" }));
    const text = (await screen.findByRole("alert")).textContent ?? "";
    expect(text.match(/추가하지 못했습니다/g)).toHaveLength(2);
    expect(text).not.toContain("Mate, Owner");
    const [mate = "", owner = ""] = text.split(" Owner님을");
    expect(mate).toStartWith("Mate님을 추가하지 못했습니다.");
    expect(mate).not.toContain("다른 곳에서 먼저 바꿨습니다");
    expect(owner).toStartWith(
      " 추가하지 못했습니다. 다른 곳에서 먼저 바꿨습니다",
    );
  });

  test("추가하는 동안 새로 고른 사람은 끝난 뒤에도 고른 채로 남는다", async () => {
    let answer: () => void = () => {};
    const asked = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const server = teamServer();
    const post = server.routes[`POST /v1/teams/${TEAM_ID}/members`];
    renderAt(`/teams/${TEAM_ID}`, {
      ...server.routes,
      [`POST /v1/teams/${TEAM_ID}/members`]: async (request: Request) => {
        await asked;
        return post(request);
      },
    });
    const user = await setupUser();
    const { dialog, picker } = await openAdd(user);
    await pick(user, picker, "Mate");
    await user.click(within(dialog).getByRole("button", { name: "멤버 추가" }));
    await pick(user, picker, "Owner");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(screen.getByRole("dialog") === dialog).toBe(true);
    act(() => answer());
    await waitFor(() =>
      expect(said()).toContain("Mate님을 팀에 추가했습니다."),
    );
    expect(screen.getByRole("dialog") === dialog).toBe(true);
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(
      within(within(dialog).getByRole("list", { name: "추가할 사람" }))
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Owner"]);
  });

  test("멤버를 빼고, 이름을 바꾸고, 팀을 지운다", async () => {
    const server = teamServer();
    const { api, history } = renderAt(`/teams/${TEAM_ID}`, server.routes);
    const user = await setupUser();
    const add = await openAdd(user);
    await pick(user, add.picker, "Mate");
    await user.click(
      within(add.dialog).getByRole("button", { name: "멤버 추가" }),
    );
    await waitFor(() =>
      expect(said()).toContain("Mate님을 팀에 추가했습니다."),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const removeMate = async () => {
      await user.click(
        await screen.findByRole("button", { name: "Mate 관리" }),
      );
      const menu = await screen.findByRole("menu", { name: "Mate 관리" });
      await user.click(
        within(menu).getByRole("menuitem", { name: "Mate님을 팀에서 제외" }),
      );
    };
    // Cancelling sends nothing; Mate stays.
    await removeMate();
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "취소",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.calls.some((c) => c.method === "DELETE")).toBe(false);

    await removeMate();
    const removeDialog = await screen.findByRole("dialog");
    expect(removeDialog.textContent).toContain(
      "Mate님을 다음 팀에서 제외할까요? 결제팀",
    );
    await user.click(
      within(removeDialog).getByRole("button", { name: "제외" }),
    );
    await waitFor(() =>
      expect(said()).toContain("Mate님을 팀에서 제외했습니다."),
    );

    const change = screen.getByRole("button", { name: "팀 이름 바꾸기" });
    await user.click(change);
    const renameDialog = await screen.findByRole("dialog", {
      name: "팀 이름 바꾸기",
    });
    const name = within(renameDialog).getByLabelText("팀 이름");
    await user.clear(name);
    await user.type(name, " 청구팀 ");
    await user.click(
      within(renameDialog).getByRole("button", { name: "저장" }),
    );
    await waitFor(() =>
      expect(said()).toContain(
        "팀 이름을 바꿨습니다. 지금 이름은 청구팀입니다.",
      ),
    );
    // Saved: the dialog closes, the keyboard is back on [변경], and the
    // heading shows the new name.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement === change).toBe(true));
    await screen.findByRole("heading", { level: 1, name: "청구팀" });
    expect(
      api.calls
        .filter(
          (c) => c.method === "PATCH" && c.path === `/v1/teams/${TEAM_ID}`,
        )
        .map((c) => c.body),
    ).toEqual([{ name: "청구팀" }]);

    // Deleting sits last on the page, in its own danger zone, behind a confirm.
    const danger = screen.getByRole("region", { name: "위험 구역" });
    expectStackGap(danger, "var(--werft-space-section)");
    expect(screen.getAllByRole("region").at(-1) === danger).toBe(true);
    const teamPath = `/v1/teams/${TEAM_ID}`;
    await user.click(within(danger).getByRole("button", { name: "팀 삭제" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "취소",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      api.calls.some((c) => c.method === "DELETE" && c.path === teamPath),
    ).toBe(false);

    await user.click(within(danger).getByRole("button", { name: "팀 삭제" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "팀 삭제" }));
    await waitFor(() => expect(history.location.pathname).toBe("/teams"));
    expect(server.team).toBeNull();
    expect(await screen.findByText("아직 팀이 없습니다.")).toBeDefined();
    // The page that raised it is gone; the toast stays with the tabs.
    expect(await toastSaid()).toBe("팀을 삭제했습니다: 청구팀");
  });

  const mateMember: TeamDetail["members"][number] = {
    user_id: MATE_ID,
    email: mate.email,
    display_name: mate.display_name,
    role: "member",
    added_by: USER_ID,
    added_at: AT,
    disabled_at: null,
  };

  const ownerMember: TeamDetail["members"][number] = {
    ...mateMember,
    user_id: USER_ID,
    email: owner.email,
    display_name: owner.display_name,
  };

  /** The badge beside Mate's name; only a team manager has one. */
  const roleBadge = async () =>
    within(await screen.findByRole("table", { name: "팀에 있는 사람" }))
      .getAllByRole("row")
      .find((row) => row.textContent?.includes("Mate"))
      ?.querySelector("[data-slot=badge]")?.textContent ?? null;
  const menuButton = () => screen.findByRole("button", { name: "Mate 관리" });
  /** Opens Mate's ⋯ menu and picks the item named `name`. */
  const choose = async (
    user: Awaited<ReturnType<typeof setupUser>>,
    name: string,
  ) => {
    await user.click(await menuButton());
    const menu = await screen.findByRole("menu", { name: "Mate 관리" });
    await user.click(within(menu).getByRole("menuitem", { name }));
  };
  const rolePatches = (api: { calls: { method: string; body?: unknown }[] }) =>
    api.calls.filter((c) => c.method === "PATCH");

  test("팀 역할은 행의 ⋯ 메뉴에서 바꾸고, 팀 관리자로 올릴 때만 확인을 묻는다", async () => {
    const server = teamServer({ members: [mateMember] });
    const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
    const user = await setupUser();
    await waitFor(async () => expect(await roleBadge()).toBeNull());

    // The menu offers the other role and removal, nothing else.
    await user.click(await menuButton());
    expect(
      within(await screen.findByRole("menu", { name: "Mate 관리" }))
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["팀 관리자로 바꾸기", "제외"]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    // Promotion asks first; cancelling sends nothing and leaves the role.
    await choose(user, "팀 관리자로 바꾸기");
    const ask = await screen.findByRole("dialog", {
      name: "Mate님을 팀 관리자로 바꿀까요?",
    });
    expect(rolePatches(api)).toHaveLength(0);
    await user.click(within(ask).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(rolePatches(api)).toHaveLength(0);
    expect(await roleBadge()).toBeNull();

    await choose(user, "팀 관리자로 바꾸기");
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "팀 관리자로 바꾸기",
      }),
    );
    await waitFor(() =>
      expect(said()).toContain(
        "Mate님의 팀 역할을 바꿨습니다. 지금 역할은 팀 관리자입니다.",
      ),
    );
    expect(rolePatches(api).map((c) => c.body)).toEqual([{ role: "manager" }]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(server.team?.members[0]?.role).toBe("manager");
    await waitFor(async () => expect(await roleBadge()).toBe("팀 관리자"));
  });

  test("팀 관리자를 팀 멤버로 내리는 일은 확인 없이 바로 적용된다", async () => {
    const server = teamServer({
      members: [
        { ...mateMember, role: "manager" },
        { ...ownerMember, role: "manager" },
      ],
    });
    const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
    const user = await setupUser();
    await waitFor(async () => expect(await roleBadge()).toBe("팀 관리자"));
    await choose(user, "팀 멤버로 바꾸기");
    await waitFor(() =>
      expect(said()).toContain(
        "Mate님의 팀 역할을 바꿨습니다. 지금 역할은 팀 멤버입니다.",
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rolePatches(api).map((c) => c.body)).toEqual([{ role: "member" }]);
  });

  test("역할을 바꾸는 동안 ⋯ 메뉴는 잠기고, 거절되면 원래 역할 그대로 오류 토스트가 뜬다", async () => {
    const server = teamServer({ members: [mateMember] });
    let answer: (response: Response) => void = () => {};
    const { api } = renderAt(`/teams/${TEAM_ID}`, {
      ...server.routes,
      [`PATCH /v1/teams/${TEAM_ID}/members/${MATE_ID}`]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const user = await setupUser();
    const menu = await menuButton();
    await choose(user, "팀 관리자로 바꾸기");
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "팀 관리자로 바꾸기",
      }),
    );
    await waitFor(() => expect(rolePatches(api)).toHaveLength(1));
    // Locked while the request runs (behind the busy confirmation).
    await waitFor(() =>
      expect(menu.getAttribute("aria-disabled")).toBe("true"),
    );
    answer(apiError(403, "FORBIDDEN", "Not permitted"));
    expect(await toastSaid()).toContain("팀 관리자와 오너만 할 수 있습니다");
    await waitFor(async () =>
      expect((await menuButton()).hasAttribute("aria-disabled")).toBe(false),
    );
    expect(await roleBadge()).toBeNull();
    expect(server.team?.members[0]?.role).toBe("member");
  });

  test("한 행의 역할을 바꾸는 동안 다른 행의 ⋯ 메뉴도 잠긴다", async () => {
    const server = teamServer({
      members: [
        { ...mateMember, role: "manager" },
        { ...ownerMember, role: "manager" },
      ],
    });
    let answer: (response: Response) => void = () => {};
    const { api } = renderAt(`/teams/${TEAM_ID}`, {
      ...server.routes,
      [`PATCH /v1/teams/${TEAM_ID}/members/${MATE_ID}`]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const user = await setupUser();
    const other = await screen.findByRole("button", { name: "Owner 관리" });
    await choose(user, "팀 멤버로 바꾸기");
    await waitFor(() => expect(rolePatches(api)).toHaveLength(1));
    await waitFor(() =>
      expect(other.getAttribute("aria-disabled")).toBe("true"),
    );
    await user.click(other);
    expect(screen.queryByRole("menu")).toBeNull();
    answer(apiError(403, "FORBIDDEN", "Not permitted"));
    // No confirmation was asked: it is said beside the row's menu.
    expect((await refusalNote()).textContent).toContain(
      "팀 관리자와 오너만 할 수 있습니다",
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Owner 관리" })
          .hasAttribute("aria-disabled"),
      ).toBe(false),
    );
    expect(rolePatches(api)).toHaveLength(1);
  });

  test("팀 관리자는 사람을 넣고 빼고 이름을 바꾸지만 삭제하지 못하고, 메일 주소와 멤버 목록 없이 이름으로만 고른다", async () => {
    const { email: _hidden, ...nameless } = mateMember;
    const server = teamServer({
      actions: TEAM_MANAGER_ACTIONS,
      members: [
        nameless,
        {
          ...nameless,
          user_id: USER_ID,
          display_name: "Owner",
          role: "manager",
        },
      ],
    });
    const { api } = renderAt(`/teams/${TEAM_ID}`, {
      ...server.routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const user = await setupUser();
    const table = await screen.findByRole("table", { name: "팀에 있는 사람" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["이름", "상태", "추가일", "관리"]);
    expect(
      screen.getByRole("searchbox", { name: "이름으로 찾기" }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "팀 이름 바꾸기" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "팀 삭제" })).toBeNull();
    const { picker } = await openAdd(user);
    await user.click(picker);
    await waitFor(() =>
      expect(optionTexts()).toEqual(["Dana", "이름 없는 멤버"]),
    );
    expect(document.body.textContent).not.toContain("@example.com");
    expect(api.calls.some((c) => c.path === "/v1/members")).toBe(false);
  });

  test("역할이나 예외가 걸린 팀에서 팀 관리자는 넣고 빼지 못하고 까닭을 듣는다. 역할은 바꾸고, 오너는 그대로 한다", async () => {
    const members = [mateMember, { ...ownerMember, role: "manager" as const }];
    const managed = teamServer({
      actions: TEAM_MANAGER_ACTIONS,
      hasAssignment: true,
      members,
    });
    renderAt(`/teams/${TEAM_ID}`, {
      ...managed.routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const user = await setupUser();
    expect(
      await screen.findByText(/오너만 사람을 넣고 뺄 수 있습니다\. 오너에게/),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "멤버 추가" })).toBeNull();
    await user.click(await menuButton());
    expect(
      within(await screen.findByRole("menu", { name: "Mate 관리" }))
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["팀 관리자로 바꾸기"]);
    cleanup();

    const owned = teamServer({ hasAssignment: true, members });
    renderAt(`/teams/${TEAM_ID}`, owned.routes);
    expect(
      await screen.findByRole("button", { name: "멤버 추가" }),
    ).toBeDefined();
    expect(screen.queryByText(/오너에게 부탁하세요/)).toBeNull();
  });

  test("넣는 사이에 팀에 역할이 걸려 서버가 거절하면 권한이 아니라 그 까닭을 말한다", async () => {
    const server = teamServer({
      actions: TEAM_MANAGER_ACTIONS,
      members: [{ ...ownerMember, role: "manager" }],
      refuse: {
        [DANA_ID]: () =>
          json(403, {
            error: {
              code: "FORBIDDEN",
              message: "no",
              retryable: false,
              request_id: "r",
              details: { reason_code: "team_has_assignment" },
            },
          }),
      },
    });
    renderAt(`/teams/${TEAM_ID}`, {
      ...server.routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const user = await setupUser();
    const { dialog, picker } = await openAdd(user);
    await user.click(picker);
    await waitFor(() => expect(optionTexts()).toHaveLength(2));
    await user.keyboard("{ArrowDown}{Enter}");
    await user.click(within(dialog).getByRole("button", { name: "멤버 추가" }));
    expect((await refusalNote()).textContent).toContain(
      "따로 준 역할이나 예외가 있습니다",
    );
  });

  test("팀 관리자가 없는 팀은 정해 달라고 하고, 여러 명을 골라 한 번에 바꾼다", async () => {
    const server = teamServer({ members: [mateMember, ownerMember] });
    const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
    const user = await setupUser();
    expect(
      (await screen.findByText(/팀 관리자를 정해 주세요/)).textContent,
    ).toContain("오너만 바꿀 수 있습니다");
    await user.click(screen.getByRole("checkbox", { name: "모두 선택" }));
    expect(screen.getByRole("checkbox", { name: "2명 선택" })).toBeDefined();
    await user.click(
      screen.getByRole("button", { name: "팀 관리자로 바꾸기" }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", {
          name: "2명을 팀 관리자로 바꿀까요?",
        }),
      ).getByRole("button", { name: "팀 관리자로 바꾸기" }),
    );
    await waitFor(() =>
      expect(server.team?.members.map((m) => m.role)).toEqual([
        "manager",
        "manager",
      ]),
    );
    expect(rolePatches(api)).toHaveLength(2);
    await waitFor(() =>
      expect(screen.queryByText(/팀 관리자를 정해 주세요/)).toBeNull(),
    );
    // Nobody stays chosen once it is done.
    expect(screen.getByRole("checkbox", { name: "모두 선택" })).toBeDefined();
  });

  test("휴대폰에서는 [선택]을 눌러야 고르는 칸이 나오고, 그동안 줄의 [관리]와 [멤버 추가]가 없으며, 아래의 [역할 바꾸기]로 한 번에 바꾼다", async () => {
    const all = window.matchMedia;
    window.matchMedia = ((query: string) =>
      query === "(width < 48rem)"
        ? { matches: true, addEventListener() {}, removeEventListener() {} }
        : all.call(window, query)) as typeof window.matchMedia;
    try {
      const server = teamServer({ members: [mateMember, ownerMember] });
      const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
      const user = await setupUser();
      const start = () => screen.findByRole("button", { name: "선택" });
      const counts = () => ({
        boxes: screen.queryAllByRole("checkbox").length,
        menus: screen.queryAllByRole("button", { name: /관리$/ }).length,
        add: screen.queryAllByRole("button", { name: "멤버 추가" }).length,
      });
      await start();
      expect(counts()).toEqual({ boxes: 0, menus: 2, add: 1 });
      await user.click(await start());
      expect(counts()).toEqual({ boxes: 3, menus: 0, add: 0 });
      const everyone = screen.getByRole("checkbox", { name: "모두 선택" });
      expect(document.activeElement === everyone).toBe(true);

      // Leaving drops the choice.
      await user.click(everyone);
      await user.click(screen.getByRole("button", { name: "취소" }));
      expect(counts()).toEqual({ boxes: 0, menus: 2, add: 1 });
      await user.click(await start());
      const change = screen.getByRole("button", { name: "역할 바꾸기" });
      expect(change.getAttribute("aria-disabled")).toBe("true");

      await user.click(screen.getByRole("checkbox", { name: "모두 선택" }));
      await user.click(change);
      const roles = within(
        await screen.findByRole("dialog", { name: "역할 바꾸기" }),
      );
      // Both are members already.
      expect(
        (
          roles.getByRole("button", {
            name: "팀 멤버로 바꾸기",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      await user.click(
        roles.getByRole("button", { name: "팀 관리자로 바꾸기" }),
      );
      await user.click(
        within(
          await screen.findByRole("dialog", {
            name: "2명을 팀 관리자로 바꿀까요?",
          }),
        ).getByRole("button", { name: "팀 관리자로 바꾸기" }),
      );
      await waitFor(() => expect(rolePatches(api)).toHaveLength(2));
      await waitFor(() => expect(counts().boxes).toBe(0));
    } finally {
      window.matchMedia = all;
    }
  });

  test("한 번에 바꾸다 거절된 사람은 고른 채로 남고 누가 왜 안 됐는지 말한다", async () => {
    const server = teamServer({ members: [mateMember, ownerMember] });
    renderAt(`/teams/${TEAM_ID}`, {
      ...server.routes,
      [`PATCH /v1/teams/${TEAM_ID}/members/${USER_ID}`]: () =>
        apiError(409, "MEMBER_DISABLED", "Disabled"),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("checkbox", { name: "모두 선택" }),
    );
    await user.click(
      screen.getByRole("button", { name: "팀 관리자로 바꾸기" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "팀 관리자로 바꾸기",
      }),
    );
    // Its confirmation has closed, so it is said over the page's foot.
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Owner님을 바꾸지 못했습니다.",
      ),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("checkbox", { name: "Owner님 고르기" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(
      screen
        .getByRole("checkbox", { name: "Mate님 고르기" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  for (const [what, item, submit, sent] of [
    [
      "낮추려",
      "팀 멤버로 바꾸기",
      "올리고 바꾸기",
      ["PATCH manager", "PATCH member"],
    ],
    [
      "빼려",
      "Mate님을 팀에서 제외",
      "올리고 제외",
      ["PATCH manager", "DELETE"],
    ],
  ] as const)
    test(`마지막 팀 관리자를 ${what} 하면 먼저 올릴 사람을 고르게 하고, 그 사람을 올린 뒤에 한다`, async () => {
      const server = teamServer({
        members: [{ ...mateMember, role: "manager" }, ownerMember],
      });
      const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
      const user = await setupUser();
      await choose(user, item);
      const dialog = await screen.findByRole("dialog", {
        name: "먼저 다음 팀 관리자를 정해 주세요",
      });
      const go = within(dialog).getByRole("button", { name: submit });
      await user.click(go);
      const writes = () =>
        api.calls
          .filter((c) => c.method !== "GET")
          .map((c) => {
            const role = (c.body as { role?: string } | undefined)?.role;
            return role ? `${c.method} ${role}` : c.method;
          });
      expect(writes()).toEqual([]);
      await user.click(
        within(dialog).getByRole("combobox", { name: "다음 팀 관리자" }),
      );
      await waitFor(() => expect(optionTexts()).toEqual(["Owner"]));
      await user.keyboard("{ArrowDown}{Enter}");
      await user.click(go);
      await waitFor(() => expect(writes()).toEqual([...sent]));
      expect(api.calls.find((c) => c.method === "PATCH")?.path).toEndWith(
        USER_ID,
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

  test("팀에 넣을 때 역할을 고르고, 고르지 않으면 팀 멤버로 넣는다", async () => {
    const { api } = renderAt(
      `/teams/${TEAM_ID}`,
      teamServer({ members: [{ ...ownerMember, role: "manager" }] }).routes,
    );
    const user = await setupUser();
    const { dialog, picker } = await openAdd(user);
    const role = within(dialog).getByRole("group", { name: "팀 역할" });
    expect(
      within(role)
        .getByRole("button", { name: "팀 멤버" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    await pick(user, picker, "Mate");
    await user.click(within(dialog).getByRole("button", { name: "멤버 추가" }));
    await waitFor(() =>
      expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({
        user_id: MATE_ID,
        role: "member",
      }),
    );
  });

  test("비활성 멤버는 멤버 탭처럼 상태 열로 보이고, ⋯는 남지만 열리지 않는다", async () => {
    const server = teamServer({
      members: [
        mateMember,
        {
          ...mateMember,
          user_id: USER_ID,
          email: owner.email,
          display_name: owner.display_name,
          disabled_at: AT,
        },
      ],
    });
    const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
    const user = await setupUser();
    const table = await screen.findByRole("table", { name: "팀에 있는 사람" });
    const rows = within(table).getAllByRole("row");
    const [, activeRow, inactiveRow] = rows as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(activeRow.getAttribute("data-disabled")).toBe("false");
    expect(inactiveRow.getAttribute("data-disabled")).toBe("true");
    expect(inactiveRow.className.split(" ")).not.toContain("bg-hover");
    // The status column says it, as on 멤버; no badge by the name.
    expect(inactiveRow.querySelector("[data-slot=badge]")).toBeNull();
    expect(cellTexts(activeRow)).toContain("활성");
    expect(cellTexts(inactiveRow)).toContain("비활성");
    // On a phone the status column goes and the line under the name says it.
    expect(
      inactiveRow.querySelector("[data-slot=table-summary]")?.textContent,
    ).toBe(`비활성 · ${owner.email}`);
    expect(cellTexts(activeRow)[0]).toBe("MAMate");
    // The server refuses both changes on a disabled member: its ⋯ is there,
    // named and focusable, but inert.
    const inert = within(inactiveRow).getByRole("button", {
      name: "Owner 관리",
    }) as HTMLButtonElement;
    expect(inert.getAttribute("aria-disabled")).toBe("true");
    expect(inert.disabled).toBe(false);
    await user.click(inert);
    expect(screen.queryByRole("menu")).toBeNull();
    inert.focus();
    expect(document.activeElement === inert).toBe(true);
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(screen.queryByRole("menu")).toBeNull();
    // The active row's ⋯ opens.
    const active = within(activeRow).getByRole("button", { name: "Mate 관리" });
    expect(active.hasAttribute("aria-disabled")).toBe(false);
    await user.click(active);
    expect(
      (await screen.findByRole("menu", { name: "Mate 관리" })) === null,
    ).toBe(false);
    expect(api.calls.some((c) => c.method !== "GET")).toBe(false);
  });

  test("팀 상세 표의 행은 셀마다 한 줄이고, 이메일은 이름 칸이 아니라 제 칸에 선다", async () => {
    const server = teamServer({ members: [mateMember] });
    renderAt(`/teams/${TEAM_ID}`, server.routes);
    const table = await screen.findByRole("table", { name: "팀에 있는 사람" });
    const cells = [...table.querySelectorAll("tbody td")];
    // The Table primitive cuts with "…" and titles a cell it cut.
    for (const cell of cells)
      expect(cell.className.split(" ")).toContain("whitespace-nowrap");
    expect(cellTexts(table.querySelector("tbody tr") as Element)[2]).toBe(
      "mate@example.com",
    );
  });

  test("담당 에이전트를 이름과 상태로 보이고, 있으면 삭제를 막고 까닭을 말한다", async () => {
    const server = teamServer({
      agents: [
        agentRow({}),
        agentRow({
          id: crypto.randomUUID(),
          name: "남의 봇",
          managing_team_id: crypto.randomUUID(),
        }),
      ],
    });
    const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
    const table = await screen.findByRole("table", { name: "담당 에이전트" });
    const rows = [...table.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(1);
    expect(
      within(table).getByRole("link", { name: "결제 봇" }).getAttribute("href"),
    ).toBe(`/agents/${AGENT_ID}`);
    const button = screen.getByRole("button", {
      name: "팀 삭제",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(
      screen.getByRole("region", { name: "위험 구역" }).textContent,
    ).toContain(
      "담당하는 에이전트가 있으면 삭제할 수 없습니다. 먼저 에이전트의 담당 팀을 바꾸세요.",
    );
    await (await setupUser()).click(button);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  test("담당 에이전트가 없으면 그렇게 말하고, 못 읽으면 다시 시도를 보이며 삭제는 막지 않는다", async () => {
    const empty = renderAt(`/teams/${TEAM_ID}`, teamServer().routes);
    expect(await screen.findByText("맡은 에이전트가 없습니다.")).toBeDefined();
    empty.container.remove();
    renderAt(`/teams/${TEAM_ID}`, {
      ...teamServer().routes,
      "GET /v1/agents": () => apiError(500, "INTERNAL", "boom"),
    });
    const section = await screen.findByRole("region", {
      name: "담당 에이전트",
    });
    await within(section).findByRole("button", { name: "다시 시도" });
    expect(
      (screen.getByRole("button", { name: "팀 삭제" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  // The list on the page was read before another person gave the team an agent.
  test("담당 팀인 팀을 지우려 하면 지우지 않고 그 에이전트 이름을 링크로 알린다", async () => {
    const OTHER_ID = "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e";
    const server = teamServer({
      deleteRefusal: () =>
        json(409, {
          error: {
            code: "TEAM_MANAGES_AGENTS",
            message: "The team manages agents",
            retryable: false,
            request_id: "req-1",
            details: { agent_ids: [AGENT_ID, OTHER_ID] },
          },
        }),
    });
    const { api, history } = renderAt(`/teams/${TEAM_ID}`, {
      ...server.routes,
      "GET /v1/agents": (request: Request) => {
        const ids =
          new URL(request.url).searchParams.get("ids")?.split(",") ?? [];
        // Only one of them is still readable to this caller.
        return json(200, {
          items: ids
            .filter((id) => id === AGENT_ID)
            .map((id) => agentRow({ id })),
          next_cursor: null,
        });
      },
    });
    const user = await setupUser();
    const danger = await screen.findByRole("region", { name: "위험 구역" });
    await user.click(within(danger).getByRole("button", { name: "팀 삭제" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "팀 삭제",
      }),
    );
    const alert = await screen.findByRole("alert");
    await waitFor(() =>
      expect(alert.textContent).toContain(
        "이 팀이 담당 팀인 에이전트가 있어 삭제하지 못했습니다. 아래 에이전트의 담당 팀을 먼저 바꾸세요.",
      ),
    );
    const list = within(alert).getByRole("list", {
      name: "이 팀이 담당 팀인 에이전트",
    });
    await waitFor(() =>
      expect(
        within(list)
          .getByRole("link", { name: "결제 봇" })
          .getAttribute("href"),
      ).toBe(`/agents/${AGENT_ID}`),
    );
    expect(list.textContent).toContain("그 밖에 1개");
    expect(
      api.calls
        .filter((c) => c.path === "/v1/agents")
        .map((c) => new URLSearchParams(c.search).get("ids"))
        .filter((ids) => ids !== null),
    ).toEqual([[AGENT_ID, OTHER_ID].sort().join(",")]);
    expect(server.team).not.toBeNull();
    expect(history.location.pathname).toBe(`/teams/${TEAM_ID}`);
  });

  test("담당 팀인 에이전트의 이름을 읽지 못하면 개수로 알린다", async () => {
    const server = teamServer({
      deleteRefusal: () =>
        json(409, {
          error: {
            code: "TEAM_MANAGES_AGENTS",
            message: "The team manages agents",
            retryable: false,
            request_id: "req-1",
            details: { agent_ids: [AGENT_ID] },
          },
        }),
    });
    renderAt(`/teams/${TEAM_ID}`, {
      ...server.routes,
      "GET /v1/agents": (request: Request) =>
        new URL(request.url).searchParams.has("ids")
          ? apiError(500, "INTERNAL", "boom")
          : json(200, { items: [], next_cursor: null }),
    });
    const user = await setupUser();
    const danger = await screen.findByRole("region", { name: "위험 구역" });
    await user.click(within(danger).getByRole("button", { name: "팀 삭제" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "팀 삭제",
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "이 팀이 담당 팀인 에이전트 1개가 있어 삭제하지 못했습니다. 각 에이전트의 담당 팀을 먼저 바꾸세요.",
      ),
    );
  });

  test("삭제가 거절되면 닫는 순간까지 남는 경고 토스트로 알린다", async () => {
    const server = teamServer({
      deleteRefusal: () => apiError(403, "FORBIDDEN", "Not permitted"),
    });
    renderAt(`/teams/${TEAM_ID}`, server.routes);
    const user = await setupUser();
    const danger = await screen.findByRole("region", { name: "위험 구역" });
    await user.click(within(danger).getByRole("button", { name: "팀 삭제" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "팀 삭제",
      }),
    );
    const said = await toastSaid();
    expect(said).toContain("오너만 할 수 있습니다");
    const alert = toastRegion();
    expect(alert?.getAttribute("role")).toBe("alert");
    // Explicit, so a modal opened later does not aria-hide it.
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    // Past the 8s an error nobody must act on would last.
    await new Promise((resolve) => setTimeout(resolve, 8300));
    expect(alert?.isConnected).toBe(true);
    // A later notice sits beside it instead of replacing it.
    const { dialog, name } = await openRename(user);
    await user.clear(name);
    await user.type(name, "청구팀");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() => {
      const texts = [...document.querySelectorAll("[data-slot=toast]")].map(
        (region) => region.textContent,
      );
      expect(texts).toHaveLength(2);
      expect(texts.some((s) => s?.includes("지금 이름은 청구팀"))).toBe(true);
      expect(texts.some((s) => s?.includes("오너만 할 수 있습니다"))).toBe(
        true,
      );
    });
    expect(alert?.isConnected).toBe(true);
    await user.click(screen.getByRole("button", { name: "알림 닫기" }));
    await waitFor(() => expect(alert?.isConnected).toBe(false));
    // The button left with the toast: the keyboard stays on the page.
    expect(document.activeElement === document.body).toBe(false);
    expect(document.activeElement?.closest("main") === null).toBe(false);
  }, 20000);

  test("이미 있는 이름으로 바꾸려 하면 이름 칸 옆에서 말하고 토스트는 없다", async () => {
    const server = teamServer();
    renderAt(`/teams/${TEAM_ID}`, {
      ...server.routes,
      [`PATCH /v1/teams/${TEAM_ID}`]: () =>
        apiError(409, "ALREADY_EXISTS", "A team by that name exists"),
    });
    const user = await setupUser();
    const { dialog, name } = await openRename(user);
    await user.clear(name);
    await user.type(name, "청구팀");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(name.getAttribute("aria-invalid")).toBe("true"));
    expect((await refusalNote()).textContent).toBe(
      "같은 이름의 팀이 이미 있습니다 — 다른 이름을 쓰세요.",
    );
    // The dialog stays open on the name it refused.
    expect(screen.queryByRole("dialog") === dialog).toBe(true);
    expect(toastRegion() === null).toBe(true);
    await user.type(name, "2");
    await waitFor(() => expect(name.getAttribute("aria-invalid")).toBeNull());
    // Back to the refused name, the refusal is about it again.
    await user.type(name, "{Backspace}");
    await waitFor(() => expect(name.getAttribute("aria-invalid")).toBe("true"));
    // Closed and opened again: the team's own name, no refusal left over.
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const again = await openRename(user);
    expect((again.name as HTMLInputElement).value).toBe("결제팀");
    expect(again.name.getAttribute("aria-invalid")).toBeNull();
    expect(within(again.dialog).queryByRole("alert")).toBeNull();
  });

  test("이름을 바꾸는 동안 칸과 저장이 잠겨 다시 보내지 않고, 다른 거절은 대화상자 안에서 말한다", async () => {
    const server = teamServer();
    let answer: ((response: Response) => void) | undefined;
    const { api } = renderAt(`/teams/${TEAM_ID}`, {
      ...server.routes,
      [`PATCH /v1/teams/${TEAM_ID}`]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const user = await setupUser();
    const { dialog, name } = await openRename(user);
    await user.clear(name);
    await user.type(name, "청구팀");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    const saving = await within(dialog).findByRole("button", {
      name: "저장하는 중…",
    });
    expect(saving.getAttribute("aria-disabled")).toBe("true");
    expect(name.hasAttribute("readonly")).toBe(true);
    await user.click(saving);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog") === dialog).toBe(true);
    expect(api.calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
    answer?.(apiError(403, "FORBIDDEN", "Not permitted"));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "오너만 할 수 있습니다",
      ),
    );
    expect(name.hasAttribute("readonly")).toBe(false);
    expect(toastRegion() === null).toBe(true);
  });

  describe("관리 채널", () => {
    const channelPath = `/v1/teams/${TEAM_ID}/managing-slack-channel`;
    const INVALID =
      "찾은 공개 채널이 없고, 채널 ID나 채널 링크도 아닙니다. 비공개 채널은 이름으로 찾을 수 없으니 ID나 링크를 붙여 넣으세요.";
    const NO_APP =
      "이 워크스페이스에 설치된 Slack 앱이 없어 이름으로 찾을 수 없습니다. 채널 ID나 채널 링크를 붙여 넣으세요.";
    const SEARCH_HINT = "공개 채널은 이름 일부를 입력해 찾아 고릅니다.";
    const PASTE_HINT =
      "채널 ID(C나 G로 시작)나 채널 링크를 붙여 넣어도 정할 수 있고, 비공개 채널은 이렇게만 정할 수 있습니다. Slack에서 채널 이름을 오른쪽 클릭해 [링크 복사]를 누르면 얻습니다.";
    /** Opens the row's [변경] and returns the dialog's channel box. */
    const field = async () => {
      (await screen.findByRole("button", { name: "관리 채널 바꾸기" })).click();
      return within(
        await screen.findByRole("dialog", { name: "관리 채널 바꾸기" }),
      ).getByRole("textbox", { name: "Slack 채널" });
    };
    const closed = () =>
      waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const puts = (api: { calls: { method: string; path: string }[] }) =>
      api.calls.filter((c) => c.method === "PUT" && c.path === channelPath);
    const saveButton = (input: HTMLElement) =>
      within(input.closest("form") as HTMLElement).getByRole("button", {
        name: "저장",
      });

    test("관리자는 채널 ID나 링크로 정하고, 이름이나 DM은 보내지 않고, 칸을 비워 저장하면 뗀다", async () => {
      const server = teamServer();
      const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
      const user = await setupUser();
      const input = await field();
      expect(screen.getByText("정하지 않음")).toBeDefined();
      for (const wrong of ["general", "D0123ABCD", "C01"]) {
        await user.clear(input);
        await user.type(input, wrong);
        await user.click(saveButton(input));
        await waitFor(() =>
          expect(input.getAttribute("aria-invalid")).toBe("true"),
        );
        expect((await refusalNote()).textContent).toBe(INVALID);
        // The error text is tied to the input it is about.
        const described = input.getAttribute("aria-describedby")?.split(" ");
        expect(
          described?.map((id) => document.getElementById(id)?.textContent),
        ).toContain(INVALID);
      }
      expect(puts(api)).toHaveLength(0);
      await user.clear(input);
      await user.type(input, "https://acme.slack.com/archives/C0123ABCD");
      await user.click(saveButton(input));
      await waitFor(() => expect(puts(api)).toHaveLength(1));
      expect(puts(api)[0]).toMatchObject({ body: { channel_id: "C0123ABCD" } });
      expect(
        await screen.findByText("이름을 확인하지 못한 채널"),
      ).toBeDefined();
      expect(
        await screen.findByText(
          "관리 채널을 정했습니다: 이름을 확인하지 못한 채널",
        ),
      ).toBeDefined();
      await closed();
      const again = await field();
      await user.clear(again);
      await user.click(saveButton(again));
      await waitFor(() => expect(puts(api)).toHaveLength(2));
      expect(puts(api)[1]).toMatchObject({ body: { channel_id: null } });
      expect(await screen.findByText("정하지 않음")).toBeDefined();
      expect(server.team?.managing_slack_channel_id).toBeNull();
    });

    test("설치된 Slack 앱이 있으면 공개 채널을 이름으로 찾아 골라 저장하고, 찾는 것이 없으면 저장하지 않는다", async () => {
      const server = teamServer({
        publicChannels: { C0PAY0001: "payments", C0PAY0002: "payments-alerts" },
      });
      const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
      const user = await setupUser();
      const input = await field();
      await user.type(input, "pay");
      const results = await screen.findByRole("list", {
        name: "찾은 공개 채널",
      });
      expect(
        within(results)
          .getAllByRole("button")
          .map((b) => b.textContent),
      ).toEqual(["#payments", "#payments-alerts"]);
      // An unpicked name names no channel yet: a save refuses it.
      await user.click(saveButton(input));
      expect(puts(api)).toHaveLength(0);
      await user.click(
        within(results).getByRole("button", { name: "#payments-alerts" }),
      );
      expect((input as HTMLInputElement).value).toBe("#payments-alerts");
      await user.click(saveButton(input));
      await waitFor(() => expect(puts(api)).toHaveLength(1));
      expect(puts(api)[0]).toMatchObject({ body: { channel_id: "C0PAY0002" } });
      expect(await screen.findByText("#payments-alerts")).toBeDefined();
      await closed();
      // Nothing matches: say so, and keep the paste as the way in.
      const again = await field();
      await user.clear(again);
      await user.type(again, "nowhere");
      expect(await screen.findByText(INVALID)).toBeDefined();
      expect(screen.queryByRole("list", { name: "찾은 공개 채널" })).toBeNull();
      await user.click(saveButton(again));
      expect(puts(api)).toHaveLength(1);
    });

    test("설치된 Slack 앱이 있으면 입력 칸은 공개 채널 찾기 안내로 설명된다", async () => {
      const server = teamServer({
        publicChannels: { C0PAY0001: "payments" },
      });
      renderAt(`/teams/${TEAM_ID}`, server.routes);
      const user = await setupUser();
      const input = await field();
      const described = () =>
        (input.getAttribute("aria-describedby") ?? "")
          .split(" ")
          .map((id) => document.getElementById(id)?.textContent);
      expect(described()).toContain(SEARCH_HINT);
      await user.type(input, "pay");
      await screen.findByRole("list", { name: "찾은 공개 채널" });
      expect(described()).toContain(SEARCH_HINT);
      expect(described()).not.toContain(NO_APP);
    });

    // The DOM test has no layout engine, so a 390px overflow cannot be
    // measured here. A channel name runs to 80 characters; what keeps one in
    // the button is the truncating span, and the title keeps the whole name.
    test("80자까지 되는 긴 채널 이름은 결과 단추 안에서 한 줄로 줄이고 전체 이름은 title에 남긴다", async () => {
      const LONG = `deploy-${"x".repeat(73)}`;
      expect(LONG).toHaveLength(80);
      const server = teamServer({
        publicChannels: { C0LONG001: LONG, C0DEP0001: "deploy" },
      });
      renderAt(`/teams/${TEAM_ID}`, server.routes);
      const user = await setupUser();
      await user.type(await field(), "dep");
      const results = await screen.findByRole("list", {
        name: "찾은 공개 채널",
      });
      const buttons = within(results).getAllByRole("button");
      expect(buttons.map((b) => b.title)).toEqual([`#${LONG}`, "#deploy"]);
      for (const button of buttons) {
        const text = button.querySelector("span");
        expect(text?.textContent).toBe(button.title);
        expect(text?.className.split(" ")).toEqual(
          expect.arrayContaining(["min-w-0", "truncate"]),
        );
      }
    });

    test("설치된 Slack 앱이 없으면 찾기 대신 ID나 링크를 붙여 넣으라고 알린다", async () => {
      const server = teamServer();
      const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
      const user = await setupUser();
      const input = await field();
      // Before anything is asked the search guidance is there; the paste
      // guidance always is.
      expect(screen.getByText(SEARCH_HINT)).toBeDefined();
      expect(screen.getByText(PASTE_HINT)).toBeDefined();
      await user.type(input, "payments");
      expect(await screen.findByText(NO_APP)).toBeDefined();
      // With no app there is nothing to search: only the paste guidance
      // stays, and the input is described by the no-app note.
      expect(screen.queryByText(SEARCH_HINT)).toBeNull();
      expect(screen.getByText(PASTE_HINT)).toBeDefined();
      expect(input.getAttribute("aria-describedby")).toBe(
        screen.getByText(NO_APP).id,
      );
      expect(screen.queryByText(INVALID)).toBeNull();
      expect(screen.queryByRole("list", { name: "찾은 공개 채널" })).toBeNull();
      await user.clear(input);
      await user.type(input, "C0123ABCD");
      await user.click(saveButton(input));
      await waitFor(() => expect(puts(api)).toHaveLength(1));
      expect(puts(api)[0]).toMatchObject({ body: { channel_id: "C0123ABCD" } });
    });

    test("바꾸지 않고 저장하면 보내지 않고 닫는다", async () => {
      const server = teamServer();
      const { api } = renderAt(`/teams/${TEAM_ID}`, server.routes);
      const user = await setupUser();
      await user.click(saveButton(await field()));
      await closed();
      expect(puts(api)).toHaveLength(0);
    });

    test("속한 팀의 사람은 관리 권한이 없어도 채널을 바꿀 수 있고 담당 에이전트를 본다", async () => {
      const held = {
        id: TEAM_ID,
        workspace_id: WORKSPACE_ID,
        name: "결제팀",
        created_by: USER_ID,
        created_at: AT,
        revision: 1,
        member_count: 1,
        managing_slack_channel_id: "C0TEAM000",
      };
      const inside: TeamDetail = {
        ...held,
        actions: ["team.channel.manage"],
        members: [
          {
            user_id: USER_ID,
            email: owner.email,
            display_name: "Owner",
            role: "member",
            added_by: USER_ID,
            added_at: AT,
            disabled_at: null,
          },
        ],
      };
      const routes = (detail: TeamDetail) => ({
        "GET /v1/auth/me": () => json(200, memberMe()),
        [`GET /v1/teams/${TEAM_ID}`]: () => json(200, detail),
        "GET /v1/agents": () =>
          json(200, { items: [agentRow({})], next_cursor: null }),
      });
      renderAt(`/teams/${TEAM_ID}`, routes(inside));
      expect(await screen.findByText("C0TEAM000")).toBeDefined();
      expect(
        await screen.findByRole("link", { name: "결제 봇" }),
      ).toBeDefined();
      expect(((await field()) as HTMLInputElement).value).toBe("C0TEAM000");
      expect(screen.getByRole("button", { name: "저장" })).toBeDefined();
    });

    for (const [what, told, shown] of [
      [
        "공개 채널",
        {
          managing_slack_channel_id: "C0TEAM000",
          managing_slack_channel: { name: "ops", is_private: false },
        },
        "#ops",
      ],
      [
        "들어가 있는 비공개 채널",
        {
          managing_slack_channel_id: "C0TEAM000",
          managing_slack_channel: { name: "deals", is_private: true },
        },
        "#deals",
      ],
      [
        "볼 수 없는 비공개 채널",
        { managing_slack_channel: { name: null, is_private: true } },
        "비공개 채널",
      ],
      [
        "Slack이 알려 주지 않은 채널",
        { managing_slack_channel: { name: null, is_private: null } },
        "이름을 확인하지 못한 채널",
      ],
    ] as const) {
      test(`${what}은 이름이나 볼 수 있는 만큼으로 보이고, 고치지 않고 저장하면 그대로다`, async () => {
        const server = teamServer();
        const { api } = renderAt(`/teams/${TEAM_ID}`, {
          ...server.routes,
          [`GET /v1/teams/${TEAM_ID}`]: () =>
            json(200, { ...server.team, ...told }),
        });
        const user = await setupUser();
        expect(await screen.findByText(`${shown}`)).toBeDefined();
        const input = await field();
        expect((input as HTMLInputElement).value).toBe(shown);
        expect(document.body.textContent).not.toContain("C0TEAM000");
        await user.click(saveButton(input));
        await closed();
        expect(puts(api)).toHaveLength(0);
        expect(
          api.calls.filter((call) => call.path.endsWith("/slack-channels")),
        ).toEqual([]);
      });
    }

    test("속하지 않은 멤버에게는 바꾸는 단추 없이 정한 채널만 보인다", async () => {
      const outside: TeamDetail = {
        id: TEAM_ID,
        workspace_id: WORKSPACE_ID,
        name: "결제팀",
        created_by: USER_ID,
        created_at: AT,
        revision: 1,
        member_count: 1,
        managing_slack_channel_id: "C0TEAM000",
        members: [
          {
            user_id: MATE_ID,
            email: mate.email,
            display_name: mate.display_name,
            role: "member",
            added_by: USER_ID,
            added_at: AT,
            disabled_at: null,
          },
        ],
      };
      renderAt(`/teams/${TEAM_ID}`, {
        "GET /v1/auth/me": () => json(200, memberMe()),
        [`GET /v1/teams/${TEAM_ID}`]: () => json(200, outside),
      });
      expect(await screen.findByText("C0TEAM000")).toBeDefined();
      expect(
        screen.queryByRole("button", { name: "관리 채널 바꾸기" }),
      ).toBeNull();
    });

    test("저장이 거절되면 창 안에서 까닭을 알리고 적은 것과 지금 채널은 그대로다", async () => {
      const server = teamServer();
      renderAt(`/teams/${TEAM_ID}`, {
        ...server.routes,
        [`PUT ${channelPath}`]: () => apiError(403, "FORBIDDEN", "no"),
      });
      const user = await setupUser();
      const input = await field();
      await user.type(input, "C0123ABCD");
      await user.click(saveButton(input));
      expect((await refusalNote()).textContent).toContain(
        "오너만 할 수 있습니다",
      );
      expect((input as HTMLInputElement).value).toBe("C0123ABCD");
      expect(screen.getByText("정하지 않음")).toBeDefined();
    });
  });
});

const admins = (over: Partial<AgentAdminsHeld> = {}): AgentAdminsHeld => ({
  users: [
    {
      user_id: MATE_ID,
      email: "mate@example.com",
      display_name: "Mate",
      created_by: USER_ID,
      created_at: AT,
    },
  ],
  teams: [],
  ...over,
});
/** In the owners' table: the overview, mounted beside it, names them too. */
const adminNamed = async (name: string) =>
  within(
    await screen.findByRole("table", { name: "에이전트 관리자" }),
  ).findByText(name);

// A second owner, so the row under test may be removed.
const PAYMENTS_ADMIN = {
  team_id: TEAM_ID,
  name: "결제팀",
  manager_names: [],
  created_by: USER_ID,
  created_at: AT,
};

describe("에이전트 관리자", () => {
  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    expect(
      agentManagersViewSchema.safeParse(managersOf(admins())).success,
    ).toBe(true);
    expect(
      agentAdditionalTeamsViewSchema.safeParse(additionalTeamsOf(admins()))
        .success,
    ).toBe(true);
  });

  test("관리자 표는 담당 팀, 추가한 팀, 개별 지정한 사람으로 나누고 사람마다 어느 팀 때문인지 적는다", async () => {
    renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      ...teamServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () =>
        admins({
          managing_team: {
            team_id: MANAGING_TEAM_ID,
            name: "재무",
            manager_names: ["이민호", null],
          },
          teams: [
            { ...PAYMENTS_ADMIN, manager_names: ["정서윤"] },
            {
              ...PAYMENTS_ADMIN,
              team_id: DANA_ID,
              name: "정산팀",
              manager_names: [],
            },
          ],
        }),
      ),
    });
    await adminNamed("Mate");
    const rows = within(
      screen.getByRole("table", { name: "에이전트 관리자" }),
    ).getAllByRole("row");
    // The first cell says how as well, for a phone that hides the second.
    expect(
      rows
        .slice(1)
        .map(
          (row) =>
            row.querySelector("td")?.textContent ??
            `# ${row.querySelector("th")?.textContent}`,
        ),
    ).toEqual([
      "# 담당 팀",
      "민호이민호재무의 팀 관리자",
      "이없이름 없는 멤버재무의 팀 관리자",
      "# 추가한 팀",
      "제팀결제팀팀팀 관리자 1명",
      "서윤정서윤결제팀의 팀 관리자",
      "산팀정산팀팀팀 관리자 0명",
      "# 개별 지정",
      "MAMatemate@example.com개별 지정 · mate@example.com",
    ]);
    // Only the team no one active is in is warned about.
    expect(
      screen
        .getAllByText(/팀에 활성 팀 관리자가 없습니다/)
        .map((warning) => warning.textContent?.split(" ")[0]),
    ).toEqual(["정산팀"]);
  });

  test("member인 에이전트 관리자는 팀을 붙이지 못하고 그 이유를 듣는다. 이미 붙은 팀은 뗄 수 있다 (94S-837)", async () => {
    const { api } = renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      ...teamServer().routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET /v1/agents/${AGENT_ID}/manager-candidates`]: () =>
        json(200, {
          items: [{ user_id: DANA_ID, display_name: "Dana" }],
          next_cursor: null,
        }),
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () =>
        admins({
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
              team_id: TEAM_ID,
              name: "결제팀",
              manager_names: [],
              created_by: USER_ID,
              created_at: AT,
            },
          ],
        }),
      ),
    });
    const picker = await openAdminPicker();
    // No team list is read for someone who cannot name a team, and the
    // picker says what it offers instead.
    expect(api.calls.some((c) => c.path === "/v1/teams")).toBe(false);
    expect(api.calls.some((c) => c.path === "/v1/members")).toBe(false);
    expect(picker.disabled).toBe(false);
    expect(
      document.getElementById(picker.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe(PEOPLE_ONLY_HINT);
    expect(
      await screen.findByRole("button", {
        name: "관리자에서 빼기: 결제팀",
      }),
    ).toBeDefined();
  });

  /** The people an agent's manager is offered, as the server names them. */
  const candidates =
    (...items: { user_id: string; display_name: string | null }[]) =>
    (request: Request) => {
      const q = new URL(request.url).searchParams.get("q")?.toLowerCase();
      return json(200, {
        items: items.filter(
          (one) => !q || one.display_name?.toLowerCase().includes(q),
        ),
        next_cursor: null,
      });
    };

  test("member인 에이전트 관리자는 워크스페이스의 사람을 이름으로 골라 관리자로 붙이고, 메일 주소와 멤버 목록은 받지 않는다", async () => {
    let current = admins();
    const { api } = renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET /v1/agents/${AGENT_ID}/manager-candidates`]: candidates(
        // Mate manages it already.
        { user_id: MATE_ID, display_name: "Mate" },
        { user_id: DANA_ID, display_name: "Dana" },
        { user_id: GONE_ID, display_name: null },
      ),
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () => current),
      [`POST /v1/agents/${AGENT_ID}/managers`]: async (request: Request) => {
        const body = (await request.json()) as { user_id: string };
        current = admins({
          users: [
            ...current.users,
            {
              user_id: body.user_id,
              display_name: "Dana",
              created_by: USER_ID,
              created_at: AT,
            },
          ],
        });
        return json(200, { ...managersOf(current), receipt_id: RECEIPT_ID });
      },
    });
    const picker = await openAdminPicker();
    expect(picker.placeholder).toBe("이름으로 찾기");
    const user = await setupUser();
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(optionTexts()).toEqual(["Dana", "이름 없는 멤버"]),
    );
    await user.type(picker, "dan");
    await waitFor(() => expect(optionTexts()).toEqual(["Dana"]), {
      timeout: 3000,
    });
    await user.keyboard("{ArrowDown}{Enter}");
    expect(await toastSaid()).toBe("관리자로 추가했습니다: Dana");
    expect(
      api.calls.find((c) => c.method === "POST" && c.path.endsWith("/managers"))
        ?.body,
    ).toEqual({ user_id: DANA_ID });
    expect(
      api.calls.some((c) => c.path === "/v1/members" || c.path === "/v1/teams"),
    ).toBe(false);
  });

  test("member인 에이전트 관리자에게 고를 사람이 남지 않으면 그렇게 알리고, 읽지 못했으면 남지 않았다고 하지 않는다", async () => {
    const NONE =
      "추가할 수 있는 사람이나 팀이 없습니다. 활성 멤버와 팀이 모두 이미 관리자입니다.";
    const show = (read: (request: Request) => Response) =>
      renderAt(`/agents/${AGENT_ID}?tab=admins`, {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, memberMe()),
        [`GET /v1/agents/${AGENT_ID}/manager-candidates`]: read,
        ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () => admins()),
      });
    show(candidates({ user_id: MATE_ID, display_name: "Mate" }));
    await openAdminPicker();
    await waitFor(() =>
      expect(screen.queryAllByText(NONE).length).toBeGreaterThan(0),
    );
    cleanup();
    show(() => apiError(500, "INTERNAL", "boom"));
    const picker = await openAdminPicker();
    const hint = () =>
      document.getElementById(picker.getAttribute("aria-describedby") ?? "")
        ?.textContent;
    await waitFor(() => expect(hint()).not.toBe(PEOPLE_ONLY_HINT));
    expect(screen.queryAllByText(NONE)).toHaveLength(0);
  });

  test("관리자 추가를 누르면 그때 멤버를 읽고, 칸에 포커스가 간다", async () => {
    const { api } = renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      ...teamServer().routes,
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () => admins()),
    });
    await screen.findByRole("button", { name: "관리자 추가" });
    const memberReads = () =>
      api.calls.filter((c) => c.path === "/v1/members").length;
    expect(memberReads()).toBe(0);
    const picker = await openAdminPicker();
    expect(picker.placeholder).toBe("이름·이메일·팀 이름으로 찾기");
    await waitFor(() => expect(memberReads()).toBe(1));
    const user = await setupUser();
    await user.keyboard("{ArrowDown}");
    // Owner and the team; Mate already administers it.
    await waitFor(() =>
      expect(optionTexts()).toEqual(["Ownerowner@example.com", "결제팀팀"]),
    );
  });

  test("더 고를 사람·팀이 없으면 칸을 끄지 않고 포커스를 둔 채 이유를 보인다", async () => {
    let answer: () => void = () => {};
    const ask = () =>
      new Promise<void>((resolve) => {
        answer = resolve;
      });
    let asked = ask();
    let teamItems: object[] = [];
    const everyone = admins({
      users: [owner, mate].map((member) => ({
        user_id: member.user_id,
        email: member.email,
        display_name: member.display_name,
        created_by: USER_ID,
        created_at: AT,
      })),
    });
    const { api, services } = renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      ...teamServer().routes,
      "GET /v1/teams": async () => {
        await asked;
        return json(200, { items: teamItems, next_cursor: null });
      },
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () => everyone),
    });
    const picker = await openAdminPicker();
    const reasonShown = () =>
      document.getElementById(picker.getAttribute("aria-describedby") ?? "")
        ?.textContent ?? "";
    act(() => picker.focus());
    await waitFor(() =>
      expect(api.calls.some((c) => c.path === "/v1/members")).toBe(true),
    );
    // Teams are still on their way, so nothing is known to be left out yet.
    expect(picker.disabled).toBe(false);
    expect(picker.getAttribute("aria-describedby")).toBeNull();

    act(() => answer());
    const reason = "추가할 수 있는 사람이나 팀이 없습니다.";
    await waitFor(() => expect(reasonShown()).toContain(reason));
    expect(picker.disabled).toBe(false);
    expect(document.activeElement === picker).toBe(true);

    // A team made since is on its way back: the old empty list says nothing.
    asked = ask();
    teamItems = [
      {
        id: TEAM_ID,
        workspace_id: WORKSPACE_ID,
        name: "결제팀",
        member_count: 0,
        created_by: USER_ID,
        created_at: AT,
        revision: 1,
      },
    ];
    act(() => {
      void services.queryClient.invalidateQueries({
        queryKey: keys.teams,
      });
    });
    await waitFor(() =>
      expect(api.calls.filter((c) => c.path === "/v1/teams").length).toBe(2),
    );
    expect(reasonShown()).not.toContain(reason);
    act(() => answer());
    const user = await setupUser();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(optionTexts()).toEqual(["결제팀팀"]));
    expect(reasonShown()).not.toContain(reason);
  });

  test("사람·팀 검색이 둘 다 실패해도 칸은 고칠 수 있고, 서버가 받는 길이까지만 받는다", async () => {
    const { api } = renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      ...teamServer().routes,
      "GET /v1/members": () => apiError(500, "INTERNAL", "boom"),
      "GET /v1/teams": () => apiError(500, "INTERNAL", "boom"),
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () => admins()),
    });
    const picker = await openAdminPicker();
    expect(picker.maxLength).toBe(200);
    act(() => picker.focus());
    await waitFor(() =>
      expect(api.calls.some((c) => c.path === "/v1/teams")).toBe(true),
    );
    // Both lists failed: the reason is said under the picker, which stays
    // open for typing.
    await waitFor(() =>
      expect(picker.getAttribute("aria-describedby")).not.toBeNull(),
    );
    // The id must resolve to a real element: a dangling aria-describedby reads
    // as `undefined`, which a bare `.not.toBe("")` would let through.
    const hintText = document.getElementById(
      picker.getAttribute("aria-describedby") ?? "",
    )?.textContent;
    expect(hintText?.length ?? 0).toBeGreaterThan(0);
    expect(picker.disabled).toBe(false);
    const user = await setupUser();
    await user.type(picker, "a");
    await waitFor(
      () =>
        expect(
          api.calls.some(
            (c) => c.path === "/v1/members" && c.search === "?q=a",
          ),
        ).toBe(true),
      { timeout: 3000 },
    );
  });

  test("관리자 없는 에이전트에 관리자를 추가하면 상세 경고가 바로 사라진다", async () => {
    const server = agentServer({ ownerlessSince: AT });
    let named = false;
    let current = admins({ users: [] });
    renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...server.routes,
      ...teamServer().routes,
      [`GET /v1/agents/${AGENT_ID}`]: () => {
        const detail = server.detail();
        return json(
          200,
          named
            ? {
                ...detail,
                agent: {
                  ...detail.agent,
                  without_manager: false,
                  without_manager_since: null,
                },
              }
            : detail,
        );
      },
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () => current),
      [`POST /v1/agents/${AGENT_ID}/additional-teams`]: async (
        request: Request,
      ) => {
        const body = (await request.json()) as { team_id?: string };
        named = true;
        current = admins({
          users: [],
          teams: [
            {
              team_id: body.team_id ?? "",
              name: "결제팀",
              manager_names: [],
              created_by: USER_ID,
              created_at: AT,
            },
          ],
        });
        return json(200, {
          ...additionalTeamsOf(current),
          receipt_id: RECEIPT_ID,
        });
      },
    });
    expect(
      await screen.findByText("이 에이전트를 관리할 사람이 없습니다"),
    ).toBeDefined();
    const user = await setupUser();
    const picker = await openAdminPicker();
    await pick(user, picker, "결제");
    expect(await toastSaid()).toBe("관리자로 추가했습니다: 결제팀");
    await waitFor(() =>
      expect(
        screen.queryByText("이 에이전트를 관리할 사람이 없습니다"),
      ).toBeNull(),
    );
  });

  test("관리자를 추가하는 동안 칸이 잠겨, 그사이 고른 사람이 말없이 사라지지 않는다", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let current = admins();
    const { api } = renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      ...teamServer().routes,
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () => current),
      [`POST /v1/agents/${AGENT_ID}/additional-teams`]: async (
        request: Request,
      ) => {
        const body = (await request.json()) as { team_id?: string };
        await gate;
        current = admins({
          teams: [
            {
              team_id: body.team_id ?? "",
              name: "결제팀",
              manager_names: [],
              created_by: USER_ID,
              created_at: AT,
            },
          ],
        });
        return json(200, {
          ...additionalTeamsOf(current),
          receipt_id: RECEIPT_ID,
        });
      },
    });
    const user = await setupUser();
    const picker = await openAdminPicker();
    await pick(user, picker, "결제");
    // The request is held: the picker clears its query on select, so an open
    // picker here would swallow a second choice with nothing left to retry.
    await waitFor(() => expect(picker.disabled).toBe(true));
    // happy-dom keeps focus on a disabled input; a browser drops it to <body>.
    act(() => {
      const sink = document.createElement("button");
      document.body.append(sink);
      sink.focus();
      sink.remove();
    });
    expect(document.activeElement === picker).toBe(false);
    expect(document.activeElement === document.body).toBe(true);
    expect(
      api.calls.filter(
        (c) => c.method === "POST" && c.path.endsWith("/additional-teams"),
      ),
    ).toHaveLength(1);

    act(() => release());
    expect(await toastSaid()).toBe("관리자로 추가했습니다: 결제팀");
    await waitFor(() => expect(picker.disabled).toBe(false));
    // The lock dropped focus to the page; it comes back so the next owner can
    // be typed at once.
    await waitFor(() => expect(document.activeElement === picker).toBe(true));
  });

  test("owner는 사람·팀을 지정하고 해제한다", async () => {
    const agentsApi = agentServer();
    const teams = teamServer();
    let current = admins();
    const { api, services } = renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentsApi.routes,
      ...teams.routes,
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () => current),
      [`POST /v1/agents/${AGENT_ID}/additional-teams`]: async (
        request: Request,
      ) => {
        const body = (await request.json()) as { team_id?: string };
        current = admins({
          teams: [
            {
              team_id: body.team_id ?? "",
              name: "결제팀",
              manager_names: [],
              created_by: USER_ID,
              created_at: AT,
            },
          ],
        });
        return json(200, {
          ...additionalTeamsOf(current),
          receipt_id: RECEIPT_ID,
        });
      },
      [`DELETE /v1/agents/${AGENT_ID}/managers/${MATE_ID}`]: () => {
        current = { ...current, users: [] };
        return json(200, { ...managersOf(current), receipt_id: RECEIPT_ID });
      },
    });
    const user = await setupUser();
    expect((await adminNamed("Mate")).closest("tr")?.textContent).toContain(
      "mate@example.com",
    );
    // The list's summaries name the owners, so a change marks them stale.
    const summary = keys.agentSummaries([AGENT_ID]);
    services.queryClient.setQueryData(summary, {});
    const picker = await openAdminPicker();
    // There is no add button: choosing from the results adds at once.
    expect(screen.queryByRole("button", { name: "관리자로 추가" })).toBeNull();
    // People and teams are searched on the server together.
    await pick(user, picker, "결제");
    expect(
      api.calls
        .filter((c) => c.path === "/v1/members" || c.path === "/v1/teams")
        .map((c) => `${c.path}${decodeURIComponent(c.search)}`),
    ).toEqual(
      expect.arrayContaining(["/v1/members?q=결제", "/v1/teams?q=결제"]),
    );
    expect(await toastSaid()).toBe("관리자로 추가했습니다: 결제팀");
    await waitFor(() => expect(picker.value).toBe(""));
    expect(
      api.calls.find(
        (c) => c.method === "POST" && c.path.endsWith("/additional-teams"),
      )?.body,
    ).toEqual({ team_id: TEAM_ID });
    await waitFor(() =>
      expect(services.queryClient.getQueryState(summary)?.isInvalidated).toBe(
        true,
      ),
    );

    await user.click(
      screen.getByRole("button", { name: "관리자에서 빼기: Mate" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("다시 관리자로 추가하면 돌아옵니다");
    expect(dialog.textContent).not.toContain("나 자신을 빼면");
    await user.click(within(dialog).getByRole("button", { name: "빼기" }));
    await waitFor(() =>
      expect(toastRegion()?.textContent).toBe("관리자에서 뺐습니다: Mate"),
    );
    expect(
      screen.queryByRole("button", { name: "관리자에서 빼기: Mate" }),
    ).toBeNull();
  });

  test("관리자 추가가 거절되면 목록은 그대로이고, 사유가 남고, 토스트 없이 칸이 풀린다", async () => {
    const refusal = "대상을 찾을 수 없습니다 — 목록에서 다시 여세요.";
    const { api } = renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      ...teamServer().routes,
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () => admins()),
      [`POST /v1/agents/${AGENT_ID}/additional-teams`]: () =>
        apiError(404, "NOT_FOUND", "gone"),
    });
    const user = await setupUser();
    const picker = await openAdminPicker();
    await adminNamed("Mate");
    await pick(user, picker, "결제");
    expect((await refusalNote()).textContent).toBe(refusal);
    await waitFor(() => expect(picker.disabled).toBe(false));
    // Nothing was added, nothing is announced as done.
    // 결제팀 also names the team page, so look for its manager row. `=== null`,
    // not toBeNull: bun's toBeNull on a present element passes after ~50s.
    expect(
      screen.queryByRole("button", { name: "관리자에서 빼기: 결제팀" }) ===
        null,
    ).toBe(true);
    await adminNamed("Mate");
    // A toast region mounts as soon as one is raised and is filled later, so
    // its absence is the check; reading its text would pass before the fill.
    expect(toastRegion() === null).toBe(true);
    expect(
      api.calls.filter(
        (c) => c.method === "POST" && c.path.endsWith("/additional-teams"),
      ),
    ).toHaveLength(1);
  });

  test("관리자 빼기가 거절되면 그 사람은 목록에 남고, 창이 닫혀도 사유가 남는다", async () => {
    const refusal = "대상을 찾을 수 없습니다 — 목록에서 다시 여세요.";
    renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      ...teamServer().routes,
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () =>
        admins({ teams: [PAYMENTS_ADMIN] }),
      ),
      [`DELETE /v1/agents/${AGENT_ID}/managers/${MATE_ID}`]: () =>
        apiError(404, "NOT_FOUND", "gone"),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "관리자에서 빼기: Mate" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "빼기" }));
    // The dialog and its button are gone and the row stays: the server did
    // not remove them.
    expect(await toastSaid()).toBe(refusal);
    expect(toastRegion()?.getAttribute("data-tone")).toBe("error");
    expect(screen.queryByRole("dialog") === null).toBe(true);
    expect(
      screen.getByRole("button", { name: "관리자에서 빼기: Mate" }),
    ).toBeDefined();
  });

  test("에이전트 관리자인 멤버가 자기 자신을 빼면 관리 권한을 잃는다고 경고하고, 취소하면 보내지 않는다", async () => {
    const agentsApi = agentServer();
    const agent = agentsApi.detail().agent;
    const self = {
      user_id: USER_ID,
      email: "owner@example.com",
      display_name: "Owner",
      created_by: USER_ID,
      created_at: AT,
    };
    const { api } = renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentsApi.routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/assigned-agents": () => assignedAgents([agent]),
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () =>
        admins({ users: [self], teams: [PAYMENTS_ADMIN] }),
      ),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", {
        name: "관리자에서 빼기: Owner",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("나 자신을 빼면 관리 권한을 잃습니다");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  test("모든 에이전트를 관리하는 소유자가 자기 자신을 빼도 권한을 잃는다고 하지 않는다", async () => {
    renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () => ({
        users: [
          {
            user_id: USER_ID,
            email: "owner@example.com",
            display_name: "Owner",
            created_by: USER_ID,
            created_at: AT,
          },
        ],
        teams: [PAYMENTS_ADMIN],
      })),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", {
        name: "관리자에서 빼기: Owner",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).not.toContain("나 자신을 빼면");
  });

  test("관리자 행이 하나뿐이어도 뺄 수 있다: 담당 팀의 사람이 관리자로 남는다", async () => {
    renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      ...teamServer().routes,
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () => admins()),
    });
    const remove = (await screen.findByRole("button", {
      name: "관리자에서 빼기: Mate",
    })) as HTMLButtonElement;
    expect(remove.disabled).toBe(false);
    expect(remove.getAttribute("aria-describedby")).toBeNull();
  });

  test("둘이면 둘 다 뺄 수 있고 안내가 없다", async () => {
    renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      ...teamServer().routes,
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () =>
        admins({ teams: [PAYMENTS_ADMIN] }),
      ),
    });
    for (const name of ["Mate", "결제팀"]) {
      const remove = (await screen.findByRole("button", {
        name: `관리자에서 빼기: ${name}`,
      })) as HTMLButtonElement;
      expect(remove.disabled).toBe(false);
      expect(remove.getAttribute("aria-describedby")).toBeNull();
    }
  });

  test("서버가 관리자가 남지 않는다(409 LAST_AGENT_MANAGER)고 거절하면 그 이유를 보이고 목록을 다시 읽는다", async () => {
    // The team leaves elsewhere after the first read.
    let reads = 0;
    renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      ...teamServer().routes,
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () =>
        reads++ < 2 ? admins({ teams: [PAYMENTS_ADMIN] }) : admins(),
      ),
      [`DELETE /v1/agents/${AGENT_ID}/managers/${MATE_ID}`]: () =>
        apiError(409, "LAST_AGENT_MANAGER", "last owner"),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "관리자에서 빼기: Mate" }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "빼기" }));
    expect(
      await screen.findByText(
        "이 변경으로 관리자가 없는 에이전트가 생깁니다 — 담당 팀에 활성 팀 관리자를 먼저 두세요.",
      ),
    ).toBeDefined();
    // The list is read again, as it stands after the other change.
    await waitFor(() => expect(reads).toBeGreaterThan(2));
  });

  test("관리 목록 상한은 서버의 상한과 같다", () => {
    expect(ADMINISTERED_LIST_LIMIT).toBe(TEAM_LIST_LIMIT);
  });

  test("관리자 목록이 길어도 관리 여부는 이 에이전트의 관리자 목록으로 정한다", async () => {
    const agentsApi = agentServer();
    const agent = agentsApi.detail().agent;
    const others = Array.from({ length: TEAM_LIST_LIMIT }, () => ({
      ...agent,
      id: crypto.randomUUID(),
    }));
    renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentsApi.routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/assigned-agents": () => assignedAgents(others),
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () =>
        admins({
          users: [
            ...admins().users,
            {
              user_id: USER_ID,
              email: "owner@example.com",
              display_name: "Owner",
              created_by: USER_ID,
              created_at: AT,
            },
          ],
        }),
      ),
    });
    expect(
      await screen.findByRole("button", { name: "관리자에서 빼기: Mate" }),
    ).toBeDefined();
  });

  test("관리 여부를 묻지 못하면 목록만 읽고 권한 문구는 없다", async () => {
    renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      // An API from before it said what the viewer may do.
      [`GET /v1/agents/${AGENT_ID}`]: () =>
        json(200, { ...agentServer().detail(), actions: undefined }),
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () => admins()),
    });
    await adminNamed("Mate");
    expect(
      screen.queryByRole("button", { name: "관리자에서 빼기: Mate" }),
    ).toBeNull();
    expect(
      screen.queryByText(
        "에이전트 관리자와 오너만 할 수 있습니다. 지금 역할: 멤버.",
      ),
    ).toBeNull();
  });

  test("관리자 목록이 실패하면 권한 문구가 아니라 실패를 보인다", async () => {
    renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () =>
        apiError(503, "BACKEND_UNAVAILABLE", "Backend unavailable"),
      ),
    });
    await agentMenu(screen).ready();
    const people = document.getElementById("acc-admins") as HTMLElement;
    const alert = await within(people).findByRole("alert");
    expect(alert.textContent).toContain(
      "서버가 응답하지 않습니다 — 잠시 뒤 다시 시도하세요.",
    );
    expect(
      within(alert).getByRole("button", { name: "다시 시도" }),
    ).toBeTruthy();
  });

  test("관리하지 않는 담당 팀의 사람은 관리자 목록을 읽기만 한다", async () => {
    const { api } = renderAt(`/agents/${AGENT_ID}?tab=admins`, {
      ...agentServer({ actions: [] }).routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      ...agentAdminReads(`/v1/agents/${AGENT_ID}`, () => admins()),
    });
    await adminNamed("Mate");
    expect(
      screen.queryByRole("button", { name: "관리자에서 빼기: Mate" }),
    ).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: "관리자로 추가할 사람이나 팀" }),
    ).toBeNull();
    expect(
      api.calls.some((c) => c.path === "/v1/members" || c.path === "/v1/teams"),
    ).toBe(false);
  });
});
