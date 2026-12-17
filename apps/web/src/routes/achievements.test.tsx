import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { agentServer } from "../test-support/fake-agents.ts";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { achievementPeriod } from "./achievements.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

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
    {
      id: "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a",
      created_at: "2026-11-01T05:00:00.000Z",
      rule_id: DESIGN,
      rule_title: "설계 문서 작성",
      evidence_kind: "out_file",
      judge: "luna",
      review_state: "rejected",
      type_key: "pull_request",
      type_name: "GitHub PR",
      agent_id: "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a",
      agent_name: "backend-fixer",
      session_cost_usd: "0.900000",
      session_achievement_count: 0,
      hidden: true,
    },
    {
      id: "3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b",
      created_at: "2026-11-01T04:00:00.000Z",
      rule_id: MERGED,
      rule_title: "머지된 PR",
      link: "https://github.com/acme/shop/pull/409",
      evidence_kind: "github_review",
      judge: "always",
      review_state: "auto",
      type_key: "pull_request",
      type_name: "GitHub PR",
      agent_id: "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a",
      agent_name: "backend-fixer",
      session_cost_usd: "0.510000",
      session_achievement_count: 1,
      hidden: true,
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

const routes = {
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
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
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
    const text = document.body.textContent ?? "";
    for (const value of [
      "집계된 성과73",
      "세션 비용$412.30세션 214개 · 성과 있는 세션 58",
      "판정 비용$0.16판정 611회 · Luna 호출 1,240회",
      "성과당 비용$5.65판정 비용 포함해도 $5.65",
    ]) {
      expect(text).toContain(value);
    }
    // A first cell's text ends in its phone line (shown only under 768px).
    expect(rowsOf("규칙별")).toEqual([
      ["머지된 PR v2구분 개발 · 성과 71", "개발", "71", "0"],
      ["설계 문서 작성 v3구분 문서 · 성과 2", "문서", "2", "3"],
    ]);
    expect(rowsOf("에이전트별")).toEqual([
      ["backend-fixer성과 52 · 성과당 $5.54", "52", "121", "$288.10", "$5.54"],
      ["에이전트 없음성과 0", "0", "93", "$124.20", "—"],
    ]);
    expect(rowsOf("최근 성과")).toEqual([
      [
        "5분 전확인 필요 · 결제 실패 시 주문이 두 번 생긴다",
        "backend-fixer",
        "결제 실패 시 주문이 두 번 생긴다",
        "설계 문서 작성",
        "Luna",
        "확인 필요",
        "out/payment-retry.md",
      ],
      [
        "7분 전집계됨 · 결제 실패 시 주문이 두 번 생긴다",
        "backend-fixer",
        "결제 실패 시 주문이 두 번 생긴다",
        "머지된 PR",
        "바로 인정",
        "집계됨",
        "acme/shop#412",
      ],
      [
        "어제 14:00거절됨 · 볼 수 없는 세션",
        "backend-fixer",
        "볼 수 없는 세션",
        "설계 문서 작성",
        "Luna",
        "거절됨",
        "볼 수 없는 세션",
      ],
      [
        "어제 13:00집계됨 · 볼 수 없는 세션",
        "backend-fixer",
        "볼 수 없는 세션",
        "머지된 PR",
        "바로 인정",
        "집계됨",
        "acme/shop#409",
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
      ["wait", "확인 필요"],
      ["wait", "확인 필요"],
      ["done", "집계됨"],
      ["done", "집계됨"],
      ["idle", "거절됨"],
      ["idle", "거절됨"],
      ["done", "집계됨"],
      ["done", "집계됨"],
    ]);
    expect(recent.querySelectorAll("tbody [data-slot=badge]")).toHaveLength(4);
    expect(
      [...recent.querySelectorAll("tbody [data-slot=badge]")].map(
        (tag) => tag.textContent,
      ),
    ).toEqual(["Luna", "바로 인정", "Luna", "바로 인정"]);
    expect(
      within(recent)
        .getAllByRole("columnheader")
        .map((head) => head.getAttribute("data-ratio")),
    ).toEqual(["0", null, "3", null, "0", "0", "2"]);
    for (const name of ["규칙별", "에이전트별", "최근 성과"])
      expect(
        (screen.getAllByRole("region", { name }).at(-1) as HTMLElement)
          .querySelector("table")
          ?.hasAttribute("data-stack"),
      ).toBe(true);
    // How many wait for review, beside the recent list's title.
    const waiting = screen
      .getAllByRole("region", { name: "최근 성과" })[0]
      ?.querySelector("[data-slot=item-count]");
    expect(waiting?.textContent).toBe("3");
    expect(waiting?.getAttribute("data-tone")).toBe("attention");
    expect(screen.getByText("확인 필요 3건").className).toContain("sr-only");
    // A hidden row's pull request opens on GitHub; its session is not named.
    expect(
      screen.getByRole("link", { name: "acme/shop#409" }).getAttribute("href"),
    ).toBe("https://github.com/acme/shop/pull/409");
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
      screen.getByRole("link", { name: /acme\/shop#412/ }).getAttribute("href"),
    ).toBe("https://github.com/acme/shop/pull/412");
    expect(screen.getByText("out/payment-retry.md").closest("a") === null).toBe(
      true,
    );
    expect(
      screen
        .getAllByRole("link", { name: "결제 실패 시 주문이 두 번 생긴다" })[0]
        ?.getAttribute("href"),
    ).toBe(`/sessions/${SESSION}?tab=outputs`);
    expect(
      screen.getByText(
        "확인 필요 성과는 어드민과 그 에이전트의 관리자가 확인합니다.",
      ),
    ).toBeTruthy();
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
    expect(screen.queryByRole("combobox", { name: "성과 type" })).toBeNull();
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
  });

  test("확인 필요가 0이면 최근 성과 제목 옆에 개수가 없다", async () => {
    setSystemTime(NOW);
    renderAt("/achievements", {
      "GET /v1/auth/me": () => json(200, me()),
      ...routes,
      "GET /v1/usage/achievements": () =>
        json(200, { ...FIGURES, needs_review_count: 0 }),
    });
    await screen.findByText("확인 대기 0 · 거절 2");
    expect(
      screen
        .getAllByRole("region", { name: "최근 성과" })[0]
        ?.querySelector("[data-slot=item-count]"),
    ).toBeNull();
    expect(screen.queryByText("확인 필요 0건")).toBeNull();
  });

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
    expect(notes[0]?.parentElement?.textContent).toStartWith("세션 214개");
    expect(notes[1]?.parentElement?.textContent).toStartWith(
      "판정 비용 포함해도",
    );
  });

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
    expectDash("ko", "성과당 비용", "판정 비용 포함해도", "에이전트별"));

  test("en: 세션이 0개이고 미리보기 지출뿐이면 성과당 비용은 '—'이다", () =>
    expectDash(
      "en",
      "Cost per achievement",
      "with judging cost included",
      "By agent",
    ));

  test("ja: 세션이 0개이고 미리보기 지출뿐이면 성과당 비용은 '—'이다", () =>
    expectDash(
      "ja",
      "成果あたりの費用",
      "判定費用を含めても",
      "エージェント別",
    ));

  // The recent rows as a newer api sends them: the visible pull request with
  // its merge's files, the hidden one a merge of no files, the rest null.
  const withFileChanges = {
    ...FIGURES,
    recent: FIGURES.recent.map((row, index) =>
      index === 1
        ? {
            ...row,
            file_changes: { added: 12, modified: 1_030, removed: 4 },
          }
        : index === 3
          ? {
              ...row,
              evidence_kind: "github_pull_request",
              file_changes: { added: 0, modified: 0, removed: 0 },
            }
          : { ...row, file_changes: null },
    ),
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

  test("ko: 최근 성과의 PR 줄 근거 뒤 같은 줄에 파일 변경 수, 볼 수 없는 세션 줄에도 수만, 0은 0, 기록 없으면 없다", async () => {
    expect(await evidenceCells("ko", "최근 성과")).toEqual([
      "out/payment-retry.md",
      "acme/shop#412 · 파일 추가 12 · 수정 1,030 · 삭제 4",
      "볼 수 없는 세션",
      "acme/shop#409 · 파일 추가 0 · 수정 0 · 삭제 0",
    ]);
    // The counts sit beside the link, not in its name.
    expect(
      screen.getByRole("link", { name: "acme/shop#409" }).getAttribute("href"),
    ).toBe("https://github.com/acme/shop/pull/409");
  });

  test("en: 최근 성과의 PR 줄 근거 아래 파일 변경 수", async () => {
    expect((await evidenceCells("en", "Recent achievements"))[1]).toBe(
      "acme/shop#412 · Files added 12 · modified 1,030 · removed 4",
    );
  });

  test("ja: 최근 성과의 PR 줄 근거 아래 파일 변경 수", async () => {
    expect((await evidenceCells("ja", "最近の成果"))[1]).toBe(
      "acme/shop#412 · ファイル 追加 12・変更 1,030・削除 4",
    );
  });

  test("세션이 1개 있으면 성과당 비용은 금액이다", async () => {
    setSystemTime(NOW);
    renderAt("/achievements", {
      "GET /v1/auth/me": () => json(200, me()),
      ...routes,
      "GET /v1/usage/achievements": () => json(200, previewOnly(1)),
    });
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "성과당 비용$12.00판정 비용 포함해도 $12.00",
      ),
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
