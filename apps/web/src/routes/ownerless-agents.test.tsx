import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/agents/ownerless";
const LIST = "GET /v1/agents-without-manager";
const SINCE = "2026-11-01T00:00:00.000Z";
const TEAM_ID = "0c1d0c7e-1f27-4a3e-8a8e-9c1b2d3e4f52";
const EMPTY_TEAM_ID = "0c1d0c7e-1f27-4a3e-8a8e-9c1b2d3e4f53";

const base = agentServer().detail().agent;
const orphan = {
  ...base,
  id: "00000000-0000-4000-8000-000000000002",
  slug: "orphan",
  name: "주인 없는 봇",
  without_manager: true,
  without_manager_since: SINCE,
};
const fresh = {
  ...base,
  id: "00000000-0000-4000-8000-000000000003",
  slug: "fresh",
  name: "갓 남은 봇",
  without_manager: true,
  without_manager_since: null,
};

const person = (user_id: string, display_name: string, disabled = false) => ({
  user_id,
  email: `${display_name.toLowerCase()}@example.com`,
  display_name,
  role: "member",
  disabled_at: disabled ? SINCE : null,
  created_at: SINCE,
  actions: {
    change_role: {
      admin: { allowed: true },
      member: { allowed: true },
    },
    disable: { allowed: true },
    enable: { allowed: true },
  },
  assigned_agents: [],
  last_active_at: null,
});
const team = (id: string, name: string, member_count: number) => ({
  id,
  workspace_id: base.workspace_id,
  name,
  member_count,
  created_by: null,
  created_at: SINCE,
  revision: 1,
});

const matches = (request: Request, ...texts: string[]) => {
  const q = new URL(request.url).searchParams.get("q")?.toLowerCase();
  return !q || texts.some((text) => text.toLowerCase().includes(q));
};

// The list as the server reads it: an agent leaves it once named.
// `drop` names it from elsewhere, as another manager's request would.
function server(refusal?: (drop: () => void) => Response) {
  let items = [
    { agent: orphan, reason: "managers_inactive" },
    { agent: fresh, reason: "no_manager" },
  ];
  return {
    [LIST]: () => json(200, { items, count: items.length }),
    "GET /v1/members": (request: Request) =>
      json(200, {
        items: [
          person("0b1d0c7e-1f27-4a3e-8a8e-9c1b2d3e4f51", "Mina"),
          person("0b1d0c7e-1f27-4a3e-8a8e-9c1b2d3e4f59", "Gone", true),
        ].filter((m) => matches(request, m.display_name, m.email)),
        next_cursor: null,
        assignable_roles: ["owner", "member"],
      }),
    "GET /v1/teams": (request: Request) =>
      json(200, {
        items: [
          team(TEAM_ID, "결제팀", 2),
          team(EMPTY_TEAM_ID, "빈 팀", 0),
        ].filter((row) => matches(request, row.name)),
        next_cursor: null,
      }),
    [`POST /v1/agents-without-manager/${orphan.id}/assignment`]: () => {
      const drop = () => {
        items = items.filter((item) => item.agent.id !== orphan.id);
      };
      if (refusal) return refusal(drop);
      drop();
      return json(200, {
        agent: { ...orphan, without_manager: false },
        receipt_id: "019a0000-0000-7000-8000-0000000000e1",
      });
    },
  };
}

const optionTexts = () =>
  screen
    .queryAllByRole("option")
    .filter((o) => o.tagName !== "OPTION")
    .map((o) => o.textContent);

async function openAssign(user: Awaited<ReturnType<typeof setupUser>>) {
  await user.click(
    await screen.findByRole("button", { name: "주인 없는 봇의 관리자 지정" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "주인 없는 봇의 관리자 지정",
  });
  const picker = within(dialog).getByRole("combobox", {
    name: "관리자로 추가할 사람이나 팀",
  });
  return { dialog, picker };
}

describe("설정 › 관리자 없는 에이전트", () => {
  test("어드민은 메뉴에서 열어 이유와 시작 시각을 읽고, 활성 구성원이 있는 팀을 정하면 그 에이전트가 목록에서 빠진다", async () => {
    const user = await setupUser();
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      ...server(),
    });
    const tab = await screen.findByRole("link", { name: "관리자 지정 필요" });
    expect(
      within(tab.closest("nav") as HTMLElement)
        .getAllByRole("link")
        .map((each) => each.getAttribute("aria-current")),
    ).toEqual([null, "page", null]);
    const orphanRow = (
      await screen.findByRole("link", { name: "주인 없는 봇" })
    ).closest("li") as HTMLElement;
    expect(within(orphanRow).getByText("관리자 비활성")).toBeDefined();
    expect(within(orphanRow).getByText(/부터 관리자 없음/)).toBeDefined();
    const freshRow = screen
      .getByRole("link", { name: "갓 남은 봇" })
      .closest("li") as HTMLElement;
    expect(within(freshRow).getByText("관리자 없음")).toBeDefined();
    expect(within(freshRow).getByText(/시작 시각 확인 중/)).toBeDefined();

    const { dialog, picker } = await openAssign(user);
    // A disabled person and a team with no members are never offered.
    await user.type(picker, "Gone");
    await within(dialog).findByText("맞는 사람이나 팀이 없습니다.");
    await user.clear(picker);
    await user.type(picker, "팀");
    await waitFor(() => expect(optionTexts()).toEqual(["결제팀팀"]), {
      timeout: 3000,
    });
    await user.keyboard("{ArrowDown}{Enter}");
    await user.click(
      within(dialog).getByRole("button", { name: "관리자 지정" }),
    );

    await waitFor(() =>
      expect(
        screen.queryByRole("link", { name: "주인 없는 봇" }) === null,
      ).toBe(true),
    );
    expect(screen.getByRole("link", { name: "갓 남은 봇" })).toBeDefined();
    expect(
      await screen.findByText(
        "주인 없는 봇의 관리자로 결제팀을(를) 지정했습니다.",
      ),
    ).toBeDefined();
    const posts = api.calls.filter((c) => c.method === "POST");
    expect(posts.map((c) => [c.path, c.body])).toEqual([
      [
        `/v1/agents-without-manager/${orphan.id}/assignment`,
        { team_id: TEAM_ID },
      ],
    ]);
  });

  test("서버가 대상을 거절하면 대화상자 안에 이유를 보이고 목록은 그대로다", async () => {
    const user = await setupUser();
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      ...server(() =>
        apiError(409, "MANAGER_SUBJECT_INACTIVE", "inactive", false, {
          reason_code: "team_without_manager",
        }),
      ),
    });
    const { dialog, picker } = await openAssign(user);
    await user.type(picker, "결제");
    await waitFor(() => expect(optionTexts()).toHaveLength(1), {
      timeout: 3000,
    });
    await user.keyboard("{ArrowDown}{Enter}");
    await user.click(
      within(dialog).getByRole("button", { name: "관리자 지정" }),
    );
    expect(
      await within(dialog).findByText(
        /활성 팀 관리자가 없는 팀은 관리자로 정할 수 없습니다/,
      ),
    ).toBeDefined();
    // Behind the open dialog, still listed.
    expect(
      screen.getByRole("link", { name: "주인 없는 봇", hidden: true }),
    ).toBeDefined();
  });

  test("그사이 다른 관리자가 정했으면 대화상자를 닫고 알림으로 알리며, 목록에서 그 에이전트가 빠진다", async () => {
    const user = await setupUser();
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      ...server((drop) => {
        drop();
        return apiError(409, "AGENT_HAS_MANAGER", "not ownerless", false);
      }),
    });
    const { dialog, picker } = await openAssign(user);
    await user.type(picker, "결제");
    await waitFor(() => expect(optionTexts()).toHaveLength(1), {
      timeout: 3000,
    });
    await user.keyboard("{ArrowDown}{Enter}");
    await user.click(
      within(dialog).getByRole("button", { name: "관리자 지정" }),
    );
    expect(
      await screen.findByText(
        /이 에이전트는 이미 관리자가 있거나 보관됐습니다/,
      ),
    ).toBeDefined();
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("link", { name: "주인 없는 봇" }) === null,
      ).toBe(true),
    );
    expect(screen.getByRole("link", { name: "갓 남은 봇" })).toBeDefined();
  });

  test("관리자 없는 에이전트가 없으면 빈 상태를 보인다", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [LIST]: () => json(200, { items: [], count: 0 }),
    });
    expect(
      await screen.findByText("관리자가 없는 에이전트가 없습니다."),
    ).toBeDefined();
  });

  test("일반 구성원에게는 메뉴도 화면도 없고 목록을 묻지 않는다", async () => {
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...server(),
    });
    await waitFor(() =>
      expect(api.calls.some((c) => c.path === "/v1/auth/me")).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      screen.queryByRole("link", { name: "관리자 지정 필요" }) === null,
    ).toBe(true);
    expect(screen.queryByRole("link", { name: "주인 없는 봇" }) === null).toBe(
      true,
    );
    expect(api.calls.some((c) => c.path === "/v1/agents-without-manager")).toBe(
      false,
    );
  });
});
