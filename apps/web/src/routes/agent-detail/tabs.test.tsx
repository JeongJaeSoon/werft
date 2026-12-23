import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { MAIN_CONTENT_ID } from "../../components/main.tsx";
import {
  AGENT_ID,
  agentServer,
  seedRelease as releaseFixture,
} from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  keys,
  me,
  memberMe,
  memberPage,
  USER_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";
import { usagePeriod } from "../usage.tsx";

const { act, renderAt, screen, waitFor, within } = await appHarness();
const { formatExactTime, formatRelativeTime } = await import("@werft-ai/ui");

const meOk = { "GET /v1/auth/me": () => json(200, me()) };
const DETAIL = `/agents/${AGENT_ID}`;
const AGENT_SESSIONS_SEARCH = `?agent_id=${AGENT_ID}&limit=5`;

const selected = () =>
  screen.getByRole("tab", { selected: true }).textContent ?? "";
const visiblePanel = () => screen.getByRole("tabpanel");
const releaseSection = () =>
  document.getElementById("set-release") as HTMLElement;

function releaseCells(row: HTMLElement) {
  const [version, status, activated, by] = within(row).getAllByRole("cell");
  const times = [...(activated?.querySelectorAll("time") ?? [])].map((time) =>
    time.getAttribute("datetime"),
  );
  return [
    version?.firstElementChild?.firstElementChild?.textContent,
    status?.textContent,
    times.length > 0 ? times.join(" ~ ") : activated?.textContent,
    by?.textContent,
  ];
}
const tabIn = (history: { location: { search: string } }) =>
  new URLSearchParams(history.location.search).get("tab");
/** Each figure's label, value and note line, as drawn. */
const figureTexts = (glance: HTMLElement) =>
  within(glance)
    .getAllByRole("listitem")
    .map((item) =>
      [...(item.querySelector("[data-slot=stat-card]")?.children ?? [])].map(
        (line) => line.textContent,
      ),
    );
/** A GET /v1/usage/summary?scope=agent answer, every cost counted. */
const agentUsage = (cost: string) => {
  const { since, until } = usagePeriod(7);
  return {
    scope: "agent",
    session_count: 3,
    cost_usd: cost,
    cost_complete: true,
    run_seconds: 0,
    token_count: 0,
    unknown_price: { call_count: 0, token_count: 0 },
    period: { since, until },
    refreshed_at: until,
    basis: {
      sessions: "created_in_period",
      cost: "provider_usage_estimate",
      run_time: "turn_wall_clock",
    },
  };
};
/** A GET /v1/agents item with the counts its summary carries. */
const listed = (
  id: string,
  counts: { needs_input_count: number; running_count: number },
) => ({
  ...agentServer().detail().agent,
  id,
  summary: {
    version: {
      version_no: 1,
      role: "결제 문의 담당",
      instructions: "결제 문의에 답한다",
      mcp_servers: [],
    },
    connection_id: null,
    release_label: null,
    release_model: null,
    admins: ["Owner"],
    slack_action: null,
    pending_channel_count: 0,
    engine: null,
    channels: [],
    parked_wait_count: 0,
    ...counts,
  },
});

describe("에이전트 상세 탭", () => {
  test("탭 아홉이 시안 순서(개요·설정·권한·기억·루틴·Slack·GitHub·대화·제안)이고, 화살표로 옮기면 주소의 tab이 따라간다", async () => {
    const user = await setupUser();
    const { history } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
    });
    const list = await screen.findByRole("tablist", { name: "에이전트 상세" });
    expect(
      within(list)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual([
      "개요",
      "설정",
      "권한",
      "기억",
      "정해진 시간 실행",
      "Slack",
      "GitHub",
      "대화",
      "제안",
    ]);
    expect(selected()).toBe("개요");
    expect(tabIn(history)).toBeNull();
    // Only the chosen panel is in the accessibility tree.
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);

    await user.click(screen.getByRole("tab", { name: "개요" }));
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(selected()).toBe("설정"));
    expect(document.activeElement?.textContent).toBe("설정");
    expect(tabIn(history)).toBe("settings");
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(selected()).toBe("권한"));
    expect(tabIn(history)).toBe("permissions");
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(selected()).toBe("기억"));
    expect(tabIn(history)).toBe("memory");
    await user.keyboard("{End}");
    await waitFor(() => expect(selected()).toBe("제안"));
    expect(tabIn(history)).toBe("proposals");
    await user.keyboard("{ArrowLeft}");
    await waitFor(() => expect(selected()).toBe("대화"));
    expect(tabIn(history)).toBe("conversations");
    await user.keyboard("{ArrowLeft}");
    await waitFor(() => expect(selected()).toBe("GitHub"));
    await user.keyboard("{ArrowLeft}");
    await waitFor(() => expect(selected()).toBe("Slack"));
    expect(tabIn(history)).toBe("slack");
    await user.click(screen.getByRole("tab", { name: "개요" }));
    await waitFor(() => expect(tabIn(history)).toBeNull());
    // Tab leaves the tab list for the panel instead of walking the tabs.
    // (happy-dom keeps controls inside hidden panels focusable, so this is
    // checked from the first panel; browsers skip hidden ones.)
    await user.tab();
    expect(document.activeElement === visiblePanel()).toBe(true);
  });

  test("머리의 버튼 줄은 새 세션 하나이고, 목록으로 돌아가는 길은 제목 위 위치 줄의 링크 하나다", async () => {
    renderAt(DETAIL, { ...meOk, ...agentServer().routes });
    const heading = await screen.findByRole("heading", { level: 1 });
    const header = heading.closest("header") as HTMLElement;
    const trail = await within(header).findByRole("navigation", {
      name: "위치",
    });
    expect(
      within(trail)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([["에이전트 관리", "/agents"]]);
    // The trail's link is the head's only one: no button back to the list.
    expect(within(header).getAllByRole("link")).toEqual(
      within(trail).getAllByRole("link"),
    );
    const create = within(header).getByRole("button", {
      name: /이 에이전트로 새 세션/,
    });
    expect(
      within(header)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["이 에이전트로 새 세션"]);
    // The keyboard reaches the title, then the command.
    expect(
      heading.compareDocumentPosition(create) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("상태 태그는 제목 줄의 이름 옆에 있되 제목 이름에 섞이지 않고, 설명 줄에는 설명만 둔다", async () => {
    renderAt(DETAIL, {
      ...meOk,
      ...agentServer({ description: "결제 문의 담당" }).routes,
    });
    const heading = await screen.findByRole("heading", {
      level: 1,
      name: "결제 담당",
    });
    await waitFor(() =>
      expect(heading.nextElementSibling?.textContent).toBe("미게시"),
    );
    expect(heading.nextElementSibling?.getAttribute("data-slot")).toBe("badge");
    const description = document.getElementById(
      heading.getAttribute("aria-describedby") ?? "",
    );
    expect(description?.textContent).toBe("결제 문의 담당");
  });

  test("주소의 tab으로 다시 열면 그 탭이고, 탭 이동은 뒤로 가기 기록을 쌓지 않는다", async () => {
    const server = agentServer();
    const user = await setupUser();
    const { history } = renderAt("/agents", { ...meOk, ...server.routes });
    await act(async () => history.push(`${DETAIL}?tab=permissions`));
    await waitFor(() => expect(selected()).toBe("권한"));
    expect(
      within(visiblePanel()).getByRole("heading", {
        name: "담당 팀",
        level: 2,
      }),
    ).toBeDefined();

    await user.click(screen.getByRole("tab", { name: "설정" }));
    await user.click(screen.getByRole("tab", { name: "기억" }));
    expect(tabIn(history)).toBe("memory");
    await act(async () => history.push("/"));
    await waitFor(() => expect(history.location.pathname).toBe("/"));
    await act(async () => history.back());
    await waitFor(() => expect(selected()).toBe("기억"));
    await act(async () => history.back());
    await waitFor(() => expect(history.location.pathname).toBe("/agents"));
  });

  test("모르는 tab 값은 개요로 연다", async () => {
    renderAt(`${DETAIL}?tab=secrets`, { ...meOk, ...agentServer().routes });
    await screen.findByRole("tablist");
    expect(selected()).toBe("개요");
  });

  test("설정 탭은 옛 상세 설정·접근(MCP·스킬·패키지)·변경 이력을, 권한 탭은 옛 관리자·접근(주소)을 시안 구역 순서로 그린다", async () => {
    const server = agentServer();
    await released(server);
    renderAt(`${DETAIL}?tab=settings`, {
      ...meOk,
      ...server.routes,
      // A failed read still draws the budget section's title.
      [`GET /v1/agents/${AGENT_ID}/budget-limit`]: () =>
        apiError(500, "INTERNAL_ERROR", "boom"),
    });
    const user = await setupUser();
    const headings = async () => {
      await within(visiblePanel()).findAllByRole("heading", { level: 2 });
      return within(visiblePanel())
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent);
    };
    await screen.findByRole("tabpanel");
    await within(visiblePanel()).findByRole("heading", { name: "월 예산" });
    expect(await headings()).toEqual([
      "지금 쓰는 값",
      "에이전트 카드",
      "카드 원문",
      "에이전트 지침",
      "워크스페이스 MCP 서버",
      "스킬",
      "패키지 레지스트리",
      "Docker",
      "변경 이력",
      "월 예산",
      "위험 구역",
    ]);
    await user.click(screen.getByRole("tab", { name: "권한" }));
    await within(visiblePanel()).findByRole("heading", { name: "웹 검색" });
    expect(await headings()).toEqual([
      "담당 팀",
      "에이전트 관리자",
      "허용 주소",
      "공개 웹 읽기",
      "막힌 주소",
      "웹 검색",
    ]);
  });

  for (const [old, tab, label, section] of [
    ["card", "settings", "설정", "set-basic"],
    ["release", "settings", "설정", "set-release"],
    ["access", "settings", "설정", "set-mcp"],
    ["admins", "permissions", "권한", "acc-people"],
  ] as const) {
    test(`옛 주소 tab=${old}는 ${label} 탭의 ${section} 구역 주소로 바뀌어 열리고 그 구역으로 스크롤한다`, async () => {
      const scrolled: string[] = [];
      const scroll = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (this: HTMLElement) {
        scrolled.push(this.id);
      };
      try {
        const { history } = renderAt(
          `${DETAIL}?tab=${old}&judgment_answer=replied`,
          { ...meOk, ...agentServer().routes },
        );
        await screen.findByRole("tablist");
        expect(selected()).toBe(label);
        expect(history.location.search).toBe(
          `?tab=${tab}&judgment_answer=replied`,
        );
        expect(history.location.hash).toBe(`#${section}`);
        // Replaced, not pushed: Back leaves the page instead of redirecting again.
        expect(history.length).toBe(1);
        expect(visiblePanel().contains(document.getElementById(section))).toBe(
          true,
        );
        // The tab row also scrolls its chosen tab into view.
        await waitFor(() => expect(scrolled).toContain(section));
      } finally {
        Element.prototype.scrollIntoView = scroll;
      }
    });
  }

  test("연 탭과 고른 탭을 탭 줄 안에서 보이게 스크롤한다", async () => {
    const scrolled: (string | null)[] = [];
    const scroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: HTMLElement) {
      if (this.getAttribute("role") === "tab") scrolled.push(this.textContent);
    };
    try {
      renderAt(`${DETAIL}?tab=permissions`, {
        ...meOk,
        ...agentServer().routes,
      });
      await screen.findByRole("tablist");
      await waitFor(() => expect(scrolled.at(-1)).toContain("권한"));
      await (await setupUser()).click(
        screen.getByRole("tab", { name: "설정" }),
      );
      await waitFor(() => expect(scrolled.at(-1)).toContain("설정"));
    } finally {
      Element.prototype.scrollIntoView = scroll;
    }
  });

  /**
   * Counts how often the old address's section is scrolled to. The page's
   * size changes, told by hand: the DOM here lays nothing out. Timers set for
   * `LANDING_MS` are held, so a test decides when the landing time is over.
   */
  function watchLanding() {
    const scrolled: string[] = [];
    const pages: { grow: () => void; live: boolean }[] = [];
    const timeUps: { delay: number; fire: () => void }[] = [];
    const scroll = Element.prototype.scrollIntoView;
    const Observer = globalThis.ResizeObserver;
    const timeout = globalThis.setTimeout;
    Element.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.id);
    };
    globalThis.ResizeObserver = class {
      readonly watch: { grow: () => void; live: boolean };
      constructor(callback: ResizeObserverCallback) {
        this.watch = {
          grow: () => callback([], this as unknown as ResizeObserver),
          live: true,
        };
      }
      observe(target: Element) {
        if (target.id === MAIN_CONTENT_ID) pages.push(this.watch);
      }
      unobserve() {}
      disconnect() {
        this.watch.live = false;
      }
    } as unknown as typeof ResizeObserver;
    globalThis.setTimeout = ((
      callback: () => void,
      delay?: number,
      ...rest: unknown[]
    ) => {
      if (delay !== 10_000) return timeout(callback, delay, ...rest);
      timeUps.push({ delay, fire: callback });
      return timeout(() => {}, 0);
    }) as unknown as typeof setTimeout;
    return {
      landings: () => scrolled.filter((id) => id === "set-release").length,
      grow: () => {
        for (const page of pages) if (page.live) page.grow();
      },
      timeUps,
      restore: () => {
        Element.prototype.scrollIntoView = scroll;
        globalThis.ResizeObserver = Observer;
        globalThis.setTimeout = timeout;
      },
    };
  }

  test("옛 주소의 구역은 위쪽이 늦게 채워져 쪽이 자라면 다시 그 구역으로 가고, 읽는 사람이 움직이면 멈춘다", async () => {
    const { landings, grow, restore } = watchLanding();
    try {
      renderAt(`${DETAIL}?tab=release`, { ...meOk, ...agentServer().routes });
      await waitFor(() => expect(landings()).toBe(1));
      grow();
      expect(landings()).toBe(2);
      window.dispatchEvent(new Event("wheel"));
      grow();
      expect(landings()).toBe(2);
    } finally {
      restore();
    }
  });

  test("옛 주소의 구역은 10초가 지나면 쪽이 더 자라도 다시 가지 않는다", async () => {
    const { landings, grow, timeUps, restore } = watchLanding();
    try {
      renderAt(`${DETAIL}?tab=release`, { ...meOk, ...agentServer().routes });
      await waitFor(() => expect(landings()).toBe(1));
      grow();
      expect(landings()).toBe(2);
      expect(timeUps.map((timer) => timer.delay)).toEqual([10_000]);
      timeUps[0]?.fire();
      grow();
      expect(landings()).toBe(2);
    } finally {
      restore();
    }
  });

  test("설정 탭의 카드 구역은 읽기 두 칸으로 시작하고, 카드 편집은 제자리에서 열고 취소하면 버튼으로 돌아간다", async () => {
    renderAt(`${DETAIL}?tab=card`, { ...meOk, ...agentServer().routes });
    const user = await setupUser();
    const summary = await screen.findByRole("region", {
      name: "에이전트 카드",
    });
    expect(
      within(summary).getByRole("heading", { level: 2, name: "에이전트 카드" }),
    ).toBeDefined();
    expect(
      [...summary.querySelectorAll("dt")].map((term) => term.textContent),
    ).toEqual([
      "이름",
      "식별자",
      "지금 설정",
      "설명",
      "모델",
      "판단 모델",
      "답변 언어",
    ]);
    // A card naming no judgment model runs its judgments on the card's model.
    expect(
      within(summary).getByText("판단 모델", { selector: "dt" })
        .nextElementSibling?.textContent,
    ).toBe("카드 모델 사용");
    expect(
      within(summary).getByText("지금 설정", { selector: "dt" })
        .nextElementSibling?.textContent,
    ).toBe("-");
    // Settings are named by when they were saved, never by a version number.
    expect(within(summary).queryByText(/^v\d+$/)).toBeNull();
    expect(summary.textContent).not.toContain("버전");
    // What applies now, not only to new sessions.
    expect(screen.getByRole("region", { name: "지금 쓰는 값" })).toBeDefined();
    // Not released yet: the raw card is the latest save's.
    expect(screen.getByText("최신 저장 기준 · 읽기 전용")).toBeDefined();
    expect(screen.queryByLabelText("답변 언어")).toBeNull();
    expect(screen.queryByRole("heading", { name: "버전 기록" })).toBeNull();

    const edit = within(summary).getByRole("button", {
      name: "상세 설정 편집",
    });
    await user.click(edit);
    const title = screen.getByRole("heading", { name: "상세 설정" });
    expect(document.activeElement === title).toBe(true);
    expect(screen.queryByRole("heading", { name: "에이전트 카드" })).toBeNull();
    await user.selectOptions(screen.getByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "취소" }));
    const back = await screen.findByRole("button", { name: "상세 설정 편집" });
    expect(document.activeElement === back).toBe(true);
    await user.click(back);
    expect(
      (screen.getByLabelText("답변 언어") as HTMLSelectElement).value,
    ).toBe("ko");
  });

  test("다른 탭에 다녀와도 저장하지 않은 카드 입력은 남는다", async () => {
    renderAt(`${DETAIL}?tab=card`, { ...meOk, ...agentServer().routes });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "상세 설정 편집" }),
    );
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("tab", { name: "권한" }));
    await user.click(screen.getByRole("tab", { name: "설정" }));
    expect(
      (screen.getByLabelText("답변 언어") as HTMLSelectElement).value,
    ).toBe("en");
  });

  test("다른 탭으로 옮긴 뒤 끝난 저장은 설정 탭을 다시 열고 결과로 포커스를 옮긴다", async () => {
    const server = agentServer();
    const patch = server.routes[`PATCH /v1/agents/${AGENT_ID}`];
    let respond: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      respond = resolve;
    });
    const { history } = renderAt(`${DETAIL}?tab=card`, {
      ...meOk,
      ...server.routes,
      [`PATCH /v1/agents/${AGENT_ID}`]: async (request: Request) => {
        await gate;
        return patch ? patch(request) : json(500, {});
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "상세 설정 편집" }),
    );
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await user.click(screen.getByRole("tab", { name: "개요" }));
    await waitFor(() => expect(selected()).toBe("개요"));
    respond();
    const saved = await screen.findByText(/저장했습니다/);
    await waitFor(() => expect(selected()).toBe("설정"));
    expect(visiblePanel().contains(saved)).toBe(true);
    await waitFor(() => expect(tabIn(history)).toBe("settings"));
    expect(document.activeElement?.contains(saved)).toBe(true);
  });

  test("카드 편집에는 도구 체크 목록이 없고, 저장은 도구 칸 없이 카드를 보낸다", async () => {
    const { api } = renderAt(`${DETAIL}?tab=card`, {
      ...meOk,
      ...agentServer().routes,
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "상세 설정 편집" }),
    );
    await screen.findByLabelText("모델 연결");
    // The MCP and skills switches further down the tab are not the card's.
    const basics = document.getElementById("set-basic") as HTMLElement;
    expect(within(basics).queryByRole("switch")).toBeNull();
    expect(
      within(basics).queryByRole("checkbox", { name: /^Read/ }),
    ).toBeNull();

    await user.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText(/저장했습니다/);
    const patch = api.calls.find(
      (call) =>
        call.method === "PATCH" && call.path === `/v1/agents/${AGENT_ID}`,
    );
    expect(
      (patch?.body as { card: { capabilities: unknown } }).card.capabilities,
    ).toEqual({ mcp: null });
  });

  test("게시 전 개요의 켜기까지 단계는 아직 켜지지 않았다고만 하고 비어 있는 변경 이력으로 잇지 않는다", async () => {
    renderAt(DETAIL, { ...meOk, ...agentServer().routes });
    const section = (
      await screen.findByRole("heading", { name: "켜기까지" })
    ).closest("section") as HTMLElement;
    expect(
      await within(section).findByText(/아직 게시하지 않았습니다/),
    ).toBeDefined();
    expect(
      within(section).queryByRole("button", { name: "변경 이력으로" }),
    ).toBeNull();
  });

  test("최근 세션은 이 에이전트의 세션만 묻는다", async () => {
    const session = (id: string, rest: object) => ({
      id,
      title: null,
      agent: {
        id: AGENT_ID,
        name: "agent",
        release_version_no: 2,
        release_label: "2026-10-30_14:30:28",
      },
      created_by: null,
      channel: "web",
      revision: 1,
      admission_state: "active",
      status: "idle",
      runtime: null,
      repository_id: null,
      current_turn_id: null,
      queued_turn_count: 0,
      model: "model-default",
      last_event_at: null,
      created_at: "2026-10-01T00:00:00.000Z",
      updated_at: "2026-10-01T00:00:00.000Z",
      ...rest,
    });
    const { api } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      [`GET /v1/sessions${AGENT_SESSIONS_SEARCH}`]: () =>
        json(200, {
          items: [
            session("0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01", {
              title: "배포 점검",
              status: "running",
              last_event_at: "2026-10-02T00:00:00.000Z",
            }),
            // A server from before release labels: no version number stands in.
            session("1a2b3c4d-3d1e-4c7a-9b2f-5e6d7c8a9b02", {
              admission_state: "paused",
              agent: { id: AGENT_ID, name: "agent", release_version_no: 2 },
            }),
            // Its last turn a lost lease cut off, and nothing since.
            session("2b3c4d5e-3d1e-4c7a-9b2f-5e6d7c8a9b03", {
              status: "idle",
              last_turn_cut_off: true,
            }),
          ],
          next_cursor: "c2",
        }),
    });
    const table = await screen.findByRole("table", { name: "최근 세션" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(
      rows.map((row) =>
        [...row.querySelectorAll("[role=cell]")]
          .slice(0, 4)
          .map((cell) => cell.textContent?.replace(/\s+/g, " ").trim()),
      ),
    ).toEqual([
      [
        "배포 점검0f8b6a52",
        "작업 상태: 진행 중",
        "세션 상태: 열림",
        "설정: 2026-10-30_14:30:28",
      ],
      ["1a2b3c4d", "작업 상태: 쉬는 중", "세션 상태: 일시 정지됨", ""],
      [
        "2b3c4d5e",
        "작업 상태: 중단됨",
        "세션 상태: 열림",
        "설정: 2026-10-30_14:30:28",
      ],
    ]);
    expect(
      within(table)
        .getByRole("link", { name: "세션 열기: 배포 점검" })
        .getAttribute("href"),
    ).toBe("/sessions/0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01");
    expect(
      api.calls.filter((c) => c.search === AGENT_SESSIONS_SEARCH).length,
    ).toBe(1);
    const recent = table.closest("section") as HTMLElement;
    expect(
      within(recent)
        .getByRole("link", { name: "모든 세션" })
        .getAttribute("href"),
    ).toBe("/sessions");
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  const recentSessions = async () =>
    (await screen.findByRole("heading", { name: "최근 세션" })).closest(
      "section",
    ) as HTMLElement;

  test("최근 세션에 볼 세션이 없으면 빈 상태를 말하고 다시 시도는 없다", async () => {
    renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      [`GET /v1/sessions${AGENT_SESSIONS_SEARCH}`]: () =>
        json(200, { items: [], next_cursor: null }),
    });
    const section = await recentSessions();
    expect(
      await within(section).findByText(
        "이 에이전트로 만든 세션 중 볼 수 있는 세션이 없습니다.",
      ),
    ).toBeDefined();
    expect(within(section).queryByRole("button")).toBeNull();
    expect(within(section).queryByRole("table")).toBeNull();
  });

  test("최근 세션을 읽지 못하면 빈 상태가 아니라 실패를 말하고, 다시 시도한다", async () => {
    let fail = true;
    const { api } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      [`GET /v1/sessions${AGENT_SESSIONS_SEARCH}`]: () =>
        fail
          ? apiError(500, "INTERNAL", "boom")
          : json(200, { items: [], next_cursor: null }),
    });
    const section = await recentSessions();
    const retry = await within(section).findByRole("button", {
      name: "다시 시도",
    });
    expect(
      within(section).queryByText(
        "이 에이전트로 만든 세션 중 볼 수 있는 세션이 없습니다.",
      ),
    ).toBeNull();
    fail = false;
    const user = await setupUser();
    await user.click(retry);
    expect(
      await within(section).findByText(
        "이 에이전트로 만든 세션 중 볼 수 있는 세션이 없습니다.",
      ),
    ).toBeDefined();
    expect(
      api.calls.filter((c) => c.search === AGENT_SESSIONS_SEARCH).length,
    ).toBe(2);
  });

  test("셋째 칸은 이 에이전트의 사용량 합계(scope=agent)에서 최근 7일 추정 비용을 읽는다", async () => {
    const { api } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      "GET /v1/usage/summary": () => json(200, agentUsage("0.960000")),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await waitFor(() =>
      expect(figureTexts(glance)[2]).toEqual([
        "최근 7일 비용추정",
        "$0.96",
        "제공업체 청구액과 다를 수 있음",
      ]),
    );
    const asked = api.calls.filter((call) => call.path === "/v1/usage/summary");
    expect(asked).toHaveLength(1);
    const query = new URLSearchParams(asked[0]?.search);
    expect([...query.keys()].sort()).toEqual([
      "agent_id",
      "scope",
      "since",
      "until",
    ]);
    expect(query.get("scope")).toBe("agent");
    expect(query.get("agent_id")).toBe(AGENT_ID);
    const { since, until } = usagePeriod(7);
    expect(query.get("since")).toBe(since);
    expect(query.get("until")).toBe(until);
    expect(api.calls.some((call) => call.path === "/v1/usage/breakdown")).toBe(
      false,
    );
  });

  test("기간 안에 이 에이전트의 세션이 없으면 비용은 $0.00이다", async () => {
    renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      "GET /v1/usage/summary": () => json(200, agentUsage("0.000000")),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await within(glance).findByText("$0.00");
  });

  test("합계에 비용을 모르는 턴이 있으면 값 옆에 일부 미집계를 붙이고, 다 셌으면 붙이지 않는다", async () => {
    let complete = false;
    const { services } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      "GET /v1/usage/summary": () =>
        json(200, { ...agentUsage("1.250000"), cost_complete: complete }),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await waitFor(() =>
      expect(figureTexts(glance)[2]?.[1]).toBe("$1.25일부 미집계"),
    );
    complete = true;
    await services.queryClient.refetchQueries();
    await waitFor(() => expect(figureTexts(glance)[2]?.[1]).toBe("$1.25"));
  });

  for (const [status, code, reason] of [
    [403, "FORBIDDEN", "어드민과 에이전트 관리자만 볼 수 있음"],
    [500, "INTERNAL_ERROR", "불러오지 못함"],
  ] as const) {
    test(`비용 읽기가 ${status}이면 $0이 아니라 —와 이유(${reason})를 보인다`, async () => {
      const { api } = renderAt(DETAIL, {
        ...meOk,
        ...agentServer().routes,
        "GET /v1/usage/summary": () => apiError(status, code, "no"),
      });
      const glance = await screen.findByRole("list", { name: "에이전트 현황" });
      await waitFor(() =>
        expect(figureTexts(glance)[2]).toEqual([
          "최근 7일 비용추정",
          "—",
          reason,
        ]),
      );
      expect(glance.textContent).not.toContain("$0");
      // Not retried: the reason is shown at once.
      expect(
        api.calls.filter((call) => call.path === "/v1/usage/summary"),
      ).toHaveLength(1);
    });
  }

  test("다시 읽기가 실패하면 앞서 읽은 비용을 두지 않고 —와 이유를 보인다", async () => {
    let fail = false;
    const { services } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      "GET /v1/usage/summary": () =>
        fail
          ? apiError(500, "INTERNAL_ERROR", "boom")
          : json(200, agentUsage("2.000000")),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await within(glance).findByText("$2.00");
    fail = true;
    await services.queryClient.refetchQueries();
    await waitFor(() =>
      expect(figureTexts(glance)[2]).toEqual([
        "최근 7일 비용추정",
        "—",
        "불러오지 못함",
      ]),
    );
  });

  test("개요 지표는 시안 순서로 답변 대기·진행 중·최근 7일 비용이고, 수는 에이전트 목록의 summary에서 읽는다", async () => {
    const { api } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      "GET /v1/agents": () =>
        json(200, {
          items: [
            listed("00000000-0000-4000-8000-0000000000aa", {
              needs_input_count: 9,
              running_count: 9,
            }),
            listed(AGENT_ID, { needs_input_count: 2, running_count: 0 }),
          ],
          next_cursor: null,
        }),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await waitFor(() =>
      expect(figureTexts(glance).slice(0, 2)).toEqual([
        ["답변 대기", "2", "담당자가 답할 요청"],
        ["진행 중", "0", "지금 실행 중인 세션"],
      ]),
    );
    expect(figureTexts(glance)[2]?.[0]).toBe("최근 7일 비용추정");
    const lists = api.calls.filter((call) => call.path === "/v1/agents");
    expect(lists).toHaveLength(1);
    expect(lists[0]?.search).toContain("include=summary");
  });

  test("수를 읽지 못하면 두 칸은 —와 이유를 보인다", async () => {
    renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      "GET /v1/agents": () => apiError(500, "INTERNAL_ERROR", "boom"),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await waitFor(() =>
      expect(figureTexts(glance).slice(0, 2)).toEqual([
        ["답변 대기", "—", "불러오지 못함"],
        ["진행 중", "—", "불러오지 못함"],
      ]),
    );
  });

  test("다시 읽기가 실패하면 앞서 읽은 수를 그대로 두지 않고 —와 이유를 보인다", async () => {
    let fail = false;
    const { services } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      "GET /v1/agents": () =>
        fail
          ? apiError(500, "INTERNAL_ERROR", "boom")
          : json(200, {
              items: [
                listed(AGENT_ID, { needs_input_count: 2, running_count: 1 }),
              ],
              next_cursor: null,
            }),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await waitFor(() =>
      expect(figureTexts(glance)[0]).toEqual([
        "답변 대기",
        "2",
        "담당자가 답할 요청",
      ]),
    );
    fail = true;
    await services.queryClient.refetchQueries({ queryKey: keys.agents });
    await waitFor(() =>
      expect(figureTexts(glance).slice(0, 2)).toEqual([
        ["답변 대기", "—", "불러오지 못함"],
        ["진행 중", "—", "불러오지 못함"],
      ]),
    );
  });

  test("관리자에게 수와 이 에이전트의 최근 7일 비용이 보인다", async () => {
    renderAt(DETAIL, {
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
      ...agentServer().routes,
      "GET /v1/agents": () =>
        json(200, {
          items: [listed(AGENT_ID, { needs_input_count: 1, running_count: 3 })],
          next_cursor: null,
        }),
      "GET /v1/usage/summary": () => json(200, agentUsage("0.420000")),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await waitFor(() =>
      expect(figureTexts(glance)).toEqual([
        ["답변 대기", "1", "담당자가 답할 요청"],
        ["진행 중", "3", "지금 실행 중인 세션"],
        ["최근 7일 비용추정", "$0.42", "제공업체 청구액과 다를 수 있음"],
      ]),
    );
  });

  for (const [name, answer, shown, validate] of [
    [
      "단가 미상 호출만 있으면 최근 7일 비용이 $0.00이 아니라 금액 미상이다",
      {
        ...agentUsage("0.000000"),
        unknown_price: { call_count: 2, token_count: 10 },
      },
      "금액 미상 (단가 미상 2건)",
      "strict",
    ],
    [
      "단가를 아는 비용과 단가 미상 호출이 섞이면 금액 + 단가 미상 N건이다",
      {
        ...agentUsage("0.420000"),
        unknown_price: { call_count: 3, token_count: 10 },
      },
      "$0.42 + 단가 미상 3건",
      "strict",
    ],
    [
      "unknown_price 없는 옛 API의 답은 금액만 쓴다",
      (({ unknown_price: _, ...old }) => old)(agentUsage("0.420000")),
      "$0.42",
      "warn",
    ],
  ] as const) {
    test(name, async () => {
      renderAt(
        DETAIL,
        {
          "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
          ...agentServer().routes,
          "GET /v1/agents": () =>
            json(200, {
              items: [
                listed(AGENT_ID, { needs_input_count: 0, running_count: 0 }),
              ],
              next_cursor: null,
            }),
          "GET /v1/usage/summary": () => json(200, answer),
        },
        "ko",
        validate,
      );
      const glance = await screen.findByRole("list", { name: "에이전트 현황" });
      await waitFor(() => expect(figureTexts(glance)[2]?.[1]).toBe(shown));
    });
  }

  test("이 에이전트를 맡은 구성원에게는 수는 —지만 비용은 보인다", async () => {
    renderAt(DETAIL, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/administered-agents": () =>
        json(200, { items: [agentServer().detail().agent] }),
      ...agentServer().routes,
      "GET /v1/usage/summary": () => json(200, agentUsage("3.100000")),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await waitFor(() =>
      expect(figureTexts(glance)[2]).toEqual([
        "최근 7일 비용추정",
        "$3.10",
        "제공업체 청구액과 다를 수 있음",
      ]),
    );
  });

  test("에이전트 목록을 못 읽고 비용도 거절된 구성원에게는 세 칸 모두 —와 이유이고 목록은 묻지 않는다", async () => {
    const { api } = renderAt(DETAIL, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/administered-agents": () => json(200, { items: [] }),
      ...agentServer().routes,
      "GET /v1/usage/summary": () => apiError(403, "FORBIDDEN", "no"),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await waitFor(() =>
      expect(figureTexts(glance)).toEqual([
        ["답변 대기", "—", "어드민만 볼 수 있음"],
        ["진행 중", "—", "어드민만 볼 수 있음"],
        ["최근 7일 비용추정", "—", "어드민과 에이전트 관리자만 볼 수 있음"],
      ]),
    );
    // The dash is not read out; the reason under it is.
    expect(
      within(glance)
        .getAllByText("—")
        .every((dash) => dash.getAttribute("aria-hidden") === "true"),
    ).toBe(true);
    expect(api.calls.some((call) => call.path === "/v1/agents")).toBe(false);
  });

  test("머리 태그는 지금 설정이 있는 에이전트를 목록과 같은 상태 이름으로 부른다", async () => {
    const server = agentServer();
    await released(server);
    renderAt(DETAIL, { ...meOk, ...server.routes });
    const heading = await screen.findByRole("heading", { level: 1 });
    await waitFor(() =>
      expect(heading.nextElementSibling?.textContent).toBe("활성"),
    );
  });

  test("일시 정지된 에이전트는 최신 release가 켜져 있어도 켜짐이라 하지 않는다", async () => {
    const server = agentServer();
    const path = `/v1/agents/${AGENT_ID}`;
    await released(server);
    const release = server.detail().releases[0];
    const live = server.detail();
    expect(live.agent.active_release_id).toBe(release?.id ?? "");
    renderAt(DETAIL, {
      ...meOk,
      ...server.routes,
      [`GET ${path}`]: () =>
        json(200, {
          ...live,
          agent: { ...live.agent, status: "paused" },
        }),
    });
    const section = (
      await screen.findByRole("heading", { name: "켜기까지" })
    ).closest("section") as HTMLElement;
    expect(await within(section).findByText("할 일 있음")).toBeDefined();
    expect(within(section).queryByText("켜짐")).toBeNull();
    expect(
      screen.getByRole("heading", { level: 1 }).nextElementSibling?.textContent,
    ).toBe("일시 정지");
    expect(
      within(section).getByText(
        "에이전트가 일시 정지 상태라 새 세션이 이 에이전트를 쓰지 않습니다.",
      ),
    ).toBeDefined();
    expect(
      within(section).queryByRole("button", { name: "변경 이력으로" }),
    ).toBeNull();
    expect(section.textContent).not.toContain("지금 설정을 씁니다.");
    const user = await setupUser();
    await user.click(screen.getByRole("tab", { name: "설정" }));
    const summary = await screen.findByRole("region", {
      name: "에이전트 카드",
    });
    expect(
      within(summary).getByText(/일시 정지 상태라 새 세션은 쓰지 않습니다/),
    ).toBeDefined();
    expect(within(summary).queryByText(/^지금 설정입니다/)).toBeNull();
  });

  for (const [status, label] of [
    ["paused", "일시 정지"],
    ["archived", "보관됨"],
  ] as const) {
    test(`${label} 에이전트는 더 새로 저장한 버전이 쓰지 않는 중이어도 상태 때문에 새 세션이 쓰지 않는다고만 하고 [이 설정 쓰기]를 두지 않는다`, async () => {
      const server = agentServer();
      const path = `/v1/agents/${AGENT_ID}`;
      const card = server.versions[0]?.card;
      if (!card) throw new Error("fake agent has no version");
      await released(server);
      await released(server, { ...card, language: "en" });
      await backTo(server, 1);
      const live = server.detail();
      renderAt(DETAIL, {
        ...meOk,
        ...server.routes,
        [`GET ${path}`]: () =>
          json(200, { ...live, agent: { ...live.agent, status } }),
      });
      const step = await activateStep();
      await waitFor(() =>
        expect(stepText(step)).toBe(
          `에이전트가 ${label} 상태라 새 세션이 이 에이전트를 쓰지 않습니다.`,
        ),
      );
      expect(within(step).queryByRole("button")).toBeNull();
    });
  }

  test("일부러 v2로 되돌려 둔 에이전트는 할 일이 아니라서 설정 쓰기 단계가 완료이고 머리 배지는 켜짐이며, 버전 번호도 [이 설정 쓰기]도 없이 지금 설정을 쓴다고만 한다", async () => {
    const server = agentServer();
    const card = server.versions[0]?.card;
    if (!card) throw new Error("fake agent has no version");
    await released(server);
    await released(server, { ...card, language: "en" });
    await released(server, { ...card, language: "ja" });
    await backTo(server, 2);
    expect(server.detail().draft).toBeNull();
    renderAt(DETAIL, { ...meOk, ...server.routes });
    const step = await activateStep();
    await waitFor(() => expect(stepText(step)).toBe("지금 설정을 씁니다."));
    expect(within(step).queryByRole("button")).toBeNull();
    expect(step.textContent).toContain("(완료)");
    expect(step.textContent).not.toContain("(할 일)");
    const section = step.closest("section") as HTMLElement;
    expect(within(section).getByText("켜짐")).toBeDefined();
    expect(within(section).queryByText("할 일 있음")).toBeNull();
  });

  test("에이전트를 관리하지 않는 구성원에게도 지금 설정을 쓴다는 말만 있고 단추는 없다", async () => {
    const server = agentServer();
    const card = server.versions[0]?.card;
    if (!card) throw new Error("fake agent has no version");
    await released(server);
    await released(server, { ...card, language: "en" });
    await backTo(server, 1);
    renderAt(DETAIL, {
      ...server.routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    // Access is read-only once the page has told so; before that no button.
    await screen.findByText(/설정을 볼 수만 있습니다/);
    const step = await activateStep();
    await waitFor(() => expect(stepText(step)).toBe("지금 설정을 씁니다."));
    expect(within(step).queryByRole("button")).toBeNull();
  });

  test("가장 최근에 저장한 버전을 쓰면 개요는 버전 번호 없이 지금 설정을 쓴다고만 한다", async () => {
    const server = agentServer();
    const card = server.versions[0]?.card;
    if (!card) throw new Error("fake agent has no version");
    await released(server);
    await released(server, { ...card, language: "en" });
    renderAt(DETAIL, { ...meOk, ...server.routes });
    const step = await activateStep();
    await waitFor(() => expect(stepText(step)).toBe("지금 설정을 씁니다."));
    expect(within(step).queryByRole("button")).toBeNull();
  });

  test("release만 만들고 켜지 않은 version은 아직 쓰지 않는 설정이라고만 하고 변경 이력은 말하지 않는다", async () => {
    const server = agentServer();
    server.releases.push(releaseFixture(0));
    expect(server.detail().releases).toHaveLength(1);
    renderAt(`${DETAIL}?tab=card`, { ...meOk, ...server.routes });
    const summary = await screen.findByRole("region", {
      name: "에이전트 카드",
    });
    expect(
      await within(summary).findByText("아직 쓰지 않는 설정입니다. 읽기 전용."),
    ).toBeDefined();
    expect(summary.textContent).not.toContain("변경 이력");
  });

  test("version이 없는 에이전트도 설정 탭에 이름과 식별자를 보인다", async () => {
    const server = agentServer();
    const path = `/v1/agents/${AGENT_ID}`;
    renderAt(`${DETAIL}?tab=card`, {
      ...meOk,
      ...server.routes,
      [`GET ${path}`]: () => json(200, { ...server.detail(), versions: [] }),
    });
    const summary = await screen.findByRole("region", {
      name: "에이전트 카드",
    });
    await waitFor(() =>
      expect(
        within(summary).getByText("식별자", { selector: "dt" })
          .nextElementSibling?.textContent,
      ).toBe("billing"),
    );
    expect(within(summary).queryByText("역할", { selector: "dt" })).toBeNull();
  });

  test("릴리스가 없으면 머리의 새 세션 버튼이 꺼지고 이유를 읽어 주며 페이지에도 보인다", async () => {
    const { history } = renderAt(DETAIL, { ...meOk, ...agentServer().routes });
    const user = await setupUser();
    const button = await screen.findByRole("button", {
      name: "이 에이전트로 새 세션",
    });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.getElementById(button.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toContain("게시하기 전에는 세션을 시작할 수 없습니다");
    expect(
      screen
        .getAllByText(/게시하기 전에는 세션을 시작할 수 없습니다/)
        .filter((node) => node.closest("[hidden]") === null),
    ).toHaveLength(1);
    await user.click(button);
    expect(history.location.pathname).toBe(DETAIL);
  });

  test("설정 탭은 카드를 읽기 전용으로 보이고 원문 JSON을 함께 둔다", async () => {
    renderAt(`${DETAIL}?tab=card`, {
      ...meOk,
      ...agentServer({ description: "결제 문의 담당" }).routes,
    });
    const summary = await screen.findByRole("region", {
      name: "에이전트 카드",
    });
    const value = (term: string) =>
      within(summary).getByText(term, { selector: "dt" }).nextElementSibling
        ?.textContent;
    await waitFor(() => expect(value("설명")).toBe("결제 문의 담당"));
    expect(within(summary).queryByText("에이전트 지시문")).toBeNull();
    expect(value("식별자")).toBe("billing");
    expect(value("모델")).toBe("claude-sonnet-5");
    expect(within(summary).queryByText("쓸 수 있는 도구")).toBeNull();
    expect(within(summary).queryByText("금지 도구")).toBeNull();
    expect(within(summary).queryByRole("textbox")).toBeNull();
    const raw = screen
      .getByRole("region", { name: "카드 원문" })
      .querySelector("pre");
    expect(JSON.parse(raw?.textContent ?? "").model).toBe("claude-sonnet-5");
  });

  test("카드 원문을 복사하면 버튼이 복사했다고 바뀌고, 실패하면 직접 복사하라고 한다", async () => {
    renderAt(`${DETAIL}?tab=card`, { ...meOk, ...agentServer().routes });
    const section = await screen.findByRole("region", { name: "카드 원문" });
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const written: string[] = [];
    let refuse = true;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (refuse) throw new Error("denied");
          written.push(text);
        },
      },
    });
    try {
      const button = within(section).getByRole("button", { name: "복사" });
      button.click();
      await within(section).findByText(
        "복사하지 못했습니다. 원문을 직접 선택해 복사하세요.",
      );
      expect(button.textContent).toBe("복사");

      refuse = false;
      button.click();
      await waitFor(() => expect(button.textContent).toBe("복사했습니다"));
      expect(written).toEqual([
        section.querySelector("pre")?.textContent ?? "",
      ]);
      expect(
        within(section).queryByText(
          "복사하지 못했습니다. 원문을 직접 선택해 복사하세요.",
        ),
      ).toBeNull();
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  test("관리하지 않는 구성원에게 권한 탭은 담당 팀과 관리자 목록만 보이고 편집 행동이 없다", async () => {
    renderAt(`${DETAIL}?tab=admins`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    const panel = await screen.findByRole("tabpanel");
    await within(panel).findByText("재무");
    await within(panel).findByText(/담당 팀과 별개로/);
    expect(within(panel).queryByRole("button")).toBeNull();
    expect(within(panel).queryByRole("combobox")).toBeNull();
  });

  test("영어 화면도 탭 이름을 옮긴다", async () => {
    renderAt(DETAIL, { ...meOk, ...agentServer().routes }, "en");
    const list = await screen.findByRole("tablist", { name: "Agent details" });
    expect(
      within(list)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual([
      "Overview",
      "Settings",
      "Access",
      "Memory",
      "Scheduled runs",
      "Slack",
      "GitHub",
      "Conversations",
      "Proposals",
    ]);
  });

  test("릴리스는 만든 시각으로 불리고, 이전 릴리스는 활성이었던 기간을 보인다", async () => {
    const server = agentServer();
    await released(server);
    const first = server.versions[0] as (typeof server.versions)[number];
    server.versions.push({
      ...first,
      id: "7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f",
      version_no: 2,
      content_sha256: "f".repeat(64),
      card: { ...first.card, language: "en" },
    });
    await released(server, server.versions[1]?.card);
    renderAt(`${DETAIL}?tab=release`, { ...meOk, ...server.routes });
    const heading = await screen.findByRole("heading", { level: 1 });
    await waitFor(() =>
      expect(heading.nextElementSibling?.textContent).toBe("활성"),
    );
    const table = await screen.findByRole("table");
    expect(
      within(table).getAllByRole("row").slice(1).map(releaseCells),
    ).toEqual([
      [
        "2026-10-11_10:01:00",
        "지금 설정",
        "2026-10-11T02:01:00.000Z",
        "구성원",
      ],
      [
        "2026-10-11_10:00:00",
        "이전",
        "2026-10-11T02:00:00.000Z ~ 2026-10-11T02:01:00.000Z",
        "구성원",
      ],
    ]);
    // Each end reads relative, with the exact instant in its tooltip, in
    // the locale's period form.
    const previous = within(table).getAllByRole("row")[2] as HTMLElement;
    const period = within(previous).getAllByRole("cell")[2];
    const end = (iso: string) =>
      `${formatRelativeTime(iso, "ko")}${formatExactTime(iso, "ko")}`;
    expect(period?.textContent).toBe(
      `${end("2026-10-11T02:00:00.000Z")} ~ ${end("2026-10-11T02:01:00.000Z")}`,
    );
  });

  test("이름·활성화 시각이 없는 예전 API 응답이면 지금 설정을 만든 시각과 —로 보이고 깨지지 않는다", async () => {
    const server = agentServer();
    await released(server);
    for (const release of server.releases as Record<string, unknown>[]) {
      delete release.label;
      delete release.activated_at;
      delete release.deactivated_at;
    }
    renderAt(
      `${DETAIL}?tab=release`,
      { ...meOk, ...server.routes },
      "ko",
      "warn",
    );
    const heading = await screen.findByRole("heading", { level: 1 });
    await waitFor(() =>
      expect(heading.nextElementSibling?.textContent).toBe("활성"),
    );
    const table = await screen.findByRole("table");
    expect(
      within(table).getAllByRole("row").slice(1).map(releaseCells),
    ).toEqual([["2026-10-11T01:00:00.000Z", "지금 설정", "—", "구성원"]]);
  });

  test("변경 이력 구역은 기록 표만 두고 자격 연결은 권한 탭에 있으며, 만든 사람은 구성원 이름으로 쓴다", async () => {
    const server = agentServer();
    await released(server);
    renderAt(`${DETAIL}?tab=release`, {
      ...meOk,
      ...server.routes,
      "GET /v1/members": () =>
        json(
          200,
          memberPage({
            items: [
              {
                user_id: USER_ID,
                email: "minho@acme.test",
                display_name: "이민호",
                role: "admin",
                disabled_at: null,
                created_at: "2026-10-01T00:00:00.000Z",
              },
            ],
            next_cursor: null,
          }),
        ),
    });
    const table = await screen.findByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["저장 시각", "상태", "쓴 기간", "만든 사람", "동작"]);
    const row = within(table).getAllByRole("row")[1] as HTMLElement;
    // The column and the saved-at cell's narrow-only list both say it.
    await within(row).findAllByText("이민호");
    expect(releaseCells(row)).toEqual([
      "2026-10-11_10:00:00",
      "지금 설정",
      "2026-10-11T02:00:00.000Z",
      "이민호",
    ]);
    expect(row.textContent).toContain("지금 설정");
    // A narrow table keeps the saved-at and action columns; the saved-at
    // cell shows the status and lists every column it drops, the
    // activation as a time.
    expect(table.dataset.narrowAt).toBe("860");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .filter((head) => head.dataset.hideNarrow !== "true")
        .map((head) => head.textContent),
    ).toEqual(["저장 시각", "동작"]);
    expect(table.style.getPropertyValue("--grid-table-narrow-columns")).toBe(
      "minmax(0,1fr) max-content",
    );
    expect(
      within(row)
        .getAllByRole("cell")
        .filter(
          (cell) =>
            !cell.className.includes("[@container(max-width:860px)]:hidden"),
        ),
    ).toHaveLength(2);
    const narrowStatus = row.querySelector(
      "span[class*='[@container(max-width:860px)]:flex']",
    );
    expect(narrowStatus?.className).toContain("hidden");
    expect(narrowStatus?.textContent).toBe("지금 설정");
    const narrow = row.querySelector("dl");
    expect(narrow?.className).toContain("hidden");
    expect(narrow?.className).toContain("[@container(max-width:860px)]:flex");
    expect(
      [...(narrow?.querySelectorAll("dt") ?? [])].map((term) => [
        term.textContent,
        term.nextElementSibling?.textContent,
      ]),
    ).toEqual([
      ["쓴 기간", expect.any(String)],
      ["만든 사람", "이민호"],
    ]);
    expect(narrow?.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-10-11T02:00:00.000Z",
    );
    expect(
      within(releaseSection())
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual(["변경 이력"]);
  });

  test("구성원 목록은 설정 탭을 열 때 읽고, 다른 탭을 볼 때는 읽지 않는다", async () => {
    const server = agentServer();
    await released(server);
    const { api } = renderAt(DETAIL, {
      ...meOk,
      ...server.routes,
      "GET /v1/members": () =>
        json(200, memberPage({ items: [], next_cursor: null })),
    });
    const user = await setupUser();
    const memberReads = () =>
      api.calls.filter((c) => c.path === "/v1/members").length;
    await user.click(await screen.findByRole("tab", { name: "권한" }));
    expect(memberReads()).toBe(0);
    await user.click(screen.getByRole("tab", { name: "설정" }));
    await waitFor(() => expect(memberReads()).toBe(1));
  });

  test("구성원 목록을 못 읽으면 만든 사람을 '구성원'으로 쓴다", async () => {
    const server = agentServer();
    await released(server);
    renderAt(`${DETAIL}?tab=release`, {
      ...meOk,
      ...server.routes,
      "GET /v1/members": () => apiError(500, "INTERNAL_ERROR", "boom"),
    });
    const table = await screen.findByRole("table");
    const row = within(table).getAllByRole("row")[1] as HTMLElement;
    await waitFor(() => expect(row.textContent).toContain("구성원"));
  });

  test("release가 없으면 빈 상태만 보이고 릴리스를 만드는 단추는 없다", async () => {
    renderAt(`${DETAIL}?tab=release`, { ...meOk, ...agentServer().routes });
    expect(await screen.findByText("아직 쓴 설정이 없습니다.")).toBeDefined();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: "새 릴리스" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

/** Goes back to the release of version `no`, as the change history does. */
async function backTo(server: ReturnType<typeof agentServer>, no: number) {
  const versionId = server.versions.find((v) => v.version_no === no)?.id;
  const release = server.releases.find((r) => r.version_id === versionId);
  const response = await server.routes[`POST /v1/agents/${AGENT_ID}/activate`](
    new Request("https://console.test/", {
      method: "POST",
      body: JSON.stringify({
        release_id: release?.id,
        expected_revision: server.detail().agent.activation_revision,
      }),
    }),
  );
  if (!response.ok) throw new Error(`going back failed: ${response.status}`);
}

/** The overview's "use the settings" step, once the overview is drawn. */
async function activateStep() {
  const section = (
    await screen.findByRole("heading", { name: "켜기까지" })
  ).closest("section") as HTMLElement;
  return within(section).getByText("설정 쓰기").closest("li") as HTMLElement;
}

/** The step's description line, under its title and apart from its button. */
const stepText = (step: HTMLElement) =>
  step.querySelector("div")?.children[1]?.textContent ?? "";

/** One release of version 1, activated, as the server would hold it. */
async function released(
  server: ReturnType<typeof agentServer>,
  card = server.versions.at(-1)?.card,
) {
  await server.routes[`PATCH /v1/agents/${AGENT_ID}`](
    new Request("https://console.test/", {
      method: "PATCH",
      body: JSON.stringify({ card, connection_id: "anthropic-main" }),
    }),
  );
}
