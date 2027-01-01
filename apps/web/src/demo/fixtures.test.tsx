import { describe, expect, test } from "bun:test";
import type {
  AgentAutoModeAllowRules,
  OverviewResponse,
  UsageBreakdownResponse,
  UsagePeopleResponse,
  UsageSeriesResponse,
  UsageSummaryResponse,
  UsageToolsResponse,
  WorkspaceAutoModeAllowRules,
} from "@werft-ai/contracts";
import { contractValidators } from "@werft-ai/core/schemas";
import { AGENT_TABS } from "../routes/agent-detail/navigation.ts";
import { json } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { createDemoFetch, type DemoFixtures } from "./fetch.ts";
import fixtures from "./fixtures.json";

const { cleanup, fireEvent, renderAt, screen, within } = await appHarness();
const demo = fixtures as DemoFixtures;
const responses = Object.entries(demo.responses);

/** The recorded answer whose key starts with `prefix` and holds `part`. */
function answer<T>(prefix: string, part = ""): T {
  const found = responses.find(
    ([key]) =>
      (key === prefix || key.startsWith(`${prefix}?`)) && key.includes(part),
  )?.[1];
  if (!found || !("json" in found)) throw new Error(`no ${prefix} ${part}`);
  return found.json as T;
}
const micros = (usd: string) => Math.round(Number(usd) * 1e6);
const total = <T,>(rows: readonly T[], of: (row: T) => number) =>
  rows.reduce((sum, row) => sum + of(row), 0);

// Exact paths before those with a {param}, so /v1/sessions/counts is not a
// session id.
const operations = Object.keys(contractValidators.responses ?? {})
  .filter((operation) => operation.startsWith("GET "))
  .sort((a, b) => a.split("{").length - b.split("{").length)
  .map((operation) => ({
    operation,
    path: new RegExp(`^${operation.slice(4).replace(/\{[^}]+\}/g, "[^/]+")}$`),
  }));

/** Every recorded path served by the demo fetch, as the harness wants routes. */
function demoRoutes() {
  const demoFetch = createDemoFetch(demo);
  return Object.fromEntries(
    [...new Set(responses.map(([key]) => key.split("?")[0]))].map((path) => [
      `GET ${path}`,
      (request: Request) => demoFetch(request.url, { signal: request.signal }),
    ]),
  );
}

/** Resolves once nothing loads and no new call was made for four turns of 25 ms. */
async function untilQuiet(calls: readonly unknown[]) {
  for (let quiet = 0, seen = -1; quiet < 4; ) {
    await new Promise((settle) => setTimeout(settle, 25));
    const drawn = document.querySelector('[aria-busy="true"]') === null;
    quiet = drawn && calls.length === seen ? quiet + 1 : 0;
    seen = calls.length;
  }
}

describe("데모 픽스처", () => {
  test("데모 관리자는 모든 세션을 보는 권한이 있어 세션 관리 표에 종료 단추가 선다", () => {
    const me = answer<{ permissions: string[] }>("/v1/auth/me");
    expect(me.permissions).toContain("session.workspace_list");
  });

  test("녹화한 JSON 응답은 모두 그 GET의 계약을 지킨다", () => {
    const broken = responses.flatMap(([key, recorded]) => {
      if (!("json" in recorded)) return [];
      const path = key.split("?")[0] ?? key;
      const match = operations.find((op) => op.path.test(path));
      if (!match) return [`${key}: no contract`];
      const issues =
        contractValidators.responses?.[
          match.operation as keyof typeof contractValidators.responses
        ]?.(recorded.json) ?? [];
      return issues.map((issue) => `${key}: ${issue.path} ${issue.message}`);
    });

    expect(broken).toEqual([]);
  });

  test("비용 추이의 에이전트 나눔은 날마다 그날 비용과, 에이전트마다 에이전트별 줄과 맞는다", () => {
    const split = answer<UsageSeriesResponse>("/v1/usage/series", "by=agent");
    const agents = answer<UsageBreakdownResponse>(
      "/v1/usage/breakdown",
      "by=agent",
    );
    for (const bucket of split.buckets)
      expect(
        total(bucket.top ?? [], (part) => micros(part.cost_usd)) +
          micros(bucket.rest_cost_usd ?? "0"),
      ).toBe(micros(bucket.cost_usd) + micros(bucket.conversation_cost_usd));
    expect(
      (split.top ?? []).map((top, index) => [
        top.key,
        total(split.buckets, (b) => micros(b.top?.[index]?.cost_usd ?? "0")),
      ]),
    ).toEqual(
      agents.rows.map((row) => [
        row.key,
        micros(row.cost_usd ?? "0") + micros(row.conversation?.cost_usd ?? "0"),
      ]),
    );
  });

  test("사용량의 나눔은 전체와 맞는다: 에이전트·모델·날·사람의 합", () => {
    const agents = answer<UsageBreakdownResponse>(
      "/v1/usage/breakdown",
      "by=agent",
    );
    const models = answer<UsageBreakdownResponse>(
      "/v1/usage/breakdown",
      "by=model",
    );
    const series = answer<UsageSeriesResponse>("/v1/usage/series");
    const summary = answer<UsageSummaryResponse>(
      "/v1/usage/summary",
      "scope=installation",
    );
    const people = answer<UsagePeopleResponse>("/v1/usage/people");
    const talk = agents.totals.conversation;
    if (!talk) throw new Error("no conversation totals");

    const teams = answer<UsageBreakdownResponse>(
      "/v1/usage/breakdown",
      "by=team",
    );
    const users = answer<UsageBreakdownResponse>(
      "/v1/usage/breakdown",
      "by=user",
    );
    for (const breakdown of [agents, models, teams, users]) {
      for (const column of [
        "input_tokens",
        "output_tokens",
        "cache_read_input_tokens",
        "cache_creation_input_tokens",
        "token_count",
      ] as const)
        expect(total(breakdown.rows, (row) => row[column])).toBe(
          breakdown.totals[column],
        );
      // Card 7 nests the cache writes' parts only when the totals carry it.
      expect(breakdown.totals.cache_creation_1h_input_tokens).toBeNumber();
      expect(
        total(breakdown.rows, (row) => row.cache_creation_1h_input_tokens ?? 0),
      ).toBe(breakdown.totals.cache_creation_1h_input_tokens ?? 0);
      expect(total(breakdown.rows, (row) => micros(row.cost_usd ?? "0"))).toBe(
        micros(breakdown.totals.cost_usd),
      );
    }
    expect(total(agents.rows, (row) => row.session_count)).toBe(
      agents.totals.session_count,
    );
    const rowTalk = (of: (c: NonNullable<typeof talk>) => string) =>
      total(agents.rows, (row) =>
        micros(row.conversation ? of(row.conversation) : "0"),
      );
    expect(rowTalk((c) => c.cost_usd)).toBe(micros(talk.cost_usd));
    expect(rowTalk((c) => c.by_requester.person_usd)).toBe(
      micros(talk.by_requester.person_usd),
    );
    expect(
      micros(talk.by_requester.person_usd) +
        micros(talk.by_requester.agent_usd),
    ).toBe(micros(talk.cost_usd));
    expect(
      micros(talk.by_class.judgment_usd) +
        micros(talk.by_class.turn_usd) +
        micros(talk.by_class.summary_usd) +
        micros(talk.by_class.other_usd),
    ).toBe(micros(talk.cost_usd));

    const buckets = series.buckets;
    expect(total(buckets, (b) => b.session_count)).toBe(summary.session_count);
    expect(total(buckets, (b) => micros(b.cost_usd))).toBe(
      micros(summary.cost_usd),
    );
    expect(total(buckets, (b) => b.token_count)).toBe(summary.token_count);
    expect(total(buckets, (b) => b.run_seconds)).toBe(summary.run_seconds);
    expect(total(buckets, (b) => micros(b.conversation_cost_usd))).toBe(
      micros(talk.cost_usd),
    );
    expect(summary.session_count).toBe(agents.totals.session_count);
    expect(summary.token_count).toBe(agents.totals.token_count);
    expect(micros(summary.cost_usd)).toBe(micros(agents.totals.cost_usd));
    for (const split of [
      summary.session_by_requester,
      agents.totals.session_by_requester,
      models.totals.session_by_requester,
    ]) {
      if (!split) throw new Error("no session_by_requester");
      expect(micros(split.person_usd) + micros(split.agent_usd)).toBe(
        micros(summary.cost_usd),
      );
    }

    expect(total(people.people, (p) => micros(p.cost_usd))).toBe(
      micros(people.totals.cost_usd),
    );
    expect(total(people.people, (p) => p.call_count)).toBe(
      people.totals.call_count,
    );
    expect(micros(people.totals.cost_usd)).toBe(
      micros(talk.by_requester.person_usd),
    );

    const tools = answer<UsageToolsResponse>("/v1/usage/tools");
    const days = tools.per_day ?? [];
    expect(days).toHaveLength(30);
    expect(total(days, (d) => d.calls)).toBe(
      total(tools.tools, (t) => t.calls),
    );
    expect(total(days, (d) => d.failed)).toBe(
      total(tools.tools, (t) => t.failed),
    );
  });

  test("범위 안 화면은 녹화한 GET만 부르고, 사용량은 시안의 에이전트 넷을 그린다", async () => {
    const recorded = new Set(responses.map(([key]) => key.split("?")[0]));
    const routes = demoRoutes();
    const missing: string[] = [];
    for (const path of [
      "/",
      "/sessions",
      "/agents",
      "/members",
      "/achievements",
      "/operations",
      "/operations/tools",
      "/operations/limits",
      "/operations/model-calls",
      "/operations/usage",
    ]) {
      cleanup();
      const { api } = renderAt(path, routes);
      await screen.findByRole("heading", { level: 1 });
      await untilQuiet(api.calls);
      for (const call of api.calls)
        if (call.method === "GET" && !recorded.has(call.path))
          missing.push(`${path}: ${call.path}`);
    }

    expect(missing).toEqual([]);
    fireEvent.click(await screen.findByRole("button", { name: "자세히" }));
    const details = within(await screen.findByRole("dialog"));
    const table = within(await details.findByRole("table"));
    for (const name of ["문의 분류", "배포 지기", "리뷰 도우미", "문서 지기"])
      expect(await table.findByText(name)).toBeDefined();
  });

  test("워크스페이스 설정의 일반은 데모에서도 에이전트 화면과 같은 허용 규칙을 보인다", async () => {
    const rules = "auto-mode-allow-rules";
    const workspace = answer<WorkspaceAutoModeAllowRules>(
      `/v1/workspaces/00000000-0000-4000-8000-000000000002/${rules}`,
    );
    const agent = answer<AgentAutoModeAllowRules>(
      `/v1/agents/00000000-0000-4000-8000-000200000001/${rules}`,
    );
    expect(agent.workspace_rules).toEqual(workspace.rules);
    renderAt("/settings/workspace", demoRoutes());
    for (const { text } of workspace.rules)
      expect(await screen.findByText(text)).toBeDefined();
  });

  test("에이전트의 메뉴와 외부 사이트 접속은 쪽마다 녹화한 GET만 부른다", async () => {
    const recorded = new Set(responses.map(([key]) => key.split("?")[0]));
    const routes = demoRoutes();
    const missing: string[] = [];
    const agent = "/agents/00000000-0000-4000-8000-000200000001";
    for (const path of [
      ...AGENT_TABS.map((tab) => `${agent}?tab=${tab}`),
      `${agent}?tab=routines#watching`,
      `${agent}?tab=secrets#con-secret-log`,
      `${agent}?tab=network#con-log`,
      `${agent}?tab=network#con-web`,
      ...["", "?tab=requests", "?tab=blocked", "?tab=web"].map(
        (tab) => `/settings/workspace/network-access${tab}`,
      ),
    ]) {
      cleanup();
      const { api } = renderAt(path, routes);
      await screen.findByRole("heading", { level: 1 });
      await untilQuiet(api.calls);
      for (const call of api.calls)
        if (call.method === "GET" && !recorded.has(call.path))
          missing.push(`${path}: ${call.path}`);
    }
    expect(missing).toEqual([]);
  }, 20_000);

  test("접속 기록은 데모에서도 접속한 주소와 막힌 주소를 함께 보인다", async () => {
    renderAt(
      "/agents/00000000-0000-4000-8000-000200000001?tab=network#con-log",
      demoRoutes(),
    );
    const table = await screen.findByRole("table", { name: "접속 기록" });
    expect(within(table).getAllByText("접속함").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("막힘").length).toBeGreaterThan(0);
  });

  test("현황의 숫자는 눌러서 여는 목록의 수와 같다", async () => {
    const { day, agents, long_waits } =
      answer<OverviewResponse>("/v1/overview");
    const demoFetch = createDemoFetch(demo);
    const listed = async (path: string) =>
      (
        (await (
          await demoFetch(`https://demo.example.test${path}`)
        ).json()) as { items: unknown[] }
      ).items.length;
    const since = new Date().toISOString();
    const lists = {
      finished: `/v1/sessions?finished_since=${since}&limit=50`,
      failed: `/v1/sessions?failed_since=${since}&limit=50`,
      replies: `/v1/conversation-replies?since=${since}&limit=50`,
      running: "/v1/sessions?status=running&limit=50",
    };
    for (const [figure, path] of Object.entries(lists))
      expect([figure, await listed(path)]).toEqual([
        figure,
        day[figure as keyof typeof lists],
      ]);
    expect(await listed("/v1/sessions?long_wait=true&limit=50")).toBe(
      long_waits.sessions,
    );
    for (const figure of ["finished", "failed", "replies", "running"] as const)
      expect(total(agents, (agent) => agent[figure])).toBe(day[figure]);
    for (const { agent, finished } of agents.filter((row) => row.finished > 0))
      expect(
        await listed(
          `/v1/sessions?finished_since=${since}&agent_id=${agent.id}&limit=50`,
        ),
      ).toBe(finished);
  });

  // The inbox clock starts just before the fetch's, so a request recorded
  // exactly N minutes old would read N-1: the recording sits 30 s further back.
  test("수신함 요청의 대기 시간은 시안과 같다: 12분, 34분, 65분, 120분", async () => {
    renderAt("/inbox", demoRoutes());

    for (const wait of ["12분", "34분", "1시간 5분", "2시간"])
      expect((await screen.findAllByText(wait)).length).toBeGreaterThan(0);
  });

  // The demo signs in as an owner; the sidebar shows 멤버 only for
  // member.manage, and its invites only to them.
  test("로그인 응답만으로 멤버와 팀 메뉴, 초대 탭이 보인다", async () => {
    const me = answer<unknown>("/v1/auth/me");
    renderAt("/members", { "GET /v1/auth/me": () => json(200, me) });
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    expect(
      await within(nav).findByRole("link", { name: "멤버" }),
    ).toBeDefined();
    expect(within(nav).getByRole("link", { name: "팀" })).toBeDefined();
    const tabs = await screen.findByRole("navigation", { name: "멤버 보기" });
    expect(within(tabs).getByRole("link", { name: "멤버" })).toBeDefined();
    expect(within(tabs).getByRole("link", { name: "초대" })).toBeDefined();
  });

  test("수신함에서 처음 고른 요청의 상세 칸에 대화 맥락 두 줄과 세션 링크가 보인다", async () => {
    const { api } = renderAt("/inbox", demoRoutes());
    const context = await screen.findByRole(
      "region",
      { name: "이전 대화" },
      { timeout: 10000 },
    );
    await untilQuiet(api.calls);
    expect(
      within(context).getByText("온보딩 문서에서 낡은 것 정리해 줘."),
    ).toBeDefined();
    expect(
      within(context).getByText(
        "1년 넘게 손대지 않은 문서가 넷입니다. 셋은 새 문서와 내용이 겹쳐 합쳤습니다. 하나가 남았습니다.",
      ),
    ).toBeDefined();
    expect(within(context).getAllByRole("listitem").length).toBe(2);
    expect(screen.getByRole("link", { name: /세션에서 보기/ })).toBeDefined();
  });

  test("설정 > 로그인은 녹화한 유효 기간으로 그려지고 불러오지 못했다는 안내가 없다", async () => {
    const routes = demoRoutes();
    const { api } = renderAt("/settings/workspace/login", routes);
    await screen.findByRole(
      "heading",
      { name: "로그인·API 키 유효 기간" },
      { timeout: 10000 },
    );
    await untilQuiet(api.calls);
    expect(
      screen.queryByText("불러오지 못했습니다", { exact: false }),
    ).toBeNull();
    expect(screen.getAllByText("90일").length).toBe(1);
    expect(screen.getAllByText("365일").length).toBe(2);
    expect(
      api.calls
        .filter((call) => call.method === "GET")
        .map((call) => call.path)
        .filter((path) => path.startsWith("/v1/credential-lifetimes")),
    ).toContain("/v1/credential-lifetimes/existing-keys");
  });

  test("에이전트의 Slack 쪽이 먼저 제안하기의 켜진 모습과, 첫 하루면 언제부터인지를 그린다", async () => {
    for (const [agent, listening] of [
      ["00000000-0000-4000-8000-000200000001", false],
      ["00000000-0000-4000-8000-000200000002", true],
    ] as const) {
      cleanup();
      const { api } = renderAt(`/agents/${agent}?tab=slack`, demoRoutes());
      const inRow = { selector: "[data-slot=setting-row] *" };
      await screen.findByText("먼저 제안하기", inRow, { timeout: 10000 });
      await untilQuiet(api.calls);
      // The row that loads and the row that has loaded are two elements.
      const row = screen
        .getByText("먼저 제안하기", inRow)
        .closest<HTMLElement>("[data-slot=setting-row]");
      if (row === null) throw new Error("no row");
      expect(within(row).getByRole("switch").getAttribute("aria-checked")).toBe(
        "true",
      );
      expect(
        screen.queryAllByText(
          /^부르면 지금부터 답합니다\. 먼저 제안하는 것은 .+부터입니다\.$/,
        ),
      ).toHaveLength(listening ? 1 : 0);
      const recorded = new Set(responses.map(([key]) => key.split("?")[0]));
      expect(
        api.calls.filter(
          (call) =>
            call.method === "GET" &&
            call.path.includes("/slack") &&
            !recorded.has(call.path),
        ),
      ).toEqual([]);
    }
  });

  test("세션 관리에 시안처럼 '숨긴 대화' 탭이 보인다", async () => {
    const me = answer<unknown>("/v1/auth/me");
    renderAt("/sessions", { "GET /v1/auth/me": () => json(200, me) });
    expect(
      (await screen.findByRole("tab", { name: "숨긴 대화" })).tagName,
    ).toBe("BUTTON");
  });
});
