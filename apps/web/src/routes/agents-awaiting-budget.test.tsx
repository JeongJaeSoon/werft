import { afterEach, describe, expect, test } from "bun:test";
import type { AgentListItem } from "@werft-ai/contracts";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { assignedAgents } from "../test-support/agent-admins.ts";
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
  { member = false }: { readonly member?: boolean } = {},
): Routes {
  const waiting = agents.filter((agent) => agent.awaiting_budget);
  return {
    "GET /v1/auth/me": () => json(200, member ? memberMe() : me()),
    "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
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
          awaiting_budget: waiting.length,
        },
      }),
    "GET /v1/assigned-agents": () =>
      assignedAgents(
        agents.map(({ summary: _s, activation: _a, ...agent }) => agent),
      ),
    "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
  };
}

afterEach(() => setViewport({ width: 1440, height: 900 }));

describe("월 예산이 0인 에이전트: 관리 목록", () => {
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

describe("월 예산이 0인 에이전트: 폰의 목록과 대화", () => {
  test("예산을 기다리는 중 탭으로 모인다", async () => {
    setViewport({ width: 390, height: 844 });
    const waiting = unbudgeted(workAgent("정산 도우미", { waiting: 1 }));
    renderAt("/agents", server([workAgent("리뷰 도우미"), waiting]));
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
    await waitFor(() =>
      expect(
        within(screen.getByRole("table"))
          .getAllByRole("link")
          .map((link) => link.textContent),
      ).toEqual(["정산 도우미"]),
    );
  });

  test("오너에게는 대화에서 예산을 정하는 곳으로 잇는다", async () => {
    const waiting = unbudgeted(workAgent("정산 도우미"));
    renderAt(`/dm/${waiting.id}`, server([waiting]));
    const banner = await waitFor(() => {
      const found = document.querySelector("[data-status=budget-zero]");
      expect(found === null).toBe(false);
      return found as HTMLElement;
    });
    // An owner sets it, so the banner leads there and names no one.
    expect(banner.textContent).toContain("예산을 정하면 바로 움직입니다.");
    expect(banner.querySelector("a")?.getAttribute("href")).toBe(
      `/agents/${waiting.id}?tab=budget`,
    );
  });

  test("멤버에게는 물어볼 오너의 이름을 적고 예산 화면으로 잇지 않는다", async () => {
    const waiting = unbudgeted(workAgent("정산 도우미"));
    const routes = server([waiting], { member: true });
    renderAt(`/dm/${waiting.id}`, {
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
