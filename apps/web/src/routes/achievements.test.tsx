import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { assignedAgents } from "../test-support/agent-admins.ts";
import { agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { achievementPeriod } from "./achievements-data.ts";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const NOW = new Date("2026-11-02T02:10:00.000Z");
const AGENT = "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a";
const DEV = "8c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const DOCS = "9d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a";
const PR_TYPE = "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d";
const DOC_TYPE = "7b8c9d0e-1f2a-4b3c-9d4e-5f6a7b8c9d0e";
const MERGED = "2f3e4d5c-6b7a-4980-8b1c-2d3e4f5a6b7c";
const DESIGN = "3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d";
const SESSION = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d";

const FIGURES = {
  scope: "installation",
  period: {
    since: "2026-10-04T00:00:00.000Z",
    until: "2026-11-03T00:00:00.000Z",
  },
  refreshed_at: NOW.toISOString(),
  session_count: 214,
  sessions_with_achievement_count: 58,
  cost_usd: "412.300000",
  cost_complete: true,
  achievement_count: 73,
  needs_review_count: 3,
  rejected_count: 2,
  judgment_count: 611,
  judge_calls: 1240,
  judge_cost_usd: "0.160000",
  cost_per_achievement_usd: "5.647945",
  by_category: [
    { id: DEV, name: "개발", achievement_count: 71, needs_review_count: 0 },
    { id: DOCS, name: "문서", achievement_count: 2, needs_review_count: 3 },
  ],
  by_type: [
    {
      id: PR_TYPE,
      key: "pull_request",
      name: "GitHub PR",
      achievement_count: 71,
      needs_review_count: 0,
    },
    {
      id: DOC_TYPE,
      key: "document",
      name: "문서",
      achievement_count: 2,
      needs_review_count: 3,
    },
  ],
  by_rule: [
    {
      id: MERGED,
      family_id: MERGED,
      version: 2,
      title: "머지된 PR",
      category_id: DEV,
      category_name: "개발",
      type_id: PR_TYPE,
      type_key: "pull_request",
      achievement_count: 71,
      needs_review_count: 0,
    },
    {
      id: DESIGN,
      family_id: DESIGN,
      version: 3,
      title: "설계 문서 작성",
      category_id: DOCS,
      category_name: "문서",
      type_id: DOC_TYPE,
      type_key: "document",
      achievement_count: 2,
      needs_review_count: 3,
    },
  ],
  by_agent: [
    {
      id: AGENT,
      name: "backend-fixer",
      session_count: 121,
      cost_usd: "288.100000",
      achievement_count: 52,
      cost_per_achievement_usd: "5.540385",
    },
    {
      id: null,
      name: null,
      session_count: 93,
      cost_usd: "124.200000",
      achievement_count: 0,
      cost_per_achievement_usd: null,
    },
  ],
  recent: [
    {
      id: "0b1c2d3e-4f5a-4b6c-8d7e-8f9a0b1c2d3e",
      created_at: "2026-11-02T02:05:00.000Z",
      session_id: SESSION,
      session_title: "결제 실패 시 주문이 두 번 생긴다",
      rule_id: DESIGN,
      rule_title: "설계 문서 작성",
      title: "out/payment-retry.md",
      link: `/sessions/${SESSION}`,
      evidence_kind: "out_file",
      judge: "luna",
      review_state: "needs_review",
      type_key: "pull_request",
      type_name: "GitHub PR",
      agent_id: "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a",
      agent_name: "backend-fixer",
      session_cost_usd: "2.400000",
      session_achievement_count: 1,
      hidden: false,
    },
    {
      id: "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
      created_at: "2026-11-02T02:03:00.000Z",
      session_id: SESSION,
      session_title: "결제 실패 시 주문이 두 번 생긴다",
      rule_id: MERGED,
      rule_title: "머지된 PR",
      title: "acme/shop#412",
      link: "https://github.com/acme/shop/pull/412",
      evidence_kind: "github_pull_request",
      judge: "always",
      review_state: "auto",
      type_key: "pull_request",
      type_name: "GitHub PR",
      agent_id: "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a",
      agent_name: "backend-fixer",
      session_cost_usd: "2.400000",
      session_achievement_count: 1,
      hidden: false,
    },
  ],
};

function category(id: string, name: string, position: number) {
  return {
    id,
    name,
    position,
    created_by: "00000000-0000-4000-8000-000000000001",
    created_at: "2026-10-01T00:00:00.000Z",
    archived_at: null,
    archived_by: null,
  };
}

function type(id: string, key: string, name: string, evidence: string) {
  return {
    id,
    key,
    name,
    evidence_kind: evidence,
    builtin: true,
    created_by: null,
    created_at: "2026-10-01T00:00:00.000Z",
    archived_at: null,
    archived_by: null,
  };
}

const OUTCOMES = {
  scope: "installation",
  period: FIGURES.period,
  refreshed_at: NOW.toISOString(),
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

const routes = {
  "GET /v1/usage/outcomes": () => json(200, OUTCOMES),
  "GET /v1/usage/achievements": () => json(200, FIGURES),
  "GET /v1/agents": () =>
    json(200, {
      items: [
        { ...agentServer().detail().agent, id: AGENT, name: "backend-fixer" },
      ],
      next_cursor: null,
    }),
  "GET /v1/achievement-types": () =>
    json(200, {
      items: [
        type(PR_TYPE, "pull_request", "GitHub PR", "github_pull_request"),
        type(DOC_TYPE, "document", "문서", "out_file"),
      ],
    }),
  "GET /v1/achievement-categories": () =>
    json(200, {
      items: [category(DEV, "개발", 0), category(DOCS, "문서", 1)],
    }),
};

// The section and the table frame inside it share the name.
const rowsOf = (name: string) =>
  within(screen.getAllByRole("region", { name }).at(-1) as HTMLElement)
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    );

const tilesOf = () =>
  [...document.querySelectorAll("[data-slot=stat-card]")].map(
    (card) => card.textContent,
  );

describe("성과", () => {
  afterEach(() => {
    setSystemTime();
  });

  test("owner: 사이드바 '성과'에서 열고, 설치 전체의 지난 30일 숫자 4개와 표 셋을 보인다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/achievements", {
      "GET /v1/auth/me": () => json(200, me()),
      ...routes,
    });
    const nav = await screen.findByRole("navigation", { name: "더보기" });
    expect(
      within(nav)
        .getByRole("link", { name: "성과" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      screen.getByRole("heading", { level: 1, name: "성과" }).textContent,
    ).toBe("성과");
    expect(
      await screen.findByText("확인 대기 3 · 거절 2", undefined),
    ).toBeTruthy();
    expect(tilesOf()).toEqual([
      "집계된 성과73확인 대기 3 · 거절 2",
      "세션 비용$412.30세션 214 · 성과 있는 세션 58",
      "판정 비용$0.16판정 611",
      "성과당 비용$5.65판정 비용 포함 $5.65",
    ]);
    // A first cell's text ends in its phone line (shown only under 768px).
    expect(rowsOf("규칙별")).toEqual([
      ["머지된 PR v2구분 개발·성과 71", "개발", "71", "—"],
      ["설계 문서 작성 v3구분 문서·성과 2·확인 대기 3", "문서", "2", "3"],
    ]);
    expect(rowsOf("에이전트별")).toEqual([
      [
        "backend-fixer성과 52·성과당 비용 $5.54",
        "52",
        "121",
        "$288.10",
        "$5.54",
      ],
      ["에이전트 없음성과 0", "0", "93", "$124.20", "—"],
    ]);
    expect(rowsOf("최근 성과")).toEqual([
      [
        "오늘 11:055분 전확인 대기 · backend-fixer · 결제 실패 시 주문이 두 번 생긴다 · 설계 문서 작성 · out/payment-retry.md",
        "backend-fixer",
        "결제 실패 시 주문이 두 번 생긴다",
        "설계 문서 작성",
        "Luna",
        "확인 대기",
        "out/payment-retry.md",
      ],
      [
        "오늘 11:037분 전집계됨 · backend-fixer · 결제 실패 시 주문이 두 번 생긴다 · 머지된 PR · acme/shop#412",
        "backend-fixer",
        "결제 실패 시 주문이 두 번 생긴다",
        "머지된 PR",
        "바로 인정",
        "집계됨",
        "acme/shop#412",
      ],
    ]);
    const recent = screen
      .getAllByRole("region", { name: "최근 성과" })
      .at(-1) as HTMLElement;
    // The state is a dot and its name; who judged is a tag.
    expect(
      [...recent.querySelectorAll("tbody [data-slot=status-text]")].map(
        (status) => [status.getAttribute("data-status"), status.textContent],
      ),
    ).toEqual([
      ["wait", "확인 대기"],
      ["wait", "확인 대기"],
      ["done", "집계됨"],
      ["done", "집계됨"],
    ]);
    expect(
      [...recent.querySelectorAll("tbody [data-slot=badge]")].map(
        (tag) => tag.textContent,
      ),
    ).toEqual(["Luna", "바로 인정"]);
    for (const name of ["규칙별", "에이전트별", "최근 성과"])
      expect(
        (screen.getAllByRole("region", { name }).at(-1) as HTMLElement)
          .querySelector("table")
          ?.hasAttribute("data-stack"),
      ).toBe(true);
    // How many wait is the top card's to say: beside this title the figure
    // read as the list's length.
    expect(screen.getByText("확인 대기 3 · 거절 2")).toBeDefined();
    expect(
      screen
        .getAllByRole("region", { name: "최근 성과" })[0]
        ?.querySelector("[data-slot=item-count]"),
    ).toBeNull();
    // Number columns end, header and cells alike, in tabular figures; every
    // other header and cell starts.
    for (const [name, variants] of [
      ["규칙별", ["default", "default", "numeric", "numeric"]],
      ["에이전트별", ["default", "numeric", "numeric", "numeric", "numeric"]],
      [
        "최근 성과",
        [
          "nowrap",
          "default",
          "default",
          "default",
          "nowrap",
          "nowrap",
          "default",
        ],
      ],
    ] as const) {
      const table = screen
        .getAllByRole("region", { name })
        .at(-1) as HTMLElement;
      const head = within(table).getAllByRole("columnheader");
      expect(head.map((cell) => cell.getAttribute("data-variant"))).toEqual([
        ...variants,
      ]);
      for (const row of within(table).getAllByRole("row").slice(1))
        expect(
          within(row)
            .getAllByRole("cell")
            .map((cell) => cell.getAttribute("data-variant")),
        ).toEqual([...variants]);
      for (const cell of [...head, ...within(table).getAllByRole("cell")]) {
        const classes = cell.className.split(/\s+/);
        if (cell.getAttribute("data-variant") === "numeric") {
          expect(classes.includes("text-right")).toBe(true);
          expect(classes.includes("tabular-nums")).toBe(true);
          expect(classes.includes("text-left")).toBe(false);
        } else {
          expect(
            classes.filter((c) => /text-(right|end)|justify-end/.test(c)),
          ).toEqual([]);
          expect(classes.includes("text-left")).toBe(true);
        }
      }
    }
    expect(
      within(recent)
        .getAllByRole("link", { name: /acme\/shop#412/ })
        .map((link) => link.getAttribute("href")),
    ).toEqual(Array(2).fill("https://github.com/acme/shop/pull/412"));
    // A file has no address, in its cell and on the phone's line.
    expect(
      within(recent).queryAllByRole("link", { name: /payment-retry\.md/ }),
    ).toHaveLength(0);
    expect(
      screen
        .getAllByRole("link", { name: "결제 실패 시 주문이 두 번 생긴다" })[0]
        ?.getAttribute("href"),
    ).toBe(`/sessions/${SESSION}?tab=outputs`);
    const asked = api.calls.find(
      (call) => call.path === "/v1/usage/achievements",
    );
    expect(asked?.search).toBe(
      "?scope=installation&since=2026-10-04T00%3A00%3A00.000Z&until=2026-11-03T00%3A00%3A00.000Z",
    );
  });

  test("필터는 기간·에이전트·구분 셋이고 그대로 묻는다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/achievements", {
      "GET /v1/auth/me": () => json(200, me()),
      ...routes,
    });
    const user = await setupUser();
    await screen.findByText("확인 대기 3 · 거절 2");
    const select = (name: string) => screen.getByRole("combobox", { name });
    expect(screen.getAllByRole("combobox")).toHaveLength(3);
    expect(screen.queryByRole("combobox", { name: "성과 종류" })).toBeNull();
    expect(
      api.calls.some((call) => call.path === "/v1/achievement-types"),
    ).toBe(false);
    expect(
      [...select("기간").querySelectorAll("option")].map(
        (option) => option.textContent,
      ),
    ).toEqual(["지난 30일", "지난 7일", "이번 달"]);
    await waitFor(() =>
      expect(
        [...select("에이전트").querySelectorAll("option")].map(
          (option) => option.textContent,
        ),
      ).toEqual(["모든 에이전트", "backend-fixer"]),
    );
    expect(
      [...select("구분").querySelectorAll("option")].map(
        (option) => option.textContent,
      ),
    ).toEqual(["모든 구분", "개발", "문서"]);
    await user.selectOptions(select("기간"), "month");
    await user.selectOptions(select("에이전트"), AGENT);
    await user.selectOptions(select("구분"), DOCS);
    await waitFor(() =>
      expect(
        api.calls
          .filter((call) => call.path === "/v1/usage/achievements")
          .at(-1)?.search,
      ).toBe(
        `?scope=installation&since=2026-11-01T00%3A00%3A00.000Z&until=2026-11-03T00%3A00%3A00.000Z&agent_id=${AGENT}&category_id=${DOCS}`,
      ),
    );
  });

  test("병합된 PR당 비용은 기간과 에이전트를 따라 API 값 그대로 보이고, 구분을 고르면 사라진다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/achievements", {
      "GET /v1/auth/me": () => json(200, me()),
      ...routes,
    });
    const table = await screen.findByRole("table", {
      name: "병합된 PR당 비용",
    });
    await within(table).findByText("$17.14");
    const row = within(table).getByText("병합된 PR").closest("[role=row]");
    expect(
      [...(row?.querySelectorAll("[role=cell]") ?? [])].map(
        (cell) => cell.textContent,
      ),
    ).toEqual(["병합된 PR", "7", "$17.14"]);
    expect(document.body.textContent).not.toContain("내가 시작한 세션만");
    const asked = () =>
      api.calls
        .filter((call) => call.path === "/v1/usage/outcomes")
        .map((call) => call.search);
    const user = await setupUser();
    const select = (name: string) => screen.getByRole("combobox", { name });
    await within(select("에이전트")).findByRole("option", {
      name: "backend-fixer",
    });
    await user.selectOptions(select("에이전트"), AGENT);
    const period =
      "?scope=installation&since=2026-10-04T00%3A00%3A00.000Z&until=2026-11-03T00%3A00%3A00.000Z";
    await waitFor(() =>
      expect(asked()).toEqual([period, `${period}&agent_id=${AGENT}`]),
    );
    await user.selectOptions(select("구분"), DOCS);
    expect(
      screen.queryByRole("table", { name: "병합된 PR당 비용" }) === null,
    ).toBe(true);
    // No figure of every category is asked for under a chosen one.
    expect(asked()).toHaveLength(2);
  });

  test("병합된 PR당 비용을 못 읽으면 그 자리에만 실패가 나오고, 병합된 PR이 없으면 그렇다고 말한다", async () => {
    setSystemTime(NOW);
    let fail = true;
    renderAt("/achievements", {
      "GET /v1/auth/me": () => json(200, me()),
      ...routes,
      "GET /v1/usage/outcomes": () =>
        fail
          ? apiError(500, "INTERNAL", "boom")
          : json(200, {
              ...OUTCOMES,
              sessions_with_merged_pr: 0,
              merged_pr_count: 0,
              cost_of_merged_sessions_usd: "0",
              cost_per_merged_pr_usd: null,
            }),
    });
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(await screen.findByText("확인 대기 3 · 거절 2")).toBeTruthy();
    fail = false;
    await (await setupUser()).click(retry);
    expect(
      await screen.findByText("이 기간에 시작한 세션이 병합한 PR이 없습니다."),
    ).toBeTruthy();
  });

  test("member: 자기 세션(scope=me)의 성과를 본다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt("/achievements", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...routes,
      "GET /v1/usage/achievements": () =>
        json(200, { ...FIGURES, scope: "me" }),
    });
    await screen.findByText("확인 대기 3 · 거절 2");
    expect(
      api.calls.find((call) => call.path === "/v1/usage/achievements")?.search,
    ).toStartWith("?scope=me&");
    expect(
      api.calls.find((call) => call.path === "/v1/usage/outcomes")?.search,
    ).toStartWith("?scope=me&");
  });

  test.each([
    ["ko", "내가 시작한 세션만 셉니다. 이 기간에"],
    ["en", "Counts only sessions you started. The cost"],
    ["ja", "自分が開始したセッションだけを数えます。この期間に"],
  ] as const)(
    "%s: 에이전트 관리자의 성과는 에이전트 전체이고, 병합된 PR당 비용은 자기 세션만이라고 말한다",
    async (locale, note) => {
      setSystemTime(NOW);
      const { api } = renderAt(
        `/achievements?agent_id=${AGENT}`,
        {
          "GET /v1/auth/me": () => json(200, memberMe()),
          "GET /v1/assigned-agents": () =>
            assignedAgents([{ ...agentServer().detail().agent, id: AGENT }]),
          ...routes,
        },
        locale,
      );
      await screen.findByText(note, { exact: false });
      const scopeOf = (path: string) =>
        new URLSearchParams(
          api.calls.find((call) => call.path === path)?.search,
        ).get("scope");
      await waitFor(() =>
        expect(scopeOf("/v1/usage/achievements")).toBe("agent"),
      );
      expect(scopeOf("/v1/usage/outcomes")).toBe("me");
    },
  );

  test("비용이 덜 모였으면 세션 비용과 성과당 비용 카드에 사용량 화면의 안내를 붙인다", async () => {
    setSystemTime(NOW);
    renderAt("/achievements", {
      "GET /v1/auth/me": () => json(200, me()),
      ...routes,
      "GET /v1/usage/achievements": () =>
        json(200, { ...FIGURES, cost_complete: false }),
    });
    await screen.findByText("확인 대기 3 · 거절 2");
    const notes = screen.getAllByText(
      "진행 중이거나 비용을 보고하지 않은 턴이 있어 실제보다 적을 수 있음",
    );
    expect(notes).toHaveLength(2);
    expect(notes[0]?.parentElement?.textContent).toStartWith("세션 214");
    expect(notes[1]?.parentElement?.textContent).toStartWith("판정 비용 포함");
  });

  test.each([
    ["ko", "금액 미상", "단가 미상 3건", "금액 미상 (단가 미상 3건)"],
    [
      "en",
      "Cost unknown",
      "3 at unknown price",
      "Cost unknown (calls of unknown price: 3)",
    ],
    ["ja", "金額不明", "単価不明 3件", "金額不明（単価不明 3件）"],
  ] as const)(
    "%s: 단가를 모르는 호출뿐이면 $0.00이 아니라 금액을 모른다고 하고, 아는 몫이 있으면 금액 옆에 그 건수를 둔다",
    async (locale, noAmount, calls, unknown) => {
      setSystemTime(NOW);
      const agents = {
        ko: "에이전트별",
        en: "By agent",
        ja: "エージェント別",
      }[locale];
      const show = async (cost: string) => {
        renderAt(
          "/achievements",
          {
            "GET /v1/auth/me": () => json(200, me()),
            ...routes,
            "GET /v1/usage/achievements": () => {
              const figures = previewOnly(1);
              const unknown_price = { call_count: 3, token_count: 900 };
              const costs = { cost_usd: cost, cost_per_achievement_usd: cost };
              return json(200, {
                ...figures,
                ...costs,
                unknown_price,
                by_agent: figures.by_agent.map((agent) => ({
                  ...agent,
                  ...costs,
                  unknown_price,
                })),
              });
            },
          },
          locale,
        );
        await waitFor(() => expect(tilesOf()[1]).toContain(calls));
        const [, session, , each] = tilesOf();
        const [row] = rowsOf(agents);
        cleanup();
        return { session, each, row };
      };
      const none = await show("0.000000");
      expect([none.session, none.each].join()).not.toContain("$0.00");
      expect(none.session).toContain(noAmount);
      expect(none.each).toContain(noAmount);
      expect(none.row?.slice(3, 5)).toEqual([unknown, unknown]);
      const some = await show("12.000000");
      expect(some.session).toContain("$12.00");
      expect(some.each).toContain(calls);
      expect(some.row?.[3]).toStartWith("$12.00 + ");
    },
  );

  test.each([
    [
      "ko",
      1,
      "판정 비용$0.16판정 611추정 1건: 응답이 사용량을 알리지 않아 추정으로 센 호출입니다",
    ],
    [
      "en",
      1_204,
      "Judging cost$0.16Judgments 611Estimated: 1,204 calls whose answer did not say what they used",
    ],
  ] as const)(
    "%s: 추정으로 센 판정 호출이 %d건이면 판정 비용 카드에 세션 사용량의 '추정' 문장을 더한다",
    async (locale, estimated, text) => {
      setSystemTime(NOW);
      renderAt(
        "/achievements",
        {
          "GET /v1/auth/me": () => json(200, me()),
          ...routes,
          "GET /v1/usage/achievements": () =>
            json(200, { ...FIGURES, judge_estimated_call_count: estimated }),
        },
        locale,
      );
      await waitFor(() =>
        expect(
          document.querySelectorAll('[data-slot="stat-card"]')[2]?.textContent,
        ).toBe(text),
      );
    },
  );

  test.each([
    ["병합된 PR이 없으면 그 한 줄만 있다", 0],
    ["병합된 PR이 있으면 그 비용은 남는다", 7],
  ])(
    "기간에 성과가 없으면 0짜리 카드와 표 대신 한 줄로 말하고, %s",
    async (_, merged) => {
      setSystemTime(NOW);
      const { api } = renderAt("/achievements", {
        "GET /v1/auth/me": () => json(200, me()),
        ...routes,
        "GET /v1/usage/achievements": () =>
          json(200, {
            ...FIGURES,
            achievement_count: 0,
            needs_review_count: 0,
            rejected_count: 0,
            by_rule: [],
            recent: [],
          }),
        "GET /v1/usage/outcomes": () =>
          json(200, { ...OUTCOMES, merged_pr_count: merged }),
      });
      expect(
        await screen.findAllByText(
          "이 기간에 성과 규칙으로 센 성과가 없습니다.",
        ),
      ).toHaveLength(1);
      await waitFor(() =>
        expect(api.calls.some((c) => c.path === "/v1/usage/outcomes")).toBe(
          true,
        ),
      );
      if (merged > 0) await screen.findByText("$17.14");
      expect(tilesOf()).toEqual([]);
      expect(screen.queryAllByRole("table")).toHaveLength(merged > 0 ? 1 : 0);
    },
  );

  // A preview session counts toward spend and achievements but not toward the
  // session count, so with no session the per-achievement figure has nothing
  // to stand for.
  const previewOnly = (sessions: number) => ({
    ...FIGURES,
    session_count: sessions,
    sessions_with_achievement_count: 0,
    cost_usd: "12.000000",
    judge_cost_usd: "0.000000",
    achievement_count: 1,
    cost_per_achievement_usd: "12.000000",
    by_agent: [
      {
        id: null,
        name: null,
        session_count: sessions,
        cost_usd: "12.000000",
        achievement_count: 1,
        cost_per_achievement_usd: "12.000000",
      },
    ],
  });

  async function expectDash(
    locale: "ko" | "en" | "ja",
    label: string,
    note: string,
    byAgent: string,
  ) {
    setSystemTime(NOW);
    renderAt(
      "/achievements",
      {
        "GET /v1/auth/me": () => json(200, me()),
        ...routes,
        "GET /v1/usage/achievements": () => json(200, previewOnly(0)),
      },
      locale,
    );
    await waitFor(() =>
      expect(document.body.textContent).toContain(`${label}—`),
    );
    expect(document.body.textContent).not.toContain(note);
    expect(rowsOf(byAgent).map((row) => row.at(-1))).toEqual(["—"]);
  }

  test("ko: 세션이 0개이고 미리보기 지출뿐이면 성과당 비용은 '—'이다", () =>
    expectDash("ko", "성과당 비용", "판정 비용 포함", "에이전트별"));

  test("en: 세션이 0개이고 미리보기 지출뿐이면 성과당 비용은 '—'이다", () =>
    expectDash("en", "Cost per achievement", "With judging cost", "By agent"));

  test("ja: 세션이 0개이고 미리보기 지출뿐이면 성과당 비용은 '—'이다", () =>
    expectDash("ja", "成果あたりの費用", "判定費用込み", "エージェント別"));

  // An older server lists the sessions the reader cannot see as hidden rows;
  // this one lists none. The screen is the same, its note included.
  test.each([
    ["ko", "볼 수 없는 세션의 비용도 합계에 들어 있습니다."],
    ["en", "The totals also include the cost of sessions you can't see."],
    ["ja", "閲覧できないセッションの費用も合計に含まれます。"],
  ] as const)(
    "%s: 볼 수 없는 세션의 성과가 있든 없든 화면이 같고 합계 안내가 늘 나온다",
    async (locale, note) => {
      const {
        session_id: _id,
        session_title: _title,
        title: _file,
        link: _link,
        ...unnamed
      } = FIGURES.recent[0] as (typeof FIGURES.recent)[number];
      const older = { ...unnamed, id: crypto.randomUUID(), hidden: true };
      const screens: string[] = [];
      for (const recent of [FIGURES.recent, [...FIGURES.recent, older]]) {
        await renderRecent(recent, {}, locale, "warn");
        expect(document.body.textContent).toContain(note);
        screens.push(screen.getByRole("main").textContent ?? "");
        cleanup();
      }
      expect(screens[1]).toBe(screens[0] as string);
    },
  );

  // The visible pull requests with their merge's files, one a merge of no
  // files, the rest null.
  const [document_, merged] = FIGURES.recent;
  const withFileChanges = {
    ...FIGURES,
    recent: [
      { ...document_, file_changes: null },
      {
        ...merged,
        file_changes: { added: 12, modified: 1_030, removed: 4 },
      },
      {
        ...merged,
        id: "3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6c",
        title: "acme/shop#409",
        link: "https://github.com/acme/shop/pull/409",
        file_changes: { added: 0, modified: 0, removed: 0 },
      },
    ],
  };

  async function evidenceCells(locale: "ko" | "en" | "ja", name: string) {
    setSystemTime(NOW);
    renderAt(
      "/achievements",
      {
        "GET /v1/auth/me": () => json(200, me()),
        ...routes,
        "GET /v1/usage/achievements": () => json(200, withFileChanges),
      },
      locale,
    );
    await waitFor(() =>
      expect(screen.getAllByRole("region", { name }).length).toBeGreaterThan(0),
    );
    return rowsOf(name).map((row) => row[6]);
  }

  test("ko: 최근 성과의 PR 줄 근거 뒤 같은 줄에 파일 변경 수, 0은 0, 기록 없으면 없다", async () => {
    expect(await evidenceCells("ko", "최근 성과")).toEqual([
      "out/payment-retry.md",
      "acme/shop#412 · 파일 추가 12 · 수정 1,030 · 삭제 4",
      "acme/shop#409 · 파일 추가 0 · 수정 0 · 삭제 0",
    ]);
    // The counts sit beside the link, not in its name.
    expect(
      screen
        .getAllByRole("link", { name: "acme/shop#409" })
        .map((link) => link.getAttribute("href")),
      // A phone's line and the cell.
    ).toEqual(Array(2).fill("https://github.com/acme/shop/pull/409"));
  });

  test("en: 최근 성과의 PR 줄 근거 뒤 같은 줄에 파일 변경 수", async () => {
    expect((await evidenceCells("en", "Recent achievements"))[1]).toBe(
      "acme/shop#412 · Files added 12 · modified 1,030 · removed 4",
    );
  });

  test("ja: 최근 성과의 PR 줄 근거 뒤 같은 줄에 파일 변경 수", async () => {
    expect((await evidenceCells("ja", "最近の成果"))[1]).toBe(
      "acme/shop#412 · ファイル 追加 12・変更 1,030・削除 4",
    );
  });

  async function renderRecent(
    recent: unknown,
    figures: Record<string, unknown> = {},
    locale: "ko" | "en" | "ja" = "ko",
    validate: "strict" | "warn" = "strict",
  ) {
    setSystemTime(NOW);
    renderAt(
      "/achievements",
      {
        "GET /v1/auth/me": () => json(200, me()),
        ...routes,
        "GET /v1/usage/achievements": () =>
          json(200, { ...FIGURES, ...figures, recent }),
      },
      locale,
      validate,
    );
    await waitFor(() =>
      expect(screen.getAllByRole("region").length).toBeGreaterThan(3),
    );
  }

  test.each([
    ["en", "Recent achievements", ["Yesterday 23:59", "Oct 20"]],
    ["ja", "最近の成果", ["昨日 23:59", "10月20日"]],
  ] as const)(
    "a past day in the recent table has no clock (%s)",
    async (locale, name, shown) => {
      const [first] = FIGURES.recent;
      await renderRecent(
        ["2026-11-01T14:59:00.000Z", "2026-10-20T03:00:00.000Z"].map(
          (created_at) => ({ ...first, id: crypto.randomUUID(), created_at }),
        ),
        {},
        locale,
      );
      const region = screen
        .getAllByRole("region", { name })
        .at(-1) as HTMLElement;
      expect(
        [...region.querySelectorAll("tbody time")].map(
          (time) => time.textContent,
        ),
      ).toEqual([...shown]);
    },
  );

  test("the agent filter lists the agents not published yet after the rest", async () => {
    setSystemTime(NOW);
    const agent = agentServer().detail().agent;
    const item = (name: string, activation: string) => ({
      ...agent,
      id: crypto.randomUUID(),
      name,
      activation,
    });
    renderAt("/achievements", {
      "GET /v1/auth/me": () => json(200, me()),
      ...routes,
      "GET /v1/agents": () =>
        json(200, {
          items: [
            item("새 초안", "draft"),
            item("배포 지기", "active"),
            item("문서 지기", "inactive"),
          ],
          next_cursor: null,
        }),
    });
    const filter = await screen.findByRole("combobox", { name: "에이전트" });
    await waitFor(() =>
      expect(
        [...filter.querySelectorAll("option")].map(
          (option) => option.textContent,
        ),
      ).toEqual(["모든 에이전트", "배포 지기", "문서 지기", "새 초안"]),
    );
  });

  test("the figure cards sit 8px apart on a phone and 12px from a tablet up", async () => {
    await renderRecent(FIGURES.recent);
    const grid = document.querySelector("[data-slot=stat-card]")?.parentElement;
    const classes = grid?.className.split(/\s+/) ?? [];
    expect(classes).toContain("gap-2");
    expect(classes).toContain("md:gap-3");
  });

  test("최근 성과의 시각은 오늘·어제 HH:MM, 그 앞은 M월 D일이고 <time>에 ISO가 있다", async () => {
    const [first] = FIGURES.recent;
    await renderRecent([
      first,
      {
        ...first,
        id: "4f5a6b7c-8d9e-4f0a-9b1c-2d3e4f5a6b7c",
        created_at: "2026-11-01T14:59:00.000Z",
      },
      {
        ...first,
        id: "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d",
        created_at: "2026-10-20T03:00:00.000Z",
      },
    ]);
    const region = screen
      .getAllByRole("region", { name: "최근 성과" })
      .at(-1) as HTMLElement;
    expect(
      [...region.querySelectorAll("tbody time")].map(
        (time) => time.textContent,
      ),
    ).toEqual(["오늘 11:05", "어제 23:59", "10월 20일"]);
    // What a hover or focus says: how long ago, or the clock the cell left out.
    expect(
      [...region.querySelectorAll("tbody time")].map(
        (time) =>
          time.parentElement?.querySelector("span[hidden]")?.textContent,
      ),
    ).toEqual(["5분 전", "어제 23:59", "10월 20일 12:00"]);
    expect(
      [...region.querySelectorAll("tbody time")].map((time) =>
        time.getAttribute("datetime"),
      ),
    ).toEqual([
      "2026-11-02T02:05:00.000Z",
      "2026-11-01T14:59:00.000Z",
      "2026-10-20T03:00:00.000Z",
    ]);
  });

  test("에이전트가 null인 최근 성과 줄의 에이전트 칸은 '에이전트 없음'이다", async () => {
    const [first] = FIGURES.recent;
    await renderRecent([{ ...first, agent_id: null, agent_name: null }]);
    expect(rowsOf("최근 성과")[0]?.[1]).toBe("에이전트 없음");
  });

  test("근거 칸 글은 회색이고 파일 변경 수는 근거와 같은 줄의 인라인 글이다", async () => {
    const withChanges = withFileChanges.recent;
    await renderRecent(withChanges);
    const region = screen
      .getAllByRole("region", { name: "최근 성과" })
      .at(-1) as HTMLElement;
    const cells = [...region.querySelectorAll("tbody tr")].map(
      (row) => row.querySelectorAll("td")[6] as HTMLElement,
    );
    for (const cell of cells)
      expect(cell.className.split(/\s+/)).toContain("text-subtle-foreground");
    const changes = cells[1]?.querySelector("[data-slot=text]");
    expect(changes?.textContent).toBe(" · 파일 추가 12 · 수정 1,030 · 삭제 4");
    expect(changes?.parentElement).toBe(cells[1] ?? null);
    expect(changes?.previousElementSibling?.tagName).toBe("A");
    expect(changes?.className.split(/\s+/)).not.toContain("block");
    expect(changes?.className.split(/\s+/)).toContain("text-subtle-foreground");
  });

  test("최근 성과 설명 글은 제목에서 4px 내려 앉고 줄 높이가 20px이다", async () => {
    await renderRecent(FIGURES.recent);
    const note = screen.getAllByText(/^확인 대기는 /).at(-1) as HTMLElement;
    const classes = note.className.split(/\s+/);
    expect(classes).toContain("mt-1");
    expect(classes).toContain("leading-5");
    expect(classes).toContain("block");
  });

  test("규칙별·에이전트별 표는 시안처럼 머리와 칸 끝에 빈 열이 하나 더 있고 최근 성과는 없다", async () => {
    await renderRecent(FIGURES.recent);
    for (const [name, columns] of [
      ["규칙별", 5],
      ["에이전트별", 6],
      ["최근 성과", 7],
    ] as const) {
      const region = screen
        .getAllByRole("region", { name })
        .at(-1) as HTMLElement;
      const heads = [...region.querySelectorAll("thead th")];
      expect(heads).toHaveLength(columns);
      const last = heads.at(-1) as HTMLElement;
      const spacer = name !== "최근 성과";
      expect(last.textContent === "").toBe(spacer);
      expect(last.getAttribute("aria-hidden") === "true").toBe(spacer);
      for (const row of region.querySelectorAll("tbody tr")) {
        const cells = [...row.querySelectorAll("td")];
        expect(cells).toHaveLength(columns);
        expect((cells.at(-1) as HTMLElement).textContent === "").toBe(spacer);
        expect(
          (cells.at(-1) as HTMLElement).getAttribute("aria-hidden") === "true",
        ).toBe(spacer);
      }
    }
  });

  test("최근 성과 제목은 설명 줄이 있어도 규칙별·에이전트별처럼 섹션 위에서 4px 내려 앉는다", async () => {
    await renderRecent(FIGURES.recent);
    const classes = (name: string) =>
      (screen.getAllByRole("region", { name })[0] as HTMLElement).className
        .split(/\s+/)
        .filter(Boolean);
    expect(classes("최근 성과")).toEqual(["pt-1"]);
    expect(classes("규칙별")).toEqual(["[&>div:first-child]:min-h-7"]);
    expect(classes("에이전트별")).toEqual(["[&>div:first-child]:min-h-7"]);
  });

  test("거르개 줄과 숫자 칸 묶음은 구역 간격(32)이 아니라 16으로 떨어지고 그 아래 구역 사이는 32다", async () => {
    await renderRecent(FIGURES.recent);
    const top = document.querySelector("[data-slot=achievements-top]");
    expect(top?.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["flex", "flex-col", "min-w-0", "gap-4"]),
    );
    expect(
      top?.firstElementChild?.querySelectorAll("button, select").length,
    ).toBeGreaterThan(0);
    const body = top?.children[1] as HTMLElement;
    expect(body.className.split(/\s+/)).toContain(
      "gap-[var(--werft-space-section)]",
    );
    expect(body.firstElementChild?.className.split(/\s+/)).toContain(
      "md:grid-cols-4",
    );
  });

  test("en: 숫자 칸 설명과 표 머리가 시안 글이다", async () => {
    await renderRecent(FIGURES.recent, {}, "en");
    expect(tilesOf()).toEqual([
      "Counted achievements73To review 3 · Rejected 2",
      "Session cost$412.30Session 214 · with results 58",
      "Judging cost$0.16Judgments 611",
      "Cost per achievement$5.65With judging cost $5.65",
    ]);
    expect(
      screen.getByText(
        "Owners and agent managers review what needs review. The totals also include the cost of sessions you can't see.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Results counted by the achievement rules, and their cost. Counted by the day a session started.",
      ),
    ).toBeTruthy();
    const heads = (name: string) =>
      [
        ...(
          screen.getAllByRole("region", { name }).at(-1) as HTMLElement
        ).querySelectorAll("thead th"),
      ].map((th) => th.textContent);
    expect(heads("By rule")).toEqual([
      "Rule",
      "Category",
      "Achievements",
      "To review",
      "",
    ]);
    expect(document.querySelector("tbody time")?.textContent).toBe(
      "Today 11:05",
    );
    expect(heads("Recent achievements")).toEqual([
      "Time",
      "Agent",
      "Session",
      "Rule",
      "Judged by",
      "Status",
      "Evidence",
    ]);
  });

  test("ja: 숫자 칸 설명, 기간 글, 표 머리가 시안 글이다", async () => {
    await renderRecent(FIGURES.recent, {}, "ja");
    expect(tilesOf()).toEqual([
      "集計された成果73確認待ち 3 · 却下 2",
      "セッション費用$412.30セッション 214 · 成果あり 58",
      "判定費用$0.16判定 611",
      "成果あたりの費用$5.65判定費用込み $5.65",
    ]);
    expect(
      screen.getByText(
        "成果ルールで集計した結果とその費用です。セッションの開始日で数えます。",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "確認待ちはオーナーとエージェント管理者が確認します。閲覧できないセッションの費用も合計に含まれます。",
      ),
    ).toBeTruthy();
    expect(
      [
        ...screen
          .getByRole("combobox", { name: "期間" })
          .querySelectorAll("option"),
      ].map((option) => option.textContent),
    ).toEqual(["過去30日", "過去7日", "今月"]);
    expect(
      screen
        .getByRole("combobox", { name: "エージェント" })
        .querySelector("option")?.textContent,
    ).toBe("全エージェント");
    expect(
      screen.getByRole("combobox", { name: "区分" }).querySelector("option")
        ?.textContent,
    ).toBe("全区分");
    expect(document.querySelector("tbody time")?.textContent).toBe(
      "今日 11:05",
    );
  });

  test.each([
    ["en", "Automatic", ["Needs review", "Counted", "Rejected"]],
    ["ja", "自動認定", ["確認待ち", "集計済み", "却下"]],
  ] as const)(
    "%s: 최근 성과의 판정 태그와 상태 글이 시안 글이다",
    async (locale, always, [needsReview, counted, rejected]) => {
      const again = {
        ...FIGURES.recent[0],
        id: crypto.randomUUID(),
        review_state: "rejected",
      };
      await renderRecent([...FIGURES.recent, again], {}, locale);
      const recent = screen
        .getAllByRole("region")
        .find((region) => region.querySelector("tbody time")) as HTMLElement;
      const tags = [...recent.querySelectorAll("tbody [data-slot=badge]")].map(
        (tag) => tag.textContent,
      );
      expect(tags).toEqual(["Luna", always, "Luna"]);
      const states = [
        ...recent.querySelectorAll("tbody [data-slot=status-text]"),
      ].map((status) => status.textContent);
      expect(states).toEqual([
        needsReview,
        needsReview,
        counted,
        counted,
        rejected,
        rejected,
      ]);
    },
  );

  test("세션이 1개 있으면 성과당 비용은 금액이다", async () => {
    setSystemTime(NOW);
    renderAt("/achievements", {
      "GET /v1/auth/me": () => json(200, me()),
      ...routes,
      "GET /v1/usage/achievements": () => json(200, previewOnly(1)),
    });
    await waitFor(() =>
      expect(tilesOf().at(-1)).toBe("성과당 비용$12.00판정 비용 포함 $12.00"),
    );
    expect(rowsOf("에이전트별").map((row) => row.at(-1))).toEqual(["$12.00"]);
  });
});

test("이번 달은 UTC 1일부터, 지난 N일은 다음 UTC 자정까지 N일이다", () => {
  const now = new Date("2026-11-02T23:59:00.000Z");
  expect(achievementPeriod("month", now)).toEqual({
    since: "2026-11-01T00:00:00.000Z",
    until: "2026-11-03T00:00:00.000Z",
  });
  expect(achievementPeriod("7", now)).toEqual({
    since: "2026-10-27T00:00:00.000Z",
    until: "2026-11-03T00:00:00.000Z",
  });
});
