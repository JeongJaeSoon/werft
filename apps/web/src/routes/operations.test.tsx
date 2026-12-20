import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { operationsToolsSearch } from "./operations-search.ts";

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
        session_id: null,
        title: null,
        agent: "배포 도우미",
        occurred_at: "2026-10-24T12:36:41.000Z",
        duration_ms: 41200,
        outcome: "ok",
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
// The usage tab reads /v1/usage/summary for `admin_zeroed` alone, which this
// one leaves out as an older API does.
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

const OUTCOMES = {
  scope: "installation",
  period: PEOPLE.period,
  refreshed_at: "2026-10-25T00:00:00.000Z",
  session_count: 435,
  cost_usd: "1045.500000",
  cost_complete: true,
  token_count: 38_160_000,
  sessions_with_pr: 9,
  sessions_with_merged_pr: 6,
  pr_count: 11,
  merged_pr_count: 7,
  closed_pr_count: 2,
  cost_of_merged_sessions_usd: "120.000000",
  // Not cost_usd / merged_pr_count: the screen shows the API's figure.
  cost_per_merged_pr_usd: "17.140000",
  conversation_cost_usd: "0.000000",
  conversation_cost_complete: true,
};

const usageRoutes = {
  "GET /v1/usage/summary": () => json(200, SUMMARY),
  "GET /v1/usage/people": () => json(200, PEOPLE),
  "GET /v1/usage/outcomes": () => json(200, OUTCOMES),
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

describe("사용량·한도", () => {
  afterEach(() => {
    setSystemTime();
  });

  test("owner: 사이드바 '사용량·한도'에서 개요를 열고, '지금' 숫자는 /v1/sessions/counts 그대로다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    expect(
      within(nav)
        .getByRole("link", { name: "사용량·한도" })
        .getAttribute("aria-current"),
    ).toBe("page");
    const counts = await screen.findByRole("link", {
      name: /^실행 중|진행 중/,
    });
    expect(counts.textContent).toBe("진행 중7");
    const cells = screen
      .getAllByRole("link")
      .filter(
        (a) =>
          a.getAttribute("href")?.startsWith("/sessions") &&
          /\d$/.test(a.textContent ?? ""),
      )
      .map((a) => [a.textContent, a.getAttribute("href")]);
    expect(cells).toEqual([
      ["대기 중2", "/sessions"],
      ["진행 중7", "/sessions?status=running"],
      ["답변 대기3", "/sessions?status=needs_input"],
      ["쉬는 중41", "/sessions?status=idle"],
      ["실패1", "/sessions?status=failed"],
      ["멈춤12", "/sessions?status=stopped"],
    ]);
    expect(await screen.findByText("동시 실행 슬롯 · 설치 전체")).toBeTruthy();
    const tabs = screen.getByRole("navigation", { name: "사용량·한도 탭" });
    expect(
      within(tabs)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["개요", "사용량", "도구 활동", "팀 예산"]);
    expect(screen.getByRole("group", { name: "집계 범위" })).toBeTruthy();
    const asked = api.calls.find((call) => call.path === "/v1/usage/series");
    expect(asked?.search).toBe(
      "?scope=installation&since=2026-09-25T00%3A00%3A00.000Z&until=2026-10-25T00%3A00%3A00.000Z",
    );
  });

  test("owner: '지금'은 /v1/limits의 설치 전체 수이고, null은 1,000+, 1,000 넘는 1분 값은 그대로 쓴다", async () => {
    setSystemTime(NOW);
    renderAt("/operations", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () =>
        json(200, {
          ...LIMITS,
          usage: {
            ...LIMITS.usage,
            sessions: {
              queued: 2,
              running: 1_500,
              needs_input: 3,
              idle: null,
              failed: 1,
              stopped: 1_412_003,
              total: null,
            },
          },
        }),
      ...usageRoutes,
    });
    expect(await screen.findByText("지금 · 설치 전체 세션")).toBeTruthy();
    const cell = (status: string) =>
      document.querySelector(`a[href="/sessions?status=${status}"]`)
        ?.textContent;
    await waitFor(() => expect(cell("idle")).toBe("쉬는 중1,000+"));
    expect(cell("running")).toBe("진행 중1,500");
    expect(cell("stopped")).toBe("멈춤1,412,003");
    expect(screen.queryByText("지금 · 내가 볼 수 있는 세션")).toBeNull();
  });

  test("member: '지금'은 내가 볼 수 있는 수이고, 쌓이는 수가 1,000을 넘으면 1,000+, 살아 있는 수는 그대로다", async () => {
    setSystemTime(NOW);
    renderAt("/operations", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
      "GET /v1/sessions/counts": () =>
        json(200, {
          ...COUNTS,
          counts: { ...COUNTS.counts, running: 1_500, idle: 1_001 },
        }),
    });
    expect(await screen.findByText("지금 · 내가 볼 수 있는 세션")).toBeTruthy();
    const cell = (status: string) =>
      document.querySelector(`a[href="/sessions?status=${status}"]`)
        ?.textContent;
    await waitFor(() => expect(cell("idle")).toBe("쉬는 중1,000+"));
    expect(cell("running")).toBe("진행 중1,500");
  });

  test("KPI 4개는 summary를 부르지 않고 같은 series 버킷의 합이다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    expect(await screen.findByText("435")).toBeTruthy();
    const text = document.body.textContent ?? "";
    for (const value of ["64시간 15분", "$1,045.50", "3,816만"]) {
      expect(text).toContain(value);
    }
    expect(
      api.calls
        .filter((call) => call.path.startsWith("/v1/usage/"))
        .map((call) => call.path)
        .sort(),
    ).toEqual(["/v1/usage/breakdown", "/v1/usage/series", "/v1/usage/tools"]);
  });

  test("개요의 '살펴볼 것'은 /v1/usage/tools의 findings이고 도구 활동 탭으로 이어진다", async () => {
    setSystemTime(NOW);
    renderAt("/operations?days=7", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    const section = (
      await screen.findByRole("heading", { name: "살펴볼 것" })
    ).closest("section");
    if (!section) throw new Error("no 살펴볼 것 section");
    await waitFor(() =>
      expect(
        within(section)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ).toEqual([
        "가장 오래 걸리는 도구: Bash3시간 42분 · 전체 도구 시간의 67%",
        "자주 실패하는 도구: Edit702번 중 12번 실패 (1.7%)",
        "가장 느린 도구: WebFetch보통 12.4초 · 호출 214번",
      ]),
    );
    expect(
      within(section)
        .getByRole("link", { name: "도구 활동" })
        .getAttribute("href"),
    ).toBe("/operations/tools?days=7");
  });

  test("개요의 '비용이 큰 에이전트'는 에이전트별 비용 위 3개이고, '사용량 자세히'는 기간을 들고 간다", async () => {
    setSystemTime(NOW);
    const { api, history } = renderAt("/operations?days=7", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
    });
    const table = await screen.findByRole("table", {
      name: "비용이 큰 에이전트",
    });
    await within(table).findByText("release-notes-writer");
    expect(within(table).getByText("pr-reviewer")).toBeTruthy();
    expect(within(table).queryByText("에이전트 없음")).toBeNull();
    expect(within(table).queryByText("토큰")).toBeNull();
    expect(screen.getByText("최근 7일 추정 비용 순")).toBeTruthy();
    const asked = api.calls.find((call) => call.path === "/v1/usage/breakdown");
    expect(asked?.search).toBe(
      "?scope=me&since=2026-10-18T00%3A00%3A00.000Z&by=agent&until=2026-10-25T00%3A00%3A00.000Z",
    );
    const user = await setupUser();
    await user.click(screen.getByRole("link", { name: "사용량 자세히" }));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/operations/usage"),
    );
    expect(history.location.search).toBe("?days=7");
  });

  test("사용량·도구 활동 탭은 비활성 없이 제 화면을 연다", async () => {
    setSystemTime(NOW);
    const { history } = renderAt("/operations", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
    });
    const tabs = await screen.findByRole("navigation", {
      name: "사용량·한도 탭",
    });
    const usage = within(tabs).getByRole("link", { name: "사용량" });
    const tools = within(tabs).getByRole("link", { name: "도구 활동" });
    expect(usage.getAttribute("aria-disabled")).toBeNull();
    expect(usage.getAttribute("href")).toBe("/operations/usage");
    expect(tools.getAttribute("aria-disabled")).toBeNull();
    expect(tools.getAttribute("href")).toBe("/operations/tools");
    const user = await setupUser();
    await user.click(usage);
    await waitFor(() =>
      expect(history.location.pathname).toBe("/operations/usage"),
    );
  });

  test("탭을 오가도 기간·범위가 남고, 팀 예산 탭과 도구의 에이전트는 들고 가지 않는다", async () => {
    setSystemTime(NOW);
    const { history } = renderAt(
      "/operations/tools?days=7&scope=me&agent_id=00000000-0000-4000-8000-000000000001",
      {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/limits": () => json(200, LIMITS),
        ...usageRoutes,
      },
    );
    const tab = async (name: string) =>
      within(
        await screen.findByRole("navigation", { name: "사용량·한도 탭" }),
      ).getByRole("link", { name });
    const search = () =>
      Object.fromEntries(new URLSearchParams(history.location.search));
    const user = await setupUser();
    for (const [name, path] of [
      ["개요", "/operations"],
      ["사용량", "/operations/usage"],
      ["도구 활동", "/operations/tools"],
    ] as const) {
      await user.click(await tab(name));
      await waitFor(() => expect(history.location.pathname).toBe(path));
      expect(search()).toEqual({ days: "7", scope: "me" });
    }
    await user.click(await tab("팀 예산"));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/operations/limits"),
    );
    expect(search()).toEqual({});
  });

  test("admin: 개요에 설치 전체 범위와 slot 줄이 있고, 소유자처럼 설치 전체를 읽는다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations", {
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    expect(await screen.findByText("동시 실행 슬롯 · 설치 전체")).toBeTruthy();
    expect(screen.getByRole("group", { name: "집계 범위" })).toBeTruthy();
    expect(
      api.calls.find((call) => call.path === "/v1/usage/series")?.search,
    ).toStartWith("?scope=installation&");
  });

  test("admin: 실행 용량(사용 중인 슬롯·입력 보관 막대)은 개요에 있고 팀 예산 탭에는 없다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations", {
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    const capacity = await screen.findByRole("region", { name: "실행 용량" });
    await waitFor(() =>
      expect(
        within(capacity)
          .getAllByRole("meter")
          .map((meter) => meter.getAttribute("aria-label")),
      ).toEqual(["슬롯 사용률", "입력 보관 사용률"]),
    );
    expect(capacity.textContent).toContain("빈 슬롯 3개");
    expect(capacity.textContent).toContain("2 GB");
    // One read of the limits serves the slot line and the capacity.
    expect(api.calls.filter((call) => call.path === "/v1/limits")).toHaveLength(
      1,
    );
    const user = await setupUser();
    await user.click(
      within(
        screen.getByRole("navigation", { name: "사용량·한도 탭" }),
      ).getByRole("link", { name: "팀 예산" }),
    );
    await screen.findByRole("table", { name: "적용 중인 한도" });
    expect(screen.queryByRole("region", { name: "실행 용량" })).toBeNull();
    expect(screen.queryAllByRole("meter")).toHaveLength(0);
  });

  test("admin: 개요의 실행 용량 읽기가 실패하면 다시 시도할 수 있는 실패를 보인다", async () => {
    setSystemTime(NOW);
    let calls = 0;
    renderAt("/operations", {
      "GET /v1/auth/me": () => json(200, me(undefined, "admin")),
      "GET /v1/limits": () =>
        ++calls === 1
          ? json(500, { error: { code: "INTERNAL", message: "x" } })
          : json(200, LIMITS),
      ...usageRoutes,
    });
    const capacity = await screen.findByRole("region", { name: "실행 용량" });
    const retry = await within(capacity).findByRole("button", {
      name: "다시 시도",
    });
    expect(within(capacity).queryAllByRole("meter")).toHaveLength(0);
    const user = await setupUser();
    await user.click(retry);
    await waitFor(() =>
      expect(
        within(screen.getByRole("region", { name: "실행 용량" })).getAllByRole(
          "meter",
        ),
      ).toHaveLength(2),
    );
  });

  describe("개요의 실행 대기열", () => {
    const FLOW = {
      window_sec: 3600,
      refreshed_at: "2026-10-24T12:40:00.000Z",
      ended_turns: 42,
      claim_wait_p95_ms: 8200,
    };
    const statCard = (label: string) =>
      screen.getByText(label).closest("[data-slot='stat-card']");
    const AGENTS = [
      {
        agent: {
          id: crypto.randomUUID(),
          slug: "queue-reviewer",
          name: "Reviewer",
        },
        seat_line: { waiting: 3, oldest_wait_sec: 420 },
        model_line: { waiting: 5, oldest_wait_sec: 95 },
      },
      {
        agent: null,
        seat_line: { waiting: 1, oldest_wait_sec: 4 },
        model_line: null,
      },
      {
        agent: {
          id: crypto.randomUUID(),
          slug: "night-triage",
          name: "Triage",
        },
        seat_line: null,
        model_line: { waiting: 2, oldest_wait_sec: 3 },
      },
    ];

    test("member: 에이전트별 줄이 오는 api여도 그 줄을 읽지도 보이지도 않는다", async () => {
      setSystemTime(NOW);
      const { api } = renderAt("/operations", {
        "GET /v1/auth/me": () => json(200, memberMe()),
        "GET /v1/limits": () => json(200, LIMITS),
        "GET /v1/execution-queue": () => json(200, { ...FLOW, agents: AGENTS }),
        ...usageRoutes,
      });
      expect(await screen.findByText("17")).toBeTruthy();
      expect(
        api.calls.some((call) => call.path === "/v1/execution-queue"),
      ).toBe(false);
      expect(screen.queryByText("에이전트별 대기 · 지금")).toBeNull();
      expect(screen.queryByText("queue-reviewer")).toBeNull();
    });

    test("owner: /v1/execution-queue의 끝난 턴 수와 대기 p95를 slot 줄 아래에 보인다", async () => {
      setSystemTime(NOW);
      const { api } = renderAt("/operations", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/limits": () => json(200, LIMITS),
        "GET /v1/execution-queue": () => json(200, FLOW),
        ...usageRoutes,
      });
      const section = await screen.findByRole("region", {
        name: "실행 대기열 · 최근 1시간",
      });
      await within(section).findByText("42");
      expect(statCard("끝난 턴")?.textContent).toContain("42");
      expect(statCard("대기 시간 p95")?.textContent).toContain("8.2초");
      expect(
        api.calls.filter((call) => call.path === "/v1/execution-queue"),
      ).toHaveLength(1);
    });

    test("history가 오면 시간별 그래프를 그리고, 기록 없는 분은 선이 끊긴 빈칸이다", async () => {
      setSystemTime(NOW);
      const inLine = [...Array<number | null>(1437).fill(null), 2, null, 5];
      renderAt("/operations", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/limits": () => json(200, LIMITS),
        "GET /v1/execution-queue": () =>
          json(200, {
            ...FLOW,
            history: {
              from: "2026-10-23T12:41:00.000Z",
              minute_sec: 60,
              sessions_in_line: inLine,
              execution_slots_used: inLine.map((v) => (v === null ? null : 1)),
              execution_slot_limit: inLine.map((v) => (v === null ? null : 4)),
            },
          }),
        ...usageRoutes,
      });
      const section = await screen.findByRole("region", {
        name: "시간별 실행 대기열",
      });
      const chart = await within(section).findByRole("img", {
        name: "최근 24시간 슬롯을 기다리는 세션 수. 지금 5, 가장 많을 때 5, 동시 실행 슬롯 4.",
      });
      const line = chart.querySelector('[data-series="in-line"]');
      expect(line?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
      expect(statCard("끝난 턴")?.textContent).toContain("42");
    });

    test("history 없는 옛 api면 그래프만 빠지고 두 칸은 남는다", async () => {
      setSystemTime(NOW);
      renderAt("/operations", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/limits": () => json(200, LIMITS),
        "GET /v1/execution-queue": () => json(200, FLOW),
        ...usageRoutes,
      });
      await screen.findByText("8.2초");
      expect(screen.queryByText("시간별 실행 대기열")).toBeNull();
      expect(screen.queryByText("에이전트별 대기 · 지금")).toBeNull();
    });

    test("agents가 오면 에이전트별로 기다리는 세션 수와 가장 오래 기다린 시간을 온 순서대로 보인다", async () => {
      setSystemTime(NOW);
      renderAt("/operations", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/limits": () => json(200, LIMITS),
        "GET /v1/execution-queue": () => json(200, { ...FLOW, agents: AGENTS }),
        ...usageRoutes,
      });
      const section = await screen.findByRole("region", {
        name: "에이전트별 대기 · 지금",
      });
      await within(section).findByText("Reviewer");
      const rows = within(section)
        .getAllByRole("row")
        .slice(1)
        .map((row) =>
          [...row.querySelectorAll("th, td")].map((cell) => cell.textContent),
        );
      expect(rows).toEqual([
        ["Reviewer queue-reviewer", "3", "7분", "5", "1분"],
        ["에이전트 없음", "1", "4.0초", "0", "없음"],
        ["Triage night-triage", "0", "없음", "2", "3.0초"],
      ]);
    });

    test("기다리는 세션이 없으면 빈 표 대신 없다고 말한다", async () => {
      setSystemTime(NOW);
      renderAt("/operations", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/limits": () => json(200, LIMITS),
        "GET /v1/execution-queue": () => json(200, { ...FLOW, agents: [] }),
        ...usageRoutes,
      });
      expect(
        await screen.findByText("지금 기다리는 세션도 모델 호출도 없습니다."),
      ).toBeTruthy();
    });

    test("잰 턴이 없으면 두 칸 모두 0이 아니라 잴 수 없음이다", async () => {
      setSystemTime(NOW);
      renderAt("/operations", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/limits": () => json(200, LIMITS),
        "GET /v1/execution-queue": () =>
          json(200, { ...FLOW, ended_turns: null, claim_wait_p95_ms: null }),
        ...usageRoutes,
      });
      expect(await screen.findAllByText("잴 수 없음")).toHaveLength(2);
    });

    test("옛 api(404)면 두 칸만 빠지고 slot 줄과 나머지 개요는 남는다", async () => {
      setSystemTime(NOW);
      const { api } = renderAt("/operations", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/limits": () => json(200, LIMITS),
        "GET /v1/execution-queue": () =>
          apiError(404, "NOT_FOUND", "Not found"),
        ...usageRoutes,
      });
      expect(
        await screen.findByText("동시 실행 슬롯 · 설치 전체"),
      ).toBeTruthy();
      await waitFor(() =>
        expect(
          api.calls.some((call) => call.path === "/v1/execution-queue"),
        ).toBe(true),
      );
      await waitFor(() =>
        expect(screen.queryByText("실행 대기열 · 최근 1시간")).toBeNull(),
      );
      expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
      expect(await screen.findByText("release-notes-writer")).toBeTruthy();
    });

    test("읽지 못하면 그 자리에만 실패와 다시 시도가 나오고, 다시 시도하면 값이 선다", async () => {
      setSystemTime(NOW);
      let fail = true;
      renderAt("/operations", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/limits": () => json(200, LIMITS),
        "GET /v1/execution-queue": () =>
          fail ? apiError(500, "internal", "boom") : json(200, FLOW),
        ...usageRoutes,
      });
      const retry = await screen.findByRole("button", { name: "다시 시도" });
      const section = screen.getByRole("region", {
        name: "실행 대기열 · 최근 1시간",
      });
      expect(within(section).getByRole("button", { name: "다시 시도" })).toBe(
        retry,
      );
      expect(screen.getByText("동시 실행 슬롯 · 설치 전체")).toBeTruthy();
      fail = false;
      await (await setupUser()).click(retry);
      await within(section).findByText("8.2초");
    });
  });

  for (const [role, who] of [["member", memberMe]] as const) {
    test(`${role}: 개요에 설치 전체 범위·slot 줄이 없고 /v1/limits를 읽지 않으며, 팀 예산 탭은 있다`, async () => {
      setSystemTime(NOW);
      const { api } = renderAt("/operations", {
        "GET /v1/auth/me": () => json(200, who()),
        ...usageRoutes,
      });
      expect(await screen.findByText("17")).toBeTruthy();
      const tabs = screen.getByRole("navigation", { name: "사용량·한도 탭" });
      expect(
        within(tabs)
          .getAllByRole("link")
          .map((a) => a.textContent),
      ).toEqual(["개요", "사용량", "도구 활동", "팀 예산"]);
      expect(screen.queryByRole("group", { name: "집계 범위" })).toBeNull();
      expect(screen.queryByText("동시 실행 슬롯 · 설치 전체")).toBeNull();
      expect(api.calls.some((call) => call.path === "/v1/limits")).toBe(false);
      expect(
        api.calls.some((call) => call.path === "/v1/execution-queue"),
      ).toBe(false);
      expect(screen.queryByText("실행 대기열 · 최근 1시간")).toBeNull();
      // Unread limits would leave the capacity cards loading for good.
      expect(screen.queryByRole("heading", { name: "실행 용량" })).toBeNull();
      expect(
        api.calls
          .filter((call) => call.path.startsWith("/v1/usage/"))
          .every((call) => call.search.startsWith("?scope=me&")),
      ).toBe(true);
    });
  }

  test("기간을 바꾸면 URL이 바뀌고 그 기간을 한 번씩 읽는다", async () => {
    setSystemTime(NOW);
    const { api, history } = renderAt("/operations", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
    });
    expect(
      await screen.findByRole("heading", { name: "최근 30일" }),
    ).toBeTruthy();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "7일" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "최근 7일" })).toBeTruthy(),
    );
    expect(history.location.search).toBe("?days=7");
    await waitFor(() =>
      expect(
        api.calls
          .filter(
            (call) =>
              call.path.startsWith("/v1/usage/") &&
              call.search.includes("since=2026-10-18"),
          )
          .map((call) => call.path)
          .sort(),
      ).toEqual(["/v1/usage/breakdown", "/v1/usage/series", "/v1/usage/tools"]),
    );
  });

  test("도구 활동 탭: 표와 그 아래 고른 도구, 볼 수 없는 세션은 링크가 없고 결과 모름·시간 없음·에이전트 없음을 그대로 쓴다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/tools", {
      "GET /v1/auth/me": () => json(200, me()),
      ...usageRoutes,
    });
    const table = await screen.findByRole("table", { name: "도구와 명령" });
    await waitFor(() =>
      expect(
        within(table)
          .getAllByRole("row")
          .slice(1)
          .map((row) => row.textContent),
      ).toEqual([
        "Bash셸 명령1,8403시간 42분3.1초21",
        "Read파일을 읽는다1,20418분0.4초2",
        "Edit파일 일부를 고친다70227분0.9초12",
        "WebFetch웹 페이지를 가져온다2141시간 6분12.4초1",
      ]),
    );
    const tabs = screen.getByRole("navigation", { name: "사용량·한도 탭" });
    expect(
      within(tabs)
        .getByRole("link", { name: "도구 활동" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(document.querySelector("[data-slot=page-flush]")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    const detail = screen.getByRole("region", { name: "선택한 도구 Bash" });
    // The heading is read on screen, not only by name, and it sits outside
    // the section so it can stick to the screen's bottom over a long table.
    const heading = screen.getByRole("heading", {
      level: 2,
      name: "선택한 도구 Bash",
    });
    expect(detail.getAttribute("aria-labelledby")).toBe(heading.id);
    expect(heading.querySelector(".sr-only")).toBeNull();
    const head = heading.closest("[data-slot=tool-detail-head]");
    expect(head?.className).toContain("sticky");
    // On a phone it stands on the tab line, not under it.
    expect(head?.className).toContain("bottom-(--werft-shell-foot)");
    // It sticks over the table in their shared box, and keeps its own space
    // from it: nothing pulls the section up under it, whatever the box's gap.
    expect(head?.parentElement?.contains(table)).toBe(true);
    expect(head?.className).toContain("mt-8");
    expect(detail.className).not.toMatch(/(^|\s)-m[ty]?-/);
    // The first row is shown by default; nothing is said for it.
    expect(head?.querySelector("output")?.textContent).toBe("");
    expect(
      within(table)
        .getAllByRole("button", { name: /자세히 보기$/ })
        .map((opener) => opener.getAttribute("aria-controls")),
    ).toEqual([detail.id, detail.id, detail.id, detail.id]);
    expect(
      table.compareDocumentPosition(detail) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const items = await within(detail).findAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Bash 리뷰리뷰 봇 · 12:39—결과 모름",
      "볼 수 없는 세션배포 도우미 · 12:3641.2초완료",
      "에이전트 없는 세션12:313.4초실패",
    ]);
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
    expect(
      api.calls
        .filter((call) => call.path.startsWith("/v1/usage/tools"))
        .map((call) => `${call.path}${call.search}`),
    ).toEqual([
      "/v1/usage/tools?scope=installation&since=2026-09-25T00%3A00%3A00.000Z&until=2026-10-25T00%3A00%3A00.000Z",
      "/v1/usage/tools/Bash/calls?scope=installation&since=2026-09-25T00%3A00%3A00.000Z&until=2026-10-25T00%3A00%3A00.000Z&sort=recent&limit=7",
    ]);
  });

  test("도구 활동 탭: 다른 도구를 고르면 그 도구의 호출을 한 번 읽고, 정렬·검색은 다시 읽지 않는다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/tools", {
      "GET /v1/auth/me": () => json(200, me()),
      ...usageRoutes,
    });
    const table = await screen.findByRole("table", { name: "도구와 명령" });
    const user = await setupUser();
    const pick = await within(table).findByRole("button", {
      name: "Edit 자세히 보기",
    });
    await user.click(pick);
    const detail = await screen.findByRole("region", {
      name: "선택한 도구 Edit",
    });
    await waitFor(() =>
      expect(within(detail).getByText("Edit 리뷰")).toBeTruthy(),
    );
    // The section fills in under the table; the keyboard stays on the row,
    // and the pick is said once in the heading's words.
    expect(document.activeElement === pick).toBe(true);
    expect(
      document.querySelector("[data-slot=tool-detail-head] output")
        ?.textContent,
    ).toBe("선택한 도구 Edit");
    const callsOf = (name: string) =>
      api.calls.filter((call) => call.path === `/v1/usage/tools/${name}/calls`);
    expect(callsOf("Edit")).toHaveLength(1);

    const before = api.calls.length;
    await user.click(
      within(screen.getByRole("group", { name: "정렬" })).getByRole("button", {
        name: "느린 순",
      }),
    );
    await waitFor(() =>
      expect(
        within(table)
          .getAllByRole("row")
          .slice(1)
          .map((row) => row.querySelector(".font-mono")?.textContent),
      ).toEqual(["WebFetch", "Bash", "Edit", "Read"]),
    );
    await user.type(screen.getByRole("searchbox", { name: "도구 찾기" }), "ed");
    expect(within(table).getAllByRole("row")).toHaveLength(5);
    await waitFor(() =>
      expect(
        screen
          .getByRole("table", { name: "도구와 명령" })
          .querySelectorAll("[role=row]"),
      ).toHaveLength(2),
    );
    expect(api.calls.length).toBe(before);
  });

  test("도구 활동 탭: MCP 도구는 API의 설명을, 모르는 도구는 설명 줄 없이 쓴다", async () => {
    setSystemTime(NOW);
    const mcp = {
      ...TOOLS.tools[0],
      name: "mcp__docs__find",
      description: "Finds a page in the docs",
    };
    const unknown = { ...TOOLS.tools[0], name: "Mystery", description: null };
    renderAt("/operations/tools", {
      "GET /v1/auth/me": () => json(200, me()),
      ...usageRoutes,
      "GET /v1/usage/tools": () =>
        json(200, { tools: [mcp, unknown], findings: [] }),
    });
    const table = await screen.findByRole("table", { name: "도구와 명령" });
    await waitFor(() =>
      expect(
        within(table)
          .getAllByRole("row")
          .slice(1)
          .map((row) => row.textContent),
      ).toEqual([
        "mcp__docs__findFinds a page in the docs1,8403시간 42분3.1초21",
        "Mystery1,8403시간 42분3.1초21",
      ]),
    );
  });

  describe("도구 활동 탭: 고른 도구가 기간을 바꿔 목록에서 빠지면", () => {
    const daysOf = (request: Request) => {
      const params = new URL(request.url).searchParams;
      const since = Date.parse(params.get("since") ?? "");
      return (Date.parse(params.get("until") ?? "") - since) / 86_400_000;
    };
    /** Edit is not in the 7-day list; the lists and its calls answer by days. */
    const leavingEdit = (
      editCalls: (days: number) => Response | Promise<Response>,
      list: (days: number) => Response | Promise<Response> = (days) =>
        json(200, {
          ...TOOLS,
          tools:
            days === 7
              ? TOOLS.tools.filter(({ name }) => name !== "Edit")
              : TOOLS.tools,
        }),
    ) => ({
      "GET /v1/auth/me": () => json(200, me()),
      ...usageRoutes,
      "GET /v1/usage/tools": (request: Request) => list(daysOf(request)),
      "GET /v1/usage/tools/Edit/calls": (request: Request) =>
        editCalls(daysOf(request)),
    });
    /** No calls in the last 7 days, as the API answers: every date, 0. */
    const noCalls = {
      calls: [],
      next_cursor: null,
      per_day: Array.from({ length: 7 }, (_, i) => ({
        date: new Date(Date.UTC(2026, 9, 18 + i)).toISOString().slice(0, 10),
        calls: 0,
      })),
    };
    const said = () =>
      document.querySelector("[data-slot=tool-detail-head] output")
        ?.textContent;
    const pickEditThenWeek = async () => {
      const table = await screen.findByRole("table", { name: "도구와 명령" });
      const user = await setupUser();
      await user.click(
        await within(table).findByRole("button", { name: "Edit 자세히 보기" }),
      );
      await waitFor(() => expect(said()).toBe("선택한 도구 Edit"));
      const week = screen.getByRole("button", { name: "7일" });
      await user.click(week);
      await waitFor(() =>
        expect(
          within(table).queryByRole("button", { name: "Edit 자세히 보기" }) ===
            null,
        ).toBe(true),
      );
      return { table, user, week: week.textContent ?? "" };
    };
    /** The figures only the list's row has; none may stand in for it. */
    const rowFigures = ["호출", "총 시간", "보통", "실패"];
    /** A count or a rate drawn anywhere in the section. */
    const COUNTED = /\d+번|%/;
    /** The line under the heading that says the tool went uncalled. */
    const QUIET = "[data-slot=tool-detail-quiet]";
    const quietLine = async () => {
      await waitFor(() =>
        expect(document.querySelector(QUIET) === null).toBe(false),
      );
      return document.querySelector(QUIET) as HTMLElement;
    };
    const noQuietLine = () =>
      expect(document.querySelector(QUIET) === null).toBe(true);
    const terms = (detail: HTMLElement) =>
      [...detail.querySelectorAll("dt")].map((term) => term.textContent);

    test("상세는 그 도구로 남아 서버가 준 0을 그리고, 행에만 있는 값은 그리지 않으며, 알림 글은 그대로다", async () => {
      setSystemTime(NOW);
      renderAt(
        "/operations/tools",
        leavingEdit((days) =>
          json(200, days === 7 ? noCalls : toolCalls("Edit")),
        ),
      );
      const { table, user, week } = await pickEditThenWeek();
      const detail = await screen.findByRole("region", {
        name: "선택한 도구 Edit",
      });
      expect(said()).toBe("선택한 도구 Edit");
      expect(table.querySelector("[data-selected]") === null).toBe(true);
      // Said in the period picker's own word, and describes the section.
      const quiet = await quietLine();
      expect(quiet.textContent).toBe(`최근 ${week} 동안 부르지 않았습니다.`);
      expect(detail.getAttribute("aria-describedby")).toBe(quiet.id);
      expect(
        terms(detail).filter((term) => rowFigures.includes(term ?? "")),
      ).toEqual([]);
      expect(
        (
          await within(detail).findByRole("img", { name: /^Edit 일자별 호출/ })
        ).getAttribute("aria-label"),
      ).toBe("Edit 일자별 호출, 최근 7일, 합계 0번, 가장 많은 날 10/18 0번");
      expect(within(detail).queryAllByRole("listitem")).toHaveLength(0);
      // The chart's own label says 0 calls; no row figure does.
      expect((detail.textContent ?? "").includes("%")).toBe(false);

      // Back to 30 days: the row and its figures return, and nothing is said again.
      await user.click(screen.getByRole("button", { name: "30일" }));
      await within(table).findByRole("button", { name: "Edit 자세히 보기" });
      await waitFor(() =>
        expect(
          terms(detail).filter((term) => rowFigures.includes(term ?? "")),
        ).toEqual(rowFigures),
      );
      expect(said()).toBe("선택한 도구 Edit");
      expect(
        table.querySelector("[data-selected]")?.querySelector(".font-mono")
          ?.textContent,
      ).toBe("Edit");
    });

    test("호출을 읽는 동안에는 0이 아니라 읽는 중을 그린다", async () => {
      setSystemTime(NOW);
      renderAt(
        "/operations/tools",
        leavingEdit((days) =>
          days === 7
            ? new Promise<Response>(() => {})
            : json(200, toolCalls("Edit")),
        ),
      );
      await pickEditThenWeek();
      const detail = await screen.findByRole("region", {
        name: "선택한 도구 Edit",
      });
      await waitFor(() =>
        expect(terms(detail).some((t) => rowFigures.includes(t ?? ""))).toBe(
          false,
        ),
      );
      expect(within(detail).queryByRole("img") === null).toBe(true);
      expect(detail.querySelector(".werft-skeleton") === null).toBe(false);
      expect(COUNTED.test(detail.textContent ?? "")).toBe(false);
      // Not said before the period's calls answered.
      noQuietLine();
    });

    test("호출 읽기가 실패하면 0이 아니라 실패를 그린다", async () => {
      setSystemTime(NOW);
      renderAt(
        "/operations/tools",
        leavingEdit((days) =>
          days === 7
            ? apiError(503, "BACKEND_UNAVAILABLE", "down")
            : json(200, toolCalls("Edit")),
        ),
      );
      await pickEditThenWeek();
      const detail = await screen.findByRole("region", {
        name: "선택한 도구 Edit",
      });
      await within(detail).findByRole("button", { name: "다시 시도" });
      expect(within(detail).queryByRole("img") === null).toBe(true);
      expect(within(detail).queryAllByRole("listitem")).toHaveLength(0);
      expect(COUNTED.test(detail.textContent ?? "")).toBe(false);
      noQuietLine();
    });

    test("아직 읽지 않은 기간의 목록을 기다리는 동안에는 부르지 않았다고 말하지 않는다", async () => {
      setSystemTime(NOW);
      renderAt(
        "/operations/tools",
        leavingEdit(
          (days) => json(200, days === 7 ? noCalls : toolCalls("Edit")),
          (days) =>
            days === 90
              ? new Promise<Response>(() => {})
              : json(200, {
                  ...TOOLS,
                  tools:
                    days === 7
                      ? TOOLS.tools.filter(({ name }) => name !== "Edit")
                      : TOOLS.tools,
                }),
        ),
      );
      const { user } = await pickEditThenWeek();
      await quietLine();
      await user.click(screen.getByRole("button", { name: "90일" }));
      // The 7-day list stands in while the 90-day one is read; it cannot say
      // that Edit went uncalled in 90 days.
      await waitFor(noQuietLine);
      const detail = screen.getByRole("region", { name: "선택한 도구 Edit" });
      // Its figures are being read, not left out.
      expect(terms(detail)).toEqual(rowFigures);
      expect(detail.querySelector("dd .werft-skeleton") === null).toBe(false);
      expect(COUNTED.test(detail.textContent ?? "")).toBe(false);
    });

    test("목록에 없어도 호출이 있으면 부르지 않았다고 말하지 않는다", async () => {
      setSystemTime(NOW);
      // A tool cut off a long list: absent from it, yet called.
      renderAt(
        "/operations/tools",
        leavingEdit(() => json(200, toolCalls("Edit"))),
      );
      await pickEditThenWeek();
      const detail = await screen.findByRole("region", {
        name: "선택한 도구 Edit",
      });
      await within(detail).findByRole("img", { name: /^Edit 일자별 호출/ });
      expect(within(detail).getAllByRole("listitem").length).toBeGreaterThan(0);
      noQuietLine();
      expect(
        terms(detail).filter((term) => rowFigures.includes(term ?? "")),
      ).toEqual([]);
    });

    test("새 기간의 목록이 비면 상세를 그리지 않고, 목록이 있는 기간으로 돌아오면 고른 도구가 선다", async () => {
      setSystemTime(NOW);
      const { api } = renderAt(
        "/operations/tools",
        leavingEdit(
          () => json(200, toolCalls("Edit")),
          (days) => json(200, days === 7 ? { ...TOOLS, tools: [] } : TOOLS),
        ),
      );
      const table = await screen.findByRole("table", { name: "도구와 명령" });
      const user = await setupUser();
      await user.click(
        await within(table).findByRole("button", { name: "Edit 자세히 보기" }),
      );
      await waitFor(() => expect(said()).toBe("선택한 도구 Edit"));
      await user.click(screen.getByRole("button", { name: "7일" }));
      await waitFor(() =>
        expect(
          screen.queryByRole("region", { name: /^선택한 도구/ }) === null,
        ).toBe(true),
      );
      // No calls are asked for a period that lists no tool.
      expect(
        api.calls.some(
          (call) =>
            call.path === "/v1/usage/tools/Edit/calls" &&
            new URLSearchParams(call.search)
              .get("since")
              ?.startsWith("2026-10-18"),
        ),
      ).toBe(false);
      await user.click(screen.getByRole("button", { name: "30일" }));
      expect(
        await screen.findByRole("region", { name: "선택한 도구 Edit" }),
      ).toBeTruthy();
    });

    test("목록에 있는 도구도 기간을 옮기면 앞 기간의 그래프를 새 기간에 세우지 않는다", async () => {
      setSystemTime(NOW);
      renderAt("/operations/tools", {
        "GET /v1/auth/me": () => json(200, me()),
        ...usageRoutes,
        "GET /v1/usage/tools/Bash/calls": (request: Request) =>
          daysOf(request) === 7
            ? new Promise<Response>(() => {})
            : json(200, toolCalls("Bash")),
      });
      const detail = await screen.findByRole("region", {
        name: "선택한 도구 Bash",
      });
      await within(detail).findByRole("img", { name: /^Bash 일자별 호출/ });
      const user = await setupUser();
      await user.click(screen.getByRole("button", { name: "7일" }));
      await waitFor(() =>
        expect(within(detail).queryByRole("img") === null).toBe(true),
      );
      expect(detail.querySelector(".werft-skeleton") === null).toBe(false);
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
    const tableRows = (box: HTMLElement) =>
      within(box)
        .getAllByRole("row")
        .slice(1)
        .map((row) =>
          [...row.querySelectorAll("[role=cell]")].map(
            (cell) => cell.textContent,
          ),
        );

    test("기간을 따라 30일은 날마다, 90일은 7일씩 13묶음의 막대와 표를 두고, 표의 합은 머리의 합과 같다", async () => {
      setSystemTime(NOW);
      renderAt("/operations/tools", {
        "GET /v1/auth/me": () => json(200, me()),
        ...usageRoutes,
        "GET /v1/usage/tools": withDays,
      });
      await waitFor(() => expect(figure()).toBe("165실패 6"));
      const user = await setupUser();
      const chart = () => within(card() as HTMLElement).getByRole("figure");
      const bars = () =>
        chart().querySelectorAll("[data-slot=bar-chart-plot] > button").length;
      expect(chart().getAttribute("aria-label")).toBe("일자별 도구 호출, 30일");
      expect(bars()).toBe(30);
      expect(document.querySelector("[data-slot=tools-summary]")).toBeNull();

      await user.click(screen.getByRole("button", { name: "90일" }));
      await waitFor(() => expect(figure()).toBe("495실패 18"));
      expect(chart().getAttribute("aria-label")).toBe("주별 도구 호출, 90일");
      // Weeks back from 10/24, as bucket=auto answers 90 days: the first is 6 days.
      expect(bars()).toBe(13);
      expect(
        within(chart()).getByRole("button", {
          name: "7/27–8/1 · 호출 21 · 실패 2",
        }),
      ).toBeTruthy();

      const views = within(card() as HTMLElement).getByRole("group", {
        name: "보기",
      });
      await user.click(within(views).getByRole("button", { name: "표" }));
      const table = await within(card() as HTMLElement).findByRole("table", {
        name: "주별 도구 호출, 90일",
      });
      const heads = (box: HTMLElement) =>
        within(box)
          .getAllByRole("columnheader")
          .map((cell) => cell.textContent);
      expect(heads(table)).toEqual(["기간", "일수", "도구 호출"]);
      const rows = tableRows(table);
      expect(rows).toHaveLength(13);
      // Newest first, back to the period's first, shorter week.
      expect(rows[0]).toEqual(["10/18–10/24", "7일", "49"]);
      expect(rows.at(-1)).toEqual(["7/27–8/1", "6일", "21"]);
      expect(rows.reduce((sum, [, , calls]) => sum + Number(calls), 0)).toBe(
        495,
      );
      expect(figure()).toBeUndefined();

      await user.click(
        within(views).getByRole("button", { name: "그래프와 숫자" }),
      );
      await waitFor(() => expect(figure()).toBe("495실패 18"));

      // Back to 30 days, the table is a row a day with no days column.
      await user.click(screen.getByRole("button", { name: "30일" }));
      await waitFor(() => expect(figure()).toBe("165실패 6"));
      await user.click(within(views).getByRole("button", { name: "표" }));
      const daily = await within(card() as HTMLElement).findByRole("table", {
        name: "일자별 도구 호출, 30일",
      });
      expect(heads(daily)).toEqual(["날짜", "도구 호출"]);
      const dailyRows = tableRows(daily);
      expect(dailyRows).toHaveLength(30);
      expect(dailyRows[0]).toEqual(["10/24", "10"]);
      expect(dailyRows.at(-1)).toEqual(["9/25", "1"]);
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
      ).toEqual(["4", "3", "2", "1", "0"]);
    });

    test("도구 표의 막대도 사용량 화면의 한 가지 막대다", async () => {
      setSystemTime(NOW);
      renderAt("/operations/tools", {
        "GET /v1/auth/me": () => json(200, me()),
        ...usageRoutes,
        "GET /v1/usage/tools": withDays,
      });
      const table = await screen.findByRole("table", { name: "도구와 명령" });
      await waitFor(() =>
        expect(within(table).getAllByRole("meter")).toHaveLength(4),
      );
      expect(
        within(table)
          .getAllByRole("meter")
          .map((meter) => [
            meter.getAttribute("data-size"),
            [...meter.classList].filter((name) => name.startsWith("h-")),
          ]),
      ).toEqual([
        ["share", ["h-(--werft-space-1-5)"]],
        ["share", ["h-(--werft-space-1-5)"]],
        ["share", ["h-(--werft-space-1-5)"]],
        ["share", ["h-(--werft-space-1-5)"]],
      ]);
    });

    test("per_day가 없는 옛 API면 카드 대신 지금의 요약 문장을 둔다", async () => {
      setSystemTime(NOW);
      renderAt("/operations/tools", {
        "GET /v1/auth/me": () => json(200, me()),
        ...usageRoutes,
      });
      await screen.findByRole("region", { name: "선택한 도구 Bash" });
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
    await screen.findByRole("region", { name: "선택한 도구 Bash" });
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

  test("사용량 탭: 모든 카드가 bucket=auto series를 읽고, 비용 추이만 나눠 보기 상위 4로 한 번 더 읽으며, 나눠 보기 이름·모델·에이전트·나눠 보기 카드가 breakdown을 읽는다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    const agents = await screen.findByRole("table", {
      name: "에이전트 나눠 보기",
    });
    await within(agents).findByText("에이전트 없음");
    expect(within(agents).getByText("triage-bot")).toBeTruthy();
    expect(
      screen.getByRole("figure", { name: "비용 추이 · 에이전트별, 30일" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("table", { name: "토큰 구성과 캐시" }),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "기간 합계" })).getByText(
        "435",
      ),
    ).toBeTruthy();
    const tabs = screen.getByRole("navigation", { name: "사용량·한도 탭" });
    expect(
      within(tabs)
        .getByRole("link", { name: "사용량" })
        .getAttribute("aria-current"),
    ).toBe("page");
    const usage = api.calls.filter((call) =>
      call.path.startsWith("/v1/usage/"),
    );
    expect(usage.map((call) => call.path).sort()).toEqual([
      "/v1/usage/breakdown",
      "/v1/usage/breakdown",
      "/v1/usage/breakdown",
      "/v1/usage/outcomes",
      "/v1/usage/people",
      "/v1/usage/series",
      "/v1/usage/series",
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
      ["auto", "agent", "4"],
    ]);
    expect(
      usage.find((call) => call.path === "/v1/usage/summary")?.search,
    ).toBe(
      "?scope=installation&since=2026-09-25T00%3A00%3A00.000Z&until=2026-10-25T00%3A00%3A00.000Z",
    );
    expect(
      usage.find((call) => call.path === "/v1/usage/outcomes")?.search,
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

  test("쿼리 키: 사용량 탭은 series·breakdown·outcomes·people·summary를 이 꼴로 캐시한다", async () => {
    setSystemTime(NOW);
    const { services } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    await screen.findByRole("table", { name: "에이전트 나눠 보기" });
    expect(
      cachedKeys(
        services,
        "usage-series",
        "usage-breakdown",
        "usage-outcomes",
        "usage-people",
        "usage-summary",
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
        ["usage-outcomes", "installation", ...PERIOD],
        ["usage-people", ...PERIOD, null],
        ["usage-summary", "installation", ...PERIOD, undefined],
      ]),
    );
  });

  test("쿼리 키: 도구 활동 탭은 usage-tools와 usage-tool-calls를 이 꼴로 캐시한다", async () => {
    setSystemTime(NOW);
    const { services } = renderAt("/operations/tools", {
      "GET /v1/auth/me": () => json(200, me()),
      ...usageRoutes,
    });
    await screen.findByRole("region", { name: "선택한 도구 Bash" });
    // Before a tool is picked, the calls query holds an empty name: leave it
    // out and look for the keys that carry the picked one.
    const calls = ["usage-tool-calls", "Bash", "installation", ...PERIOD];
    await waitFor(() =>
      expect(cachedKeys(services, "usage-tool-calls")).toContainEqual([
        ...calls,
        null,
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
    await screen.findByRole("region", { name: "선택한 도구 Bash" });
    await waitFor(() =>
      expect(cachedKeys(services, "usage-tool-calls")).toContainEqual([
        "usage-tool-calls",
        "Bash",
        "me",
        ...PERIOD,
        agent,
        "recent",
      ]),
    );
    expect(cachedKeys(services, "usage-tools")).toEqual([
      ["usage-tools", "me", ...PERIOD, agent],
    ]);
  });

  test("쿼리 키: 개요는 세션 수·실행 대기열·도구·일자별·에이전트별을 이 꼴로 캐시한다", async () => {
    setSystemTime(NOW);
    const { services } = renderAt("/operations", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    await screen.findByRole("navigation", { name: "주요 메뉴" });
    await waitFor(() =>
      expect(
        cachedKeys(
          services,
          "session-counts",
          "execution-queue",
          "usage-series",
          "usage-tools",
          "usage-breakdown",
        ),
      ).toHaveLength(5),
    );
    expect(
      cachedKeys(
        services,
        "session-counts",
        "execution-queue",
        "usage-series",
        "usage-tools",
        "usage-breakdown",
      ),
    ).toEqual(
      sortKeys([
        ["session-counts"],
        ["execution-queue"],
        ["usage-series", "installation", ...PERIOD],
        ["usage-tools", "installation", ...PERIOD, null],
        ["usage-breakdown", "installation", ...PERIOD, "agent"],
      ]),
    );
  });

  test("쿼리 키: member의 한도 탭은 limits와 me를 키에 넣는다", async () => {
    setSystemTime(NOW);
    const { services } = renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/limits?scope=me": () => json(200, MEMBER_LIMITS),
    });
    await screen.findByRole("table", { name: "적용 중인 한도" });
    expect(cachedKeys(services, "limits")).toContainEqual(["limits", "me"]);
  });

  test("사용량 탭: 모든 칸이 제목을 안에 둔 카드이고, 보기 단추는 비용 추이 카드 하나에만 있으며, 그래프만 카드 셋은 숨긴 표를 둔다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    await screen.findByRole("table", { name: "일자별 세션 수, 30일" });
    // Each card bears the mockup's slot name, which the layout checks measure.
    const cards = [...document.querySelectorAll("[data-card]")];
    expect(cards.map((card) => card.getAttribute("data-slot"))).toEqual(
      cards.map(() => "card"),
    );
    expect(cards.map((card) => card.getAttribute("data-card"))).toEqual([
      "cost",
      "totals",
      "sessions",
      "runTime",
      "tokens",
      "split",
      "tokenMix",
      "initiator",
      "outcomes",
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
    for (const name of ["일자별 실행 시간, 30일", "일자별 토큰, 30일"])
      expect(screen.getByRole("table", { name }).classList).toContain(
        "sr-only",
      );
  });

  test("사용량 탭: 성과당 비용은 /v1/usage/outcomes의 병합된 PR 수와 하나당 비용이고, 병합된 PR이 없으면 빈 상태다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    const table = await screen.findByRole("table", { name: "성과당 비용" });
    await within(table).findByText("$17.14");
    const row = within(table).getByText("병합된 PR").closest("[role=row]");
    expect(
      [...(row?.querySelectorAll("[role=cell]") ?? [])].map(
        (cell) => cell.textContent,
      ),
    ).toEqual(["병합된 PR", "7", "$17.14"]);
    // OUTCOMES is an api from before file changes: no line under the row.
    expect(within(table).queryByText(/파일 추가|기록 없음/)).toBeNull();
    expect(
      screen.getByText(
        "나눈 비용은 작업 세션 435개 $1,045.50, 그 세션을 연 대화 $0.00입니다. 병합된 PR 수와 하나당 비용에는 미리보기 세션이 들어가고, 세션 수에는 들어가지 않습니다.",
      ),
    ).toBeTruthy();
  });

  test("사용량 탭: 병합된 PR 줄 아래에 파일 변경 종류와 기록 없는 PR 수가 나오고, 그 필드가 없는 옛 api에서는 줄만 빠진다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
      "GET /v1/usage/outcomes": () =>
        json(200, {
          ...OUTCOMES,
          merged_pr_file_changes: {
            added: 12,
            modified: 30,
            removed: 4,
            recorded_pr_count: 6,
          },
        }),
    });
    const table = await screen.findByRole("table", { name: "성과당 비용" });
    expect(
      await within(table).findByText(
        "파일 추가 12 · 수정 30 · 삭제 4 · 기록 없음 1건",
      ),
    ).toBeTruthy();
  });

  test("사용량 탭: 기간에 병합된 PR이 없으면 성과당 비용 자리에 빈 상태를 보인다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
      "GET /v1/usage/outcomes": () =>
        json(200, {
          ...OUTCOMES,
          sessions_with_merged_pr: 0,
          merged_pr_count: 0,
          cost_of_merged_sessions_usd: "0",
          cost_per_merged_pr_usd: null,
        }),
    });
    expect(
      await screen.findByText("이 기간에 시작한 세션이 병합한 PR이 없습니다."),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: "성과당 비용" })).toBeTruthy();
    expect(screen.queryByRole("table", { name: "성과당 비용" })).toBeNull();
  });

  test("사용량 탭: 성과를 못 읽으면 그 자리에만 실패와 다시 시도가 나오고 다른 표는 남는다", async () => {
    setSystemTime(NOW);
    let fail = true;
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
      "GET /v1/usage/outcomes": () =>
        fail ? apiError(500, "internal", "boom") : json(200, OUTCOMES),
    });
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.getByRole("heading", { name: "성과당 비용" })).toBeTruthy();
    expect(
      screen.getByRole("table", { name: "에이전트 나눠 보기" }),
    ).toBeTruthy();
    fail = false;
    await (await setupUser()).click(retry);
    const table = await screen.findByRole("table", { name: "성과당 비용" });
    await within(table).findByText("$17.14");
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
    const agents = await screen.findByRole("table", {
      name: "에이전트 나눠 보기",
    });
    expect(
      within(agents)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["에이전트", "세션", "토큰", "대화", "비용"]);
    expect(await within(agents).findByText("slack-helper")).toBeTruthy();
    expect(within(agents).getByText("대화 턴 $0.05")).toBeTruthy();
    expect(screen.queryByText("이 기간에 시작한 세션이 없습니다.")).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "기간 합계" }))
        .getByText("비용")
        .closest('[data-slot="stat-card"]')?.textContent,
    ).toBe("비용$0.06추정");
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
    await screen.findByRole("table", { name: "에이전트 나눠 보기" });
    const user = await setupUser();
    await user.click(within(split).getByRole("button", { name: "모델" }));
    const models = await screen.findByRole("table", {
      name: "모델 나눠 보기",
    });
    expect(
      await within(models).findByText("claude-sonnet-4-5-20250929"),
    ).toBeTruthy();
    expect(within(models).getByText("호출 기록이 없는 비용")).toBeTruthy();
    // A model's row has no conversation column.
    expect(
      within(models)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["모델", "세션", "토큰", "비용"]);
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
    expect(
      await screen.findByText("이 기간에 비용을 쓴 팀이 없습니다."),
    ).toBeTruthy();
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
        .map((row) => row.querySelector('[role="cell"] span')?.textContent);

    test("11개는 다 보이고 찾기 칸이 없다", async () => {
      setSystemTime(NOW);
      renderAt("/operations/usage", routes(many(11)));
      const table = await screen.findByRole("table", {
        name: "에이전트 나눠 보기",
      });
      await within(table).findByText("agent-11");
      expect(names(table)).toHaveLength(11);
      expect(within(table).queryByText(/^나머지/)).toBeNull();
      expect(
        screen.queryByRole("searchbox", { name: "이름으로 찾기" }),
      ).toBeNull();
    });

    test("12개는 10줄과 '나머지 2개'(전체의 몫)이고, 찾기는 나머지 안 이름을 찾고 지우면 접힌 꼴로 돌아가며, 모두 보기는 다 편다", async () => {
      setSystemTime(NOW);
      const { api } = renderAt("/operations/usage", routes(many(12)));
      const table = await screen.findByRole("table", {
        name: "에이전트 나눠 보기",
      });
      await within(table).findByText("나머지 2개");
      expect(names(table)).toEqual([
        ...Array.from({ length: 10 }, (_, i) => `agent-${i + 1}`),
        "나머지 2개모두 보기",
      ]);
      const rest = within(table)
        .getByText("나머지 2개")
        .closest('[role="row"]');
      // agent-11 and agent-12: $190.00 + $189.00 of $2,000.
      expect(
        [...(rest?.querySelectorAll('[role="cell"]') ?? [])].map(
          (cell) => cell.textContent,
        ),
      ).toEqual([
        "나머지 2개모두 보기전체의 18.9%비용 $379.00 · 전체의 18.9%",
        "20",
        "7만",
        "$0.00",
        "$379.00",
      ]);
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
        // The card's model read waits; the token mix's, without limit, not.
        "GET /v1/usage/breakdown": async (request: Request) => {
          const params = new URL(request.url).searchParams;
          if (params.get("by") === "model" && params.has("limit")) await held;
          return base["GET /v1/usage/breakdown"](request);
        },
      });
      const table = await screen.findByRole("table", {
        name: "에이전트 나눠 보기",
      });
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
      const split = screen.getByRole("group", { name: "나눠 보기" });
      await user.click(within(split).getByRole("button", { name: "모델" }));
      // Past the search's wait, while the old card still shows.
      await new Promise((resolve) => setTimeout(resolve, 400));
      release();
      await screen.findByRole("table", { name: "모델 나눠 보기" });
      await user.click(within(split).getByRole("button", { name: "에이전트" }));
      const agents = await screen.findByRole("table", {
        name: "에이전트 나눠 보기",
      });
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
    const meters = [...document.querySelectorAll('[role="meter"]')];
    // slack-helper's cost, the four token kinds with the cache writes' two
    // parts under them, and who started it: the person part, Alice under
    // it, the agent and the task sessions, then the conversation kinds.
    expect(meters.map((meter) => meter.getAttribute("aria-label"))).toEqual([
      "slack-helper 비용 비율",
      "캐시 읽기 토큰 비율",
      "입력 토큰 비율",
      "캐시 쓰기 토큰 비율",
      "5분 캐시 토큰 비율",
      "1시간 캐시 토큰 비율",
      "출력 토큰 비율",
      "사람 비용 비율",
      "Alice 비용 비율",
      "에이전트 비용 비율",
      "작업 세션 비용 비율",
      "대화 턴 비용 비율",
      "끼어들지 판단 비용 비율",
      "채널 요약 비용 비율",
    ]);
    expect(
      meters.map((meter) => [
        meter.getAttribute("data-size"),
        [...meter.classList].filter((name) => name.startsWith("h-")),
      ]),
    ).toEqual(meters.map(() => ["share", ["h-(--werft-space-1-5)"]]));
  });

  test("사용량 탭: owner에게 '누가 시작했나'는 사람·사람별 몫·에이전트·작업 세션이고, 판단 줄은 에이전트의 판단 기록으로 간다", async () => {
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
    const agents = screen.getByRole("table", { name: "에이전트 나눠 보기" });
    // The column's line and the phone line's, the latter shown below 460px.
    expect(
      within(agents)
        .getAllByRole("link", { name: /^판단/ })
        .map((link) => link.getAttribute("href")),
    ).toEqual([
      "/agents/a1?tab=slack#slack-judgments",
      "/agents/a1?tab=slack#slack-judgments",
    ]);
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
    // The new period's two series (days and auto), three breakdowns (models,
    // agents, the breakdown card's) and outcomes have answered; its people
    // not.
    await waitFor(() =>
      expect(
        api.calls.filter(
          (call) =>
            call.path !== "/v1/usage/people" &&
            // Its own section, not in the set.
            call.path !== "/v1/usage/summary" &&
            call.path.startsWith("/v1/usage/") &&
            call.search.includes("2026-10-18"),
        ),
      ).toHaveLength(6),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByText(/^설치 전체 · 2026-09-25/)).toBeTruthy();
    expect(await alice()).toEqual(["Alice", "$0.05", "50%"]);
    release();
    await waitFor(() =>
      expect(screen.getByText(/^설치 전체 · 2026-10-18/)).toBeTruthy(),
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
    const agents = await screen.findByRole("table", {
      name: "에이전트 나눠 보기",
    });
    expect(await within(agents).findByText("free-helper")).toBeTruthy();
    expect(screen.queryByText("이 기간에 시작한 세션이 없습니다.")).toBeNull();
  });

  test("개요의 '비용이 큰 에이전트'도 대화 비용을 세션 비용 옆에 보인다", async () => {
    setSystemTime(NOW);
    const talk = {
      call_count: 3,
      cost_usd: "10.000000",
      cost_complete: true,
      by_class: {
        judgment_usd: "1.000000",
        turn_usd: "9.000000",
        summary_usd: "0",
        other_usd: "0",
      },
      by_requester: { person_usd: "9.000000", agent_usd: "1.000000" },
    };
    renderAt("/operations?days=7", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
      "GET /v1/usage/breakdown": () =>
        json(200, {
          rows: [
            {
              key: "a1",
              label: "slack-helper",
              ...figures(0, "0"),
              conversation: talk,
            },
          ],
          totals: { ...figures(0, "0"), conversation: talk },
        }),
    });
    const table = await screen.findByRole("table", {
      name: "비용이 큰 에이전트",
    });
    expect(await within(table).findByText("slack-helper")).toBeTruthy();
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["에이전트", "세션", "대화", "비용"]);
    expect(within(table).getByText("$10.00")).toBeTruthy();
    expect(within(table).getByText("대화 턴 $9.00")).toBeTruthy();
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

  test("사용량 탭: 24시간은 다음 UTC 정시에서 끊은 지난 24시간을 bucket=auto로 읽고, 도구 탭에는 24시간이 없다", async () => {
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
    expect(operationsToolsSearch({ days: "1" })).toEqual({});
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
    const legend = chart.parentElement?.querySelector(
      '[data-slot="bar-chart-legend"]',
    );
    expect(legend?.textContent).toBe("triage-botdeploy-bot나머지 5개");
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
      screen.getByRole("table", { name: "일자별 세션 수, 30일" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
  });

  test("사용량 탭: 90일이면 비용 추이·세션 수·실행 시간·토큰 모두 bucket=auto의 주 묶음 13개이고 첫 묶음은 6일이다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...usageRoutes,
    });
    await screen.findByRole("table", { name: "일자별 세션 수, 30일" });
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "90일" }));
    const sessions = await screen.findByRole("table", {
      name: "주별 세션 수, 90일",
    });
    const rows = [...sessions.querySelectorAll("tbody tr")].map((row) =>
      [...row.children].map((cell) => cell.textContent),
    );
    // 2026-07-27 to 10-24: the member's one session a day for the first 17.
    expect(rows.length).toBe(13);
    expect(rows.slice(0, 3)).toEqual([
      ["7/27–8/1", "6일", "6"],
      ["8/2–8/8", "7일", "7"],
      ["8/9–8/15", "7일", "4"],
    ]);
    for (const name of ["주별 실행 시간, 90일", "주별 토큰, 90일"])
      expect(
        screen.getByRole("table", { name }).querySelectorAll("tbody tr").length,
      ).toBe(13);
    const cost = screen.getByRole("figure", {
      name: "비용 추이 · 에이전트별, 90일",
    });
    const bars = [
      ...cost.querySelectorAll('[data-slot="bar-chart-plot"] button'),
    ];
    expect(bars).toHaveLength(13);
    expect(bars[0]?.getAttribute("aria-label")?.startsWith("7/27–8/1 · ")).toBe(
      true,
    );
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

  test("사용량 탭: 읽은 시각은 필터 줄 끝에, 규칙 문장은 격자 아래 메모로 남는다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    const rule = await screen.findByText(
      "설치 전체 · 2026-09-25 – 2026-10-24 (UTC) · 세션의 비용·토큰·실행 시간은 세션을 시작한 날에, 대화 비용은 호출한 날에 붙습니다",
    );
    const readAt = await screen.findByText("10월 24일 12:40 기준 · UTC");
    expect(
      readAt.parentElement?.contains(
        screen.getByRole("button", { name: "30일" }),
      ),
    ).toBe(true);
    expect(
      rule.previousElementSibling?.contains(
        screen.getByRole("figure", { name: "비용 추이 · 에이전트별, 30일" }),
      ),
    ).toBe(true);
  });

  test("사용량 탭: 나눠 보기 표와 성과당 비용 표는 시안의 table·table-head·table-row 표식을 단다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...usageRoutes,
    });
    const tables = await waitFor(() => {
      const found = [...document.querySelectorAll("[data-slot=table]")];
      expect(
        found.map((table) => table.getAttribute("aria-label")).sort(),
      ).toEqual(["성과당 비용", "에이전트 나눠 보기"]);
      return found;
    });
    await waitFor(() => {
      for (const table of tables) {
        expect(
          table.querySelectorAll("[data-slot=table-head]").length,
        ).toBeGreaterThan(0);
        expect(
          table.querySelectorAll("[data-slot=table-row]").length,
        ).toBeGreaterThan(0);
      }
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
    await waitFor(() => basis("설치 전체", "2026-09-25"));
    const user = await setupUser();
    // 7 days of the installation, then my own, which the API holds back.
    await user.click(screen.getByRole("button", { name: "7일" }));
    await waitFor(() => basis("설치 전체", "2026-10-18"));
    await user.click(screen.getByRole("button", { name: "내 사용량" }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "내 사용량" })
          .getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    expect(basis("설치 전체", "2026-10-18")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "30일" }));
    expect(basis("설치 전체", "2026-10-18")).toBeTruthy();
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
    const agents = await screen.findByRole("table", {
      name: "에이전트 나눠 보기",
    });
    await within(agents).findByText("triage-bot");
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "내 사용량" }));
    // series for "me" answers at once; the breakdowns are held.
    await waitFor(() =>
      expect(
        screen.getByRole("figure", { name: "비용 추이 · 에이전트별, 30일" }),
      ).toBeTruthy(),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText(/^설치 전체 · 2026-09-25/)).toBeTruthy();
    expect(
      within(
        screen.getByRole("table", { name: "에이전트 나눠 보기" }),
      ).getByText("triage-bot"),
    ).toBeTruthy();
    release();
    await within(
      await screen.findByRole("table", { name: "에이전트 나눠 보기" }),
    ).findByText("my-own-agent");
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
    expect(screen.getByText(/^설치 전체 · 2026-09-25/)).toBeTruthy();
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
    expect(screen.getByText(/^설치 전체 · 2026-10-18/)).toBeTruthy();
  });

  test("사용량 탭: 모델별 읽기를 다시 시도하는 동안 다른 수치와 토큰 구성 자리의 오류가 그대로다", async () => {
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
    expect(
      within(
        screen.getByRole("table", { name: "에이전트 나눠 보기" }),
      ).getByText("triage-bot"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
    release();
    expect(
      await screen.findByRole("table", { name: "토큰 구성과 캐시" }),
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

  test("사용량 탭: 모델별 읽기만 실패하면 나머지는 그 기간으로 보이고 토큰 구성 자리에 오류가 난다", async () => {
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
    expect(screen.getByText(/^설치 전체 · 2026-09-25/)).toBeTruthy();
    expect(
      within(
        screen.getByRole("table", { name: "에이전트 나눠 보기" }),
      ).getByText("triage-bot"),
    ).toBeTruthy();
    // A switch where the models fail again: the basis is the new period's,
    // the one the error card belongs to.
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "7일" }));
    await screen.findByRole("figure", { name: "비용 추이 · 에이전트별, 7일" });
    expect(screen.getByText(/^설치 전체 · 2026-10-18/)).toBeTruthy();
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

  test("옛 /operations/limits 주소: owner는 팀 예산 탭에서 설치·세션 한도 표를 읽은 시각과 함께 본다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
    });
    const table = await screen.findByRole("table", { name: "적용 중인 한도" });
    // Wait on a figure from the response: the row labels render while loading.
    expect(await within(table).findByText("7 / 10")).toBeTruthy();
    expect(
      [...table.querySelectorAll("[role=row]")]
        .slice(1)
        .map((row) => row.querySelector("[role=cell]")?.textContent),
    ).toEqual([
      "동시 실행 슬롯",
      "입력 보관",
      "성과물 저장",
      "세션 비용",
      "세션 토큰",
      "턴 시간",
    ]);
    const tokens = within(table).getByText("세션 토큰").closest("[role=row]");
    expect(tokens?.textContent).toContain("한도 없음");
    expect(screen.getByText(/^설치 전체에 적용됩니다 · /)).toBeTruthy();
    expect(
      within(screen.getByRole("navigation", { name: "사용량·한도 탭" }))
        .getByRole("link", { name: "팀 예산" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.queryByRole("region", { name: "실행 용량" })).toBeNull();
  });

  const MEMBER_LIMITS = {
    scope: "me",
    refreshed_at: "2026-10-24T12:40:00.000Z",
    limits: {
      max_turn_seconds: 3600,
      session_cost_limit_usd: "25.00",
      session_token_limit: null,
    },
  };

  for (const [role, who] of [["member", memberMe]] as const) {
    test(`옛 /operations/limits 주소: ${role}는 팀 예산 탭에서 /v1/limits?scope=me만 읽어 세션 한도 4개와 정적 행을 본다`, async () => {
      setSystemTime(NOW);
      const { api } = renderAt("/operations/limits", {
        "GET /v1/auth/me": () => json(200, who()),
        "GET /v1/limits?scope=me": () => json(200, MEMBER_LIMITS),
      });
      const table = await screen.findByRole("table", {
        name: "적용 중인 한도",
      });
      await within(table).findByText("$25.00");
      const rows = [...table.querySelectorAll("[role=row]")]
        .slice(1)
        .map((row) =>
          [...row.querySelectorAll("[role=cell]")]
            .slice(0, 3)
            .map((cell) => cell.textContent),
        );
      expect(rows).toEqual([
        ["구성원당 동시 실행 슬롯", "—제공 안 됨", "설정 안 됨"],
        ["구성원당 월 비용", "—제공 안 됨", "설정 안 됨"],
        ["구성원당 성과물 저장", "미계측", "한도 없음"],
        ["세션 비용", "세션마다 셉니다", "$25.00"],
        ["세션 토큰", "세션마다 셉니다", "한도 없음"],
        ["턴 시간", "세션마다 셉니다", "1시간 0분"],
      ]);
      expect(screen.queryByText("실행 용량") === null).toBe(true);
      expect(
        api.calls
          .filter((call) => call.path === "/v1/limits")
          .map((call) => call.search),
      ).toEqual(["?scope=me"]);
    });
  }

  test("팀 예산 탭: member의 한도 읽기가 실패하면 0이나 빈 표가 아니라 다시 시도할 수 있는 실패를 보인다", async () => {
    let calls = 0;
    renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/limits?scope=me": () =>
        ++calls === 1
          ? json(500, { error: { code: "INTERNAL", message: "x" } })
          : json(200, MEMBER_LIMITS),
    });
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(
      screen.queryByRole("table", { name: "적용 중인 한도" }) === null,
    ).toBe(true);
    expect(screen.queryByText("설정 안 됨") === null).toBe(true);
    const user = await setupUser();
    await user.click(retry);
    const table = await screen.findByRole("table", { name: "적용 중인 한도" });
    expect(await within(table).findByText("$25.00")).toBeTruthy();
    expect(calls).toBe(2);
  });

  const budgetRow = (name: string, cost: number | null, spent: number) => ({
    team_id: crypto.randomUUID(),
    name,
    limit: { cost_usd: cost, tokens: null },
    revision: null,
    usage: {
      period_start: "2026-10-01",
      agent_stop_percent: 80,
      estimated_call_count: 0,
      cost_usd: {
        spent,
        reserved: 0,
        agent_stopped: cost === null ? null : false,
      },
      tokens: { spent: 0, reserved: 0, agent_stopped: null },
    },
    days: [],
  });

  test("팀 예산 탭: owner는 쪽을 끝까지 넘겨 모든 팀의 월 예산을 보고, 팀 이름은 팀 상세로 간다", async () => {
    setSystemTime(NOW);
    const first = [budgetRow("가 팀", 100, 50), budgetRow("나 팀", null, 3)];
    const second = [budgetRow("다 팀", 200, 190)];
    const cursor = crypto.randomUUID();
    const { api } = renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      "GET /v1/team-budgets": (request) =>
        new URL(request.url).searchParams.get("cursor") === cursor
          ? json(200, { items: second, next_cursor: null })
          : json(200, { items: first, next_cursor: cursor }),
    });
    const table = await screen.findByRole("table", { name: "팀의 월 예산" });
    await within(table).findByText("다 팀");
    expect(
      within(table)
        .getAllByRole("link")
        .map((a) => [a.textContent, a.getAttribute("href")]),
    ).toEqual(
      [...first, ...second].map((row) => [
        row.name,
        `/members/teams/${row.team_id}`,
      ]),
    );
    expect(
      api.calls
        .filter((call) => call.path === "/v1/team-budgets")
        .map((call) => new URLSearchParams(call.search).get("cursor")),
    ).toEqual([null, cursor]);
    // The budgets come first, the limits under them.
    const limits = screen.getByRole("table", { name: "적용 중인 한도" });
    expect(
      table.compareDocumentPosition(limits) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText("10월 · 24일째")).toBeTruthy();
  });

  test("팀 예산 탭: 같은 cursor를 다시 받으면 끝없이 넘기지 않고 다시 시도할 수 있는 실패를 보인다", async () => {
    setSystemTime(NOW);
    const cursor = crypto.randomUUID();
    const { api } = renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      "GET /v1/team-budgets": () =>
        json(200, {
          items: [budgetRow("가 팀", 100, 50)],
          next_cursor: cursor,
        }),
    });
    expect(
      await screen.findByRole("button", { name: "다시 시도" }),
    ).toBeTruthy();
    expect(screen.queryByRole("table", { name: "팀의 월 예산" })).toBeNull();
    expect(
      api.calls
        .filter((call) => call.path === "/v1/team-budgets")
        .map((call) => new URLSearchParams(call.search).get("cursor")),
    ).toEqual([null, cursor]);
  });

  test("팀 예산 탭: 팀을 관리하지 못하는 member는 팀 예산을 읽지도 보지도 않는다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/limits?scope=me": () => json(200, MEMBER_LIMITS),
      "GET /v1/team-budgets": () =>
        json(200, { items: [budgetRow("가 팀", 100, 50)], next_cursor: null }),
    });
    await screen.findByRole("table", { name: "적용 중인 한도" });
    expect(screen.queryByRole("heading", { name: "팀의 월 예산" })).toBeNull();
    expect(api.calls.some((call) => call.path === "/v1/team-budgets")).toBe(
      false,
    );
  });

  for (const [status, code] of [
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
  ] as const) {
    test(`팀 예산 탭: 목록이 ${status}이면 팀 예산 절을 빼고 한도 표만 보인다`, async () => {
      setSystemTime(NOW);
      renderAt("/operations/limits", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/limits": () => json(200, LIMITS),
        "GET /v1/team-budgets": () => apiError(status, code, "x"),
      });
      const limits = await screen.findByRole("table", {
        name: "적용 중인 한도",
      });
      await within(limits).findByText("7 / 10");
      await waitFor(() =>
        expect(
          screen.queryByRole("heading", { name: "팀의 월 예산" }),
        ).toBeNull(),
      );
      expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
    });
  }

  test("팀 예산 탭: 팀 예산 읽기가 실패하면 다시 시도할 수 있는 실패를 보인다", async () => {
    setSystemTime(NOW);
    let calls = 0;
    renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      "GET /v1/team-budgets": () =>
        ++calls === 1
          ? apiError(500, "INTERNAL", "x")
          : json(200, {
              items: [budgetRow("가 팀", 100, 50)],
              next_cursor: null,
            }),
    });
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryByRole("table", { name: "팀의 월 예산" })).toBeNull();
    const user = await setupUser();
    await user.click(retry);
    const table = await screen.findByRole("table", { name: "팀의 월 예산" });
    expect(await within(table).findByText("가 팀")).toBeTruthy();
  });
});

describe("사용량 탭: 관리자가 0원으로 바꾼 모델", () => {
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
  // The period also had conversation calls; the section's total is the
  // API's, which counts session calls alone.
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

  const cells = (table: HTMLElement) =>
    within(table)
      .getAllByRole("row")
      .map((row) =>
        [...row.querySelectorAll("th, td")].map((cell) => cell.textContent),
      );
  /** The section under its heading, once its figures are in. */
  const zeroedTable = async () => {
    const heading = await screen.findByRole("heading", {
      name: "관리자가 0원으로 바꾼 모델",
    });
    const section = heading.closest("section");
    if (section === null) throw new Error("no section");
    return within(section).findByRole("table");
  };

  test("요청 모델별 줄과 합계를 API 값 그대로 보이고, 대화 호출은 합계에 넣지 않는다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...withZeroed,
    });
    const table = await zeroedTable();
    expect(cells(table)).toEqual([
      ["요청 모델", "호출", "토큰"],
      ["claude-sonnet-5", "2", "220만"],
      ["claude-opus-5", "1", "110만"],
      ["합계", "3", "330만"],
    ]);
    const section = screen
      .getByRole("heading", { name: "관리자가 0원으로 바꾼 모델" })
      .closest("section");
    expect(section?.textContent).toContain(
      "Slack 멘션·DM 같은 대화 호출은 이 합계에 들어가지 않습니다.",
    );
    // The conversation calls are on the agents' table, not in the total.
    const agents = screen.getByRole("table", { name: "에이전트 나눠 보기" });
    expect(await within(agents).findByText("slack-helper")).toBeTruthy();
  });

  test("관리자가 0원으로 바꾼 호출이 0건이면 구역을 그리지 않는다", async () => {
    setSystemTime(NOW);
    let read = false;
    renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/limits": () => json(200, LIMITS),
      ...withZeroed,
      "GET /v1/usage/summary": () => {
        read = true;
        return json(200, {
          ...SUMMARY,
          admin_zeroed: { call_count: 0, token_count: 0, models: [] },
        });
      },
    });
    const agents = await screen.findByRole("table", {
      name: "에이전트 나눠 보기",
    });
    expect(await within(agents).findByText("slack-helper")).toBeTruthy();
    await waitFor(() => expect(read).toBe(true));
    // Let the answer settle into the page before looking for the section.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      screen.queryByRole("heading", { name: "관리자가 0원으로 바꾼 모델" }),
    ).toBeNull();
  });

  test("member는 자기 범위(scope=me)의 합계를 읽는다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/operations/usage", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...withZeroed,
    });
    await zeroedTable();
    expect(
      new URLSearchParams(
        api.calls.find((call) => call.path === "/v1/usage/summary")?.search,
      ).get("scope"),
    ).toBe("me");
  });

  test("합계를 읽지 못하면 그 자리에서 다시 시도할 수 있다", async () => {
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
    const section = (
      await screen.findByRole("heading", { name: "관리자가 0원으로 바꾼 모델" })
    ).closest("section");
    if (section === null) throw new Error("no section");
    const user = await setupUser();
    await user.click(
      await within(section).findByRole("button", { name: /다시 시도/ }),
    );
    expect(await zeroedTable()).toBeTruthy();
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
          "/v1/usage/outcomes",
          "/v1/usage/people",
          "/v1/usage/summary",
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
    expect(cardReads.length).toBeGreaterThanOrEqual(7);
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
        await screen.findByRole("navigation", { name: "사용량·한도 탭" }),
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

  test("도구 활동 탭: 위 줄에 팀·에이전트 필터가 없고, 도구 표 위 에이전트 고르기가 도구 읽기를 좁힌다", async () => {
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
    expect(within(filters).queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "팀" })).toBeNull();
    const toolsFilter = document.querySelector('[data-slot="tools-filter"]');
    if (!(toolsFilter instanceof HTMLElement))
      throw new Error("no tools filter");
    const agent = within(toolsFilter).getByRole("combobox", {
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
