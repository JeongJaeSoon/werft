import { describe, expect, test } from "bun:test";
import type { AgentListItem } from "@werft-ai/contracts";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { workAgent, workSession } from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

// Not toBeNull: bun can die printing a React element in a failure message.
const absent = (found: Element | null | undefined) =>
  expect(found != null).toBe(false);

const withoutSummary = (agent: AgentListItem): AgentListItem => {
  const { summary: _left, ...older } = agent;
  return older as AgentListItem;
};

interface Server {
  readonly agents: readonly AgentListItem[];
  readonly administered?: readonly AgentListItem[];
  /** Sessions the recent list returns for an agent id. */
  readonly sessions?: Record<string, ReturnType<typeof workSession>[]>;
  readonly member?: boolean;
}

function server({
  agents,
  administered = [],
  sessions = {},
  member = false,
}: Server): Routes {
  return {
    "GET /v1/auth/me": () => json(200, member ? memberMe() : me()),
    "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
    "GET /v1/administered-agents": () =>
      json(200, {
        items: administered.map(
          ({ summary: _s, activation: _a, ...agent }) => agent,
        ),
      }),
    "GET /v1/sessions": (request) => {
      const id = new URL(request.url).searchParams.get("agent_id") ?? "";
      return json(200, { items: sessions[id] ?? [], next_cursor: null });
    },
  };
}

/** The four of the spec: waiting, working, resting, stopped; given out of order. */
function four() {
  const idle = workAgent("리뷰 도우미");
  const stopped = workAgent("정산 도우미", { stopped: true, running: 2 });
  const waiting = workAgent("배포 지기", { waiting: 1, running: 1 });
  const running = workAgent("문의 분류", { running: 3 });
  return { idle, stopped, waiting, running };
}

const tabLinks = async () =>
  within(await screen.findByRole("navigation", { name: "에이전트 상태" }));

/** The agent's name link in the table; the sidebar may list the same name. */
const rowLink = (name: string) =>
  within(screen.getByRole("table")).getByRole("link", {
    name: new RegExp(name),
  });

const panelOf = () =>
  within(document.querySelector("[data-slot=roster-panel]") as HTMLElement);

const rowNames = async () => {
  const table = await screen.findByRole("table");
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.querySelector("a")?.textContent ?? "");
};

describe("에이전트 명단 (/dm)", () => {
  test("관리 쪽에서 업무를 누르면 수신함으로 가고, 업무 쪽 에이전트 머리말의 전체 링크가 /dm을 연다", async () => {
    const reviewer = workAgent("리뷰 도우미");
    const { history } = renderAt("/", server({ agents: [reviewer] }));
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    await within(nav).findByRole("link", { name: "에이전트" });
    expect(
      within(nav).queryByRole("link", { name: "전체 1, 에이전트 모두 보기" }),
    ).toBeNull();
    (await screen.findByRole("button", { name: "업무" })).click();
    await waitFor(() => expect(history.location.pathname).toBe("/inbox"));
    const work = screen.getByRole("navigation", { name: "주요 메뉴" });
    const link = await within(work).findByRole("link", {
      name: "전체 1, 에이전트 모두 보기",
    });
    expect(link.getAttribute("href")).toBe("/dm");
    link.click();
    await waitFor(() => expect(history.location.pathname).toBe("/dm"));
    await waitFor(() => expect(link.getAttribute("aria-current")).toBe("page"));
    expect(await rowNames()).toEqual(["리뷰 도우미"]);
  });

  test("대화를 받지 않는 에이전트는 이름 옆에 꺼짐이 보이고, 칸이 없는 에이전트는 켜짐으로 읽는다", async () => {
    const on = workAgent("리뷰 도우미");
    const off = { ...workAgent("결제 에이전트"), dm_enabled: false };
    const { dm_enabled: _left, ...older } = workAgent("문서 도우미");
    renderAt(
      "/dm",
      server({ agents: [on, off, older as AgentListItem] }),
      "ko",
      "warn",
    );
    await rowNames();
    const row = (name: string) => rowLink(name).closest("tr");
    expect(row("결제 에이전트")?.dataset.dm).toBe("off");
    expect(row("결제 에이전트")?.textContent).toContain("대화 꺼짐");
    expect(row("리뷰 도우미")?.dataset.dm).toBe("on");
    expect(row("문서 도우미")?.dataset.dm).toBe("on");
    expect(row("문서 도우미")?.textContent).not.toContain("대화 꺼짐");
  });

  test("긴급 정지, 답변 대기, 진행 중, 쉬는 중 순으로 줄을 세우고 탭에 수를 보인다", async () => {
    const { idle, stopped, waiting, running } = four();
    renderAt("/dm", server({ agents: [idle, stopped, waiting, running] }));
    expect(await rowNames()).toEqual([
      "배포 지기",
      "문의 분류",
      "리뷰 도우미",
      "정산 도우미",
    ]);
    const tabs = await tabLinks();
    expect(tabs.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "전체 4",
      "답변 대기 1",
      "진행 중 1",
      "쉬는 중 1",
      "긴급 정지됨 1",
    ]);
  });

  test("긴급 정지된 에이전트가 없으면 그 탭을 감춘다", async () => {
    const { idle, waiting } = four();
    renderAt("/dm", server({ agents: [idle, waiting] }));
    await rowNames();
    const tabs = await tabLinks();
    expect(tabs.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "전체 2",
      "답변 대기 1",
      "쉬는 중 1",
    ]);
    absent(tabs.queryByRole("link", { name: /긴급 정지됨/ }));
  });

  test("상태 칸은 알약이 아니라 점과 글자로 보이고, 정지는 다른 상태보다 앞선다", async () => {
    const { stopped, waiting } = four();
    renderAt("/dm", server({ agents: [stopped, waiting] }));
    await rowNames();
    const rows = screen.getAllByRole("row").slice(1);
    const cells = rows.map((row) =>
      row.querySelector("td [data-slot=status-text]"),
    );
    expect(cells.map((cell) => cell?.textContent)).toEqual([
      "답변 대기",
      "긴급 정지됨",
    ]);
    for (const row of rows) absent(row.querySelector("[data-slot=badge]"));
  });

  test("둘째 줄을 눌러도 주소는 /dm에 머물고 오른쪽에 그 에이전트가 열리며 최근 세션을 한 번 읽는다", async () => {
    const { idle, waiting } = four();
    const { history, api } = renderAt(
      "/dm",
      server({ agents: [waiting, idle] }),
    );
    await rowNames();
    const readsFor = (id: string) =>
      api.calls.filter(
        (call) =>
          call.path === "/v1/sessions" &&
          new URLSearchParams(call.search).get("agent_id") === id,
      );
    // The first row is picked by default.
    expect((await screen.findByRole("heading", { level: 2 })).textContent).toBe(
      "배포 지기",
    );
    (rowLink("리뷰 도우미").closest("tr") as HTMLElement).click();
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
        "리뷰 도우미",
      ),
    );
    expect(history.location.pathname).toBe("/dm");
    await waitFor(() => expect(readsFor(idle.id)).toHaveLength(1));
    expect(new URLSearchParams(readsFor(idle.id)[0]?.search).get("limit")).toBe(
      "5",
    );
  });

  test("이름 링크를 눌러도 고르기만 하고, 대화 열기 링크는 /dm/<id>를 가리킨다", async () => {
    const { idle, waiting } = four();
    const { history } = renderAt("/dm", server({ agents: [waiting, idle] }));
    await rowNames();
    const name = rowLink("리뷰 도우미");
    expect(name.getAttribute("href")).toBe(`/dm/${idle.id}`);
    name.click();
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
        "리뷰 도우미",
      ),
    );
    expect(history.location.pathname).toBe("/dm");
    expect(
      panelOf().getByRole("link", { name: "대화 열기" }).getAttribute("href"),
    ).toBe(`/dm/${idle.id}`);
  });

  test("상세를 볼 수 없는 에이전트에는 상세 보기를 두지 않고, 볼 수 있으면 /agents/<id>로 잇는다", async () => {
    const hidden = withoutSummary(workAgent("리뷰 도우미"));
    const shown = workAgent("배포 지기", { waiting: 1 });
    const { api: _api } = renderAt("/dm", server({ agents: [shown, hidden] }));
    await rowNames();
    const detail = () => screen.queryByRole("link", { name: "상세 보기" });
    expect(detail()?.getAttribute("href")).toBe(`/agents/${shown.id}`);
    (rowLink("리뷰 도우미").closest("tr") as HTMLElement).click();
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
        "리뷰 도우미",
      ),
    );
    absent(detail());
    expect(
      screen.getByRole("link", { name: "대화 열기" }).getAttribute("href"),
    ).toBe(`/dm/${hidden.id}`);
  });

  test("30일 비용은 달러로 쓰고, 모델·릴리스·연결·루틴을 그대로 보인다", async () => {
    const deploy = workAgent("배포 지기", {
      waiting: 1,
      summary: {
        cost_usd: "132.75",
        release_model: "claude-opus-5-5",
        release_label: "2026-12-10_09:30:00",
        session_count: 74,
        connection_counts: { slack_channels: 3, github_repositories: 2 },
        routine_count: 3,
      },
    });
    renderAt("/dm", server({ agents: [deploy] }));
    await rowNames();
    const panel = panelOf();
    expect(await panel.findByText("$132.75")).toBeDefined();
    expect(panel.getByText("claude-opus-5-5")).toBeDefined();
    expect(panel.getByText("2026-12-10_09:30:00")).toBeDefined();
    expect(panel.getByText("Slack 채널 3 · 저장소 2")).toBeDefined();
    expect(panel.getByText("3")).toBeDefined();
    expect(panel.getByText("74")).toBeDefined();
  });

  test("?tab=wait는 답변을 기다리는 에이전트만 보인다", async () => {
    const { idle, waiting, running } = four();
    renderAt("/dm?tab=wait", server({ agents: [idle, waiting, running] }));
    expect(await rowNames()).toEqual(["배포 지기"]);
    const tabs = await tabLinks();
    expect(
      tabs
        .getByRole("link", { name: /답변 대기/ })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  test("맡긴 세션이 없으면 최근 세션 자리에 빈 안내를 보인다", async () => {
    const { idle } = four();
    renderAt("/dm", server({ agents: [idle], sessions: { [idle.id]: [] } }));
    expect(await screen.findByText("아직 맡긴 세션이 없습니다.")).toBeDefined();
  });

  test("최근 세션은 제목과 상태로 보이고 세션 화면으로 잇는다", async () => {
    const { idle } = four();
    const session = workSession("배포 점검", "running", "리뷰 도우미");
    renderAt(
      "/dm",
      server({ agents: [idle], sessions: { [idle.id]: [session] } }),
    );
    const link = await screen.findByRole("link", { name: /배포 점검/ });
    expect(link.getAttribute("href")).toBe(`/sessions/${session.id}`);
    expect(link.querySelector("[data-slot=status-text]")?.textContent).toBe(
      "작업 중",
    );
  });

  test("한 번도 릴리스하지 않은 에이전트는 명단에 넣지 않는다", async () => {
    const { idle } = four();
    const draft = workAgent("초안 도우미", { activation: "draft" });
    renderAt("/dm", server({ agents: [idle, draft] }));
    expect(await rowNames()).toEqual(["리뷰 도우미"]);
  });

  describe("내가 관리 탭", () => {
    test("구성원에게는 기본 목록 옆에 내가 관리 탭이 있고, 관리하는 에이전트만 추린다", async () => {
      const { idle, waiting, running } = four();
      renderAt(
        "/dm",
        server({
          agents: [idle, waiting, running],
          administered: [running],
          member: true,
        }),
      );
      expect(await rowNames()).toEqual([
        "배포 지기",
        "문의 분류",
        "리뷰 도우미",
      ]);
      const tabs = await tabLinks();
      await waitFor(() =>
        expect(
          tabs.getAllByRole("link").map((link) => link.textContent),
        ).toEqual([
          "전체 3",
          "답변 대기 1",
          "진행 중 1",
          "쉬는 중 1",
          "내가 관리 1",
        ]),
      );
      // The mark is on the row of the agent the person manages, and only there.
      const marks = screen
        .getAllByRole("row")
        .filter((row) => row.querySelector("[data-slot=manager-tag]"));
      expect(marks.map((row) => row.querySelector("a")?.textContent)).toEqual([
        "문의 분류",
      ]);
    });

    test("?tab=managed는 내가 관리하는 에이전트만 보이고, 소개 칸은 없다", async () => {
      const { idle, waiting, running } = four();
      renderAt(
        "/dm?tab=managed",
        server({
          agents: [idle, waiting, running],
          administered: [running, idle],
          member: true,
        }),
      );
      expect(await rowNames()).toEqual(["문의 분류", "리뷰 도우미"]);
      const headers = within(await screen.findByRole("table"))
        .getAllByRole("columnheader")
        .map((header) => header.textContent);
      expect(headers).toEqual([
        "에이전트",
        "상태",
        "진행 중인 세션",
        "담당 팀",
      ]);
    });

    test("관리하는 에이전트가 없는 구성원에게는 그 탭을 감춘다", async () => {
      const { idle } = four();
      renderAt("/dm", server({ agents: [idle], member: true }));
      await rowNames();
      absent((await tabLinks()).queryByRole("link", { name: /내가 관리/ }));
    });

    test("관리자 화면에는 그 탭도 표시도 없고 소개 칸이 있다", async () => {
      const { idle } = four();
      renderAt("/dm", server({ agents: [idle], administered: [idle] }));
      await rowNames();
      absent((await tabLinks()).queryByRole("link", { name: /내가 관리/ }));
      absent(document.querySelector("[data-slot=manager-tag]"));
      const headers = within(await screen.findByRole("table"))
        .getAllByRole("columnheader")
        .map((header) => header.textContent);
      expect(headers).toEqual([
        "에이전트",
        "소개",
        "상태",
        "진행 중인 세션",
        "담당 팀",
      ]);
    });
  });
});
