import { afterEach, describe, expect, test } from "bun:test";
import type { AgentListItem } from "@werft-ai/contracts";
import { setViewport } from "@werft-ai/ui/test-support/dom";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { workAgent, workSession } from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const realResizeObserver = globalThis.ResizeObserver;
afterEach(() => {
  setViewport({ width: 1440, height: 900 });
  globalThis.ResizeObserver = realResizeObserver;
});

/**
 * happy-dom lays nothing out, so the list's frame never has a width and no
 * sheet is asked for. This one tells the layout it is 300px wide, which is
 * too narrow for the column beside the table.
 */
class NarrowFrame {
  constructor(private readonly heard: ResizeObserverCallback) {}
  observe(target: Element) {
    if (target.getAttribute("data-slot") !== "detail-layout") return;
    this.heard(
      [{ contentRect: { width: 300 } } as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }
  unobserve() {}
  disconnect() {}
}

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

  test("상태 점은 상태마다 정해진 이름을 쓰고, 긴급 정지는 실패의 점이다", async () => {
    const { idle, stopped, waiting, running } = four();
    renderAt("/dm", server({ agents: [idle, stopped, waiting, running] }));
    await rowNames();
    const dotOf = (name: string) =>
      rowLink(name)
        .closest("tr")
        ?.querySelector("td [data-slot=status-text]")
        ?.getAttribute("data-status");
    expect(dotOf("배포 지기")).toBe("wait");
    expect(dotOf("문의 분류")).toBe("run");
    expect(dotOf("리뷰 도우미")).toBe("idle");
    expect(dotOf("정산 도우미")).toBe("failed");
  });

  test("진행 중인 세션 수는 답변을 기다리는 세션과 일하는 세션을 합한 수이고, 표와 상세가 같다", async () => {
    const busy = workAgent("배포 지기", { waiting: 2, running: 1 });
    renderAt("/dm", server({ agents: [busy] }));
    await rowNames();
    const cells = rowLink("배포 지기").closest("tr")?.querySelectorAll("td");
    // 에이전트, 소개, 상태, 진행 중인 세션, 담당 팀
    expect(cells?.[3]?.textContent).toBe("3");
    expect(panelOf().getByText("진행 중인 세션 3")).toBeDefined();
  });

  test("모르는 ?tab 값은 전체 탭으로 읽는다", async () => {
    const { idle, waiting } = four();
    renderAt("/dm?tab=nonsense", server({ agents: [idle, waiting] }));
    expect(await rowNames()).toEqual(["배포 지기", "리뷰 도우미"]);
    const tabs = await tabLinks();
    expect(
      tabs.getByRole("link", { name: /전체/ }).getAttribute("aria-current"),
    ).toBe("page");
  });

  test("대화를 받지 않는 에이전트를 고르면 대화 열기는 이유와 함께 막히고 주소를 갖지 않는다", async () => {
    const off = { ...workAgent("결제 에이전트"), dm_enabled: false };
    const on = workAgent("리뷰 도우미", { waiting: 1 });
    renderAt("/dm", server({ agents: [on, off] }));
    await rowNames();
    expect(
      panelOf().getByRole("link", { name: "대화 열기" }).getAttribute("href"),
    ).toBe(`/dm/${on.id}`);
    (rowLink("결제 에이전트").closest("tr") as HTMLElement).click();
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
        "결제 에이전트",
      ),
    );
    const blocked = panelOf().getByRole("group", { name: "대화 열기" });
    expect(blocked.getAttribute("aria-disabled")).toBe("true");
    const link = blocked.querySelector("a");
    expect(link?.getAttribute("aria-disabled")).toBe("true");
    expect(link?.hasAttribute("href")).toBe(false);
    const why = document.getElementById(
      link?.getAttribute("aria-describedby") ?? "",
    );
    expect(why?.textContent).toBe("이 에이전트는 개인 대화를 받지 않습니다.");
  });

  test("고른 줄은 aria-selected이고, 다른 줄을 고르면 표시가 옮겨 간다", async () => {
    const { idle, waiting } = four();
    renderAt("/dm", server({ agents: [waiting, idle] }));
    await rowNames();
    const selected = () =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.getAttribute("aria-selected"));
    expect(selected()).toEqual(["true", "false"]);
    (rowLink("리뷰 도우미").closest("tr") as HTMLElement).click();
    await waitFor(() => expect(selected()).toEqual(["false", "true"]));
  });

  test("폰에서 줄을 고르면 상세가 시트로 열린다", async () => {
    setViewport({ width: 390, height: 844 });
    globalThis.ResizeObserver = NarrowFrame as unknown as typeof ResizeObserver;
    const { idle, waiting } = four();
    renderAt("/dm", server({ agents: [waiting, idle] }));
    await rowNames();
    absent(screen.queryByRole("dialog"));
    (rowLink("리뷰 도우미").closest("tr") as HTMLElement).click();
    const sheet = await screen.findByRole("dialog");
    expect(
      within(sheet).getByRole("heading", { name: "리뷰 도우미" }),
    ).toBeDefined();
  });

  // happy-dom lays nothing out, so the design's measured values are held by
  // the classes that produce them.
  test("이름 링크는 높이 27.5를 만드는 위아래 여백과 그만큼 되돌리는 음수 여백을 가진다", async () => {
    const { idle } = four();
    const off = { ...workAgent("결제 에이전트"), dm_enabled: false };
    renderAt("/dm", server({ agents: [idle, off] }));
    await rowNames();
    for (const name of ["리뷰 도우미", "결제 에이전트"]) {
      const tokens = rowLink(name).className.split(/\s+/);
      expect(tokens).toContain("py-1");
      expect(tokens).toContain("-my-1");
    }
  });

  test("탭 사이는 20px(gap-5)이고 탭 한 칸은 38px 높이에 옆 여백 2px다", async () => {
    const { idle } = four();
    renderAt("/dm", server({ agents: [idle] }));
    await rowNames();
    const nav = await screen.findByRole("navigation", {
      name: "에이전트 상태",
    });
    expect(nav.className.split(/\s+/)).toContain("[&_ul]:gap-5");
    const tab = within(nav).getByRole("link", { name: /전체/ });
    const tokens = tab.className.split(/\s+/);
    expect(tokens).toContain("group-data-[variant=line]/tabs-list:h-9.5");
    expect(tokens).toContain("group-data-[variant=line]/tabs-list:px-0.5");
  });

  test("폰 상세의 키-값 목록은 시안 값(줄 6px, 칸 16px)이고 넓은 화면은 칸 24px를 지킨다", async () => {
    const { idle } = four();
    renderAt("/dm", server({ agents: [idle] }));
    await rowNames();
    const list = (
      document.querySelector("[data-slot=roster-panel] dl") as HTMLElement
    ).className.split(/\s+/);
    expect(list).toContain("gap-x-6");
    expect(list).toContain("max-md:gap-x-4");
    expect(list).toContain("max-md:gap-y-1.5");
  });

  // The design's measured values for the tab row, the table, the panel and
  // the recent sessions, held by the classes that make them.
  test("시안 값을 만드는 class가 탭 줄·표·패널·최근 세션에 붙어 있다", async () => {
    const { idle } = four();
    const about = "PR을 읽고 리뷰 의견을 답니다";
    const reviewer = { ...idle, description: about };
    const session = workSession("배포 점검", "running", "리뷰 도우미");
    renderAt(
      "/dm",
      server({ agents: [reviewer], sessions: { [reviewer.id]: [session] } }),
    );
    await rowNames();
    const tokens = (element: Element | null | undefined) =>
      (element?.className ?? "").split(/\s+/);

    // 탭 줄: 폰에서 설명 아래 16, 탭 밑줄은 글자 폭.
    const nav = await screen.findByRole("navigation", {
      name: "에이전트 상태",
    });
    const tab = within(nav).getByRole("link", { name: /전체/ });
    expect(tokens(tab)).toContain(
      "group-data-[orientation=horizontal]/tabs:after:inset-x-0",
    );
    expect(tokens(document.querySelector('[class~="max-md:-mt-2"]'))).toContain(
      "max-md:-mt-2",
    );

    // 표: 390 "상태 · 소개"의 · 좌우 6px, 소개 칸은 옅은 글자색.
    const dot = [...document.querySelectorAll('span[aria-hidden="true"]')].find(
      (span) => span.textContent === "·" && tokens(span).includes("mx-1.5"),
    );
    expect(dot).toBeDefined();
    const intro = [...screen.getByRole("table").querySelectorAll("td")].find(
      (cell) => cell.textContent === about,
    );
    expect(tokens(intro)).toContain("text-subtle-foreground");
    expect(tokens(intro)).not.toContain("text-muted-foreground");

    // 패널: 단추 안쪽 여백 10에 파란 단추의 1px 테두리, 상태 줄 높이 16.
    const panel = panelOf();
    const chat = panel.getByRole("link", { name: "대화 열기" });
    expect(tokens(chat)).toContain("border");
    expect(tokens(chat)).toContain("border-transparent");
    expect(tokens(chat)).toContain("px-2.5");
    expect(tokens(panel.getByRole("link", { name: "상세 보기" }))).toContain(
      "px-2.5",
    );
    const state = [
      ...document.querySelectorAll("[data-slot=roster-panel] span"),
    ].find((span) => span.textContent === "·");
    expect(tokens(state?.parentElement)).toContain("leading-4");

    // 최근 세션: 줄 높이 61을 만드는 위아래 10, 제목은 굵기 500.
    const recent = await screen.findByRole("link", { name: /배포 점검/ });
    expect(tokens(recent)).toContain("py-2.5");
    expect(tokens(recent.querySelector("span span"))).toContain("font-medium");
  });

  // At 390px the page frame leaves 358px for the line, so the sentence has
  // to be short in every language, not only the one that was measured.
  for (const [locale, text] of [
    ["ko", "내가 관리하거나 담당하는 에이전트입니다."],
    ["en", "Agents you manage or are in charge of."],
    ["ja", "管理または担当しているエージェントです。"],
  ] as const) {
    test(`페이지 설명은 ${locale}에서 한 줄짜리 문구다`, async () => {
      renderAt("/dm", server({ agents: [four().idle] }), locale);
      await screen.findByRole("table");
      expect(screen.getByText(text)).toBeDefined();
    });
  }

  describe("내가 관리 탭", () => {
    const administeredReads = (calls: readonly { readonly path: string }[]) =>
      calls.filter((call) => call.path === "/v1/administered-agents");

    test("어드민은 관리하는 에이전트 목록을 읽지 않는다", async () => {
      const { idle } = four();
      const { api } = renderAt("/dm", server({ agents: [idle] }));
      await rowNames();
      expect(administeredReads(api.calls)).toHaveLength(0);
    });

    test("구성원은 관리하는 에이전트 목록을 한 번 읽는다", async () => {
      const { idle } = four();
      const { api } = renderAt(
        "/dm",
        server({ agents: [idle], administered: [idle], member: true }),
      );
      await waitFor(() => expect(administeredReads(api.calls)).toHaveLength(1));
    });

    test("어드민이 다른 화면에서 읽어 둔 관리 목록으로 탭도 표시도 줄도 만들지 않는다", async () => {
      const { idle, running } = four();
      const { history, api } = renderAt(
        "/agents",
        server({ agents: [idle, running], administered: [running] }),
      );
      // The agents screen reads the administered list for every role.
      await waitFor(() =>
        expect(
          api.calls.some((call) => call.path === "/v1/administered-agents"),
        ).toBe(true),
      );
      history.push("/dm?tab=managed");
      expect(
        await screen.findByText("이 상태의 에이전트가 없습니다."),
      ).toBeDefined();
      absent(screen.queryByRole("table"));
      history.push("/dm");
      expect(await rowNames()).toEqual(["문의 분류", "리뷰 도우미"]);
      absent(document.querySelector("[data-slot=manager-tag]"));
      absent((await tabLinks()).queryByRole("link", { name: /내가 관리/ }));
    });

    test("관리 목록을 기다리는 동안 ?tab=managed는 빈 안내가 아니라 불러오는 중이다", async () => {
      const { idle, running } = four();
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const routes = server({
        agents: [idle, running],
        administered: [running],
        member: true,
      });
      renderAt("/dm?tab=managed", {
        ...routes,
        "GET /v1/administered-agents": async (request) => {
          await gate;
          return (
            routes["GET /v1/administered-agents"] as NonNullable<Routes[string]>
          )(request);
        },
      });
      // The sidebar's count comes from the same agent list the table waits on.
      await screen.findByRole("link", { name: "전체 2, 에이전트 모두 보기" });
      absent(screen.queryByText("이 상태의 에이전트가 없습니다."));
      absent(screen.queryByRole("table"));
      release();
      expect(await rowNames()).toEqual(["문의 분류"]);
    });

    test("관리자가 아닌 구성원에게도 API가 설정 읽기 summary를 준 에이전트에는 상세 보기를 둔다", async () => {
      const team = workAgent("배포 지기", { waiting: 1 });
      const hidden = withoutSummary(workAgent("리뷰 도우미"));
      renderAt(
        "/dm",
        server({ agents: [team, hidden], administered: [], member: true }),
      );
      await rowNames();
      expect(
        screen.getByRole("link", { name: "상세 보기" }).getAttribute("href"),
      ).toBe(`/agents/${team.id}`);
      absent(document.querySelector("[data-slot=manager-tag]"));
      (rowLink("리뷰 도우미").closest("tr") as HTMLElement).click();
      await waitFor(() =>
        expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
          "리뷰 도우미",
        ),
      );
      absent(screen.queryByRole("link", { name: "상세 보기" }));
    });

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
