import {
  afterEach,
  describe,
  expect,
  jest,
  setSystemTime,
  test,
} from "bun:test";
import { useMinute } from "@werft-ai/react/components";
import { formatElapsed } from "@werft-ai/ui";
import { assignedAgents } from "../test-support/agent-admins.ts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, memberMe } from "../test-support/fake-api.ts";
import {
  budgetList,
  monthOf,
  overview,
  overviewAgent,
  recorded,
  settledAdmin,
} from "../test-support/fake-overview.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { act, renderAt, renderHook, screen, waitFor, within } =
  await appHarness();

const OTHER = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c81";
const busyDay = {
  finished: 1041,
  failed: 7,
  replies: 212,
  running: 9,
  finished_without_asking: 988,
  queued: 3,
};
const limits = (usage: object = {}) => {
  const answer = recorded("/v1/limits");
  Object.assign(answer.usage, usage);
  return answer;
};
const answering = (own?: Parameters<typeof overview>[0]) => ({
  "GET /v1/overview": () => json(200, overview(own)),
});
const ownerReads: Routes = {
  ...settledAdmin,
  "GET /v1/limits": () => json(200, limits()),
};
const agentAdminReads: Routes = {
  "GET /v1/auth/me": () => json(200, memberMe()),
  "GET /v1/assigned-agents": () =>
    assignedAgents([agentServer().detail().agent]),
};

const region = (name: string) => screen.findByRole("region", { name });
const linksOf = (within_: HTMLElement) =>
  within(within_)
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);
const headings = () =>
  [...document.querySelectorAll("main section h2")].map(
    (heading) => heading.textContent,
  );

afterEach(() => {
  setSystemTime();
});

describe("today", () => {
  test("each figure opens the list of what it counts", async () => {
    renderAt("/", { ...ownerReads, ...answering({ day: busyDay }) });
    const today = await region("오늘");
    await waitFor(() =>
      expect(linksOf(today)).toEqual([
        ["완료한 작업1,041사람에게 묻지 않고 988", "/sessions?pick=finished"],
        ["바로 답변한 메시지212", "/sessions?pick=replies"],
        ["실패7", "/sessions?pick=failed"],
        ["진행 중9실행 자리 4 / 10", "/sessions?status=running"],
      ]),
    );
    expect(today.textContent).toContain("0시부터");
  });

  test("the day is the reader's own, from their midnight", async () => {
    const now = new Date(2026, 11, 19, 0, 5);
    setSystemTime(now);
    const { api } = renderAt("/", { ...ownerReads, ...answering() });
    await region("오늘");
    expect(
      api.calls
        .filter((call) => call.path === "/v1/overview")
        .map((call) => new URLSearchParams(call.search).get("since")),
    ).toEqual([new Date(2026, 11, 19).toISOString()]);
  });

  test("work waiting for a seat is told in place of the seats, and opens them", async () => {
    renderAt("/", {
      ...ownerReads,
      ...answering({ day: { ...busyDay, running: 10 } }),
      "GET /v1/limits": () => json(200, limits({ sessions_in_line: 3 })),
    });
    const today = await region("오늘");
    const line = await within(today).findByRole("link", {
      name: "자리가 없어 3개 대기",
    });
    expect(line.getAttribute("href")).toBe("/operations#seats");
    expect(today.textContent).not.toContain("실행 자리");
  });

  test.each([
    [{}, true],
    [{ finished: 1 }, false],
    [{ failed: 1 }, false],
    [{ replies: 1 }, false],
    [{ running: 1 }, false],
    [{ queued: 1 }, false],
  ])("a day of %o is one line: %p", async (day, oneLine) => {
    renderAt("/", { ...ownerReads, ...answering({ day }) });
    const today = await region("오늘");
    expect(within(today).queryAllByRole("link").length === 0).toBe(oneLine);
    expect(
      (today.textContent ?? "").includes("오늘은 아직 한 일이 없습니다."),
    ).toBe(oneLine);
  });

  test("seats that could not be read are left out of the figure", async () => {
    renderAt("/", {
      ...ownerReads,
      ...answering({ day: busyDay }),
      "GET /v1/limits": () => apiError(500, "INTERNAL", "down"),
    });
    const today = await region("오늘");
    expect(linksOf(today).at(-1)?.[0]).toBe("진행 중9");
  });
});

describe("the agents", () => {
  const agents = [
    overviewAgent(AGENT_ID, "배포 지기", {
      finished: 12,
      failed: 2,
      replies: 5,
      running: 1,
    }),
    overviewAgent(OTHER, "문서 지기", {
      last_active_at: "2026-12-19T01:00:00.000Z",
    }),
  ];
  const achievements =
    (...counts: readonly number[]) =>
    () => {
      const answer = recorded("/v1/usage/achievements");
      const [category] = answer.by_category;
      return json(200, {
        ...answer,
        achievement_count: counts.reduce((sum, count) => sum + count, 0),
        by_category: counts.map((achievement_count, index) => ({
          ...category,
          id: `00000000-0000-4000-8000-00040000000${index}`,
          name: ["코드", "문서"][index],
          achievement_count,
        })),
      });
    };
  const cells = (table: HTMLElement) =>
    within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        within(row)
          .getAllByRole("cell")
          .map((cell) => cell.textContent),
      );

  test("each figure of an agent opens its own list", async () => {
    renderAt("/", {
      ...ownerReads,
      ...answering({ day: busyDay, agents }),
      "GET /v1/agent-budgets": budgetList([
        "배포 지기",
        monthOf(AGENT_ID, 84.5),
      ]),
      "GET /v1/usage/achievements": (request: Request) =>
        achievements(request.url.includes(AGENT_ID) ? 6 : 0)(),
    });
    const table = await screen.findByRole("table", { name: "에이전트" });
    const row = (
      await within(table).findByRole("link", { name: "코드 6" })
    ).closest("tr") as HTMLElement;
    await within(row).findByText("$84.50");
    expect(linksOf(row)).toEqual([
      ["배포 지기", `/agents/${AGENT_ID}`],
      ["완료한 작업 12", `/sessions?pick=finished&agent_id=${AGENT_ID}`],
      ["실패 2", `/sessions?pick=failed&agent_id=${AGENT_ID}`],
      ["답변 5", `/sessions?pick=replies&agent_id=${AGENT_ID}`],
      ["코드 6", `/achievements?period=month&agent_id=${AGENT_ID}`],
      ["$84.50", "/operations/limits"],
    ]);
    expect(row.textContent).toContain("84%");
    expect(row.textContent).toContain("진행 중");
  });

  test("several categories are one count; an agent with none shows none", async () => {
    renderAt("/", {
      ...ownerReads,
      ...answering({ agents }),
      "GET /v1/usage/achievements": (request: Request) =>
        achievements(...(request.url.includes(AGENT_ID) ? [4, 2] : [0]))(),
    });
    const table = await screen.findByRole("table", { name: "에이전트" });
    await within(table).findByRole("link", { name: "성과 6" });
    expect(cells(table).map((row) => row[2])).toEqual(["성과 6", "—"]);
  });

  // Both moments are the 1st of January where the reader is.
  test.each([
    ["2026-12-31T23:59:00.000Z", "admin", 3],
    ["2027-01-01T00:01:00.000Z", "admin", 2],
    ["2026-12-31T23:59:00.000Z", "agent manager", 3],
    ["2027-01-01T00:01:00.000Z", "agent manager", 2],
  ])(
    "at %s the month's achievements an %s opens add up to the same figure",
    async (now, reader, count) => {
      setSystemTime(new Date(now));
      // The one a month that is listed is of a session the reader can see.
      const earned = [
        { at: "2026-12-01T00:00:00.000Z", seen: true },
        { at: "2026-12-31T16:00:00.000Z", seen: false },
        { at: "2026-12-31T23:58:00.000Z", seen: false },
        { at: "2027-01-01T00:00:00.000Z", seen: true },
        { at: "2027-01-01T00:00:00.000Z", seen: false },
      ];
      const { api } = renderAt("/", {
        ...ownerReads,
        ...(reader === "admin" ? {} : agentAdminReads),
        ...answering({ agents: agents.slice(0, 1) }),
        [`GET /v1/agents/${AGENT_ID}/budget-limit`]: () =>
          json(200, monthOf(AGENT_ID, 20)),
        "GET /v1/achievement-categories": () => json(200, { items: [] }),
        "GET /v1/usage/outcomes": () => apiError(500, "INTERNAL", "down"),
        "GET /v1/usage/achievements": (request: Request) => {
          const query = new URL(request.url).searchParams;
          const since = query.get("since") ?? "";
          const until = query.get("until") ?? "";
          const counted = earned.filter(({ at }) => at >= since && at < until);
          const answer = recorded("/v1/usage/achievements");
          const [category] = answer.by_category;
          const [row] = answer.recent;
          return json(200, {
            ...answer,
            achievement_count: counted.length,
            by_category: [
              { ...category, name: "코드", achievement_count: counted.length },
            ],
            recent: counted
              .filter(({ seen }) => seen)
              .map(({ at }) => ({ ...row, created_at: at })),
          });
        },
      });
      const figure = await screen.findByRole("link", { name: `코드 ${count}` });
      act(() => figure.click());
      await screen.findByRole("heading", { level: 1, name: "성과" });
      await waitFor(() =>
        expect(
          document.querySelector("[data-slot=stat-card]")?.textContent,
        ).toStartWith(`집계된 성과${count}`),
      );
      const recent = (
        await screen.findAllByRole("region", { name: "최근 성과" })
      ).at(-1) as HTMLElement;
      expect(within(recent).getAllByRole("row")).toHaveLength(2);
      expect(
        new Set(
          api.calls
            .filter((call) => call.path === "/v1/usage/achievements")
            .map((call) => new URLSearchParams(call.search).get("scope")),
        ),
      ).toEqual(new Set([reader === "admin" ? "installation" : "agent"]));
    },
  );

  test("a workspace that counts no achievements has no column for them", async () => {
    renderAt("/", {
      ...ownerReads,
      ...answering({ agents }),
      "GET /v1/usage/achievements": achievements(0),
    });
    const table = await screen.findByRole("table", { name: "에이전트" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual([
      "에이전트",
      "오늘",
      "이번 달 비용",
      "예산 사용률",
      "마지막 활동",
    ]);
  });

  test("no agent has worked: there is no table", async () => {
    renderAt("/", { ...ownerReads, ...answering() });
    await region("비용");
    expect(headings()).toEqual(["할 일", "오늘", "비용"]);
  });
});

describe("an agent manager's overview", () => {
  test("is of the agents they administer, with no cost card and no seats", async () => {
    const { api } = renderAt("/", {
      ...agentAdminReads,
      ...answering({
        day: busyDay,
        agents: [overviewAgent(AGENT_ID, "배포 지기", { finished: 12 })],
      }),
      [`GET /v1/agents/${AGENT_ID}/budget-limit`]: () =>
        json(200, monthOf(AGENT_ID, 20)),
    });
    const today = await region("오늘");
    expect(linksOf(today)).toEqual([
      [
        "완료한 작업1,041사람에게 묻지 않고 988",
        "/sessions?pick=finished&relation=assigned",
      ],
      ["바로 답변한 메시지212", "/sessions?pick=replies"],
      ["실패7", "/sessions?pick=failed&relation=assigned"],
      ["진행 중9", "/sessions?status=running&relation=assigned"],
    ]);
    const table = await screen.findByRole("table", {
      name: "내 담당 에이전트",
    });
    const cost = await within(table).findByRole("link", { name: "$20.00" });
    expect(cost.getAttribute("href")).toBe(`/agents/${AGENT_ID}?tab=budget`);
    expect(
      within(table)
        .getByRole("link", { name: "완료한 작업 12" })
        .getAttribute("href"),
    ).toBe(`/sessions?pick=finished&agent_id=${AGENT_ID}&relation=assigned`);
    expect(headings()).toEqual(["할 일", "오늘", "내 담당 에이전트"]);
    // Not hidden by the screen alone: it never asks for the installation's.
    expect(
      api.calls
        .map((call) => call.path)
        .filter((path) =>
          ["/v1/limits", "/v1/usage/series", "/v1/agent-budgets"].includes(
            path,
          ),
        ),
    ).toEqual([]);
  });

  test("is on their menu, and a member who looks after none goes to the inbox", async () => {
    const { history } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/assigned-agents": () => json(200, { items: [] }),
    });
    await waitFor(() => expect(history.location.pathname).toBe("/inbox"));
  });

  test("that cannot tell whose it is says so and asks again", async () => {
    let down = true;
    renderAt("/", {
      ...agentAdminReads,
      ...answering(),
      "GET /v1/assigned-agents": () =>
        down
          ? apiError(500, "INTERNAL", "down")
          : assignedAgents([agentServer().detail().agent]),
    });
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    down = false;
    act(() => retry.click());
    await region("오늘");
  });
});

describe("the cost", () => {
  const DAY_MS = 86_400_000;
  /** Thirty days of work and conversations, as the series answers any reader. */
  const series = (request: Request) => {
    const query = new URL(request.url).searchParams;
    const since = Date.parse(query.get("since") ?? "");
    const until = Date.parse(query.get("until") ?? "");
    const answer = recorded("/v1/usage/series");
    const { top: _top, ...bucket } = answer.buckets[0];
    const by = query.get("by");
    return json(200, {
      period: { since: query.get("since"), until: query.get("until") },
      refreshed_at: new Date().toISOString(),
      bucket: "day",
      unknown_price: { call_count: 0, token_count: 0 },
      ...(by ? { by, top: [] } : {}),
      buckets: Array.from({ length: (until - since) / DAY_MS }, (_, day) => ({
        ...bucket,
        date: new Date(since + day * DAY_MS).toISOString().slice(0, 10),
        since: new Date(since + day * DAY_MS).toISOString(),
        until: new Date(since + (day + 1) * DAY_MS).toISOString(),
        days: 1,
        cost_usd: String(day),
        conversation_cost_usd: "0.25",
        ...(by ? { top: [] } : {}),
      })),
    });
  };
  // 0 + 1 + … + 29, and thirty quarters.
  const TOTAL = "$442.50";

  test("is thirty days by day and the month against every agent's budget", async () => {
    renderAt("/", {
      ...ownerReads,
      ...answering(),
      "GET /v1/usage/series": series,
      "GET /v1/agent-budgets": budgetList(
        ["배포 지기", monthOf(AGENT_ID, 90)],
        ["문서 지기", monthOf(OTHER, 30, { limit: 200 })],
      ),
    });
    const cost = await region("비용");
    expect(await within(cost).findByText(TOTAL)).toBeTruthy();
    const month = await within(cost).findByRole("link", { name: /이번 달/ });
    expect(month.textContent).toContain("$120.00");
    expect(month.textContent).toContain("예산 $300의 40%");
    expect(month.getAttribute("href")).toBe("/operations/limits");
    expect(
      cost.querySelectorAll('[data-slot="bar-chart-plot"] button'),
    ).toHaveLength(30);
    expect(
      within(cost)
        .getByRole("link", { name: "상세 보기" })
        .getAttribute("href"),
    ).toBe("/operations/usage?days=30");
    for (const name of ["7일", "30일", "90일"])
      expect(within(cost).queryByRole("button", { name }) === null).toBe(true);
  });

  test("is the usage screen's own total of the same thirty days", async () => {
    const reads = {
      ...ownerReads,
      ...answering(),
      "GET /v1/usage/series": series,
    };
    const periods = (calls: readonly { path: string; search: string }[]) => [
      ...new Set(
        calls
          .filter((call) => call.path === "/v1/usage/series")
          .map(({ search }) => {
            const query = new URLSearchParams(search);
            return [query.get("since"), query.get("until")].join();
          }),
      ),
    ];
    const home = renderAt("/", reads);
    await within(await region("비용")).findByText(TOTAL);
    home.container.remove();

    const usage = renderAt("/operations/usage?days=30", {
      ...reads,
      "GET /v1/usage/breakdown": () =>
        json(200, { ...recorded("/v1/usage/breakdown"), rows: [] }),
    });
    await waitFor(() => expect(usage.container.textContent).toContain(TOTAL));
    expect(periods(usage.api.calls)).toEqual(periods(home.api.calls));
  });

  test("that failed draws no amount", async () => {
    renderAt("/", {
      ...ownerReads,
      ...answering(),
      "GET /v1/usage/series": () => apiError(500, "INTERNAL", "boom"),
    });
    const cost = await region("비용");
    await within(cost).findByRole("button", { name: "다시 시도" });
    expect(cost.textContent).not.toContain("$0.00");
  });

  test("of unpriced calls alone does not read as $0.00", async () => {
    renderAt("/", {
      ...ownerReads,
      ...answering(),
      "GET /v1/usage/series": () =>
        json(200, {
          ...recorded("/v1/usage/series"),
          unknown_price: { call_count: 3, token_count: 3 },
          buckets: [],
        }),
    });
    const cost = await region("비용");
    await waitFor(() => expect(cost.textContent).toContain("금액 미상"));
    expect(cost.querySelector("p")?.textContent).not.toContain("$0.00");
  });
});

test("a wait grows by the minute with the same answer on screen", () => {
  const at = "2026-10-23T09:00:00.000Z";
  jest.useFakeTimers({ now: new Date(at) });
  try {
    const { result, unmount } = renderHook(() => useMinute(true));
    expect(formatElapsed(at, "ko", result.current)).toBe("0분");
    act(() => jest.advanceTimersByTime(12 * 60_000));
    expect(formatElapsed(at, "ko", result.current)).toBe("12분");
    unmount();
  } finally {
    jest.useRealTimers();
  }
});
