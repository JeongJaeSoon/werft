import { describe, expect, test } from "bun:test";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { MAIN_CONTENT_ID } from "../../components/main.tsx";
import { agentAdminReads } from "../../test-support/agent-admins.ts";
import { agentMenu } from "../../test-support/agent-menu.ts";
import {
  AGENT_ID,
  agentServer,
  TEAM_ID,
} from "../../test-support/fake-agents.ts";
import {
  apiError,
  GITHUB_SETTINGS,
  githubConnection,
  githubInstallation,
  githubSettings,
  json,
  me,
  memberMe,
  USER_ID,
  WORKSPACE_ID,
} from "../../test-support/fake-api.ts";
import { workSession } from "../../test-support/fake-work.ts";
import { appHarness } from "../../test-support/render-app.tsx";
import { usagePeriod } from "../usage.tsx";

const { act, renderAt, screen, waitFor, within } = await appHarness();

const meOk = { "GET /v1/auth/me": () => json(200, me()) };
const DETAIL = `/agents/${AGENT_ID}`;
const PATH = `/v1/agents/${AGENT_ID}`;
const AT = "2026-12-16T05:20:00.000Z";
const INSTALLATION_ID = crypto.randomUUID();
const AGENT_SESSIONS_SEARCH = `?agent_id=${AGENT_ID}&limit=5`;

const menu = agentMenu(screen);
/** What stands on the title's line beside the name. */
const besideTitle = (heading: HTMLElement) =>
  heading.closest("[data-slot=page-title]")?.nextElementSibling?.textContent;
const historyCells = (row: HTMLElement) =>
  within(row)
    .getAllByRole("cell")
    .slice(0, 2)
    .map((cell) => {
      // A face with no photo draws initials, which no one is read.
      const said = cell.cloneNode(true) as HTMLElement;
      for (const drawn of said.querySelectorAll("[aria-hidden=true]"))
        drawn.remove();
      return said.textContent;
    });
/** Every page but the overview: its name, and the `tab` of its address. */
const PAGES = [
  ["대화 기록", "conversations"],
  ["일반", "general"],
  ["모델과 지침", "instructions"],
  ["기억", "memory"],
  ["스킬", "skills"],
  ["루틴", "routines"],
  ["Slack", "slack"],
  ["GitHub", "github"],
  ["MCP 서버", "mcp"],
  ["비밀 값", "secrets"],
  ["외부 사이트 접속", "network"],
  ["격리와 Docker", "runtime"],
  ["사람과 권한", "permissions"],
  ["예산", "budget"],
  ["변경 이력", "history"],
] as const;
/** The menu's groups: a group's title, if it has one, then its rows. */
const menuGroups = (nav: HTMLElement) =>
  [...nav.children]
    .filter((group) => group.querySelector("a"))
    .map((group) =>
      [...group.querySelectorAll("[data-slot=app-nav-group], a")].map(
        (said) => said.textContent,
      ),
    );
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
  const { since, until } = usagePeriod(30);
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
/** What the agent cost with its conversations, and its sessions' summary. */
const costed = (micros: number, summary: object = agentUsage("0.500000")) => ({
  "GET /v1/usage/agent-costs": () =>
    json(200, {
      since: usagePeriod(30).since,
      items: [{ agent_id: AGENT_ID, cost_micros: micros }],
    }),
  "GET /v1/usage/summary": () => json(200, summary),
});
/** A GET /v1/sessions/counts answer. */
const sessionCounts = (running: number, needs_input: number) => ({
  counts: {
    queued: 0,
    running,
    needs_input,
    idle: 0,
    failed: 0,
    stopped: 0,
    cut_off: 0,
  },
  total: running + needs_input,
});

describe("에이전트 상세 탭", () => {
  test("메뉴가 시안의 묶음과 순서이고, 누르면 주소의 tab이 따라가고 뒤로 가면 앞 쪽이다", async () => {
    const user = await setupUser();
    const { history } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
    });
    const list = await menu.ready();
    // A group is its title, if it has one, and its rows.
    expect(menuGroups(list)).toEqual([
      ["개요", "대화 기록"],
      ["기본", "일반", "모델과 지침", "기억", "스킬", "루틴"],
      ["연결", "Slack", "GitHub", "MCP 서버", "비밀 값"],
      ["실행 환경", "외부 사이트 접속", "격리와 Docker"],
      ["관리", "사람과 권한", "예산", "변경 이력"],
    ]);
    expect(menu.open()).toBe("개요");
    expect(tabIn(history)).toBeNull();

    for (const [name, tab] of PAGES) {
      await user.click(menu.row(name));
      await waitFor(() => expect(menu.open()).toBe(name));
      expect(tabIn(history)).toBe(tab);
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(name);
      // One page at a time.
      expect(
        document.querySelectorAll(
          "[role=presentation][data-slot=tabs-content]:not([hidden])",
        ),
      ).toHaveLength(1);
    }
    await act(async () => history.back());
    await waitFor(() => expect(menu.open()).toBe("예산"));
    await user.click(menu.row("개요"));
    await waitFor(() => expect(tabIn(history)).toBeNull());
  });

  test("머리에는 대화 열기와 긴급 정지가 있고, 목록으로 돌아가는 길은 제목 위 위치 줄의 링크 하나다", async () => {
    const server = agentServer();
    await published(server);
    renderAt(DETAIL, { ...meOk, ...server.routes });
    const heading = await screen.findByRole("heading", { level: 1 });
    const header = heading.closest("header") as HTMLElement;
    const trail = await within(header).findByRole("navigation", {
      name: "위치",
    });
    expect(
      within(trail)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([["에이전트", "/agents"]]);
    // No button back to the list beside the trail's link.
    const talk = await within(header).findByRole("link", { name: "대화 열기" });
    expect(talk.getAttribute("href")).toBe(`/dm/${AGENT_ID}?tab=team`);
    expect(within(header).getAllByRole("link")).toHaveLength(2);
    expect(
      within(header)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["긴급 정지"]);
    // The keyboard reaches the title, then the way to the talk.
    expect(
      heading.compareDocumentPosition(talk) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test.each([
    ["ko", "대화 열기"],
    ["en", "Open conversation"],
    ["ja", "会話を開く"],
  ] as const)(
    "휴대폰의 개요는 맨 위 줄에서 대화를 연다 (%s)",
    async (locale, name) => {
      const server = agentServer();
      await published(server);
      setViewport({ width: 390, height: 844 });
      try {
        renderAt(DETAIL, { ...meOk, ...server.routes }, locale);
        const talk = await screen.findByRole("link", { name });
        expect(talk.closest("[data-slot=phone-header]") === null).toBe(false);
        expect(talk.getAttribute("href")).toBe(`/dm/${AGENT_ID}?tab=team`);
      } finally {
        setViewport({ width: 1440, height: 900 });
      }
    },
  );

  const EMERGENCY = { stopped_at: AT, stopped_by: null, reason: "점검" };
  test.each([
    ["paused", null, false],
    ["archived", null, false],
    // Its talk says it is stopped, as the lists' rows lead there too.
    ["paused", EMERGENCY, true],
  ] as const)(
    "%s 에이전트(긴급 정지 %p)의 개요에 대화 열기가 있는가: %p",
    async (status, emergency_stop, shown) => {
      const server = agentServer();
      await published(server);
      const detail = server.detail();
      renderAt(DETAIL, {
        ...meOk,
        ...server.routes,
        [`GET ${PATH}`]: () =>
          json(200, {
            ...detail,
            agent: { ...detail.agent, status, emergency_stop },
          }),
      });
      await screen.findByRole("list", { name: "에이전트 현황" });
      expect(screen.queryAllByRole("link", { name: "대화 열기" })).toHaveLength(
        shown ? 1 : 0,
      );
    },
  );

  test("상태와 모델은 제목 줄의 이름 옆에 있되 제목 이름에 섞이지 않고, 설명 줄에는 설명과 담당 팀을 둔다", async () => {
    renderAt(DETAIL, {
      ...meOk,
      ...agentServer({ description: "결제 문의 담당" }).routes,
    });
    const heading = await screen.findByRole("heading", {
      level: 1,
      name: "결제 담당",
    });
    await waitFor(() =>
      expect(besideTitle(heading)).toBe("게시 전claude-sonnet-5"),
    );
    const description = document.getElementById(
      heading.getAttribute("aria-describedby") ?? "",
    );
    expect(description?.textContent).toBe("결제 문의 담당 · 재무");
  });

  test("주소의 tab으로 다시 열면 그 쪽이다", async () => {
    const { history } = renderAt("/agents", {
      ...meOk,
      ...agentServer().routes,
    });
    await act(async () => history.push(`${DETAIL}?tab=permissions`));
    await menu.ready();
    expect(menu.open()).toBe("사람과 권한");
    expect(
      within(menu.page()).getByRole("heading", { name: "담당 팀", level: 2 }),
    ).toBeDefined();
    await act(async () => history.back());
    await waitFor(() => expect(history.location.pathname).toBe("/agents"));
  });

  test("모르는 tab 값은 개요로 연다", async () => {
    renderAt(`${DETAIL}?tab=nope`, { ...meOk, ...agentServer().routes });
    await menu.ready();
    expect(menu.open()).toBe("개요");
  });

  // Each address from before the pages, and what it opens: the page, the tab
  // of its own that page shows, and the section scrolled to.
  for (const [old, name, hash, inner, section] of [
    ["settings", "일반"],
    ["settings#set-basic", "일반"],
    ["settings#set-instr", "모델과 지침", "#set-instr", undefined, "set-instr"],
    [
      "settings#set-isolation",
      "격리와 Docker",
      "#set-isolation",
      undefined,
      "set-isolation",
    ],
    [
      "settings#set-docker",
      "격리와 Docker",
      "#set-docker",
      undefined,
      "set-docker",
    ],
    ["settings#set-skills", "스킬"],
    ["settings#set-mcp", "MCP 서버"],
    [
      "settings#set-packages",
      "외부 사이트 접속",
      "#set-packages",
      "허용 주소",
      "set-packages",
    ],
    ["settings#set-release", "변경 이력"],
    ["settings#set-budget", "예산"],
    ["settings#set-danger", "일반", "#set-danger", undefined, "set-danger"],
    ["card", "일반"],
    ["release", "변경 이력"],
    ["connect", "MCP 서버"],
    [
      "connect#con-account",
      "MCP 서버",
      "#con-account",
      undefined,
      "con-account",
    ],
    ["connect#con-addr", "외부 사이트 접속", "#con-log", "접속 기록"],
    ["connect#con-secret", "비밀 값", "", "비밀 값"],
    ["connect#con-web", "외부 사이트 접속", "#con-web", "웹 검색·웹 읽기"],
    ["access", "MCP 서버"],
    ["permissions#acc-addr", "외부 사이트 접속", "", "허용 주소"],
    ["permissions#acc-secret", "비밀 값", "", "비밀 값"],
    ["permissions#acc-web", "외부 사이트 접속", "#con-web", "웹 검색·웹 읽기"],
    ["admins", "사람과 권한", "#acc-admins", undefined, "acc-admins"],
    ["conversations#watch", "루틴", "#watching", "추적 중인 작업"],
  ] as const satisfies readonly (readonly [
    string,
    string,
    string?,
    (string | undefined)?,
    string?,
  ])[]) {
    test(`옛 주소 tab=${old}는 ${[name, inner, section].filter(Boolean).join(" › ")}(으)로 열린다`, async () => {
      const scrolled: string[] = [];
      const scroll = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (this: HTMLElement) {
        scrolled.push(this.id);
      };
      try {
        const [oldTab, oldHash] = old.split("#");
        const { history } = renderAt(
          `${DETAIL}?tab=${oldTab}&judgment_answer=replied${oldHash ? `#${oldHash}` : ""}`,
          { ...meOk, ...agentServer().routes },
        );
        await menu.ready();
        expect(menu.open()).toBe(name);
        const tab = PAGES.find(([page]) => page === name)?.[1];
        expect(history.location.search).toBe(
          `?tab=${tab}&judgment_answer=replied`,
        );
        expect(history.location.hash).toBe(hash ?? "");
        // Replaced, not pushed: Back leaves the page instead of redirecting again.
        expect(history.length).toBe(1);
        if (inner)
          expect(
            within(menu.page()).getByRole("tab", { selected: true })
              .textContent,
          ).toBe(inner);
        if (section) {
          expect(menu.page().contains(document.getElementById(section))).toBe(
            true,
          );
          await waitFor(() => expect(scrolled).toContain(section));
        }
      } finally {
        Element.prototype.scrollIntoView = scroll;
      }
    });
  }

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
      landings: () => scrolled.filter((id) => id === "acc-admins").length,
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
      renderAt(`${DETAIL}?tab=admins`, { ...meOk, ...agentServer().routes });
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
      renderAt(`${DETAIL}?tab=admins`, { ...meOk, ...agentServer().routes });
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

  test("게시 전 개요의 켜기까지 단계는 아직 켜지지 않았다고만 하고 비어 있는 변경 이력으로 잇지 않는다", async () => {
    renderAt(DETAIL, { ...meOk, ...agentServer().routes });
    const section = (
      await screen.findByRole("heading", { name: "켜기 전 단계" })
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
        settings_label: "2026-10-30_14:30:28",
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
            // Older by its shown time than the one the server lists after it.
            session("3c4d5e6f-3d1e-4c7a-9b2f-5e6d7c8a9b04", {
              title: "지난 정리",
              status: "running",
              last_event_at: "2026-09-30T00:00:00.000Z",
            }),
            // A server from before settings labels: no version number stands in.
            session("1a2b3c4d-3d1e-4c7a-9b2f-5e6d7c8a9b02", {
              admission_state: "paused",
              agent: { id: AGENT_ID, name: "agent" },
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
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["제목", "상태", "시각"]);
    expect(
      rows.map((row) => [
        within(row).getByRole("link").textContent,
        within(row).getAllByRole("cell")[1]?.textContent,
        row.querySelector("time")?.getAttribute("datetime"),
      ]),
    ).toEqual([
      ["배포 점검", "진행 중", "2026-10-02T00:00:00.000Z"],
      ["1a2b3c4d", "멈춤", "2026-10-01T00:00:00.000Z"],
      ["2b3c4d5e", "끊김", "2026-10-01T00:00:00.000Z"],
      ["지난 정리", "진행 중", "2026-09-30T00:00:00.000Z"],
    ]);
    expect(
      within(table)
        .getByRole("link", { name: "세션 열기: 배포 점검" })
        .getAttribute("href"),
    ).toBe("/sessions/0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01");
    expect(
      api.calls.filter((c) => c.search === AGENT_SESSIONS_SEARCH).length,
    ).toBe(1);
    expect(
      screen
        .getByRole("link", { name: "이 에이전트의 세션 모두" })
        .getAttribute("href"),
    ).toBe(`/sessions?agent_id=${AGENT_ID}`);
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

  test("셋째 칸은 에이전트 목록과 같은 최근 30일 추정 비용(세션과 대화)과 세션 수를 보인다", async () => {
    const { api } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      ...costed(960_000),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await waitFor(() =>
      expect(figureTexts(glance)[2]).toEqual([
        "30일 비용추정",
        "$0.96",
        "세션 3개와 대화",
      ]),
    );
    expect(
      api.calls
        .filter((call) => call.path === "/v1/usage/agent-costs")
        .map((call) => call.search),
    ).toEqual([`?ids=${AGENT_ID}`]);
    expect(
      within(glance)
        .getByRole("link", { name: /^30일 비용/ })
        .getAttribute("href"),
    ).toBe(`/operations/usage?days=30&agent_id=${AGENT_ID}`);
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
    const { since, until } = usagePeriod(30);
    expect(query.get("since")).toBe(since);
    expect(query.get("until")).toBe(until);
    expect(api.calls.some((call) => call.path === "/v1/usage/breakdown")).toBe(
      false,
    );
  });

  test("기간 안에 이 에이전트가 쓴 것이 없으면 비용은 $0.00이다", async () => {
    renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      ...costed(0, agentUsage("0.000000")),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await within(glance).findByText("$0.00");
  });

  test("먼저 말한 일의 세 수를 기간과 함께 한 줄로 보인다", async () => {
    renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      [`GET ${PATH}/spoke-first`]: () =>
        json(200, {
          window_days: 30,
          counts: { spoke_first: 1200, answered: 5, quieted: 0 },
        }),
    });
    expect((await screen.findByText(/먼저 말함/)).textContent).toBe(
      "지난 30일: 먼저 말함 1,200번, 사람이 답함 5번, 조용히 시킴 0번",
    );
  });

  test("들어간 채널이 없는 에이전트에는 먼저 말한 일의 줄이 없다", async () => {
    const { api } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      ...costed(0),
      [`GET ${PATH}/spoke-first`]: () =>
        json(200, { window_days: 30, counts: null }),
    });
    await screen.findByText("$0.00");
    expect(
      api.calls.filter((call) => call.path === `${PATH}/spoke-first`),
    ).toHaveLength(1);
    expect(screen.queryAllByText(/먼저 말함/)).toHaveLength(0);
  });

  test("합계에 비용을 모르는 턴이 있으면 값 옆에 일부 미집계를 붙이고, 다 셌으면 붙이지 않는다", async () => {
    let complete = false;
    const { services } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      ...costed(1_250_000),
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

  for (const [name, answer, reason] of [
    [
      "답에 이 에이전트가 없으면",
      () => json(200, { since: usagePeriod(30).since, items: [] }),
      "워크스페이스 오너와 에이전트 관리자만 볼 수 있음",
    ],
    [
      "비용 읽기가 실패하면",
      () => apiError(500, "INTERNAL_ERROR", "no"),
      "불러오지 못함",
    ],
  ] as const) {
    test(`${name} $0이 아니라 —와 이유(${reason})를 보인다`, async () => {
      const { api } = renderAt(DETAIL, {
        ...meOk,
        ...agentServer().routes,
        "GET /v1/usage/summary": () => apiError(403, "FORBIDDEN", "no"),
        "GET /v1/usage/agent-costs": answer,
      });
      const glance = await screen.findByRole("list", { name: "에이전트 현황" });
      await waitFor(() =>
        expect(figureTexts(glance)[2]).toEqual(["30일 비용추정", "—", reason]),
      );
      expect(glance.textContent).not.toContain("$0");
      // No usage screen to open for a cost the viewer cannot read.
      expect(within(glance).queryByRole("link", { name: /비용/ })).toBeNull();
      // Not retried: the reason is shown at once.
      expect(
        api.calls.filter((call) => call.path === "/v1/usage/agent-costs"),
      ).toHaveLength(1);
    });
  }

  test("다시 읽기가 실패하면 앞서 읽은 비용을 두지 않고 —와 이유를 보인다", async () => {
    let fail = false;
    const answers = costed(2_000_000);
    const { services } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      ...answers,
      "GET /v1/usage/agent-costs": () =>
        fail
          ? apiError(500, "INTERNAL_ERROR", "boom")
          : answers["GET /v1/usage/agent-costs"](),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await within(glance).findByText("$2.00");
    fail = true;
    await services.queryClient.refetchQueries();
    await waitFor(() =>
      expect(figureTexts(glance)[2]).toEqual([
        "30일 비용추정",
        "—",
        "불러오지 못함",
      ]),
    );
  });

  // The counts answer holds only the sessions the viewer may read, so the
  // screen asks nothing else, whoever looks.
  for (const [who, viewer] of [
    ["워크스페이스 오너", me()],
    ["관리하지 않는 멤버", memberMe()],
  ] as const) {
    test(`${who}에게 진행 중과 대기는 볼 수 있는 세션의 수이고, 누르면 그 목록이 열린다`, async () => {
      const { api } = renderAt(DETAIL, {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, viewer),
        "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
        "GET /v1/agents": () => apiError(503, "BACKEND_UNAVAILABLE", "down"),
        [`GET /v1/sessions/counts?agent_id=${AGENT_ID}`]: () =>
          json(200, sessionCounts(1, 2)),
      });
      const glance = await screen.findByRole("list", { name: "에이전트 현황" });
      await waitFor(() =>
        expect(figureTexts(glance).slice(0, 2)).toEqual([
          ["진행 중", "1"],
          ["답변 대기", "2"],
        ]),
      );
      expect(
        within(glance)
          .getAllByRole("link")
          .slice(0, 2)
          .map((link) => link.getAttribute("href")),
      ).toEqual([
        `/sessions?status=running&agent_id=${AGENT_ID}`,
        `/sessions?status=needs_input&agent_id=${AGENT_ID}`,
      ]);
      // Only the shell reads the list, for its rows and the characters it
      // draws: one query, asked again by a row that comes after it failed.
      expect([
        ...new Set(
          api.calls
            .filter((call) => call.path === "/v1/agents")
            .map((call) => call.search),
        ),
      ]).toEqual(["?include=summary&limit=100"]);
    });
  }

  test("다시 읽기가 실패하면 앞서 읽은 수를 그대로 두지 않고 —와 이유를 보인다", async () => {
    let fail = false;
    const { services } = renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      "GET /v1/sessions/counts": () =>
        fail
          ? apiError(500, "INTERNAL_ERROR", "boom")
          : json(200, sessionCounts(1, 2)),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await waitFor(() => expect(figureTexts(glance)[0]?.[1]).toBe("1"));
    fail = true;
    await services.queryClient.refetchQueries();
    await waitFor(() =>
      expect(figureTexts(glance).slice(0, 2)).toEqual([
        ["진행 중", "—", "불러오지 못함"],
        ["답변 대기", "—", "불러오지 못함"],
      ]),
    );
    // The dash is not read out; the reason under it is.
    expect(
      within(glance)
        .getAllByText("—")
        .every((dash) => dash.getAttribute("aria-hidden") === "true"),
    ).toBe(true);
  });

  for (const [name, answer, shown, validate] of [
    [
      "단가 미상 호출만 있으면 30일 비용이 $0.00이 아니라 금액 미상이다",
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
          "GET /v1/auth/me": () => json(200, me(undefined, "owner")),
          ...agentServer().routes,
          ...costed(Number(answer.cost_usd) * 1_000_000, answer),
        },
        "ko",
        validate,
      );
      const glance = await screen.findByRole("list", { name: "에이전트 현황" });
      await waitFor(() => expect(figureTexts(glance)[2]?.[1]).toBe(shown));
    });
  }

  test("머리 태그는 지금 설정이 있는 에이전트를 목록과 같은 상태 이름으로 부른다", async () => {
    const server = agentServer();
    await published(server);
    renderAt(DETAIL, { ...meOk, ...server.routes });
    const heading = await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(besideTitle(heading)).toStartWith("켜짐"));
  });

  test("일시 정지된 에이전트는 최신 설정이 켜져 있어도 켜짐이라 하지 않는다", async () => {
    const server = agentServer();
    const path = `/v1/agents/${AGENT_ID}`;
    await published(server);
    const settings = server.detail().settings_history[0];
    const live = server.detail();
    expect(live.agent.active_settings_id).toBe(settings?.id ?? "");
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
      await screen.findByRole("heading", { name: "켜기 전 단계" })
    ).closest("section") as HTMLElement;
    expect(await within(section).findByText("할 일 있음")).toBeDefined();
    expect(besideTitle(screen.getByRole("heading", { level: 1 }))).toBe(
      "일시 정지claude-sonnet-5",
    );
    expect(
      within(section).getByText(
        "에이전트가 일시 정지 상태라 새 세션이 이 에이전트를 쓰지 않습니다.",
      ),
    ).toBeDefined();
    expect(
      within(section).queryByRole("button", { name: "변경 이력으로" }),
    ).toBeNull();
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
      await published(server);
      await published(server, { ...card, language: "en" });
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

  for (const [status, why] of [
    ["paused", /긴급 정지되어 새 세션이/],
    ["archived", /보관됨 상태라 새 세션이/],
  ] as const) {
    test(`긴급 정지된 채 ${status}인 에이전트의 켜기까지는 저장한 설정의 수와 쓰지 않는 까닭을 말한다`, async () => {
      const server = agentServer({
        emergencyStop: { stopped_at: AT, stopped_by: null, reason: "" },
      });
      await published(server);
      const live = server.detail();
      renderAt(DETAIL, {
        ...meOk,
        ...server.routes,
        [`GET ${PATH}`]: () =>
          json(200, { ...live, agent: { ...live.agent, status } }),
      });
      const step = await activateStep();
      expect(stepText(step)).toMatch(why);
      expect(
        within(step.closest("section") as HTMLElement).getByText(
          "저장한 설정이 1개 있습니다.",
        ),
      ).toBeDefined();
    });
  }

  test.each([
    ["workspace", "워크스페이스 모두"],
    ["private", "선택한 팀만"],
  ] as const)(
    "개요의 에이전트 멤버는 사람과 권한에서 고른 것과 같다: %s",
    async (scope, text) => {
      const server = agentServer();
      renderAt(DETAIL, {
        ...meOk,
        ...server.routes,
        [`GET ${PATH}/usage`]: () =>
          json(200, {
            scope,
            teams: scope === "private" ? [{ id: TEAM_ID, name: "재무" }] : [],
            revision: 1,
          }),
        ...agentAdminReads(PATH, () => ({
          managing_team: {
            team_id: TEAM_ID,
            name: "재무",
            manager_names: ["이민호", null, "정서윤"],
          },
          users: [],
          teams: [],
        })),
      });
      const people = await overviewSection("사람");
      await waitFor(() =>
        expect(termsOf(people)).toEqual([
          ["담당 팀", "재무"],
          ["에이전트 관리자", "민호이민호서윤정서윤외 1명"],
          ["에이전트 멤버", text],
        ]),
      );
      const user = await setupUser();
      await user.click(menu.row("사람과 권한"));
      expect(
        (await screen.findByRole("button", { name: text })).getAttribute(
          "aria-pressed",
        ),
      ).toBe("true");
    },
  );

  test("관리하지 않는 사람의 개요에는 사람과 권한처럼 에이전트 멤버가 없고 읽지도 않는다", async () => {
    const server = agentServer({ actions: [] });
    const { api } = renderAt(DETAIL, {
      ...server.routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    expect(termsOf(await overviewSection("사람"))).toEqual([
      ["담당 팀", "재무"],
    ]);
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === `${PATH}/managers`)).toBe(
        true,
      ),
    );
    expect(api.calls.filter((call) => call.path === `${PATH}/usage`)).toEqual(
      [],
    );
  });

  test("옛 API가 인원과 에이전트 멤버를 말하지 않으면 개요의 사람은 담당 팀의 이름만 둔다", async () => {
    const server = agentServer();
    const { api } = renderAt(DETAIL, {
      ...meOk,
      ...server.routes,
      [`GET ${PATH}/usage`]: () => apiError(404, "NOT_FOUND", "no route"),
    });
    const people = await overviewSection("사람");
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === `${PATH}/usage`)).toBe(
        true,
      ),
    );
    expect(termsOf(people)).toEqual([["담당 팀", "재무"]]);
  });

  const binding = (
    external_surface_id: string | null,
    surface_kind: "dm" | "public_channel",
    home = false,
  ) => ({
    id: crypto.randomUUID(),
    workspace_id: WORKSPACE_ID,
    owner_id: WORKSPACE_ID,
    surface: "slack",
    installation_id: INSTALLATION_ID,
    external_surface_id,
    surface_kind,
    agent_id: AGENT_ID,
    mode: "on",
    listen: "free",
    m1_judgments_per_hour: 12,
    report_mode: null,
    ceiling: { actions: ["session.read"], disclosure: "summary" },
    home,
    memory_write_policy: "deny",
    status: "ready",
    muted: false,
    revision: 0,
    created_at: AT,
    revoked_at: null,
  });
  const slack = (status: "active" | "revoked") => ({
    [`GET ${PATH}/identities`]: () =>
      json(200, {
        items: [
          {
            id: INSTALLATION_ID,
            agent_id: AGENT_ID,
            provider: "slack_bot",
            app_id: "A123",
            team_id: "T123",
            bot_user_id: "U123",
            credential_ref: "slack/bot",
            status,
            revision: 0,
            created_by: null,
            created_at: AT,
            revoked_at: status === "revoked" ? AT : null,
          },
        ],
      }),
    [`GET ${PATH}/slack-bindings`]: () =>
      json(200, {
        items: [
          binding(null, "dm"),
          binding("C1", "public_channel", true),
          binding("C2", "public_channel"),
        ],
      }),
    [`GET ${PATH}/slack-channels`]: () =>
      json(200, {
        items: [
          { id: "C2", name: "random", state: "known" },
          { id: "C1", name: "deploys", state: "known" },
        ],
      }),
  });
  const github = (enabled: boolean, repositories = ["docs", "web"]) => ({
    [`GET ${PATH}/github`]: () =>
      json(200, {
        enabled,
        active_settings_id: null,
        github: null,
        settings_revision: 0,
        selected_repositories: repositories.map((id) => ({
          id,
          repository: `acme/${id}`,
          private: null,
          ref: `r1.${id}`,
        })),
        push_attached: "allow",
        legacy_defaults: null,
        options: {
          repository_ceiling_unset: false,
          repositories: [],
          features: Object.fromEntries(
            ["workflows", "actions", "checks", "issues", "review", "merge"].map(
              (feature) => [feature, { available: true, reason: null }],
            ),
          ),
        },
      }),
  });
  const installedApp = githubConnection({
    installations: [githubInstallation()],
  });
  for (const [name, routes, rows] of [
    [
      "이어진 Slack은 DM을 뺀 채널 수와 홈 채널을, 쓰는 GitHub는 저장소 수를 말한다",
      {
        ...slack("active"),
        ...github(true),
        [`GET ${GITHUB_SETTINGS}`]: () =>
          json(200, { ...githubSettings(), connections: [installedApp] }),
      },
      ["Slack채널 2 · 홈 채널 #deploys연결됨", "GitHub저장소 2연결됨"],
    ],
    [
      "GitHub를 켰지만 고른 저장소가 없으면 저장소 수를 적지 않는다",
      {
        ...slack("active"),
        ...github(true, []),
        [`GET ${GITHUB_SETTINGS}`]: () =>
          json(200, { ...githubSettings(), connections: [installedApp] }),
      },
      ["Slack채널 2 · 홈 채널 #deploys연결됨", "GitHub연결됨"],
    ],
    [
      "이름을 가린 홈 채널은 ID 없이 비공개 채널이라고만 말한다",
      {
        ...slack("active"),
        ...github(false),
        [`GET ${PATH}/slack-channels`]: () =>
          json(200, {
            items: [{ id: "C1", name: "unknown", state: "unknown" }],
          }),
      },
      ["Slack채널 2 · 홈 비공개 채널연결됨", "GitHub꺼짐"],
    ],
    [
      "끊은 Slack은 연결 안 됨이고, 끈 GitHub는 저장소 수 없이 꺼짐이다",
      { ...slack("revoked"), ...github(false) },
      ["Slack연결 안 됨", "GitHub꺼짐"],
    ],
    [
      "GitHub를 켰어도 워크스페이스에 App이 없으면 연결 안 됨이다",
      {
        ...slack("active"),
        ...github(true),
        [`GET ${GITHUB_SETTINGS}`]: () => json(200, githubSettings()),
      },
      ["Slack채널 2 · 홈 채널 #deploys연결됨", "GitHub연결 안 됨"],
    ],
  ] as const) {
    test(`개요의 연결: ${name}`, async () => {
      renderAt(DETAIL, { ...meOk, ...agentServer().routes, ...routes });
      const section = await overviewSection("연결");
      await waitFor(() =>
        expect(
          within(section)
            .getAllByRole("listitem")
            .map((row) => row.textContent),
        ).toEqual([...rows]),
      );
    });
  }

  test("관리하지 않는 멤버의 개요는 워크스페이스의 GitHub 설정을 묻지 않는다", async () => {
    const { api } = renderAt(DETAIL, {
      ...agentServer({ actions: [] }).routes,
      ...slack("active"),
      ...github(true),
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/assigned-agents": () => json(200, { items: [] }),
    });
    const section = await overviewSection("연결");
    await within(section).findByText("채널 2");
    await within(section).findByText("저장소 2");
    expect(
      api.calls
        .map((call) => call.path)
        .filter((path) => path === GITHUB_SETTINGS),
    ).toEqual([]);
  });

  for (const [status, code] of [
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
  ] as const) {
    test(`설정을 읽을 수 없는 사람(${status})의 개요에는 연결 구역이 없다`, async () => {
      renderAt(DETAIL, {
        ...meOk,
        ...agentServer().routes,
        [`GET ${PATH}/identities`]: () => apiError(status, code, "internal"),
      });
      await screen.findByRole("heading", { name: "사람" });
      await waitFor(() =>
        // The phone's menu has a group of the same name.
        expect(
          screen
            .queryAllByRole("heading", { name: "연결" })
            .filter((heading) => !heading.closest("nav")).length,
        ).toBe(0),
      );
    });
  }

  test("켜진 에이전트에는 앞 설정으로 되돌려 두었어도 켜기까지가 없다", async () => {
    const server = agentServer();
    const card = server.versions[0]?.card;
    if (!card) throw new Error("fake agent has no version");
    await published(server);
    await published(server, { ...card, language: "en" });
    await backTo(server, 1);
    renderAt(DETAIL, { ...meOk, ...server.routes });
    await screen.findByRole("list", { name: "에이전트 현황" });
    expect(screen.queryByRole("heading", { name: "켜기 전 단계" })).toBeNull();
  });

  test("version이 없는 에이전트도 일반에 이름과 식별자를 보인다", async () => {
    const server = agentServer();
    const path = `/v1/agents/${AGENT_ID}`;
    renderAt(`${DETAIL}?tab=card`, {
      ...meOk,
      ...server.routes,
      [`GET ${path}`]: () => json(200, { ...server.detail(), versions: [] }),
    });
    const basics = await screen.findByRole("region", { name: "기본" });
    expect(await within(basics).findByText("billing")).toBeDefined();
    // Nothing to change on a card that is not there.
    expect(within(basics).queryByRole("combobox")).toBeNull();
  });

  test("게시하기 전의 개요에는 대화 열기가 없고, 켜기 전 단계가 할 일을 말한다", async () => {
    renderAt(DETAIL, { ...meOk, ...agentServer().routes });
    await screen.findByRole("heading", { name: "켜기 전 단계" });
    expect(screen.queryAllByRole("link", { name: "대화 열기" })).toHaveLength(
      0,
    );
  });

  test("답변 대기는 이 에이전트의 세션에서 가장 오래 기다린 시간만 적고, 다른 에이전트의 것은 넣지 않는다", async () => {
    const ago = (hours: number) =>
      new Date(Date.now() - hours * 3_600_000).toISOString();
    const others = workSession("다른 에이전트의 일", "needs_input");
    const own = workSession("이 에이전트의 일", "needs_input");
    const mine = {
      ...own,
      agent: own.agent && { ...own.agent, id: AGENT_ID },
    };
    const requests = (hours: number) => () =>
      json(200, {
        answerable: true,
        items: [
          {
            kind: "permission",
            request_id: `req-${hours}`,
            turn_id: "turn-1",
            attempt_id: "attempt-1",
            created_at: ago(hours),
            expires_at: ago(-1),
            tool: "Bash",
            input: { command: "ls" },
          },
        ],
      });
    renderAt(DETAIL, {
      ...meOk,
      ...agentServer().routes,
      "GET /v1/sessions?status=needs_input": () =>
        json(200, {
          items: [mine, others],
          next_cursor: null,
        }),
      [`GET /v1/sessions/${mine.id}/pending-requests`]: requests(3.5),
      [`GET /v1/sessions/${others.id}/pending-requests`]: requests(9.5),
      "GET /v1/sessions/counts": () => json(200, sessionCounts(0, 1)),
    });
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    await waitFor(() =>
      expect(figureTexts(glance)[1]).toEqual([
        "답변 대기",
        "1",
        "가장 오래 3시간",
      ]),
    );
  });

  const characterRow = async () =>
    (await screen.findByText("캐릭터")).closest("li") as HTMLElement;
  const kindIn = (row: HTMLElement) =>
    row.querySelector<HTMLElement>("[data-kind]")?.dataset.kind;

  test("바꿀 수 없는 사람에게 캐릭터는 그림만 보인다", async () => {
    const server = agentServer({ actions: [] });
    const character = { kind: "crab", color: "red" };
    renderAt(`${DETAIL}?tab=settings`, {
      ...server.routes,
      [`GET ${PATH}`]: () =>
        json(200, {
          ...server.detail(),
          agent: { ...server.detail().agent, character },
        }),
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    const row = await characterRow();
    expect(kindIn(row)).toBe("crab");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  test("판에서 키보드로 모양과 색을 고르면 캐릭터만 보내고 그림이 바뀐다", async () => {
    const sent: unknown[] = [];
    const server = agentServer();
    let agent = {
      ...server.detail().agent,
      character: { kind: "boat", color: "red" },
    };
    const routes = {
      ...server.routes,
      [`GET ${PATH}`]: () => json(200, { ...server.detail(), agent }),
      [`PATCH ${PATH}`]: async (request: Request) => {
        const body = await request.json();
        sent.push(body);
        agent = { ...agent, ...body };
        return json(200, {
          ...server.detail(),
          agent,
          settings_save: {
            status: "unchanged",
            reason: null,
            settings_id: null,
            version_id: null,
          },
        });
      },
    };
    renderAt(`${DETAIL}?tab=settings`, { ...meOk, ...routes });
    const row = await characterRow();
    expect(kindIn(row)).toBe("boat");
    const user = await setupUser();
    const openBoard = async () => {
      within(row).getByRole("button", { name: "다른 캐릭터" }).focus();
      await user.keyboard("{Enter}");
      return within(await screen.findByRole("dialog", { name: "캐릭터 선택" }));
    };
    let board = await openBoard();
    const kinds = within(board.getByRole("radiogroup", { name: "모양" }));
    const colors = within(board.getByRole("radiogroup", { name: "색" }));
    expect(kinds.getAllByRole("radio")).toHaveLength(20);
    expect(colors.getAllByRole("radio")).toHaveLength(15);
    const picked = (group: typeof kinds) =>
      group
        .getAllByRole("radio")
        .filter((radio) => radio.getAttribute("aria-checked") === "true")
        .map((radio) => radio.getAttribute("aria-label"));
    expect(picked(kinds)).toEqual(["배"]);
    kinds.getByRole("radio", { name: "배" }).focus();
    // Held until the focus has moved, as a finger holds it: Radix picks the
    // radio that takes the focus while an arrow is down.
    await user.keyboard("{ArrowRight>}");
    await waitFor(() => expect(picked(kinds)).toEqual(["고래"]));
    await user.keyboard("{/ArrowRight}");
    colors.getByRole("radio", { name: "빨강" }).focus();
    await user.keyboard("{ArrowRight>}");
    await waitFor(() => expect(picked(colors)).toEqual(["노랑"]));
    await user.keyboard("{/ArrowRight}");
    // Walking over the choices saves nothing, and neither does leaving.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent).toEqual([]);

    board = await openBoard();
    await user.click(board.getByRole("radio", { name: "고래" }));
    await user.click(board.getByRole("radio", { name: "노랑" }));
    board.getByRole("button", { name: "이 캐릭터로 하기" }).focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(sent).toEqual([{ character: { kind: "whale", color: "yellow" } }]),
    );
    await waitFor(async () =>
      expect(kindIn(await characterRow())).toBe("whale"),
    );
  });

  test("식별자를 복사하고, 실패하면 직접 복사하라고 한다", async () => {
    renderAt(`${DETAIL}?tab=card`, { ...meOk, ...agentServer().routes });
    const section = await screen.findByRole("region", { name: "기본" });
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
      const failed = "복사하지 못했습니다. 직접 선택해 복사하세요.";
      const button = within(section).getByRole("button", {
        name: "복사",
      });
      button.click();
      await screen.findByText(failed);

      refuse = false;
      button.click();
      await waitFor(() => expect(written).toEqual(["billing"]));
      await waitFor(() =>
        expect(within(section).queryByText(failed) === null).toBe(true),
      );
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  test("관리하지 않는 멤버에게 사람과 권한은 담당 팀과 관리자 목록만 보이고 편집 행동이 없다", async () => {
    renderAt(`${DETAIL}?tab=admins`, {
      ...agentServer({ actions: [] }).routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    await menu.ready();
    const panel = menu.page();
    await within(panel).findByText("재무");
    await within(panel).findByText(/담당 팀과 추가한 팀의 팀 관리자/);
    expect(within(panel).queryByRole("button")).toBeNull();
    expect(within(panel).queryByRole("combobox")).toBeNull();
  });

  for (const [locale, groups] of [
    [
      "en",
      [
        ["Overview", "Conversation log"],
        [
          "Basics",
          "General",
          "Model and instructions",
          "Memory",
          "Skills",
          "Routines",
        ],
        ["Connections", "Slack", "GitHub", "MCP servers", "Secrets"],
        ["Runtime", "Website access", "Isolation and Docker"],
        ["Manage", "People and access", "Budget", "Change history"],
      ],
    ],
    [
      "ja",
      [
        ["概要", "会話ログ"],
        ["基本", "一般", "モデルと指示", "メモリ", "スキル", "ルーティン"],
        ["接続", "Slack", "GitHub", "MCP サーバー", "シークレット"],
        ["実行環境", "外部サイトへのアクセス", "分離と Docker"],
        ["管理", "人と権限", "予算", "変更履歴"],
      ],
    ],
  ] as const) {
    test(`${locale} 화면도 메뉴의 이름을 옮긴다`, async () => {
      renderAt(DETAIL, { ...meOk, ...agentServer().routes }, locale);
      expect(menuGroups(await menu.ready())).toEqual(
        groups.map((group) => [...group]),
      );
    });
  }

  test("변경은 만든 시각으로 불리고, 지금 쓰는 설정 하나에만 표시가 붙는다", async () => {
    const server = agentServer();
    await published(server);
    const first = server.versions[0] as (typeof server.versions)[number];
    server.versions.push({
      ...first,
      id: "7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f",
      version_no: 2,
      content_sha256: "f".repeat(64),
      card: { ...first.card, language: "en" },
    });
    await published(server, server.versions[1]?.card);
    renderAt(`${DETAIL}?tab=release`, { ...meOk, ...server.routes });
    const table = await screen.findByRole("table");
    expect(
      within(table).getAllByRole("row").slice(1).map(historyCells),
    ).toEqual([
      ["10월 11일 10:01지금 쓰는 설정", "멤버"],
      ["10월 11일 10:00", "멤버"],
    ]);
  });

  test("이름·활성화 시각이 없는 예전 API 응답이면 지금 설정을 만든 시각과 —로 보이고 깨지지 않는다", async () => {
    const server = agentServer();
    await published(server);
    for (const settings of server.history as Record<string, unknown>[]) {
      delete settings.label;
      delete settings.activated_at;
      delete settings.deactivated_at;
    }
    renderAt(
      `${DETAIL}?tab=release`,
      { ...meOk, ...server.routes },
      "ko",
      "warn",
    );
    const table = await screen.findByRole("table");
    expect(
      within(table).getAllByRole("row").slice(1).map(historyCells),
    ).toEqual([["2026-10-11T01:00:00.000Z지금 쓰는 설정", "멤버"]]);
  });

  test("변경 이력 구역은 기록 표만 두고, 만든 사람은 멤버 이름으로 쓴다", async () => {
    const server = agentServer();
    await published(server);
    renderAt(`${DETAIL}?tab=release`, {
      ...meOk,
      ...server.routes,
      "GET /v1/auth/me": () => json(200, me(undefined, "member")),
      [`GET /v1/agents/${AGENT_ID}`]: () =>
        json(200, {
          ...server.detail(),
          people: [{ user_id: USER_ID, display_name: "이민호", active: true }],
        }),
    });
    const table = await screen.findByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["저장 시각", "만든 사람", "바뀐 것", "되돌리기"]);
    const row = within(table).getAllByRole("row")[1] as HTMLElement;
    await within(row).findByText("이민호");
    expect(historyCells(row)).toEqual([
      "10월 11일 10:00지금 쓰는 설정",
      "이민호",
    ]);
    // Drawn as rows on a phone, a row drops none of its cells.
    expect(row.querySelectorAll("td + td:not([data-keep])")).toHaveLength(0);
    expect(
      within(menu.page())
        .getAllByRole("heading")
        .map((heading) => heading.textContent),
    ).toEqual(["변경 이력"]);
  });

  test("바뀐 것을 열면 시각의 말풍선은 뜨지 않고, 초점을 옮기면 뜬다", async () => {
    const server = agentServer();
    await published(server);
    const card = server.versions.at(-1)?.card;
    if (!card) throw new Error("no card to change");
    await published(server, { ...card, agents_md: "문의를 먼저 나눕니다." });
    renderAt(`${DETAIL}?tab=history`, { ...meOk, ...server.routes });
    const user = await setupUser();
    const table = await screen.findByRole("table");
    await user.click(
      await within(table).findByRole("button", { name: "에이전트 지침" }),
    );
    const dialog = await screen.findByRole("dialog");
    const note = () => document.querySelector("[role=tooltip]") !== null;
    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );
    expect(note()).toBe(false);
    await user.tab();
    expect(document.activeElement?.tagName).toBe("TIME");
    await waitFor(() => expect(note()).toBe(true));
  });

  test.each([
    [{ display_name: "이민호", active: false }, "이민호 (비활성)"],
    [{ display_name: null, active: true }, "이름 없는 멤버"],
  ])("변경 이력의 만든 사람 %o는 %s로 보인다", async (person, shown) => {
    const server = agentServer();
    await published(server);
    renderAt(`${DETAIL}?tab=release`, {
      ...meOk,
      ...server.routes,
      [`GET /v1/agents/${AGENT_ID}`]: () =>
        json(200, {
          ...server.detail(),
          people: [{ user_id: USER_ID, ...person }],
        }),
    });
    const table = await screen.findByRole("table");
    const row = within(table).getAllByRole("row")[1] as HTMLElement;
    expect(historyCells(row)[1]).toBe(shown);
  });

  test("저장한 설정이 없으면 빈 상태만 보이고 설정을 만드는 단추는 없다", async () => {
    renderAt(`${DETAIL}?tab=release`, { ...meOk, ...agentServer().routes });
    expect(await screen.findByText("아직 쓴 설정이 없습니다.")).toBeDefined();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: "새 릴리스" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

/** Goes back to the settings of version `no`, as the change history does. */
async function backTo(server: ReturnType<typeof agentServer>, no: number) {
  const versionId = server.versions.find((v) => v.version_no === no)?.id;
  const settings = server.history.find((s) => s.version_id === versionId);
  const response = await server.routes[`POST /v1/agents/${AGENT_ID}/activate`](
    new Request("https://console.test/", {
      method: "POST",
      body: JSON.stringify({
        settings_id: settings?.id,
        expected_revision: server.detail().agent.activation_revision,
      }),
    }),
  );
  if (!response.ok) throw new Error(`going back failed: ${response.status}`);
}

/** The overview's "use the settings" step, once the overview is drawn. */
async function activateStep() {
  const section = (
    await screen.findByRole("heading", { name: "켜기 전 단계" })
  ).closest("section") as HTMLElement;
  return within(section).getByText("설정 쓰기").closest("li") as HTMLElement;
}

/** The overview's section under this title. */
const overviewSection = async (name: string) =>
  // The phone's menu has a group of the same name.
  (await screen.findAllByRole("heading", { name }))
    .map((heading) => heading.closest("section"))
    .find((section) => section !== null) as HTMLElement;

/** Each label of the section's list with its value. */
const termsOf = (section: HTMLElement) =>
  [...section.querySelectorAll("dt")].map((term) => [
    term.textContent,
    term.nextElementSibling?.textContent,
  ]);

/** The step's description line,under its title and apart from its button. */
const stepText = (step: HTMLElement) =>
  step.querySelector("div")?.children[1]?.textContent ?? "";

/** One save of version 1, activated, as the server would hold it. */
async function published(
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
