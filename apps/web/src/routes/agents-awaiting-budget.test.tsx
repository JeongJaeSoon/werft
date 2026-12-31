import { describe, expect, test } from "bun:test";
import type { AgentListItem } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { assignedAgents } from "../test-support/agent-admins.ts";
import { TEAM } from "../test-support/fake-agents.ts";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { workAgent } from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { render, renderAt, screen, waitFor, within } = await appHarness();
const { I18nProvider } = await import("../i18n/i18n.tsx");
const { AgentStateText } = await import("../components/agent-state.tsx");

/** With a monthly budget of 0: two workspace owners to ask by name. */
const unbudgeted = (agent: AgentListItem): AgentListItem => ({
  ...agent,
  awaiting_budget: { owners: ["정서윤", "박하린"], more_owners: 1 },
});

function server(
  agents: readonly AgentListItem[],
  {
    member = false,
    counted = true,
  }: { readonly member?: boolean; readonly counted?: boolean } = {},
): Routes {
  const waiting = agents.filter((agent) => agent.awaiting_budget);
  return {
    "GET /v1/auth/me": () => json(200, member ? memberMe() : me()),
    "GET /v1/agents": (request) =>
      json(200, {
        items:
          new URL(request.url).searchParams.get("awaiting_budget") === "true"
            ? waiting
            : agents,
        next_cursor: null,
      }),
    "GET /v1/agents/counts": () =>
      json(200, {
        counts: {
          all: agents.length,
          assigned: 1,
          active: agents.length,
          draft: 0,
          inactive: 0,
          without_manager: 0,
          slack_installed: 0,
          ...(counted ? { awaiting_budget: waiting.length } : {}),
        },
      }),
    "GET /v1/assigned-agents": () =>
      assignedAgents(
        agents.map(({ summary: _s, activation: _a, ...agent }) => agent),
      ),
    "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
  };
}

const budgetPicker = async () =>
  (await screen.findByRole("combobox", { name: "예산" })) as HTMLSelectElement;
const names = () =>
  within(screen.getByRole("table"))
    .getAllByRole("row")
    .slice(1)
    .flatMap((row) => row.querySelector("a")?.textContent ?? []);

describe("월 예산이 0인 에이전트: 관리 목록", () => {
  test("예산 0을 고르면 서버가 거른 목록만 보이고, 관리하는 에이전트 탭도 같은 것으로 좁힌다", async () => {
    const funded = workAgent("배포 지기");
    const waiting = unbudgeted(workAgent("정산 도우미"));
    const { api } = renderAt("/agents", server([funded, waiting]));
    const picker = await budgetPicker();
    expect([...picker.options].map((option) => option.textContent)).toEqual([
      "모든 예산",
      "예산 0 (1)",
    ]);
    await screen.findByRole("table");
    await waitFor(() =>
      expect(names()).toEqual(["비서", "배포 지기", "정산 도우미"]),
    );

    const user = await setupUser();
    await user.selectOptions(picker, "0");
    await waitFor(() => expect(names()).toEqual(["정산 도우미"]));
    expect(
      api.calls
        .filter((call) => call.path === "/v1/agents")
        .map((call) => new URLSearchParams(call.search))
        // The shell reads 100, for the characters it draws.
        .filter((search) => search.get("limit") !== "100")
        .map((search) => search.get("awaiting_budget")),
    ).toEqual([null, "true"]);
    // A screen reader hears the narrowed count, as it does for a search.
    expect(document.querySelector("output")?.textContent).toBe("1개 표시");

    await user.click(screen.getByRole("button", { name: "내 담당 1" }));
    await waitFor(() => expect(names()).toEqual(["정산 도우미"]));
  });

  test("예산이 0인 에이전트가 없으면 검색 안내가 아니라 그 말을 보인다", async () => {
    renderAt("/agents", server([workAgent("배포 지기")]));
    const user = await setupUser();
    await user.selectOptions(await budgetPicker(), "0");
    expect(
      await screen.findByText("예산이 0인 에이전트가 없습니다."),
    ).toBeDefined();
    expect(screen.queryByText("검색어에 맞는 에이전트가 없습니다")).toBeNull();
  });

  test("팀이나 예산으로 좁힌 목록이 다음 쪽으로 이어지면, 거르지 않은 전체 수를 좁힌 목록의 수로 말하지 않는다", async () => {
    const agents = Array.from({ length: 15 }, (_, i) =>
      unbudgeted(workAgent(`정산 도우미 ${i}`)),
    );
    renderAt("/agents", {
      ...server(agents),
      "GET /v1/agents": (request) =>
        json(
          200,
          new URL(request.url).searchParams.has("cursor")
            ? { items: [], next_cursor: null }
            : { items: agents, next_cursor: "next" },
        ),
      "GET /v1/agents/counts": () =>
        json(200, {
          counts: {
            all: 90,
            assigned: 0,
            active: 90,
            draft: 0,
            inactive: 0,
            without_manager: 0,
            slack_installed: 0,
            awaiting_budget: 40,
          },
        }),
      "GET /v1/teams": () => json(200, { items: [TEAM], next_cursor: null }),
    });
    const user = await setupUser();
    const picker = await budgetPicker();
    await screen.findByRole("option", { name: TEAM.name });
    const team = screen.getByRole("combobox", { name: "팀" });
    const said = () => document.querySelector("output")?.textContent;
    await user.selectOptions(picker, "0");
    await waitFor(() => expect(said()).toBe("10개 표시"));
    await user.selectOptions(picker, "");
    await user.selectOptions(team, TEAM.id);
    await waitFor(() => expect(said()).toBe("10개 표시"));
  });

  test("수를 세지 않는 옛 서버에는 고르는 칸을 두지 않는다", async () => {
    renderAt("/agents", server([workAgent("배포 지기")], { counted: false }));
    await screen.findByRole("table");
    expect(screen.queryByRole("combobox", { name: "예산" }) === null).toBe(
      true,
    );
  });

  test("상태는 켜짐 대신 예산을 기다리는 중이고, 열린 세션이 있을 때만 그 수를 보인다", async () => {
    renderAt(
      "/agents",
      server([
        unbudgeted(workAgent("정산 도우미")),
        unbudgeted(workAgent("배포 지기", { waiting: 2, running: 1 })),
      ]),
    );
    await screen.findByRole("table");
    const cells = (name: string) =>
      [
        ...(screen.getByRole("link", { name }).closest("tr")?.children ?? []),
      ].map((cell) => cell.textContent);
    expect(cells("정산 도우미").slice(2, 4)).toEqual([
      "예산을 기다리는 중",
      "—없음",
    ]);
    expect(cells("배포 지기").slice(2, 4)).toEqual([
      "예산을 기다리는 중",
      "진행 중 1 · 답변 대기 2",
    ]);
  });
});

describe("월 예산이 0인 에이전트: 명단", () => {
  test("예산을 기다리는 중 탭으로 모이고, 상세가 누가 예산을 정하는지 말한다", async () => {
    const waiting = unbudgeted(workAgent("정산 도우미", { waiting: 1 }));
    renderAt("/dm", server([workAgent("리뷰 도우미"), waiting]));
    const tabs = within(
      await screen.findByRole("navigation", { name: "에이전트 상태" }),
    );
    expect(tabs.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "전체 2",
      "쉬는 중 1",
      "예산을 기다리는 중 1",
    ]);
    const user = await setupUser();
    await user.click(tabs.getByRole("link", { name: /예산을 기다리는 중/ }));
    await waitFor(() => expect(names()).toEqual(["정산 도우미"]));
    const panel = document.querySelector("[data-slot=roster-panel]");
    const banner = panel?.querySelector("[data-status=budget-zero]");
    // An owner sets it, so the banner leads there and names no one.
    expect(banner?.textContent).toContain("예산을 정하면 바로 움직입니다.");
    expect(banner?.querySelector("a")?.getAttribute("href")).toBe(
      `/agents/${waiting.id}?tab=budget`,
    );
  });

  test("멤버에게는 물어볼 오너의 이름을 적고 예산 화면으로 잇지 않는다", async () => {
    const waiting = unbudgeted(workAgent("정산 도우미"));
    const routes = server([waiting], { member: true });
    renderAt("/dm", {
      ...routes,
      "GET /v1/assigned-agents": () => json(200, { items: [] }),
    });
    const banner = await waitFor(() => {
      const found = document.querySelector("[data-status=budget-zero]");
      expect(found === null).toBe(false);
      return found as HTMLElement;
    });
    expect(banner.textContent).toBe(
      "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 오너(정서윤, 박하린 외 1명)가 예산을 정하면 쓸 수 있습니다.",
    );
    expect(banner.querySelector("a") === null).toBe(true);
  });
});

test("상세의 상태도 켜진 에이전트만 예산을 기다리는 중으로 바뀐다: 초안, 일시 정지, 긴급 정지는 그대로다", () => {
  const base = unbudgeted(workAgent("정산 도우미"));
  // The agent's own screen reads no `activation`.
  const word = ({ activation: _, ...agent }: AgentListItem) => {
    const view = render(
      <I18nProvider locale="ko">
        <AgentStateText agent={agent} />
      </I18nProvider>,
    );
    const text = view.container.textContent;
    view.unmount();
    return text;
  };
  expect(word(base)).toBe("예산을 기다리는 중");
  expect(word({ ...base, awaiting_budget: null })).toBe("켜짐");
  expect(word({ ...base, active_settings_id: null })).toBe("게시 전");
  expect(word({ ...base, status: "paused" })).toBe("일시 정지");
  expect(word(unbudgeted(workAgent("멈춘 것", { stopped: true })))).toBe(
    "긴급 정지됨",
  );
});
