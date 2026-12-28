import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const NOW = new Date("2026-10-24T12:40:00.000Z");
const DAY_MS = 86_400_000;

const COUNTS = {
  counts: {
    queued: 2,
    running: 7,
    needs_input: 3,
    idle: 41,
    failed: 1,
    stopped: 12,
  },
  total: 66,
};

const LIMITS = {
  scope: "installation",
  refreshed_at: "2026-10-24T12:40:00.000Z",
  limits: {
    execution_slot_limit: 10,
    storage_limit_bytes: 10737418240,
    max_turn_seconds: 3600,
    session_cost_limit_usd: "25.00",
    session_token_limit: null,
    provider_max_retries: 3,
  },
  usage: {
    execution_slots_used: 7,
    queued_input_count: 4,
    storage: {
      used_bytes: 2147483648,
      accounted_content: ["input_messages"],
      updated_at: "2026-10-24T12:31:00.000Z",
    },
    outputs: { used_bytes: 0, updated_at: null, complete: true },
    archived_events: { used_bytes: 0, updated_at: null },
  },
};

function series(scope: "me" | "installation", days: number) {
  return {
    period: {
      since: new Date(Date.UTC(2026, 9, 25 - days)).toISOString(),
      until: "2026-10-25T00:00:00.000Z",
    },
    refreshed_at: NOW.toISOString(),
    unknown_price: { call_count: 0, token_count: 0 },
    buckets: Array.from({ length: days }, (_, i) => ({
      date: new Date(Date.UTC(2026, 9, 25 - days + i))
        .toISOString()
        .slice(0, 10),
      session_count: scope === "me" ? (i < 17 ? 1 : 0) : i,
      cost_usd: "34.85",
      cost_complete: true,
      token_count: 1_272_000,
      run_seconds: 7710,
      conversation_cost_usd: "0",
      conversation_cost_complete: true,
    })),
  };
}

/**
 * The series as the API answers bucket=auto: days up to 31 days, past that
 * weeks back from the period's last day, the first one cut short.
 */
function autoSeries(scope: "me" | "installation", days: number) {
  const daily = series(scope, days);
  if (days <= 31)
    return {
      ...daily,
      bucket: "day",
      buckets: daily.buckets.map((b) => ({
        ...b,
        since: `${b.date}T00:00:00.000Z`,
        until: new Date(Date.parse(b.date) + DAY_MS).toISOString(),
        days: 1,
      })),
    };
  const since = Date.parse(daily.period.since);
  const buckets = [];
  for (
    let end = Date.parse(daily.period.until);
    end > since;
    end -= 7 * DAY_MS
  ) {
    const start = Math.max(since, end - 7 * DAY_MS);
    const inside = daily.buckets.filter(
      (b) => Date.parse(b.date) >= start && Date.parse(b.date) < end,
    );
    const sum = (pick: (b: (typeof inside)[number]) => number) =>
      inside.reduce((total, b) => total + pick(b), 0);
    buckets.unshift({
      date: new Date(start).toISOString().slice(0, 10),
      since: new Date(start).toISOString(),
      until: new Date(end).toISOString(),
      days: inside.length,
      session_count: sum((b) => b.session_count),
      cost_usd: sum((b) => Number(b.cost_usd)).toFixed(6),
      cost_complete: true,
      token_count: sum((b) => b.token_count),
      run_seconds: sum((b) => b.run_seconds),
      conversation_cost_usd: "0",
      conversation_cost_complete: true,
    });
  }
  return { ...daily, bucket: "week", buckets };
}

function figures(sessions: number, cost: string) {
  return {
    session_count: sessions,
    input_tokens: 1000 * sessions,
    output_tokens: 500 * sessions,
    cache_read_input_tokens: 2000 * sessions,
    cache_creation_input_tokens: 100 * sessions,
    token_count: 3600 * sessions,
    cost_usd: cost,
  };
}

type BreakdownRow = ReturnType<typeof figures> & {
  key: string | null;
  label: string | null;
};

// The API's `q` and `limit`: the rows whose name holds `q`, then the first
// `limit` of those with the others summed into `rest`.
function breakdownAnswer(
  request: Request,
  rows: readonly BreakdownRow[],
  totals: ReturnType<typeof figures>,
) {
  const query = new URL(request.url).searchParams;
  const q = query.get("q")?.toLowerCase();
  const found = rows.filter(
    (row) => q === undefined || row.label?.toLowerCase().includes(q),
  );
  const limit = query.get("limit");
  if (limit === null) return { rows: found, totals };
  const past = found.slice(Number(limit));
  const sum = (pick: (row: BreakdownRow) => number) =>
    past.reduce((all, row) => all + pick(row), 0);
  return {
    rows: found.slice(0, Number(limit)),
    totals,
    rest: {
      row_count: past.length,
      session_count: sum((row) => row.session_count),
      input_tokens: sum((row) => row.input_tokens),
      output_tokens: sum((row) => row.output_tokens),
      cache_read_input_tokens: sum((row) => row.cache_read_input_tokens),
      cache_creation_input_tokens: sum(
        (row) => row.cache_creation_input_tokens,
      ),
      token_count: sum((row) => row.token_count),
      cost_usd: sum((row) => Number(row.cost_usd)).toFixed(2),
    },
  };
}

const BREAKDOWN: Record<"agent" | "model", readonly BreakdownRow[]> = {
  agent: [
    { key: "a1", label: "release-notes-writer", ...figures(40, "412.30") },
    { key: "a2", label: "triage-bot", ...figures(30, "301.20") },
    { key: "a3", label: "pr-reviewer", ...figures(20, "200.00") },
    { key: null, label: null, ...figures(10, "132.00") },
  ],
  model: [
    {
      key: "claude-sonnet-4-5-20250929",
      label: "claude-sonnet-4-5-20250929",
      ...figures(80, "900.00"),
    },
    { key: null, label: null, ...figures(5, "145.50") },
  ],
};

const TOOLS = {
  tools: [
    {
      name: "Bash",
      calls: 1840,
      failed: 21,
      total_ms: 13320000,
      median_ms: 3100,
      max_ms: 298000,
      description: null,
    },
    {
      name: "Read",
      calls: 1204,
      failed: 2,
      total_ms: 1080000,
      median_ms: 400,
      max_ms: 9100,
      description: null,
    },
    {
      name: "Edit",
      calls: 702,
      failed: 12,
      total_ms: 1620000,
      median_ms: 900,
      max_ms: 14200,
      description: null,
    },
    {
      name: "WebFetch",
      calls: 214,
      failed: 1,
      total_ms: 3960000,
      median_ms: 12400,
      max_ms: 61000,
      description: null,
    },
  ],
  findings: [
    { kind: "most_time", name: "Bash" },
    { kind: "fails_often", name: "Edit" },
    { kind: "slowest", name: "WebFetch" },
  ],
};

function toolCalls(name: string) {
  return {
    calls: [
      {
        session_id: "11111111-1111-4111-8111-111111111111",
        title: `${name} 리뷰`,
        agent: "리뷰 봇",
        occurred_at: "2026-10-24T12:39:10.000Z",
        duration_ms: null,
        outcome: "unknown",
      },
      {
        session_id: "22222222-2222-4222-8222-222222222222",
        title: "에이전트 없는 세션",
        agent: null,
        occurred_at: "2026-10-24T12:31:15.000Z",
        duration_ms: 3400,
        outcome: "failed",
      },
    ],
    next_cursor: null,
    per_day: Array.from({ length: 30 }, (_, i) => ({
      date: new Date(Date.UTC(2026, 8, 25 + i)).toISOString().slice(0, 10),
      calls: i + 1,
    })),
  };
}

// The fake API answers by path; the call log says which period was asked.
// The cost tab reads /v1/usage/summary for the calls the cost leaves out;
// this one has no `admin_zeroed`, as an older API's has not.
const SUMMARY = {
  scope: "installation",
  period: {
    since: "2026-09-25T00:00:00.000Z",
    until: "2026-10-25T00:00:00.000Z",
  },
  refreshed_at: "2026-10-25T00:00:00.000Z",
  session_count: 435,
  cost_usd: "1045.500000",
  cost_complete: true,
  token_count: 38_160_000,
  unknown_price: { call_count: 0, token_count: 0 },
  run_seconds: 231_300,
  basis: {
    sessions: "created_in_period",
    cost: "provider_usage_estimate",
    run_time: "turn_wall_clock",
  },
};

const PEOPLE = {
  period: {
    since: "2026-09-25T00:00:00.000Z",
    until: "2026-10-25T00:00:00.000Z",
  },
  refreshed_at: "2026-10-25T00:00:00.000Z",
  agent_id: null,
  people: [
    {
      call_count: 3,
      cost_usd: "0.050000",
      cost_complete: true,
      user_id: "11111111-1111-4111-8111-111111111111",
      label: "Alice",
    },
  ],
  totals: { call_count: 3, cost_usd: "0.050000", cost_complete: true },
};

const MEMBER_LIMITS = {
  scope: "me",
  refreshed_at: "2026-10-24T12:40:00.000Z",
  limits: {
    max_turn_seconds: 3600,
    session_cost_limit_usd: "25.00",
    session_token_limit: null,
  },
};

const SEAT_TIME = {
  period: SUMMARY.period,
  refreshed_at: "2026-10-24T12:40:00.000Z",
  rows: [
    {
      team: { id: crypto.randomUUID(), name: "플랫폼" },
      isolation_level: "standard",
      agent_count: 2,
      seat_seconds: 36_000,
    },
  ],
};

const TOP_SESSION = {
  session_id: crypto.randomUUID(),
  title: "분기 정산 표 대조",
  agent: { id: crypto.randomUUID(), name: "slack-helper" },
  agent_hidden: false,
  created_by: null,
  created_at: "2026-10-20T03:00:00.000Z",
  cost_usd: "14.820000",
  cost_complete: true,
  token_count: 812_400,
  run_seconds: 9660,
};
const topSessions = (...sessions: object[]) => ({
  period: SUMMARY.period,
  refreshed_at: "2026-10-24T12:40:00.000Z",
  sessions,
});

const usageRoutes = {
  "GET /v1/usage/sessions": () => json(200, topSessions(TOP_SESSION)),
  "GET /v1/limits?scope=me": () => json(200, MEMBER_LIMITS),
  "GET /v1/usage/seat-time": () => json(200, SEAT_TIME),
  "GET /v1/usage/summary": () => json(200, SUMMARY),
  "GET /v1/usage/people": () => json(200, PEOPLE),
  "GET /v1/sessions/counts": () => json(200, COUNTS),
  "GET /v1/usage/tools": () => json(200, TOOLS),
  ...Object.fromEntries(
    TOOLS.tools.map(({ name }) => [
      `GET /v1/usage/tools/${name}/calls`,
      () => json(200, toolCalls(name)),
    ]),
  ),
  "GET /v1/usage/breakdown": (request: Request) => {
    const by = new URL(request.url).searchParams.get("by");
    const rows = by === "agent" || by === "model" ? BREAKDOWN[by] : [];
    return json(200, breakdownAnswer(request, rows, figures(100, "1045.50")));
  },
  "GET /v1/usage/series": (request: Request) => {
    const query = new URL(request.url).searchParams;
    const days = Math.round(
      (Date.parse(query.get("until") ?? "") -
        Date.parse(query.get("since") ?? "")) /
        86_400_000,
    );
    const scope = query.get("scope") as "me" | "installation";
    const body =
      query.get("bucket") === "auto"
        ? autoSeries(scope, days)
        : series(scope, days);
    return json(
      200,
      query.get("by") === null ? body : splitSeries(body, query.get("by")),
    );
  },
};

/** The 30 days to the next UTC midnight after NOW. */
const PERIOD = [
  "2026-09-25T00:00:00.000Z",
  "2026-10-25T00:00:00.000Z",
] as const;

const sortKeys = (keys: readonly unknown[][]) =>
  [...keys].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

/**
 * The cached keys that start with one of these names, without the actor and
 * workspace in front: layout.test.tsx holds those.
 */
const cachedKeys = (
  services: ReturnType<typeof renderAt>["services"],
  ...names: string[]
) =>
  sortKeys(
    services.queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey.slice(1))
      .filter((key) => names.includes(String(key[0]))),
  );

/** The series as S4 splits it by: two names and the rest share each bucket. */
function splitSeries<T extends ReturnType<typeof series>>(
  body: T,
  by: string | null,
) {
  const share = (b: T["buckets"][number], part: number) =>
    ((Number(b.cost_usd) + Number(b.conversation_cost_usd)) * part).toFixed(6);
  return {
    ...body,
    by,
    top: [
      { key: "a-1", label: "triage-bot", kind: "key", cost_usd: "0" },
      { key: "a-2", label: "deploy-bot", kind: "key", cost_usd: "0" },
    ],
    buckets: body.buckets.map((b) => ({
      ...b,
      top: [
        { key: "a-1", cost_usd: share(b, 0.5) },
        { key: "a-2", cost_usd: share(b, 0.25) },
      ],
      rest_cost_usd: share(b, 0.25),
    })),
  };
}

/** Every name's figures: in the cost's details, opened first. */
async function nameTable(name = "에이전트 나눠 보기") {
  const user = await setupUser();
  await user.click(await screen.findByRole("button", { name: "자세히" }));
  return screen.findByRole("table", { name });
}

/** The page behind the details takes no press until they are closed. */
async function closeDetails() {
  const user = await setupUser();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog") === null).toBe(true));
}

describe("사용량", () => {
  afterEach(() => {
    setSystemTime();
  });

  test("사이드바의 사용량은 비용 탭을 열고, 탭은 비용, 모델 호출, 지금 도는 것, 도구 활동, 에이전트 예산 차례다", async () => {
    setSystemTime(NOW);
    renderAt("/operations", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    const row = within(nav).getByRole("link", { name: "사용량" });
    expect(row.getAttribute("aria-current")).toBe("page");
    expect(row.getAttribute("href")).toBe("/operations/usage");
    const tabs = await screen.findByRole("navigation", { name: "사용량 탭" });
    expect(
      within(tabs)
        .getAllByRole("link")
        .map((a) => [a.textContent, a.getAttribute("href")]),
    ).toEqual([
      ["비용", "/operations/usage"],
      ["모델 호출", "/operations/model-calls"],
      ["지금 도는 것", "/operations"],
      ["도구 활동", "/operations/tools"],
      ["에이전트 예산", "/operations/limits"],
    ]);
    expect(
      within(tabs)
        .getAllByRole("link")
        .filter((a) => a.getAttribute("aria-current") === "page")
        .map((a) => a.textContent),
    ).toEqual(["지금 도는 것"]);
  });

  test("에이전트 예산 탭은 어드민이 아니면 없다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
    });
    const tabs = await screen.findByRole("navigation", { name: "사용량 탭" });
    expect(
      within(tabs)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["비용", "모델 호출", "지금 도는 것", "도구 활동"]);
  });

  test("탭을 오가도 기간·범위가 남고, 에이전트 예산 탭과 도구의 에이전트는 들고 가지 않는다", async () => {
    setSystemTime(NOW);
    const { history } = renderAt(
      "/operations/tools?days=7&scope=me&agent_id=00000000-0000-4000-8000-000000000001",
      {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/limits": () => json(200, LIMITS),
        "GET /v1/agent-budgets": () =>
          json(200, { items: [], next_cursor: null }),
        ...usageRoutes,
      },
    );
    const tab = async (name: string) =>
      within(
        await screen.findByRole("navigation", { name: "사용량 탭" }),
      ).getByRole("link", { name });
    const search = () =>
      Object.fromEntries(new URLSearchParams(history.location.search));
    const user = await setupUser();
    for (const [name, path] of [
      ["지금 도는 것", "/operations"],
      ["비용", "/operations/usage"],
      ["도구 활동", "/operations/tools"],
    ] as const) {
      await user.click(await tab(name));
      await waitFor(() => expect(history.location.pathname).toBe(path));
      expect(search()).toEqual({ days: "7", scope: "me" });
    }
    await user.click(await tab("에이전트 예산"));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/operations/limits"),
    );
    expect(search()).toEqual({});
  });

  const toolRows = () => [
    ...document.querySelectorAll('[data-card="tools"] tbody tr'),
  ];
  /** The tool table's names, in the order shown. */
  const toolNames = () =>
    toolRows().map((row) => row.querySelector("button")?.textContent);

  /** Opens a tool's panel from the table. */
  const openTool = async (name: string) => {
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name }));
    return {
      user,
      detail: await screen.findByRole("complementary", { name }),
    };
  };

  // An older server lists a nameless row for a session the reader cannot see.
  test("도구 활동 탭: 볼 수 없는 세션의 호출이 있든 없든 화면이 같고 합계 안내가 늘 나온다", async () => {
    setSystemTime(NOW);
    const page = toolCalls("Bash");
    const nameless = { ...page.calls[0], session_id: null, title: null };
    const screens: (string | null)[] = [];
    for (const calls of [page.calls, [...page.calls, nameless]]) {
      renderAt(
        "/operations/tools",
        {
          "GET /v1/auth/me": () => json(200, me()),
          ...usageRoutes,
          "GET /v1/usage/tools/Bash/calls": () => json(200, { ...page, calls }),
        },
        "ko",
        "warn",
      );
      const { detail } = await openTool("Bash");
      await within(detail).findByText("Bash 리뷰");
      screens.push(detail.textContent);
      cleanup();
    }
    expect(screens[0]).toContain(
      "볼 수 없는 세션의 호출도 합계에 들어 있습니다.",
    );
    expect(screens[1]).toBe(screens[0] as string);
  });

  test("도구 활동 탭: 카드 셋과 표가 서고, 도구를 누르면 실패한 호출이 세션과 함께 옆에 열린다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/tools", {
      "GET /v1/auth/me": () => json(200, me()),
      ...usageRoutes,
    });
    await screen.findByRole("button", { name: "Bash" });
    expect(
      [
        ...document.querySelectorAll(
          "[data-slot=findings] [data-slot=stat-card]",
        ),
      ].map((card) => card.textContent),
    ).toEqual([
      "시간을 가장 많이 쓴 도구Bash합친 시간 3시간 42분",
      "실패율이 가장 높은 도구Edit실패율 1.7%",
      "가장 오래 걸리는 도구WebFetch중앙값 12.4초",
    ]);
    expect(toolNames()).toEqual(["Bash", "Read", "Edit", "WebFetch"]);
    const tabs = screen.getByRole("navigation", { name: "사용량 탭" });
    expect(
      within(tabs)
        .getByRole("link", { name: "도구 활동" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(document.querySelector("[data-slot=page-flush]")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    const toolCallReads = () =>
      api.calls
        .filter((call) => call.path.startsWith("/v1/usage/tools/"))
        .map((call) => `${call.path}${call.search}`);
    expect(toolCallReads()).toEqual([]);

    const { user, detail } = await openTool("Bash");
    expect(within(detail).getByText("셸 명령을 실행합니다")).toBeTruthy();
    const items = await within(detail).findAllByRole("listitem");
    // The reader's zone, Asia/Seoul in tests.
    expect(
      items.map((item) => item.querySelector("time")?.textContent),
    ).toEqual(["오늘 21:39", "오늘 21:31"]);
    expect(
      within(detail)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual([
      "/sessions/11111111-1111-4111-8111-111111111111",
      "/sessions/22222222-2222-4222-8222-222222222222",
    ]);
    expect(
      within(detail)
        .getByRole("img", { name: /^Bash 일자별 호출/ })
        .getAttribute("aria-label"),
    ).toBe("Bash 일자별 호출, 최근 14일, 합계 329번, 가장 많은 날 10/24 30번");
    const PERIOD_QUERY =
      "scope=installation&since=2026-09-25T00%3A00%3A00.000Z&until=2026-10-25T00%3A00%3A00.000Z";
    await user.click(within(detail).getByRole("button", { name: "전체" }));
    await waitFor(() =>
      expect(toolCallReads()).toEqual([
        `/v1/usage/tools/Bash/calls?${PERIOD_QUERY}&sort=recent&limit=20&outcome=failed`,
        `/v1/usage/tools/Bash/calls?${PERIOD_QUERY}&sort=recent&limit=20`,
      ]),
    );
    // The page stays usable beside the panel, and closing it asks nothing.
    await user.click(within(detail).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(toolCallReads()).toHaveLength(2);
  });

  test("도구 활동 탭: 주소의 도구를 모든 호출로 열고, 모델 호출을 아는 줄에만 그 링크가 있으며, 닫으면 주소에서도 빠진다", async () => {
    setSystemTime(NOW);
    const page = toolCalls("Bash");
    const [first, second] = page.calls;
    const { api, history } = renderAt("/operations/tools?tool=Bash", {
      "GET /v1/auth/me": () => json(200, me()),
      ...usageRoutes,
      "GET /v1/usage/tools/Bash/calls": () =>
        json(200, {
          ...page,
          calls: [{ ...first, model_call_id: "call-1" }, second],
        }),
    });
    const panel = await screen.findByRole("complementary", { name: "Bash" });
    const links = await within(panel).findAllByRole("link", {
      name: "모델 호출 보기",
    });
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/operations/model-calls?scope=installation&call=call-1",
    ]);
    expect(
      api.calls.find((call) => call.path === "/v1/usage/tools/Bash/calls")
        ?.search,
    ).not.toContain("outcome");
    const user = await setupUser();
    await user.click(within(panel).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
    expect(history.location.search).not.toContain("tool=");
  });

  test("도구 활동 탭: 정렬과 검색은 다시 읽지 않고, 정렬은 실패율로도 한다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/tools", {
      "GET /v1/auth/me": () => json(200, me()),
      ...usageRoutes,
    });
    await screen.findByRole("button", { name: "Bash" });
    const user = await setupUser();
    const before = api.calls.length;
    const sort = screen.getByRole("combobox", { name: "정렬" });
    await user.selectOptions(sort, "느린 순");
    expect(toolNames()).toEqual(["WebFetch", "Bash", "Edit", "Read"]);
    await user.selectOptions(sort, "실패율이 높은 순");
    expect(toolNames()).toEqual(["Edit", "Bash", "WebFetch", "Read"]);
    await user.type(
      screen.getByRole("searchbox", { name: "도구 이름으로 찾기" }),
      "ed",
    );
    await waitFor(() => expect(toolNames()).toEqual(["Edit"]));
    await user.type(
      screen.getByRole("searchbox", { name: "도구 이름으로 찾기" }),
      "zz",
    );
    await screen.findByText("조건에 맞는 도구가 없습니다.");
    expect(api.calls.length).toBe(before);
  });

  test("도구 활동 탭: 목록을 읽지 못하면 카드와 그래프를 비워 두지 않고 실패만 말한다", async () => {
    setSystemTime(NOW);
    renderAt(
      "/operations/tools",
      {
        "GET /v1/auth/me": () => json(200, me()),
        ...usageRoutes,
        "GET /v1/usage/tools": () => apiError(500, "internal", "boom"),
      },
      "ko",
      "warn",
    );
    await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryAllByText("시간을 가장 많이 쓴 도구")).toHaveLength(0);
    expect(document.querySelectorAll('[data-card="toolCalls"]')).toHaveLength(
      0,
    );
  });

  test("도구 활동 탭: 전체로 바꾸는 동안 앞의 실패 목록이나 없다는 말을 새 목록인 듯 두지 않고, 그래프는 남는다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/tools", {
      "GET /v1/auth/me": () => json(200, me()),
      ...usageRoutes,
      "GET /v1/usage/tools/Bash/calls": (request: Request) =>
        new URL(request.url).searchParams.has("outcome")
          ? json(200, { ...toolCalls("Bash"), calls: [] })
          : new Promise<Response>(() => {}),
    });
    const { user, detail } = await openTool("Bash");
    await within(detail).findByText(
      "이 기간에 볼 수 있는 실패한 호출이 없습니다.",
    );
    await user.click(within(detail).getByRole("button", { name: "전체" }));
    await waitFor(() =>
      expect(detail.querySelector("[data-slot=tool-calls] li")).not.toBeNull(),
    );
    expect(within(detail).queryByText(/호출이 없습니다/)).toBeNull();
    expect(
      within(detail).getByRole("img", { name: /^Bash 일자별 호출/ }),
    ).toBeTruthy();
  });

  test("도구 활동 탭: 옆에 열린 판은 초점이 판에 있든 페이지에 있든 Esc로 닫힌다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/tools", {
      "GET /v1/auth/me": () => json(200, me()),
      ...usageRoutes,
    });
    for (const outside of [false, true]) {
      const { user, detail } = await openTool("Bash");
      if (outside) screen.getByRole("button", { name: "Read" }).focus();
      expect(detail.contains(document.activeElement)).toBe(!outside);
      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("complementary")).toBeNull(),
      );
    }
  });

  test("도구 활동 탭: MCP 도구는 API의 설명을 쓰고 없으면 비워 두며, 모르는 내장 도구는 내장 도구라고 쓴다", async () => {
    setSystemTime(NOW);
    const mcp = {
      ...TOOLS.tools[0],
      name: "mcp__docs__find",
      description: "Finds a page in the docs",
    };
    const silent = { ...mcp, name: "mcp__docs__open", description: null };
    const unknown = { ...TOOLS.tools[0], name: "Mystery", description: null };
    renderAt("/operations/tools", {
      "GET /v1/auth/me": () => json(200, me()),
      ...usageRoutes,
      "GET /v1/usage/tools": () =>
        json(200, { tools: [mcp, silent, unknown], findings: [] }),
    });
    await screen.findByRole("button", { name: "Mystery" });
    expect(toolRows().map((row) => row.lastElementChild?.textContent)).toEqual([
      "Finds a page in the docs",
      "",
      "내장 도구",
    ]);
  });

  describe("도구 활동 탭: 판을 연 채 기간을 바꾸면", () => {
    const isWeek = (request: Request) => {
      const params = new URL(request.url).searchParams;
      const since = Date.parse(params.get("since") ?? "");
      return Date.parse(params.get("until") ?? "") - since === 7 * DAY_MS;
    };

    test("그 기간에 부르지 않은 도구의 판은 닫히고, 그 호출은 묻지 않는다", async () => {
      setSystemTime(NOW);
      const { api } = renderAt("/operations/tools", {
        "GET /v1/auth/me": () => json(200, me()),
        ...usageRoutes,
        "GET /v1/usage/tools": (request: Request) =>
          json(200, {
            ...TOOLS,
            tools: TOOLS.tools.filter(
              ({ name }) => name !== "Edit" || !isWeek(request),
            ),
          }),
      });
      const { user, detail } = await openTool("Edit");
      await within(detail).findByText("Edit 리뷰");
      const asked = () =>
        api.calls.filter((call) => call.path === "/v1/usage/tools/Edit/calls")
          .length;
      const before = asked();
      await user.click(screen.getByRole("button", { name: "7일" }));
      await waitFor(() =>
        expect(screen.queryByRole("complementary")).toBeNull(),
      );
      expect(asked()).toBe(before);
    });

    test("새 답이 올 때까지 앞 기간의 숫자 대신 불러오는 중으로 보이고, 판은 열린 채다", async () => {
      setSystemTime(NOW);
      const answer = Promise.withResolvers<Response>();
      renderAt("/operations/tools", {
        "GET /v1/auth/me": () => json(200, me()),
        ...usageRoutes,
        "GET /v1/usage/tools": (request: Request) =>
          isWeek(request) ? answer.promise : json(200, TOOLS),
      });
      const { user, detail } = await openTool("Bash");
      await within(detail).findByText("Bash 리뷰");
      const page = screen.getByRole("main");
      expect(page.textContent).toContain("Bash");
      await user.click(screen.getByRole("button", { name: "7일" }));
      // The findings and the table name it; the panel is outside the page.
      await waitFor(() => expect(page.textContent).not.toContain("Bash"));
      expect(page.querySelector("table")?.getAttribute("aria-busy")).toBe(
        "true",
      );
      expect(
        page.querySelector("table")?.closest("div[aria-busy=true]"),
      ).toBeTruthy();
      expect(within(detail).queryByText("1,840번")).toBeNull();
      expect(document.body.contains(detail)).toBe(true);
      answer.resolve(json(200, TOOLS));
      await within(detail).findByText("1,840번");
      expect(page.textContent).toContain("Bash");
      expect(page.querySelector("div[aria-busy=true]")).toBeNull();
    });

    test("앞 기간의 그래프와 호출을 새 기간의 것으로 두지 않고, 읽지 못하면 다시 시도를 둔다", async () => {
      setSystemTime(NOW);
      const answer = Promise.withResolvers<Response>();
      renderAt("/operations/tools", {
        "GET /v1/auth/me": () => json(200, me()),
        ...usageRoutes,
        "GET /v1/usage/tools/Bash/calls": (request: Request) =>
          isWeek(request) ? answer.promise : json(200, toolCalls("Bash")),
      });
      const { user, detail } = await openTool("Bash");
      await within(detail).findByRole("img", { name: /^Bash 일자별 호출/ });
      await user.click(screen.getByRole("button", { name: "7일" }));
      await waitFor(() => expect(within(detail).queryByRole("img")).toBeNull());
      expect(within(detail).queryByText("Bash 리뷰")).toBeNull();
      answer.resolve(apiError(503, "BACKEND_UNAVAILABLE", "down"));
      await within(detail).findByRole("button", { name: "다시 시도" });
      // The figures come from the table's row, which was read.
      expect(within(detail).getByText("1,840번")).toBeTruthy();
    });
  });

  describe("도구 활동 탭: 첫 카드 도구 호출", () => {
    /** Every UTC date of the asked period: calls 1..10 again and again, a failure each fifth day. */
    const withDays = (request: Request) => {
      const params = new URL(request.url).searchParams;
      const since = Date.parse(params.get("since") ?? "");
      const days = (Date.parse(params.get("until") ?? "") - since) / DAY_MS;
      return json(200, {
        ...TOOLS,
        per_day: Array.from({ length: days }, (_, i) => ({
          date: new Date(since + i * DAY_MS).toISOString().slice(0, 10),
          calls: (i % 10) + 1,
          failed: i % 5 === 0 ? 1 : 0,
        })),
      });
    };
    const card = () =>
      document.querySelector<HTMLElement>('[data-card="toolCalls"]');
    const figure = () =>
      card()?.querySelector("[data-slot=tool-calls-figure]")?.textContent;

    test("기간을 따라 30일은 날마다, 90일은 7일씩 13묶음의 막대를 두고, 막대의 합은 머리의 합과 같다", async () => {
      setSystemTime(NOW);
      renderAt("/operations/tools", {
        "GET /v1/auth/me": () => json(200, me()),
        ...usageRoutes,
        "GET /v1/usage/tools": withDays,
      });
      await waitFor(() => expect(figure()).toBe("165실패 6"));
      const user = await setupUser();
      const chart = () => within(card() as HTMLElement).getByRole("figure");
      /** What each bar says of its calls. */
      const bars = () =>
        [...chart().querySelectorAll("[data-slot=bar-chart-plot] > button")]
          .map((bar) => bar.getAttribute("aria-label") ?? "")
          .map((label) => Number(/호출 (\d+)/.exec(label)?.[1]));
      const sum = (values: readonly number[]) =>
        values.reduce((total, value) => total + value, 0);
      expect(chart().getAttribute("aria-label")).toBe("일자별 도구 호출, 30일");
      expect(bars()).toHaveLength(30);
      expect(sum(bars())).toBe(165);
      expect(document.querySelector("[data-slot=tools-summary]")).toBeNull();

      await user.click(screen.getByRole("button", { name: "90일" }));
      await waitFor(() => expect(figure()).toBe("495실패 18"));
      expect(chart().getAttribute("aria-label")).toBe("주별 도구 호출, 90일");
      // Weeks back from 10/24, as bucket=auto answers 90 days: the first is 6 days.
      expect(bars()).toHaveLength(13);
      expect(sum(bars())).toBe(495);
      expect(
        within(chart()).getByRole("button", {
          name: "7/27–8/1 · 호출 21 · 실패 2",
        }),
      ).toBeTruthy();
    });

    test("호출이 적은 기간도 축 눈금은 정수다", async () => {
      setSystemTime(NOW);
      renderAt("/operations/tools?days=7", {
        "GET /v1/auth/me": () => json(200, me()),
        ...usageRoutes,
        "GET /v1/usage/tools": (request: Request) => {
          const since = Date.parse(
            new URL(request.url).searchParams.get("since") ?? "",
          );
          return json(200, {
            ...TOOLS,
            per_day: Array.from({ length: 7 }, (_, i) => ({
              date: new Date(since + i * DAY_MS).toISOString().slice(0, 10),
              calls: i % 2,
              failed: 0,
            })),
          });
        },
      });
      await waitFor(() => expect(figure()).toBe("3실패 0"));
      const ticks = within(card() as HTMLElement)
        .getByRole("figure")
        .querySelector("[aria-hidden=true]");
      expect(
        [...(ticks?.querySelectorAll("span") ?? [])].map((s) => s.textContent),
      ).toEqual(["2", "1", "0"]);
    });

    test("per_day가 없는 옛 API면 카드 대신 지금의 요약 문장을 둔다", async () => {
      setSystemTime(NOW);
      renderAt("/operations/tools", {
        "GET /v1/auth/me": () => json(200, me()),
        ...usageRoutes,
      });
      await waitFor(() =>
        expect(
          document.querySelector("[data-slot=tools-summary]")?.textContent,
        ).toBe(
          "최근 30일 동안 에이전트가 도구를 3,960번 불렀고 모두 5시간 33분 동안 실행했습니다. 36번 실패했습니다 (0.9%).",
        ),
      );
      expect(card()).toBeNull();
    });
  });

  test("도구 활동 탭: agent_id search param은 두 API에 그대로 간다", async () => {
    setSystemTime(NOW);
    const agent = "33333333-3333-4333-8333-333333333333";
    const { api } = renderAt(`/operations/tools?agent_id=${agent}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
    });
    await openTool("Bash");
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.path.startsWith("/v1/usage/tools")),
      ).toHaveLength(2),
    );
    for (const call of api.calls.filter((c) =>
      c.path.startsWith("/v1/usage/tools"),
    )) {
      expect(new URLSearchParams(call.search).get("agent_id")).toBe(agent);
      expect(new URLSearchParams(call.search).get("scope")).toBe("me");
    }
  });

  test("사용량 탭: 모든 카드가 bucket=auto series를 읽고, 비용 추이만 나눠 보기 키 하나와 상위 다섯으로 한 번 더 읽으며, 나눠 보기 이름·모델·에이전트·나눠 보기 표가 breakdown을 읽는다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    expect(
      await screen.findByRole("figure", {
        name: "비용 추이 · 에이전트별, 30일",
      }),
    ).toBeTruthy();
    const agents = await nameTable();
    await within(agents).findByText("에이전트 없음");
    expect(within(agents).getByText("triage-bot")).toBeTruthy();
    await closeDetails();
    // Both open the calls they are of, over the same period.
    for (const name of ["토큰 모델 호출", "캐시 사용 비율 모델 호출"]) {
      const link = screen.getByRole("link", { name }) as HTMLAnchorElement;
      expect(link.pathname).toBe("/operations/model-calls");
      expect(new URLSearchParams(link.search).get("period")).toBe("30d");
      expect(new URLSearchParams(link.search).get("scope")).toBe(
        "installation",
      );
    }
    expect(
      within(screen.getByRole("region", { name: "기간 합계" })).getByText(
        "435",
      ),
    ).toBeTruthy();
    const tabs = screen.getByRole("navigation", { name: "사용량 탭" });
    expect(
      within(tabs)
        .getByRole("link", { name: "비용" })
        .getAttribute("aria-current"),
    ).toBe("page");
    const usage = api.calls.filter((call) =>
      call.path.startsWith("/v1/usage/"),
    );
    expect(usage.map((call) => call.path).sort()).toEqual([
      "/v1/usage/breakdown",
      "/v1/usage/breakdown",
      "/v1/usage/breakdown",
      "/v1/usage/people",
      "/v1/usage/seat-time",
      "/v1/usage/series",
      "/v1/usage/series",
      "/v1/usage/sessions",
      "/v1/usage/summary",
    ]);
    expect(
      usage
        .filter((call) => call.path === "/v1/usage/series")
        .map((call) => {
          const query = new URLSearchParams(call.search);
          return [query.get("bucket"), query.get("by"), query.get("top")];
        })
        .sort(),
    ).toEqual([
      ["auto", null, null],
      ["auto", "agent", "5"],
    ]);
    expect(
      usage.find((call) => call.path === "/v1/usage/summary")?.search,
    ).toBe(
      "?scope=installation&since=2026-09-25T00%3A00%3A00.000Z&until=2026-10-25T00%3A00%3A00.000Z",
    );
    expect(usage.find((call) => call.path === "/v1/usage/people")?.search).toBe(
      "?since=2026-09-25T00%3A00%3A00.000Z&until=2026-10-25T00%3A00%3A00.000Z",
    );
    expect(
      usage
        .filter((call) => call.path === "/v1/usage/breakdown")
        .map((call) => {
          const query = new URLSearchParams(call.search);
          return `${query.get("by")} ${query.get("limit")}`;
        })
        .sort(),
    ).toEqual(["agent 11", "agent null", "model null"]);
  });

  test("쿼리 키: 사용량 탭은 series·breakdown·people·summary·seat-time을 이 꼴로 캐시한다", async () => {
    setSystemTime(NOW);
    const { services } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    await screen.findByRole("table", { name: "누가 시작했나" });
    expect(
      cachedKeys(
        services,
        "usage-series",
        "usage-breakdown",
        "usage-people",
        "usage-summary",
        "usage-seat-time",
      ),
    ).toEqual(
      sortKeys([
        ["usage-series", "installation", ...PERIOD, "auto"],
        ["usage-series", "installation", ...PERIOD, "auto", "by", "agent"],
        ["usage-breakdown", "installation", ...PERIOD, "model"],
        ["usage-breakdown", "installation", ...PERIOD, "agent"],
        [
          "usage-breakdown",
          "installation",
          ...PERIOD,
          "agent",
          { limit: 11, q: null },
        ],
        ["usage-people", ...PERIOD, null],
        ["usage-summary", "installation", ...PERIOD, undefined],
        ["usage-seat-time", ...PERIOD],
      ]),
    );
  });

  test("쿼리 키: 도구 활동 탭은 usage-tools와 usage-tool-calls를 이 꼴로 캐시한다", async () => {
    setSystemTime(NOW);
    const { services } = renderAt("/operations/tools", {
      "GET /v1/auth/me": () => json(200, me()),
      ...usageRoutes,
    });
    await openTool("Bash");
    // Before a tool is picked, the calls query holds an empty name: leave it
    // out and look for the keys that carry the picked one.
    const calls = ["usage-tool-calls", "Bash", "installation", ...PERIOD];
    await waitFor(() =>
      expect(cachedKeys(services, "usage-tool-calls")).toContainEqual([
        ...calls,
        null,
        "failed",
        "recent",
      ]),
    );
    expect(cachedKeys(services, "usage-tools")).toEqual([
      ["usage-tools", "installation", ...PERIOD, null],
    ]);
  });

  test("쿼리 키: 도구 활동 탭의 agent_id는 두 키 모두에 들어간다", async () => {
    setSystemTime(NOW);
    const agent = "33333333-3333-4333-8333-333333333333";
    const { services } = renderAt(`/operations/tools?agent_id=${agent}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
    });
    await openTool("Bash");
    await waitFor(() =>
      expect(cachedKeys(services, "usage-tool-calls")).toContainEqual([
        "usage-tool-calls",
        "Bash",
        "me",
        ...PERIOD,
        agent,
        "failed",
        "recent",
      ]),
    );
    expect(cachedKeys(services, "usage-tools")).toEqual([
      ["usage-tools", "me", ...PERIOD, agent],
    ]);
  });

  test("쿼리 키: 구성원의 비용 탭은 자기 한도를 limits와 me로 담는다", async () => {
    setSystemTime(NOW);
    const { services } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
    });
    await screen.findByText("$25.00");
    expect(cachedKeys(services, "limits")).toContainEqual(["limits", "me"]);
  });

  test("사용량 탭: 숫자 네 칸 아래 모든 칸이 제목을 안에 둔 카드이고, 보기 단추는 비용 추이 카드 하나에만 있다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    await screen.findByRole("figure", { name: "비용 추이 · 에이전트별, 30일" });
    const [figures, ...cards] = [...document.querySelectorAll("[data-card]")];
    expect(figures?.getAttribute("data-card")).toBe("totals");
    expect(figures?.querySelectorAll('[data-slot="stat-card"]')).toHaveLength(
      4,
    );
    // Each card bears the mockup's slot name, which the layout checks measure.
    expect(cards.map((card) => card.getAttribute("data-slot"))).toEqual(
      cards.map(() => "card"),
    );
    expect(cards.map((card) => card.getAttribute("data-card"))).toEqual([
      "cost",
      "topSessions",
      "initiator",
      "review",
      "seatTime",
    ]);
    for (const card of cards) {
      const heading = card.querySelector("h2");
      expect(heading?.id).toBe(card.getAttribute("aria-labelledby") ?? "");
    }
    expect(
      [...document.querySelectorAll("[data-views]")].map((views) =>
        views.closest("[data-card]")?.getAttribute("data-card"),
      ),
    ).toEqual(["cost"]);
  });

  test("사용량 탭: 자세히는 그 숫자의 창을 열고, 닫기 단추와 Esc가 닫는다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    const user = await setupUser();
    for (const [name, title] of [
      ["세션 수 자세히", "세션 수"],
      ["실행 시간 자세히", "실행 시간"],
      ["자세히", "비용 추이"],
    ] as const) {
      await user.click(await screen.findByRole("button", { name }));
      const panel = await screen.findByRole("dialog", { name: title });
      expect(within(panel).getByText("기간 합계")).toBeTruthy();
      expect(within(panel).getByText("하루 평균")).toBeTruthy();
      expect(
        within(panel).getByText(
          "워크스페이스 전체 · 2026-09-25 – 2026-10-24 (UTC)",
        ),
      ).toBeTruthy();
      if (title === "실행 시간") await user.keyboard("{Escape}");
      else
        await user.click(within(panel).getByRole("button", { name: "닫기" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  });

  test("사용량 탭: 비용 막대를 누르면 그날의 값으로 나뉘고, 다시 누르면 돌아오며, 주소로도 같은 화면이 열린다", async () => {
    setSystemTime(NOW);
    const routes = {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    };
    const { history } = renderAt("/operations/usage", routes);
    const user = await setupUser();
    const details = () =>
      new URLSearchParams(history.location.search).get("details");
    const page = await screen.findByRole("figure", {
      name: "비용 추이 · 에이전트별, 30일",
    });
    within(page)
      .getByRole("button", { name: /^10\/20 · / })
      .focus();
    await user.keyboard("{Enter}");
    let panel = within(
      await screen.findByRole("dialog", { name: "비용 추이" }),
    );
    const day = within(await panel.findByRole("region", { name: "10/20" }));
    expect(details()).toBe("cost.2026-10-20");
    expect(
      day.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual([
      "triage-bot$17.4350%",
      "deploy-bot$8.7125%",
      expect.stringMatching(/^나머지.*\$8\.7125%$/),
    ]);
    // Each name's bar is its share of the day.
    expect(
      day
        .getAllByRole("meter")
        .map((bar) =>
          Math.round(
            (Number(bar.getAttribute("aria-valuenow")) /
              Number(bar.getAttribute("aria-valuemax"))) *
              100,
          ),
        ),
    ).toEqual([50, 25, 25]);

    // The same day again: back to the seven days its bar holds, then to none.
    await user.click(day.getByRole("button", { pressed: true }));
    const week = await panel.findByRole("region", { name: "10/18–10/24" });
    expect(within(week).getByText("$243.95")).toBeTruthy();
    expect(details()).toBe("cost.2026-10-18~");
    await user.click(panel.getByRole("button", { pressed: true }));
    // Every name's table is a region too, and stays.
    const pickedBars = () => panel.queryAllByRole("region", { name: /^10\// });
    await waitFor(() => expect(pickedBars()).toHaveLength(0));
    expect(details()).toBe("cost");
    await user.click(panel.getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(details()).toBeNull();

    cleanup();
    renderAt("/operations/usage?details=cost.2026-10-20", routes);
    panel = within(await screen.findByRole("dialog", { name: "비용 추이" }));
    expect(await panel.findByRole("region", { name: "10/20" })).toBeTruthy();
    await user.click(panel.getByRole("button", { name: "날짜 선택 해제" }));
    await waitFor(() => expect(pickedBars()).toHaveLength(0));
  });

  test("사용량 탭: 비용의 자세히는 비용이 큰 세션 넷을 카드와 한 번에 읽어 보인다", async () => {
    setSystemTime(NOW);
    const sessions = Array.from({ length: 6 }, (_, i) => ({
      ...TOP_SESSION,
      session_id: crypto.randomUUID(),
      title: `세션 ${i + 1}`,
    }));
    const { api } = renderAt("/operations/usage?details=cost", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
      "GET /v1/usage/sessions": () => json(200, topSessions(...sessions)),
    });
    const panel = within(
      await screen.findByRole("dialog", { name: "비용 추이" }),
    );
    await panel.findByRole("heading", { name: "비용이 큰 세션" });
    const links = await panel.findAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "세션 1",
      "세션 2",
      "세션 3",
      "세션 4",
    ]);
    expect(links[0]?.closest("li")?.textContent).toContain("$14.82");
    expect(links[0]?.closest("li")?.textContent).toContain("slack-helper");
    expect(
      api.calls.filter((call) => call.path === "/v1/usage/sessions"),
    ).toHaveLength(1);
  });

  test("사용량 탭: 비용 보고가 안 끝난 지난 날의 막대만 이름에 '보고 안 된 비용 있음'이 붙는다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage?days=7", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
      "GET /v1/usage/series": (request: Request) => {
        const body = autoSeries("me", 7);
        const late = {
          ...body,
          buckets: body.buckets.map((bucket) =>
            bucket.date === "2026-10-20"
              ? { ...bucket, cost_complete: false }
              : bucket,
          ),
        };
        const by = new URL(request.url).searchParams.get("by");
        return json(200, by === null ? late : splitSeries(late, by));
      },
    });
    const chart = await screen.findByRole("figure", {
      name: "비용 추이 · 에이전트별, 7일",
    });
    const partial = [
      ...chart.querySelectorAll('[data-slot="bar-chart-plot"] button'),
    ]
      .map((bar) => bar.getAttribute("aria-label") ?? "")
      .filter((label) => label.includes("보고 안 된 비용 있음"));
    expect(partial).toHaveLength(1);
    expect(partial[0]?.startsWith("10/20 · ")).toBe(true);
  });

  test("사용량 탭: 에이전트 나눠 보기에 대화 열이 있고, 세션 없이 대화만 있는 기간도 비지 않는다", async () => {
    setSystemTime(NOW);
    const talk = {
      call_count: 2,
      cost_usd: "0.060000",
      cost_complete: true,
      by_class: {
        judgment_usd: "0.010000",
        turn_usd: "0.050000",
        summary_usd: "0",
        other_usd: "0",
      },
      by_requester: { person_usd: "0.050000", agent_usd: "0.010000" },
    };
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
      "GET /v1/usage/breakdown": (request: Request) => {
        const by = new URL(request.url).searchParams.get("by");
        return by === "agent"
          ? json(200, {
              rows: [
                {
                  key: "a1",
                  label: "slack-helper",
                  ...figures(0, "0"),
                  conversation: talk,
                },
              ],
              totals: { ...figures(0, "0"), conversation: talk },
            })
          : json(200, { rows: [], totals: figures(0, "0") });
      },
      "GET /v1/usage/series": () => {
        const body = series("me", 30);
        return json(200, {
          ...body,
          buckets: body.buckets.map((bucket, i) => ({
            ...bucket,
            session_count: 0,
            cost_usd: "0",
            token_count: 0,
            run_seconds: 0,
            conversation_cost_usd: i === 0 ? "0.060000" : "0",
          })),
        });
      },
    });
    const agents = await nameTable();
    expect(
      within(agents)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual([
      "에이전트",
      "세션",
      "토큰",
      "그 가운데 대화",
      "비용",
      "비용 비율",
    ]);
    const cells = (await within(agents).findByText("slack-helper"))
      .closest("tr")
      ?.querySelectorAll("td");
    expect(cells?.[3]?.textContent).toBe("$0.06");
    expect(cells?.[4]?.querySelector("[tabindex='0']")?.textContent).toBe(
      "$0.06",
    );
    expect(screen.queryByText("이 기간에 시작한 세션이 없습니다.")).toBeNull();
    expect(
      document.querySelector("[data-slot=cost-trend-figure]")?.textContent,
    ).toBe("$0.06추정 · 세션 $0.00 · 대화 $0.06하루 평균 <$0.01");
  });

  test("사용량 탭: 위 줄 나눠 보기를 모델로 바꾸면 주소에 by가 남고 카드 하나가 모델 줄로 바뀌며, 주소로 열면 그 나눔이다", async () => {
    setSystemTime(NOW);
    const { api, history } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    const split = await screen.findByRole("group", { name: "나눠 보기" });
    expect(
      within(split)
        .getAllByRole("button")
        .map((item) => item.textContent),
    ).toEqual(["에이전트", "모델", "사람", "팀"]);
    const user = await setupUser();
    await user.click(within(split).getByRole("button", { name: "모델" }));
    await screen.findByRole("figure", { name: "비용 추이 · 모델별, 30일" });
    const models = await nameTable("모델 나눠 보기");
    expect(
      await within(models).findByText("claude-sonnet-4-5-20250929"),
    ).toBeTruthy();
    expect(within(models).getByText("호출 기록이 없는 비용")).toBeTruthy();
    // A model's row has no conversation column.
    expect(
      within(models)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["모델", "세션", "토큰", "비용", "비용 비율"]);
    expect(
      screen.queryByRole("table", { name: "에이전트 나눠 보기" }),
    ).toBeNull();
    expect(new URLSearchParams(history.location.search).get("by")).toBe(
      "model",
    );
    expect(
      api.calls
        .filter((call) => call.path === "/v1/usage/breakdown")
        .map((call) => call.search)
        .filter((search) => search.includes("limit=11")),
    ).toEqual([
      expect.stringContaining("by=agent"),
      expect.stringContaining("by=model"),
    ]);
    cleanup();
    renderAt("/operations/usage?by=team", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    const teams = await nameTable("팀 나눠 보기");
    expect(
      await within(teams).findByText("이 기간에 비용을 쓴 팀이 없습니다."),
    ).toBeTruthy();
    await closeDetails();
    expect(
      within(screen.getByRole("group", { name: "나눠 보기" }))
        .getByRole("button", { name: "팀" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  describe("나눠 보기 카드가 많을 때", () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        key: `a${i + 1}`,
        label: `agent-${i + 1}`,
        ...figures(10, (200 - i).toFixed(2)),
      }));
    const routes = (rows: readonly BreakdownRow[]) => ({
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
      "GET /v1/usage/breakdown": (request: Request) =>
        new URL(request.url).searchParams.get("by") === "agent"
          ? json(
              200,
              breakdownAnswer(request, rows, figures(rows.length * 10, "2000")),
            )
          : usageRoutes["GET /v1/usage/breakdown"](request),
    });
    const names = (table: HTMLElement) =>
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.querySelector("td")?.firstChild?.textContent);

    test("12개는 10줄과 '나머지 2개'(전체의 몫)이고, 찾기는 나머지 안 이름을 찾고 지우면 접힌 꼴로 돌아가며, 모두 보기는 다 편다", async () => {
      setSystemTime(NOW);
      const { api } = renderAt("/operations/usage", routes(many(12)));
      const table = await nameTable();
      await within(table).findByText("나머지 2개");
      expect(names(table)).toEqual([
        ...Array.from({ length: 10 }, (_, i) => `agent-${i + 1}`),
        "나머지 2개모두 보기",
      ]);
      const rest = within(table).getByText("나머지 2개").closest("tr");
      // agent-11 and agent-12: $190.00 + $189.00 of $2,000.
      expect(
        [...(rest?.querySelectorAll("td") ?? [])]
          .slice(1)
          .map((cell) => cell.firstChild?.textContent),
      ).toEqual(["20", "72K", "$379.00", "전체의 18.9%"]);
      const find = screen.getByRole("searchbox", { name: "이름으로 찾기" });
      const user = await setupUser();
      await user.type(find, "agent-12");
      await within(table).findByText("agent-12");
      await waitFor(() => expect(names(table)).toEqual(["agent-12"]));
      // One read once the typing stops, without limit.
      expect(
        api.calls
          .filter(
            (call) =>
              call.path === "/v1/usage/breakdown" && call.search.includes("q="),
          )
          .map((call) => call.search.includes("limit=")),
      ).toEqual([false]);
      await user.clear(find);
      await waitFor(() => expect(names(table)).toHaveLength(11));
      expect(within(table).getByText("나머지 2개")).toBeTruthy();
      await user.type(find, "nobody");
      // Shown, and read out from the status line.
      expect(
        (await screen.findAllByText("맞는 이름이 없습니다")).map(
          (line) => line.tagName,
        ),
      ).toEqual(["OUTPUT", "P"]);
      await user.clear(find);
      const folded = await screen.findByRole("table", {
        name: "에이전트 나눠 보기",
      });
      await waitFor(() => expect(names(folded)).toHaveLength(11));
      await user.click(
        within(folded).getByRole("button", { name: "모두 보기" }),
      );
      await waitFor(() => expect(names(folded)).toHaveLength(12));
      expect(within(folded).queryByText(/^나머지/)).toBeNull();
      expect(
        screen.getByRole("searchbox", { name: "이름으로 찾기" }),
      ).toBeTruthy();
    });

    test("다른 나눔을 고르면 막 친 찾기 글자는 그 나눔으로 가지 않고, 모두 보기도 풀린다", async () => {
      setSystemTime(NOW);
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const base = routes(many(12));
      const { api } = renderAt("/operations/usage", {
        ...base,
        // The card's model read waits; the cache hits', without limit, not.
        "GET /v1/usage/breakdown": async (request: Request) => {
          const params = new URL(request.url).searchParams;
          if (params.get("by") === "model" && params.has("limit")) await held;
          return base["GET /v1/usage/breakdown"](request);
        },
      });
      const table = await nameTable();
      await within(table).findByText("나머지 2개");
      const user = await setupUser();
      await user.click(
        within(table).getByRole("button", { name: "모두 보기" }),
      );
      await waitFor(() => expect(names(table)).toHaveLength(12));
      await user.type(
        screen.getByRole("searchbox", { name: "이름으로 찾기" }),
        "ab",
      );
      await closeDetails();
      const split = screen.getByRole("group", { name: "나눠 보기" });
      await user.click(within(split).getByRole("button", { name: "모델" }));
      // Past the search's wait, while the old card still shows.
      await new Promise((resolve) => setTimeout(resolve, 400));
      release();
      await screen.findByRole("figure", { name: "비용 추이 · 모델별, 30일" });
      await user.click(within(split).getByRole("button", { name: "에이전트" }));
      await screen.findByRole("figure", {
        name: "비용 추이 · 에이전트별, 30일",
      });
      const agents = await nameTable();
      await waitFor(() => expect(names(agents)).toHaveLength(11));
      expect(within(agents).getByText("나머지 2개")).toBeTruthy();
      expect(
        (
          screen.getByRole("searchbox", {
            name: "이름으로 찾기",
          }) as HTMLInputElement
        ).value,
      ).toBe("");
      expect(
        api.calls.filter(
          (call) =>
            call.path === "/v1/usage/breakdown" && call.search.includes("q="),
        ),
      ).toEqual([]);
    });
  });

  const splitTalk = {
    call_count: 4,
    cost_usd: "0.060000",
    cost_complete: true,
    by_class: {
      judgment_usd: "0.010000",
      turn_usd: "0.050000",
      summary_usd: "0",
      other_usd: "0",
    },
    by_requester: { person_usd: "0.050000", agent_usd: "0.010000" },
  };
  const splitRoutes = (who: () => unknown) => ({
    "GET /v1/auth/me": () => json(200, who()),
    "GET /v1/limits": () => json(200, LIMITS),
    ...usageRoutes,
    "GET /v1/usage/breakdown": (request: Request) =>
      new URL(request.url).searchParams.get("by") === "agent"
        ? json(200, {
            rows: [
              {
                key: "a1",
                label: "slack-helper",
                ...figures(1, "0.04"),
                conversation: splitTalk,
              },
            ],
            totals: { ...figures(1, "0.04"), conversation: splitTalk },
          })
        : json(200, {
            rows: [],
            totals: {
              ...figures(1, "0.04"),
              cache_creation_1h_input_tokens: 40,
            },
          }),
  });
  const splitRows = async () => {
    const split = await screen.findByRole("table", { name: "누가 시작했나" });
    await waitFor(() =>
      expect(within(split).getAllByText("$0.05").length).toBeGreaterThan(0),
    );
    return [...split.querySelectorAll("[role=row]")].map((row) =>
      [...row.querySelectorAll("[role=cell]")]
        .filter((_, i) => i !== 1)
        .map((cell) => cell.textContent),
    );
  };

  test("사용량 탭: 가로 막대는 모두 한 부품의 한 두께라, 들여 쓴 사람별 줄까지 같은 높이·둥근 끝·회색 바탕이다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", splitRoutes(me));
    await splitRows();
    const names = await nameTable();
    const meters = [
      ...document.querySelectorAll('[data-slot="card"] [role="meter"]'),
      ...names.querySelectorAll('[role="meter"]'),
    ];
    // Who started it: the person part, Alice under it, the agent and the task
    // sessions, then the conversation kinds; and slack-helper's cost in the
    // details.
    expect(meters.map((meter) => meter.getAttribute("aria-label"))).toEqual([
      "사람 비용 비율",
      "Alice 비용 비율",
      "에이전트 비용 비율",
      "작업 세션 비용 비율",
      "대화 턴 비용 비율",
      "끼어들지 판단 비용 비율",
      "채널 요약 비용 비율",
      "slack-helper 비용 비율",
    ]);
    expect(
      meters.map((meter) => [
        meter.getAttribute("data-size"),
        [...meter.classList].filter((name) => name.startsWith("h-")),
      ]),
    ).toEqual(meters.map(() => ["share", ["h-(--werft-space-1-5)"]]));
  });

  test("사용량 탭: owner에게 '누가 시작했나'는 사람·사람별 몫·에이전트·작업 세션이다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/usage", splitRoutes(me));
    expect(await splitRows()).toEqual([
      ["사람", "$0.05", "50%"],
      ["Alice", "$0.05", "50%"],
      ["에이전트", "$0.01", "10%"],
      ["작업 세션", "$0.04", "40%"],
    ]);
    expect(
      screen.getByRole("link", { name: "작업 세션" }).getAttribute("href"),
    ).toBe("/sessions");
    expect(
      api.calls.filter((call) => call.path === "/v1/usage/people"),
    ).toHaveLength(1);
  });

  test("사용량 탭: member는 사람별 몫을 읽지 않고 세 칸만 본다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/usage", splitRoutes(memberMe));
    expect(await splitRows()).toEqual([
      ["사람", "$0.05", "50%"],
      ["에이전트", "$0.01", "10%"],
      ["작업 세션", "$0.04", "40%"],
    ]);
    expect(api.calls.some((call) => call.path === "/v1/usage/people")).toBe(
      false,
    );
  });

  test("사용량 탭: 사람별 몫을 못 읽으면 그 실패는 '누가 시작했나' 카드 바로 아래, 같은 칸에 나온다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      ...splitRoutes(me),
      "GET /v1/usage/people": () =>
        json(500, { error: { code: "INTERNAL", message: "x" } }),
    });
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    const initiator = document.querySelector('[data-card="initiator"]');
    expect(initiator?.contains(retry)).toBe(false);
    expect(initiator?.parentElement?.lastElementChild?.contains(retry)).toBe(
      true,
    );
  });

  test("사용량 탭: 사람별 몫도 같은 묶음이라, 새 기간의 사람별이 늦으면 합계와 함께 앞 기간이 남는다", async () => {
    setSystemTime(NOW);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const person = (usd: string) => ({
      ...PEOPLE,
      people: [{ ...PEOPLE.people[0], cost_usd: usd }],
    });
    const { api } = renderAt("/operations/usage", {
      ...splitRoutes(me),
      "GET /v1/usage/people": async (request: Request) => {
        if (
          new URL(request.url).searchParams
            .get("since")
            ?.startsWith("2026-09-25")
        )
          return json(200, person("0.050000"));
        await held;
        return json(200, person("0.020000"));
      },
    });
    const alice = async () =>
      (await splitRows()).find((row) => row[0] === "Alice");
    expect(await alice()).toEqual(["Alice", "$0.05", "50%"]);
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "7일" }));
    // The new period's two series (days and auto) and three breakdowns
    // (models, agents, the breakdown card's) have answered; its people not.
    await waitFor(() =>
      expect(
        api.calls.filter(
          (call) =>
            call.path !== "/v1/usage/people" &&
            // Cards of their own, not in the set.
            call.path !== "/v1/usage/summary" &&
            call.path !== "/v1/usage/seat-time" &&
            call.path !== "/v1/usage/sessions" &&
            call.path.startsWith("/v1/usage/") &&
            call.search.includes("2026-10-18"),
        ),
      ).toHaveLength(5),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByText(/^워크스페이스 전체 · 2026-09-25/)).toBeTruthy();
    expect(await alice()).toEqual(["Alice", "$0.05", "50%"]);
    release();
    await waitFor(() =>
      expect(screen.getByText(/^워크스페이스 전체 · 2026-10-18/)).toBeTruthy(),
    );
    expect(await alice()).toEqual(["Alice", "$0.02", "20%"]);
  });

  test("사용량 탭: 비용 0으로 끝난 대화 호출만 있는 기간도 빈 상태가 아니다", async () => {
    setSystemTime(NOW);
    const talk = {
      call_count: 1,
      cost_usd: "0",
      cost_complete: true,
      by_class: {
        judgment_usd: "0",
        turn_usd: "0",
        summary_usd: "0",
        other_usd: "0",
      },
      by_requester: { person_usd: "0", agent_usd: "0" },
    };
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
      "GET /v1/usage/breakdown": (request: Request) =>
        new URL(request.url).searchParams.get("by") === "agent"
          ? json(200, {
              rows: [
                {
                  key: "a1",
                  label: "free-helper",
                  ...figures(0, "0"),
                  conversation: talk,
                },
              ],
              totals: { ...figures(0, "0"), conversation: talk },
            })
          : json(200, { rows: [], totals: figures(0, "0") }),
      "GET /v1/usage/series": () => {
        const body = series("me", 30);
        return json(200, {
          ...body,
          buckets: body.buckets.map((bucket) => ({
            ...bucket,
            session_count: 0,
            cost_usd: "0",
            token_count: 0,
            run_seconds: 0,
          })),
        });
      },
    });
    const agents = await nameTable();
    expect(await within(agents).findByText("free-helper")).toBeTruthy();
    expect(screen.queryByText("이 기간에 시작한 세션이 없습니다.")).toBeNull();
  });

  test("사용량 탭: 단가 미상 호출만 있는 기간은 빈 상태가 아니고, 어디에도 $0.00으로 적지 않는다", async () => {
    setSystemTime(NOW);
    const none = { call_count: 0, token_count: 0 };
    const two = { call_count: 2, token_count: 30 };
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
      "GET /v1/usage/breakdown": () =>
        json(200, { rows: [], totals: figures(0, "0") }),
      "GET /v1/usage/series": () => {
        const body = series("me", 30);
        return json(200, {
          ...body,
          unknown_price: two,
          buckets: body.buckets.map((bucket, i) => ({
            ...bucket,
            session_count: 0,
            cost_usd: "0",
            token_count: 0,
            run_seconds: 0,
            unknown_price: i === 3 ? two : none,
          })),
        });
      },
    });
    expect(
      await screen.findByRole("button", { name: /^9\/28 · 금액 미상/ }),
    ).toBeTruthy();
    expect(
      document.querySelector("[data-slot=cost-trend-figure]")?.textContent,
    ).toStartWith("금액 미상");
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "자세히" }));
    const total = within(await screen.findByRole("dialog"))
      .getByText("기간 합계")
      .closest("div");
    expect(total?.textContent).toBe("기간 합계금액 미상");
  });

  test("사용량 탭: 에이전트별이 실패하면 세션 없는 기간이어도 빈 상태로 가리지 않고 다시 시도를 남긴다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
      "GET /v1/usage/breakdown": (request: Request) =>
        new URL(request.url).searchParams.get("by") === "agent"
          ? json(500, { error: { code: "INTERNAL", message: "x" } })
          : json(200, { rows: [], totals: figures(0, "0") }),
      "GET /v1/usage/series": () => {
        const body = series("me", 30);
        return json(200, {
          ...body,
          buckets: body.buckets.map((bucket) => ({
            ...bucket,
            session_count: 0,
            cost_usd: "0",
            token_count: 0,
            run_seconds: 0,
          })),
        });
      },
    });
    expect(
      await screen.findByRole("button", { name: "다시 시도" }),
    ).toBeTruthy();
    expect(screen.queryByText("이 기간에 시작한 세션이 없습니다.")).toBeNull();
  });

  test("사용량 탭: 기간에 세션이 없으면 KPI 아래 빈 상태만 보인다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
      "GET /v1/usage/series": () => {
        const body = series("me", 30);
        return json(200, {
          ...body,
          buckets: body.buckets.map((bucket) => ({
            ...bucket,
            session_count: 0,
            cost_usd: "0.00",
            token_count: 0,
            run_seconds: 0,
          })),
        });
      },
    });
    expect(
      await screen.findByText("이 기간에 시작한 세션이 없습니다."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("table", { name: "에이전트 나눠 보기" }),
    ).toBeNull();
    expect(screen.queryByRole("figure", { name: /비용 추이/ })).toBeNull();
  });

  test.each([
    { figure: "비용", cost_usd: "1.50", cost_complete: true },
    { figure: "아직 보고되지 않은 비용", cost_usd: "0", cost_complete: false },
  ])(
    "사용량 탭: 시작한 세션이 없어도 $figure이 있는 기간은 빈 상태가 아니다",
    async ({ cost_usd, cost_complete }) => {
      setSystemTime(NOW);
      renderAt("/operations/usage", {
        "GET /v1/auth/me": () => json(200, memberMe()),
        ...usageRoutes,
        "GET /v1/usage/series": () => {
          const body = series("me", 30);
          return json(200, {
            ...body,
            buckets: body.buckets.map((bucket, i) => ({
              ...bucket,
              session_count: 0,
              cost_usd: i === 0 ? cost_usd : "0",
              cost_complete: i === 0 ? cost_complete : true,
              token_count: 0,
              run_seconds: 0,
            })),
          });
        },
      });
      // Drawn from the series, which the table does not wait for.
      expect(
        await screen.findByRole("figure", { name: /비용 추이/ }),
      ).toBeTruthy();
      expect(
        screen.queryByText("이 기간에 시작한 세션이 없습니다."),
      ).toBeNull();
    },
  );

  test("사용량 탭에서 90일을 고르면 URL과 차트가 함께 바뀐다", async () => {
    setSystemTime(NOW);
    const { history } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
    });
    await screen.findByRole("figure", { name: "비용 추이 · 에이전트별, 30일" });
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "90일" }));
    expect(
      await screen.findByRole("figure", {
        name: "비용 추이 · 에이전트별, 90일",
      }),
    ).toBeTruthy();
    expect(history.location.pathname).toBe("/operations/usage");
    expect(history.location.search).toBe("?days=90");
  });

  test("사용량 탭: 24시간은 다음 UTC 정시에서 끊은 지난 24시간을 bucket=auto로 읽는다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/usage?days=1", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
    });
    expect(
      await screen.findByRole("figure", {
        name: "비용 추이 · 에이전트별, 24시간",
      }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "24시간" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      api.calls
        .filter((call) => call.path === "/v1/usage/series")
        .map((call) => {
          const query = new URLSearchParams(call.search);
          return [query.get("since"), query.get("until"), query.get("bucket")];
        }),
    ).toEqual([
      ["2026-10-23T13:00:00.000Z", "2026-10-24T13:00:00.000Z", "auto"],
      ["2026-10-23T13:00:00.000Z", "2026-10-24T13:00:00.000Z", "auto"],
    ]);
  });

  test("도구 활동 탭: 24시간은 시간마다 한 막대이고, 숫자를 읽은 시각을 적는다", async () => {
    setSystemTime(NOW);
    const since = Date.parse("2026-10-23T13:00:00.000Z");
    const { api } = renderAt("/operations/tools?days=1", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
      "GET /v1/usage/tools": () =>
        json(200, {
          refreshed_at: NOW.toISOString(),
          tools: [
            {
              name: "ReadMcpResourceTool",
              calls: 6,
              failed: 0,
              total_ms: 1,
              median_ms: 1,
              max_ms: 1,
              description: null,
            },
          ],
          findings: [],
          per_day: [
            { date: "2026-10-23", calls: 6, failed: 0 },
            { date: "2026-10-24", calls: 0, failed: 0 },
          ],
          per_hour: Array.from({ length: 24 }, (_, hour) => ({
            since: new Date(since + hour * 3_600_000).toISOString(),
            calls: hour === 0 ? 6 : 0,
            failed: 0,
          })),
        }),
    });
    expect(
      await screen.findByRole("figure", { name: "시간별 도구 호출, 24시간" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "24시간" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByText("10월 24일 12:40 기준 · UTC")).toBeTruthy();
    expect(screen.getByText("MCP 서버가 내주는 자료를 읽습니다")).toBeTruthy();
    expect(
      api.calls
        .filter((call) => call.path === "/v1/usage/tools")
        .map((call) => {
          const query = new URLSearchParams(call.search);
          return [query.get("since"), query.get("until")];
        }),
    ).toEqual([["2026-10-23T13:00:00.000Z", "2026-10-24T13:00:00.000Z"]]);
  });

  test("사용량 탭: 주소의 by를 따라 비용 추이를 나누고, 나머지 수는 같은 by의 breakdown 줄 수에서 상위 수를 뺀 것이다", async () => {
    setSystemTime(NOW);
    const teams = Array.from({ length: 7 }, (_, index) => ({
      key: `t${index}`,
      label: `team-${index}`,
      ...figures(1, "1.00"),
    }));
    const { api } = renderAt("/operations/usage?by=team", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
      "GET /v1/usage/breakdown": (request: Request) =>
        new URL(request.url).searchParams.get("by") === "team"
          ? json(200, { rows: teams, totals: figures(7, "7.00") })
          : usageRoutes["GET /v1/usage/breakdown"](request),
    });
    const chart = await screen.findByRole("figure", {
      name: "비용 추이 · 팀별, 30일",
    });
    expect(chart).toBeTruthy();
    // Two names on top (the mock's), five more in the breakdown.
    expect(
      within(screen.getByRole("group", { name: "팀" }))
        .getAllByRole("button")
        .map((button) => button.textContent?.replace(/\$.*/, "")),
    ).toEqual(["모두", "triage-bot", "deploy-bot", "나머지 5개"]);
    expect(
      api.calls
        .filter((call) => call.path === "/v1/usage/series")
        .map((call) => new URLSearchParams(call.search).get("by")),
    ).toContain("team");
    expect(
      api.calls
        .filter((call) => call.path === "/v1/usage/breakdown")
        .map((call) => {
          const search = new URLSearchParams(call.search);
          return `${search.get("by")} ${search.get("limit")}`;
        })
        .sort(),
    ).toEqual(["agent null", "model null", "team 11", "team null"]);
  });

  test("사용량 탭: 주소의 by가 나눔 목록에 없으면 에이전트로 나눈다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/usage?by=bogus", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
    });
    expect(
      await screen.findByRole("figure", {
        name: "비용 추이 · 에이전트별, 30일",
      }),
    ).toBeTruthy();
    expect(
      api.calls
        .filter((call) => call.path === "/v1/usage/series")
        .map((call) => new URLSearchParams(call.search).get("by")),
    ).toEqual([null, "agent"]);
  });

  test("사용량 탭: bucket=auto를 거절하는 옛 api면 탭 전체가 실패 하나와 다시 시도이고, 다시 시도하면 두 series를 다시 읽어 그린다", async () => {
    setSystemTime(NOW);
    let old = true;
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
      "GET /v1/usage/series": (request: Request) =>
        old
          ? json(400, {
              error: { code: "VALIDATION_ERROR", message: "bucket" },
            })
          : usageRoutes["GET /v1/usage/series"](request),
    });
    const retries = await screen.findAllByRole("button", { name: "다시 시도" });
    expect(retries).toHaveLength(1);
    expect(document.querySelector("[data-card]")).toBeNull();
    old = false;
    const user = await setupUser();
    await user.click(retries[0] as HTMLElement);
    expect(
      await screen.findByRole("figure", {
        name: "비용 추이 · 에이전트별, 30일",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("region", { name: "기간 합계" }).textContent,
    ).toContain("435");
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
  });

  test("사용량 탭: 90일이면 비용 추이는 bucket=auto의 주 묶음 13개이고 첫 묶음은 6일이다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
    });
    await screen.findByRole("figure", { name: "비용 추이 · 에이전트별, 30일" });
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "90일" }));
    const cost = await screen.findByRole("figure", {
      name: "비용 추이 · 에이전트별, 90일",
    });
    const bars = [
      ...cost.querySelectorAll('[data-slot="bar-chart-plot"] button'),
    ];
    expect(bars).toHaveLength(13);
    expect(bars[0]?.getAttribute("aria-label")?.startsWith("7/27–8/1 · ")).toBe(
      true,
    );
    expect(bars[1]?.getAttribute("aria-label")).toStartWith("8/2–8/8 · ");
    expect(
      api.calls
        .filter((call) => call.path === "/v1/usage/series")
        .map((call) => new URLSearchParams(call.search))
        .map((query) => [query.get("bucket"), query.get("since")]),
    ).toEqual([
      ["auto", "2026-09-25T00:00:00.000Z"],
      ["auto", "2026-09-25T00:00:00.000Z"],
      ["auto", "2026-07-27T00:00:00.000Z"],
      ["auto", "2026-07-27T00:00:00.000Z"],
    ]);
  });

  test("사용량 탭: 읽은 시각은 제목 줄 끝에, 규칙 문장은 격자 아래 메모로 남는다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    const rule = await screen.findByText(
      "워크스페이스 전체 · 2026-09-25 – 2026-10-24 (UTC) · 세션의 비용·토큰·실행 시간은 세션을 시작한 날에, 대화 비용은 호출한 날에 붙습니다",
    );
    const readAt = await screen.findByText("10월 24일 12:40 기준 · UTC");
    expect(
      readAt
        .closest("header")
        ?.contains(screen.getByRole("heading", { level: 1 })),
    ).toBe(true);
    expect(
      rule.previousElementSibling?.querySelector('[data-card="topSessions"]'),
    ).toBeTruthy();
  });

  test("사용량 탭: 나눠 보기 표는 시안의 table·table-head·table-row 표식을 단다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    const table = await nameTable();
    expect(table.getAttribute("data-slot")).toBe("table");
    await waitFor(() => {
      for (const slot of ["table-head", "table-row"])
        expect(
          table.querySelectorAll(`[data-slot=${slot}]`).length,
        ).toBeGreaterThan(0);
    });
  });

  test("사용량 탭: 새 기간·범위를 읽는 동안 남은 수치에는 그 수치의 기준 줄이 붙는다", async () => {
    setSystemTime(NOW);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
      "GET /v1/usage/series": async (request: Request) => {
        const query = new URL(request.url).searchParams;
        if (query.get("scope") === "me") await held;
        return usageRoutes["GET /v1/usage/series"](request);
      },
    });
    const basis = (scope: string, first: string) =>
      screen.getByText(
        (_, el) =>
          el?.textContent ===
          `${scope} · ${first} – 2026-10-24 (UTC) · 세션의 비용·토큰·실행 시간은 세션을 시작한 날에, 대화 비용은 호출한 날에 붙습니다`,
      );
    await waitFor(() => basis("워크스페이스 전체", "2026-09-25"));
    const user = await setupUser();
    // 7 days of the installation, then my own, which the API holds back.
    await user.click(screen.getByRole("button", { name: "7일" }));
    await waitFor(() => basis("워크스페이스 전체", "2026-10-18"));
    await user.click(screen.getByRole("button", { name: "내 사용량" }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "내 사용량" })
          .getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    expect(basis("워크스페이스 전체", "2026-10-18")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "30일" }));
    expect(basis("워크스페이스 전체", "2026-10-18")).toBeTruthy();
    expect(
      screen.getByRole("figure", { name: "비용 추이 · 에이전트별, 7일" }),
    ).toBeTruthy();
    release();
    await waitFor(() => basis("내 사용량", "2026-09-25"));
    expect(
      screen.getByRole("figure", { name: "비용 추이 · 에이전트별, 30일" }),
    ).toBeTruthy();
  });

  test("사용량 탭: series가 먼저 와도 표·기준 줄은 breakdown까지 와야 함께 바뀐다", async () => {
    setSystemTime(NOW);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
      "GET /v1/usage/breakdown": async (request: Request) => {
        const query = new URL(request.url).searchParams;
        if (query.get("scope") !== "me")
          return usageRoutes["GET /v1/usage/breakdown"](request);
        await held;
        return json(200, {
          rows: [{ key: "a9", label: "my-own-agent", ...figures(3, "9.00") }],
          totals: figures(3, "9.00"),
        });
      },
    });
    await screen.findByText(/^워크스페이스 전체 · 2026-09-25/);
    const user = await setupUser();
    // series for "me" answers at once; the breakdowns are held.
    await user.click(screen.getByRole("button", { name: "내 사용량" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText(/^워크스페이스 전체 · 2026-09-25/)).toBeTruthy();
    expect(within(await nameTable()).getByText("triage-bot")).toBeTruthy();
    release();
    await within(
      await screen.findByRole("table", { name: "에이전트 나눠 보기" }),
    ).findByText("my-own-agent");
    await closeDetails();
    expect(screen.getByText(/^내 사용량 · 2026-09-25/)).toBeTruthy();
  });

  test("사용량 탭: series가 먼저 실패해도 세 응답이 다 와야 오류가 나고, 다시 시도하는 동안 그 화면이 남는다", async () => {
    setSystemTime(NOW);
    const gate = () => {
      let open = () => {};
      const shut = new Promise<void>((resolve) => {
        open = resolve;
      });
      return { shut, open };
    };
    const breakdowns = gate();
    const retry = gate();
    let sevenDayCalls = 0;
    const sevenDays = (request: Request) =>
      new URL(request.url).searchParams.get("since")?.startsWith("2026-10-18");
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
      // The cards' series, not split; the cost trend's split one answers.
      "GET /v1/usage/series": async (request: Request) => {
        if (
          sevenDays(request) &&
          !new URL(request.url).searchParams.has("by")
        ) {
          sevenDayCalls += 1;
          if (sevenDayCalls === 1)
            return json(500, { error: { code: "INTERNAL", message: "x" } });
          await retry.shut;
        }
        return usageRoutes["GET /v1/usage/series"](request);
      },
      "GET /v1/usage/breakdown": async (request: Request) => {
        if (sevenDays(request)) await breakdowns.shut;
        return usageRoutes["GET /v1/usage/breakdown"](request);
      },
    });
    const busy = () =>
      document.querySelector("[aria-busy]")?.getAttribute("aria-busy") ?? null;
    await screen.findByRole("figure", { name: "비용 추이 · 에이전트별, 30일" });
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "7일" }));
    // The series failed at once; the breakdowns are still coming.
    await waitFor(() => expect(sevenDayCalls).toBe(1));
    await waitFor(() => expect(busy()).toBe("true"));
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
    expect(
      screen.getByRole("figure", { name: "비용 추이 · 에이전트별, 30일" }),
    ).toBeTruthy();
    expect(screen.getByText(/^워크스페이스 전체 · 2026-09-25/)).toBeTruthy();
    breakdowns.open();
    await user.click(await screen.findByRole("button", { name: "다시 시도" }));
    // The retry is held: the failure stays, busy, not a skeleton.
    await waitFor(() => expect(sevenDayCalls).toBe(2));
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
    expect(busy()).toBe("true");
    retry.open();
    expect(
      await screen.findByRole("figure", {
        name: "비용 추이 · 에이전트별, 7일",
      }),
    ).toBeTruthy();
    expect(screen.getByText(/^워크스페이스 전체 · 2026-10-18/)).toBeTruthy();
  });

  test("사용량 탭: 모델별 읽기를 다시 시도하는 동안 다른 수치와 그 오류가 그대로다", async () => {
    setSystemTime(NOW);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let modelCalls = 0;
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
      "GET /v1/usage/breakdown": async (request: Request) => {
        if (new URL(request.url).searchParams.get("by") === "model") {
          modelCalls += 1;
          if (modelCalls === 1)
            return json(500, { error: { code: "INTERNAL", message: "x" } });
          await held;
        }
        return usageRoutes["GET /v1/usage/breakdown"](request);
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(modelCalls).toBe(2));
    expect(
      screen.getByRole("figure", { name: "비용 추이 · 에이전트별, 30일" }),
    ).toBeTruthy();
    expect(within(await nameTable()).getByText("triage-bot")).toBeTruthy();
    await closeDetails();
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
    release();
    expect(
      await screen.findByRole("meter", { name: "캐시 사용 비율" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
  });

  test("사용량 탭: 오래된 캐시 기간으로 돌아오면 수치는 바로 보이고 다시 읽는 동안 aria-busy다", async () => {
    setSystemTime(NOW);
    let release = () => {};
    let held: Promise<void> | undefined;
    const { api } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
      // A refetched series comes back at once with its new read time.
      "GET /v1/usage/series": async (request: Request) => {
        const body = await usageRoutes["GET /v1/usage/series"](request).json();
        return json(200, { ...body, refreshed_at: new Date().toISOString() });
      },
      "GET /v1/usage/breakdown": async (request: Request) => {
        await held;
        return usageRoutes["GET /v1/usage/breakdown"](request);
      },
    });
    const busy = () =>
      document.querySelector("[aria-busy]")?.getAttribute("aria-busy") ?? null;
    await screen.findByRole("figure", { name: "비용 추이 · 에이전트별, 30일" });
    await waitFor(() => expect(busy()).toBeNull());
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "7일" }));
    await screen.findByRole("figure", { name: "비용 추이 · 에이전트별, 7일" });
    await waitFor(() => expect(busy()).toBeNull());
    // The 30-day answers are past their stale time; the breakdown refetches
    // are held.
    setSystemTime(new Date(NOW.getTime() + 61_000));
    held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = api.calls.length;
    await user.click(screen.getByRole("button", { name: "30일" }));
    expect(
      screen.getByRole("figure", { name: "비용 추이 · 에이전트별, 30일" }),
    ).toBeTruthy();
    await waitFor(() => expect(busy()).toBe("true"));
    expect(api.calls.length).toBeGreaterThan(before);
    // The new series (days and auto, once each period) are in, but they wait
    // for the breakdowns.
    await waitFor(() =>
      expect(
        api.calls.filter(
          (call) =>
            call.path === "/v1/usage/series" &&
            call.search.includes("since=2026-09-25"),
        ),
      ).toHaveLength(4),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText("10월 24일 12:40 기준 · UTC")).toBeTruthy();
    release();
    await waitFor(() => expect(busy()).toBeNull());
    expect(screen.getByText("10월 24일 12:41 기준 · UTC")).toBeTruthy();
  });

  test("사용량 탭: 모델별 읽기만 실패하면 나머지는 그 기간으로 보이고 오류가 따로 난다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
      "GET /v1/usage/breakdown": (request: Request) =>
        new URL(request.url).searchParams.get("by") === "model"
          ? json(500, { error: { code: "INTERNAL", message: "x" } })
          : usageRoutes["GET /v1/usage/breakdown"](request),
    });
    // First load: the series and the agents show although the models failed.
    expect(
      await screen.findByRole("button", { name: "다시 시도" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("figure", { name: "비용 추이 · 에이전트별, 30일" }),
    ).toBeTruthy();
    expect(screen.getByText(/^워크스페이스 전체 · 2026-09-25/)).toBeTruthy();
    expect(within(await nameTable()).getByText("triage-bot")).toBeTruthy();
    await closeDetails();
    // A switch where the models fail again: the basis is the new period's,
    // the one the error card belongs to.
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "7일" }));
    await screen.findByRole("figure", { name: "비용 추이 · 에이전트별, 7일" });
    expect(screen.getByText(/^워크스페이스 전체 · 2026-10-18/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
    expect(
      api.calls.filter(
        (call) =>
          call.path === "/v1/usage/breakdown" &&
          call.search.includes("by=model") &&
          call.search.includes("since=2026-10-18"),
      ),
    ).toHaveLength(1);
  });
});

describe("비용 탭: 살펴볼 것, 세션 하나의 최대치, 자리 시간", () => {
  afterEach(() => {
    setSystemTime();
  });

  const talk = {
    call_count: 2,
    cost_usd: "0",
    cost_complete: true,
    by_class: {
      judgment_usd: "0",
      turn_usd: "0",
      summary_usd: "0",
      other_usd: "0",
    },
    by_requester: { person_usd: "0", agent_usd: "0" },
  };
  const withZeroed = {
    ...usageRoutes,
    "GET /v1/usage/summary": () =>
      json(200, {
        ...SUMMARY,
        admin_zeroed: {
          call_count: 3,
          token_count: 3_300_000,
          models: [
            { model: "claude-sonnet-5", call_count: 2, token_count: 2_200_000 },
            { model: "claude-opus-5", call_count: 1, token_count: 1_100_000 },
          ],
        },
      }),
    "GET /v1/usage/breakdown": (request: Request) => {
      const by = new URL(request.url).searchParams.get("by");
      return by === "agent"
        ? json(200, {
            rows: [
              {
                key: "a1",
                label: "slack-helper",
                ...figures(1, "0"),
                conversation: talk,
              },
            ],
            totals: { ...figures(1, "0"), conversation: talk },
          })
        : json(200, { rows: BREAKDOWN.model, totals: figures(85, "1045.50") });
    },
  };

  const cardOf = (id: string) => {
    const card = document.querySelector<HTMLElement>(`[data-card="${id}"]`);
    if (card === null) throw new Error(`no ${id} card`);
    return card;
  };
  const review = () => waitFor(() => cardOf("review"));

  test("어드민은 비용에 빠진 호출과 자리 시간을 보고, 줄에서 AI 모델 설정으로 간다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...withZeroed,
    });
    const card = await review();
    expect(
      await within(card).findByText("어드민이 $0으로 바꾼 모델 호출 3건"),
    ).toBeTruthy();
    expect(card.textContent).toContain(
      "claude-sonnet-5 2건 · claude-opus-5 1건",
    );
    expect(
      within(card).getByRole("link", { name: "AI 모델" }).getAttribute("href"),
    ).toBe("/settings/workspace/model-connections");
    expect(await within(cardOf("seatTime")).findByText("플랫폼")).toBeTruthy();
    expect(within(cardOf("seatTime")).getByText("10시간")).toBeTruthy();
    // An admin's page asks for no own limits.
    expect(
      api.calls.filter((call) => call.path === "/v1/usage/seat-time"),
    ).toHaveLength(1);
    expect(document.querySelector('[data-card="sessionLimits"]')).toBeNull();
  });

  test("구성원은 세션 하나의 최대치를 보고, 자리 시간은 읽지도 않는다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...withZeroed,
    });
    const card = await waitFor(() => cardOf("sessionLimits"));
    expect(await within(card).findByText("$25.00")).toBeTruthy();
    expect(within(card).getByText("없음")).toBeTruthy();
    for (const id of ["review", "seatLevels", "seatTeams"])
      expect(document.querySelector(`[data-card="${id}"]`)).toBeNull();
    expect(
      api.calls.filter(
        (call) =>
          call.path === "/v1/usage/seat-time" ||
          call.path === "/v1/usage/summary",
      ),
    ).toEqual([]);
  });

  test("비용이 큰 세션은 고른 범위로 여섯 줄까지 읽고, 읽지 못하면 그 카드에서만 다시 시도한다", async () => {
    setSystemTime(NOW);
    let reads = 0;
    const { api } = renderAt("/operations/usage?scope=me", {
      "GET /v1/auth/me": () => json(200, me()),
      ...withZeroed,
      "GET /v1/usage/sessions": () =>
        ++reads === 1
          ? apiError(503, "UNAVAILABLE", "down", true)
          : json(200, topSessions(TOP_SESSION)),
    });
    const card = await waitFor(() => cardOf("topSessions"));
    const user = await setupUser();
    await user.click(
      await within(card).findByRole("button", { name: /다시 시도/ }),
    );
    const link = await within(card).findByRole("link", {
      name: TOP_SESSION.title,
    });
    expect(link.getAttribute("href")).toBe(
      `/sessions/${TOP_SESSION.session_id}`,
    );
    const asked = api.calls.filter(
      (call) => call.path === "/v1/usage/sessions",
    );
    expect(asked).toHaveLength(2);
    const query = new URLSearchParams(asked[1]?.search);
    expect([query.get("scope"), query.get("limit")]).toEqual(["me", "6"]);
  });

  test("구성원의 최대치를 읽지 못하면 '없음'이 아니라 다시 시도할 수 있는 실패가 나온다", async () => {
    setSystemTime(NOW);
    let reads = 0;
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...withZeroed,
      "GET /v1/limits?scope=me": () =>
        ++reads === 1
          ? apiError(503, "UNAVAILABLE", "down", true)
          : json(200, MEMBER_LIMITS),
    });
    const card = await waitFor(() => cardOf("sessionLimits"));
    const retry = await within(card).findByRole("button", {
      name: /다시 시도/,
    });
    expect(within(card).queryByText("없음")).toBeNull();
    const user = await setupUser();
    await user.click(retry);
    expect(await within(card).findByText("$25.00")).toBeTruthy();
    expect(reads).toBe(2);
  });

  test("세션이 없던 기간에도 구성원은 최대치를, 어드민은 자리 시간을 본다", async () => {
    setSystemTime(NOW);
    const none = {
      ...usageRoutes,
      "GET /v1/usage/breakdown": () =>
        json(200, { rows: [], totals: figures(0, "0") }),
      "GET /v1/usage/series": () => {
        const body = series("me", 30);
        return json(200, {
          ...body,
          buckets: body.buckets.map((bucket) => ({
            ...bucket,
            session_count: 0,
            cost_usd: "0",
            token_count: 0,
            run_seconds: 0,
          })),
        });
      },
    };
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...none,
    });
    expect(
      await screen.findByText("이 기간에 시작한 세션이 없습니다."),
    ).toBeTruthy();
    expect(
      await within(cardOf("sessionLimits")).findByText("$25.00"),
    ).toBeTruthy();
    cleanup();
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...none,
    });
    expect(
      await screen.findByText("이 기간에 시작한 세션이 없습니다."),
    ).toBeTruthy();
    expect(await within(cardOf("seatTime")).findByText("플랫폼")).toBeTruthy();
  });

  test("자리 시간을 읽지 못하면 그 카드에만 실패가 나오고, 다시 시도하면 찬다", async () => {
    setSystemTime(NOW);
    let reads = 0;
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...withZeroed,
      "GET /v1/usage/seat-time": () => {
        reads += 1;
        return reads === 1
          ? apiError(503, "UNAVAILABLE", "down", true)
          : json(200, SEAT_TIME);
      },
    });
    const retries = await screen.findAllByRole("button", { name: /다시 시도/ });
    expect(
      retries.map((button) =>
        button.closest("[data-card]")?.getAttribute("data-card"),
      ),
    ).toEqual(["seatTime"]);
    const user = await setupUser();
    await user.click(retries[0] as HTMLElement);
    expect(await within(cardOf("seatTime")).findByText("플랫폼")).toBeTruthy();
    expect(reads).toBe(2);
  });

  test("빠진 호출을 읽지 못하면 그 자리에서 다시 시도할 수 있다", async () => {
    setSystemTime(NOW);
    let reads = 0;
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...withZeroed,
      "GET /v1/usage/summary": () => {
        reads += 1;
        return reads === 1
          ? apiError(503, "UNAVAILABLE", "down", true)
          : withZeroed["GET /v1/usage/summary"]();
      },
    });
    const card = await review();
    const user = await setupUser();
    await user.click(
      await within(card).findByRole("button", { name: /다시 시도/ }),
    );
    expect(
      await within(card).findByText("어드민이 $0으로 바꾼 모델 호출 3건"),
    ).toBeTruthy();
    expect(reads).toBe(2);
  });
});

describe("사용량 탭: 팀·에이전트 필터", () => {
  afterEach(() => {
    setSystemTime();
  });

  const PLATFORM = crypto.randomUUID();
  const SUPPORT = crypto.randomUUID();
  const WRITER = crypto.randomUUID();
  const TRIAGE = crypto.randomUUID();
  const teamOf = { [WRITER]: PLATFORM, [TRIAGE]: SUPPORT };
  const team = (id: string, name: string) => ({
    id,
    workspace_id: crypto.randomUUID(),
    name,
    member_count: 2,
    created_by: null,
    created_at: "2026-10-01T00:00:00.000Z",
    revision: 1,
  });
  const routes = {
    ...usageRoutes,
    "GET /v1/teams": () =>
      json(200, {
        items: [team(PLATFORM, "플랫폼"), team(SUPPORT, "고객 지원")],
        next_cursor: null,
      }),
    // Agent rows as the API narrows them: by the agents' team, and to one.
    "GET /v1/usage/breakdown": (request: Request) => {
      const query = new URL(request.url).searchParams;
      if (query.get("by") === "model")
        return json(200, {
          rows: BREAKDOWN.model,
          totals: figures(100, "1045.50"),
        });
      const rows = [
        { key: WRITER, label: "release-notes-writer", ...figures(40, "412") },
        { key: TRIAGE, label: "triage-bot", ...figures(30, "301") },
      ].filter(
        (row) =>
          (query.get("team_id") === null ||
            teamOf[row.key] === query.get("team_id")) &&
          (query.get("agent_id") === null || row.key === query.get("agent_id")),
      );
      return json(200, { rows, totals: figures(70, "713") });
    },
  };
  const usageCalls = (api: {
    calls: readonly { path: string; search: string }[];
  }) =>
    api.calls
      .filter((call) => call.path.startsWith("/v1/usage/"))
      .map((call) => ({
        path: call.path,
        query: new URLSearchParams(call.search),
      }));
  const select = (name: string) =>
    screen.findByRole("combobox", { name }) as Promise<HTMLSelectElement>;

  test("주소로 열면 같은 필터가 고르기에 보이고, 모든 카드 읽기가 팀과 에이전트를 넘긴다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt(
      `/operations/usage?team_id=${PLATFORM}&agent_id=${WRITER}`,
      { "GET /v1/auth/me": () => json(200, me()), ...routes },
    );
    await waitFor(async () =>
      expect((await select("팀")).value).toBe(PLATFORM),
    );
    await waitFor(async () =>
      expect((await select("에이전트")).value).toBe(WRITER),
    );
    expect(
      [...(await select("에이전트")).options].map((option) => option.text),
    ).toEqual(["모든 에이전트", "release-notes-writer"]);
    expect(screen.getByRole("button", { name: "필터 지우기" })).toBeTruthy();
    await waitFor(() =>
      expect(new Set(usageCalls(api).map((call) => call.path))).toEqual(
        new Set([
          "/v1/usage/series",
          "/v1/usage/breakdown",
          "/v1/usage/people",
          "/v1/usage/summary",
          "/v1/usage/seat-time",
          "/v1/usage/sessions",
        ]),
      ),
    );
    const cardReads = usageCalls(api).filter(
      // The agent pick's own list: the team's agents, not the one picked.
      (call) =>
        !(
          call.path === "/v1/usage/breakdown" &&
          call.query.get("by") === "agent" &&
          call.query.get("agent_id") === null
        ),
    );
    expect(cardReads.length).toBeGreaterThanOrEqual(6);
    for (const call of cardReads) {
      expect([call.path, call.query.get("team_id")]).toEqual([
        call.path,
        PLATFORM,
      ]);
      expect([call.path, call.query.get("agent_id")]).toEqual([
        call.path,
        WRITER,
      ]);
    }
  });

  // The support team's agent list answers only once `release` is called; a
  // team with an agent outside it has no sessions, at once.
  const heldSupport = () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const apart = (query: URLSearchParams) => {
      const agent = query.get("agent_id");
      const team = query.get("team_id");
      return agent !== null && team !== null && teamOf[agent] !== team;
    };
    return {
      release: () => release(),
      routes: {
        ...routes,
        "GET /v1/usage/breakdown": async (request: Request) => {
          const query = new URL(request.url).searchParams;
          if (
            query.get("team_id") === SUPPORT &&
            query.get("by") === "agent" &&
            query.get("agent_id") === null
          )
            await held;
          return routes["GET /v1/usage/breakdown"](request);
        },
        "GET /v1/usage/series": (request: Request) => {
          const query = new URL(request.url).searchParams;
          if (!apart(query)) return routes["GET /v1/usage/series"](request);
          const answer =
            query.get("bucket") === "auto"
              ? autoSeries("installation", 30)
              : series("installation", 30);
          return json(200, {
            ...answer,
            buckets: answer.buckets.map((bucket) => ({
              ...bucket,
              session_count: 0,
              cost_usd: "0",
              token_count: 0,
              run_seconds: 0,
            })),
          });
        },
      },
    };
  };

  test("팀을 바꾸면 고르기가 바로 새 팀이 되고, 그 팀 에이전트가 오면 팀 밖의 에이전트 고름만 지워진다", async () => {
    setSystemTime(NOW);
    const support = heldSupport();
    const { api, history } = renderAt(`/operations/usage?agent_id=${WRITER}`, {
      "GET /v1/auth/me": () => json(200, me()),
      ...support.routes,
    });
    const search = () =>
      Object.fromEntries(new URLSearchParams(history.location.search));
    const options = async () =>
      [...(await select("에이전트")).options].map((option) => option.text);
    const user = await setupUser();
    await waitFor(async () =>
      expect((await select("팀")).options.length).toBe(3),
    );
    await user.selectOptions(await select("팀"), PLATFORM);
    await waitFor(() =>
      expect(search()).toEqual({ team_id: PLATFORM, agent_id: WRITER }),
    );
    await waitFor(async () =>
      expect(await options()).toEqual([
        "모든 에이전트",
        "release-notes-writer",
      ]),
    );
    await user.selectOptions(await select("팀"), SUPPORT);
    // While the team's agents are read, the pick shows and the old team's
    // other agents are not offered.
    await waitFor(async () => expect((await select("팀")).value).toBe(SUPPORT));
    expect(search()).toEqual({ team_id: SUPPORT, agent_id: WRITER });
    expect(await options()).toEqual(["모든 에이전트", "release-notes-writer"]);
    // The pair's reads answered with nothing; the agent may yet go, so the
    // period is not called empty.
    await waitFor(() =>
      expect(
        usageCalls(api).filter(
          (call) =>
            call.path === "/v1/usage/series" &&
            call.query.get("team_id") === SUPPORT &&
            call.query.get("agent_id") === WRITER,
        ),
      ).toHaveLength(2),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText("이 기간에 시작한 세션이 없습니다.")).toBeNull();
    support.release();
    await waitFor(() => expect(search()).toEqual({ team_id: SUPPORT }));
    await waitFor(async () =>
      expect(await options()).toEqual(["모든 에이전트", "triage-bot"]),
    );
    expect((await select("에이전트")).value).toBe("");
  });

  test("새 팀의 에이전트 목록을 읽지 못하면 기다림이 끝나 카드가 보이고, 에이전트 고름은 남는다", async () => {
    setSystemTime(NOW);
    const { history } = renderAt(`/operations/usage?agent_id=${WRITER}`, {
      "GET /v1/auth/me": () => json(200, me()),
      ...routes,
      "GET /v1/usage/breakdown": (request: Request) => {
        const query = new URL(request.url).searchParams;
        return query.get("team_id") === SUPPORT &&
          query.get("by") === "agent" &&
          query.get("agent_id") === null
          ? apiError(500, "INTERNAL", "down", false)
          : routes["GET /v1/usage/breakdown"](request);
      },
    });
    const user = await setupUser();
    await waitFor(async () =>
      expect((await select("팀")).options.length).toBe(3),
    );
    await user.selectOptions(await select("팀"), SUPPORT);
    await waitFor(() =>
      expect(
        Object.fromEntries(new URLSearchParams(history.location.search)),
      ).toEqual({ team_id: SUPPORT, agent_id: WRITER }),
    );
    await waitFor(() =>
      expect(document.querySelector("main [aria-busy]")).toBeNull(),
    );
    expect(
      Object.fromEntries(new URLSearchParams(history.location.search)),
    ).toEqual({ team_id: SUPPORT, agent_id: WRITER });
  });

  test("팀 에이전트가 오기 전에 다른 탭으로 가면, 늦은 답이 그 탭 주소를 바꾸지 않는다", async () => {
    setSystemTime(NOW);
    const support = heldSupport();
    const { history } = renderAt(
      `/operations/usage?days=7&agent_id=${WRITER}`,
      { "GET /v1/auth/me": () => json(200, me()), ...support.routes },
    );
    const user = await setupUser();
    await waitFor(async () =>
      expect((await select("팀")).options.length).toBe(3),
    );
    await user.selectOptions(await select("팀"), SUPPORT);
    await user.click(
      within(
        await screen.findByRole("navigation", { name: "사용량 탭" }),
      ).getByRole("link", { name: "도구 활동" }),
    );
    await waitFor(() =>
      expect(history.location.pathname).toBe("/operations/tools"),
    );
    support.release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(history.location.pathname).toBe("/operations/tools");
    expect(history.location.search).toBe("?days=7");
  });

  test("필터 지우기는 팀과 에이전트를 함께 지우고, 고른 것이 없으면 보이지 않는다", async () => {
    setSystemTime(NOW);
    const { history } = renderAt(
      `/operations/usage?days=7&team_id=${SUPPORT}&agent_id=${TRIAGE}`,
      { "GET /v1/auth/me": () => json(200, me()), ...routes },
    );
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "필터 지우기" }),
    );
    await waitFor(() => expect(history.location.search).toBe("?days=7"));
    expect(screen.queryByRole("button", { name: "필터 지우기" })).toBeNull();
    // The button left with the picks: focus went to the first pick.
    expect(document.activeElement).toBe(await select("팀"));
    expect((await select("팀")).value).toBe("");
    expect((await select("에이전트")).value).toBe("");
  });

  test("팀 목록을 읽을 수 없는 멤버: 팀 고르기가 없고 주소의 팀도 넘기지 않으며, 에이전트는 고른다", async () => {
    setSystemTime(NOW);
    const { api, history } = renderAt(`/operations/usage?team_id=${PLATFORM}`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...routes,
    });
    const agent = await select("에이전트");
    await waitFor(() => expect(agent.options.length).toBe(3));
    expect(screen.queryByRole("combobox", { name: "팀" })).toBeNull();
    expect(api.calls.some((call) => call.path === "/v1/teams")).toBe(false);
    expect(
      usageCalls(api).some((call) => call.query.get("team_id") !== null),
    ).toBe(false);
    const user = await setupUser();
    await user.selectOptions(agent, TRIAGE);
    await waitFor(() =>
      expect(
        usageCalls(api).some(
          (call) =>
            call.path === "/v1/usage/series" &&
            call.query.get("agent_id") === TRIAGE,
        ),
      ).toBe(true),
    );
    expect(new URLSearchParams(history.location.search).get("agent_id")).toBe(
      TRIAGE,
    );
  });

  test("도구 활동 탭: 위 줄의 에이전트 고르기가 도구 읽기를 좁히고, 팀 고르기는 없다", async () => {
    setSystemTime(NOW);
    const { api, history } = renderAt("/operations/tools", {
      "GET /v1/auth/me": () => json(200, me()),
      ...routes,
    });
    const filters = await waitFor(() => {
      const found = document.querySelector('[data-slot="usage-filters"]');
      if (!(found instanceof HTMLElement)) throw new Error("no filters");
      return found;
    });
    expect(screen.queryByRole("combobox", { name: "팀" }) === null).toBe(true);
    const agent = within(filters).getByRole("combobox", {
      name: "에이전트",
    }) as HTMLSelectElement;
    await waitFor(() => expect(agent.options.length).toBe(3));
    const user = await setupUser();
    await user.selectOptions(agent, TRIAGE);
    await waitFor(() =>
      expect(
        api.calls.some(
          (call) =>
            call.path === "/v1/usage/tools" &&
            new URLSearchParams(call.search).get("agent_id") === TRIAGE,
        ),
      ).toBe(true),
    );
    expect(
      Object.fromEntries(new URLSearchParams(history.location.search)),
    ).toEqual({
      agent_id: TRIAGE,
    });
  });
});
