import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import {
  setupDom,
  setupUser,
  setViewport,
} from "@werft-ai/ui/test-support/dom";
import type { ComponentProps, ReactNode } from "react";

const { render, waitFor } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../../provider.tsx");
const { Findings } = await import("./findings.tsx");
const { ToolCalls } = await import("./tool-calls.tsx");
const { ToolTable } = await import("./tool-table.tsx");
const { ToolDetail } = await import("./tool-detail.tsx");
const { ToolsSummary } = await import("./tools-summary.tsx");
const { findTools, sortTools, TOOL_SEARCH_DEBOUNCE_MS, ToolsFilter } =
  await import("./tools-filter.tsx");
const { InstallationLimits } = await import("./installation-limits.tsx");
const { OperationsHead } = await import("./operations-head.tsx");
const { UsageFilters } = await import("./usage-filters.tsx");
const { UsageCostTable } = await import("./usage-cost-table.tsx");
const { UsageInitiatorSplit } = await import("./usage-initiator-split.tsx");
const { UsageOutcomes } = await import("./usage-outcomes.tsx");
const { UsageBasis, UsageReadAt } = await import("./usage-basis.tsx");
const { UsageTokenMix } = await import("./usage-token-mix.tsx");
const { OPERATIONS_MESSAGES, costWithUnknownPrice } = await import(
  "./messages.ts"
);

const TOOLS = [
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
];

function withPlatform(node: ReactNode, locale: "ko" | "en" | "ja" = "ko") {
  return render(
    <WerftProvider
      client={{} as ApiClient}
      locale={locale}
      renderLink={({ to, id, children, className }) => (
        <a href={`/${to}/${id}`} className={className}>
          {children}
        </a>
      )}
    >
      {node}
    </WerftProvider>,
  );
}

function table(
  props: Partial<ComponentProps<typeof ToolTable>> &
    Pick<ComponentProps<typeof ToolTable>, "tools">,
) {
  return (
    <ToolTable
      sort="calls"
      onOpen={() => {}}
      describe={() => undefined}
      filter={null}
      searched={false}
      {...props}
    />
  );
}

describe("ToolTable", () => {
  test("a row holds the tool's calls, failures and durations, and its name opens it from the keyboard", async () => {
    const opened: string[] = [];
    const { getAllByRole, getByRole } = withPlatform(
      table({
        tools: TOOLS,
        onOpen: (name) => opened.push(name),
        describe: (name) => (name === "Bash" ? "셸 명령" : undefined),
      }),
    );
    expect(
      getAllByRole("columnheader").map((head) => head.textContent),
    ).toEqual([
      "도구",
      "호출",
      "실패",
      "실패율",
      "중앙값",
      "최대",
      "합친 시간",
      "소개",
    ]);
    const cells = getAllByRole("row")[1]?.querySelectorAll("td");
    expect([...(cells ?? [])].slice(1).map((cell) => cell.textContent)).toEqual(
      ["1,840", "21", "1.1%", "3.1초", "4분", "3시간 42분", "셸 명령"],
    );
    const user = await setupUser();
    getByRole("button", { name: "Edit" }).focus();
    await user.keyboard("{Enter}");
    expect(opened).toEqual(["Edit"]);
  });

  test.each([
    ["calls", "호출 1,840 · 실패율 1.1% · 중앙값 3.1초"],
    ["failed", "실패율 1.1% · 실패 21 · 호출 1,840"],
    ["time", "합친 시간 3시간 42분 · 호출 1,840 · 실패율 1.1%"],
    ["slow", "중앙값 3.1초 · 호출 1,840 · 실패율 1.1%"],
  ] as const)(
    "sorted by %s, a phone's line under the name begins with that figure",
    (sort, line) => {
      const { container } = withPlatform(table({ tools: TOOLS, sort }));
      expect(
        container.querySelector("[data-slot=table-summary]")?.textContent,
      ).toBe(line);
    },
  );

  test("no match for a search is not said as no tool called in the period", () => {
    const empty = "이 기간에 불린 도구가 없습니다.";
    const searched = withPlatform(table({ tools: [], searched: true }));
    expect(searched.getByText("조건에 맞는 도구가 없습니다.")).toBeTruthy();
    expect(searched.queryByText(empty)).toBeNull();
    searched.unmount();
    expect(withPlatform(table({ tools: [] })).getByText(empty)).toBeTruthy();
  });

  test("while it is read the table is busy and claims nothing, and a failure takes the rows' place", () => {
    const loading = withPlatform(table({ tools: undefined }));
    expect(loading.getByRole("table").getAttribute("aria-busy")).toBe("true");
    expect(loading.queryByText("이 기간에 불린 도구가 없습니다.")).toBeNull();
    loading.unmount();
    const failed = withPlatform(
      table({ tools: undefined, error: <p>읽지 못했습니다</p> }),
    );
    expect(failed.getByText("읽지 못했습니다")).toBeTruthy();
    expect(failed.queryByRole("table")).toBeNull();
  });
});

describe("Findings", () => {
  const cards = (container: HTMLElement) =>
    [...container.querySelectorAll("[data-slot=stat-card]")].map((card) =>
      [...card.children].map((line) => line.textContent),
    );
  const RARE = {
    calls: 2,
    failed: 2,
    total_ms: 18_900_000,
    median_ms: 13_100,
    max_ms: 14_000,
  };

  test("a card names the tool and the figure it stood out for, read from its listed row first", () => {
    const { container } = withPlatform(
      <Findings
        data={{
          tools: TOOLS,
          findings: [
            { kind: "slowest", name: "WebFetch" },
            { kind: "most_time", name: "Bash" },
            { kind: "fails_often", name: "Edit", figures: RARE },
          ],
        }}
      />,
    );
    expect(cards(container)).toEqual([
      ["시간을 가장 많이 쓴 도구", "Bash", "합친 시간 3시간 42분"],
      ["자주 실패하는 도구", "Edit", "실패율 1.7%"],
      ["가장 느린 도구", "WebFetch", "중앙값 12.4초"],
    ]);
  });

  test("a tool past the listed ones reads its own figures; without them, or with no finding, the card says none", () => {
    const { container } = withPlatform(
      <Findings
        data={{
          tools: TOOLS,
          findings: [
            { kind: "most_time", name: "mcp__rare__crawl", figures: RARE },
            { kind: "slowest", name: "Gone" },
          ],
        }}
      />,
    );
    expect(cards(container).map((card) => card.slice(0, 3))).toEqual([
      ["시간을 가장 많이 쓴 도구", "mcp__rare__crawl", "합친 시간 5시간 15분"],
      ["자주 실패하는 도구", "없음", ""],
      ["가장 느린 도구", "없음", ""],
    ]);
  });

  test("while it is read no card says none", () => {
    const { container } = withPlatform(<Findings data={undefined} />);
    expect(cards(container)).toHaveLength(3);
    expect(container.textContent).not.toContain("없음");
  });
});

describe("ToolDetail", () => {
  const [BASH] = TOOLS;
  if (BASH === undefined) throw new Error("no tool");
  const detail = (props: Partial<ComponentProps<typeof ToolDetail>> = {}) => (
    <ToolDetail
      tool={BASH}
      perDay={undefined}
      calls={undefined}
      callPick="failed"
      onCallPickChange={() => {}}
      callSort="recent"
      onCallSortChange={() => {}}
      {...props}
    />
  );
  const figures = (container: HTMLElement) =>
    [...container.querySelectorAll("dt")].map((term) => [
      term.textContent,
      term.nextElementSibling?.textContent,
    ]);

  test("shows the row's figures and the last 14 days of its calls", () => {
    const { container, getByRole } = withPlatform(
      detail({
        perDay: Array.from({ length: 20 }, (_, i) => ({
          date: `2026-10-${String(5 + i).padStart(2, "0")}`,
          calls: i,
        })),
        calls: [],
      }),
    );
    expect(figures(container)).toEqual([
      ["호출", "1,840번"],
      ["실패", "21번 (1.1%)"],
      ["중앙값", "3.1초"],
      ["최대", "4분"],
      ["합친 시간", "3시간 42분"],
    ]);
    expect(getByRole("img").getAttribute("aria-label")).toBe(
      "Bash 일자별 호출, 최근 14일, 합계 175번, 가장 많은 날 10/24 19번",
    );
  });

  test("durations under a minute are seconds, never 0 minutes", () => {
    const { container } = withPlatform(
      detail({
        tool: { ...BASH, total_ms: 1700, median_ms: 1700, max_ms: 1700 },
      }),
    );
    expect(figures(container).slice(2)).toEqual([
      ["중앙값", "1.7초"],
      ["최대", "1.7초"],
      ["합친 시간", "1.7초"],
    ]);
  });

  test("which calls and their order are asked for with the two switches", async () => {
    const asked: string[] = [];
    const { getByRole } = withPlatform(
      detail({
        calls: [],
        onCallPickChange: (pick) => asked.push(pick),
        onCallSortChange: (sort) => asked.push(sort),
      }),
    );
    const user = await setupUser();
    await user.click(getByRole("button", { name: "전체" }));
    await user.click(getByRole("button", { name: "느린 순" }));
    expect(asked).toEqual(["all", "slowest"]);
  });

  test("none of the failed calls is not said as no call at all", () => {
    const failed = withPlatform(detail({ calls: [] }));
    expect(
      failed.getByText("이 기간에 볼 수 있는 실패한 호출이 없습니다."),
    ).toBeTruthy();
    failed.unmount();
    expect(
      withPlatform(detail({ calls: [], callPick: "all" })).getByText(
        "이 기간에 볼 수 있는 호출이 없습니다.",
      ),
    ).toBeTruthy();
  });

  test("a failed read takes the chart's and the calls' place and leaves the figures", () => {
    const { container, getByText, queryByRole } = withPlatform(
      detail({ error: <p>읽지 못했습니다</p> }),
    );
    expect(getByText("읽지 못했습니다")).toBeTruthy();
    expect(queryByRole("heading")).toBeNull();
    expect(figures(container)).toHaveLength(5);
  });

  test("a chart of days without a call draws bars of 0, not of no height", () => {
    const { container } = withPlatform(
      detail({
        perDay: Array.from({ length: 14 }, (_, i) => ({
          date: `2026-10-${String(10 + i).padStart(2, "0")}`,
          calls: 0,
        })),
      }),
    );
    const heights = [
      ...container.querySelectorAll<HTMLElement>("[role=img] > span > span"),
    ].map((bar) => bar.style.height);
    expect(heights).toEqual(Array(14).fill("0.0%"));
  });
});

describe("ToolsSummary", () => {
  test("실패 수는 실패가 있을 때만 위험 색이고, 0번이면 다른 숫자처럼 굵게만 보인다", () => {
    const summary = (tools: typeof TOOLS) =>
      withPlatform(
        <ToolsSummary tools={tools} period="최근 30일" />,
      ).container.querySelector("[data-slot=tools-summary]");
    expect(
      summary(TOOLS)?.querySelector("[class*=tone-danger]")?.textContent,
    ).toBe("34번 실패");
    const clean = summary(TOOLS.map((tool) => ({ ...tool, failed: 0 })));
    expect(clean?.querySelector("[class*=tone-danger]")).toBeNull();
    expect(
      [...(clean?.querySelectorAll("[data-slot=text]") ?? [])].map(
        (part) => part.textContent,
      ),
    ).toContain("0번 실패");
  });
});

describe("tools sort and search", () => {
  test("정렬은 그 값이 큰 순이고 같으면 API 순서를 지킨다; 검색은 대소문자를 가리지 않는다", () => {
    const names = (tools: readonly { name: string }[]) =>
      tools.map((t) => t.name);
    expect(names(sortTools(TOOLS, "calls"))).toEqual([
      "Bash",
      "Edit",
      "WebFetch",
    ]);
    expect(names(sortTools(TOOLS, "time"))).toEqual([
      "Bash",
      "WebFetch",
      "Edit",
    ]);
    expect(names(sortTools(TOOLS, "slow"))).toEqual([
      "WebFetch",
      "Bash",
      "Edit",
    ]);
    // By rate: Edit fails less often than Bash in all, and more per call.
    expect(names(sortTools(TOOLS, "failed"))).toEqual([
      "Edit",
      "Bash",
      "WebFetch",
    ]);
    expect(names(findTools(TOOLS, " web "))).toEqual(["WebFetch"]);
    expect(names(findTools(TOOLS, ""))).toEqual(names(TOOLS));
  });

  test("검색어는 입력이 멈춘 뒤 한 번만 알린다", async () => {
    const seen: string[] = [];
    const { getByRole } = withPlatform(
      <ToolsFilter
        sort="calls"
        onSortChange={() => {}}
        onQueryChange={(query) => seen.push(query)}
      />,
    );
    const user = await setupUser();
    await user.type(
      getByRole("searchbox", { name: "도구 이름으로 찾기" }),
      "bash",
    );
    expect(seen).toEqual([]);
    await new Promise((resolve) =>
      setTimeout(resolve, TOOL_SEARCH_DEBOUNCE_MS + 50),
    );
    expect(seen).toEqual(["bash"]);
  });
});

describe("ToolCalls loading", () => {
  test("읽는 중에는 loadingRows만큼 숨긴 자리표시 행을 두고 상태 알림은 내지 않는다", () => {
    const { container, queryAllByRole } = withPlatform(
      <ToolCalls calls={undefined} loadingRows={5} />,
    );
    expect(container.querySelectorAll("li")).toHaveLength(5);
    expect(queryAllByRole("listitem")).toHaveLength(0);
    expect(queryAllByRole("status")).toHaveLength(0);
  });
});

describe("ToolCalls", () => {
  test("세션마다 링크가 있고, 결과 모름은 성공으로 그리지 않는다", () => {
    const { getAllByRole, queryAllByRole } = withPlatform(
      <ToolCalls
        calls={[
          {
            occurred_at: "2026-10-24T12:39:10Z",
            agent: "리뷰 봇",
            session_id: "ses_05",
            title: "PR #813 리뷰",
            duration_ms: null,
            outcome: "unknown",
          },
          {
            occurred_at: "2026-10-24T12:36:41Z",
            agent: "배포 도우미",
            session_id: "ses_07",
            title: null,
            duration_ms: 41200,
            outcome: "ok",
          },
          {
            occurred_at: "2026-10-24T12:31:02Z",
            agent: null,
            session_id: "ses_06",
            title: "릴리스 노트 초안",
            duration_ms: 3400,
            outcome: "failed",
          },
        ]}
      />,
    );
    expect(queryAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/session/ses_05",
      "/session/ses_07",
      "/session/ses_06",
    ]);
    const rows = getAllByRole("listitem").map((item) =>
      [...item.children].slice(1).map((part) => part.textContent),
    );
    expect(rows).toEqual([
      ["—", "결과 모름"],
      ["41.2초", "완료"],
      ["3.4초", "실패"],
    ]);
  });
});

const LIMITS = {
  scope: "installation" as const,
  refreshed_at: "2026-10-24T12:40:00Z",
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
      accounted_content: ["input_messages" as const],
      updated_at: "2026-10-24T12:31:00Z",
    },
    outputs: {
      used_bytes: 536870912,
      updated_at: "2026-10-24T12:35:00Z",
      complete: true,
    },
    archived_events: { used_bytes: 0, updated_at: null },
  },
};

describe("InstallationLimits", () => {
  // null means no token limit: every gate skips the token check
  // (budgetExceeded), and the settings screen saves it as 0, "no limit".
  test("한도 행마다 현재·한도를 쓰고, 토큰 한도가 null이면 성과물 저장처럼 '한도 없음'이다", () => {
    const { getByRole } = withPlatform(
      <InstallationLimits limits={LIMITS} timeZone="Asia/Seoul" />,
    );
    const rows = [
      ...getByRole("table", { name: "한도" }).querySelectorAll("tr"),
    ]
      .slice(1)
      .map((row) =>
        [...row.querySelectorAll("td")]
          .slice(0, 3)
          .map((cell) => cell.textContent),
      );
    expect(rows).toEqual([
      ["동시 실행 슬롯", "7 / 10", "10"],
      ["입력 보관", "2 GB", "10 GB"],
      ["성과물 저장", "512 MB", "한도 없음"],
      ["세션 비용", "세션마다 셉니다", "$25.00"],
      ["세션 토큰", "세션마다 셉니다", "한도 없음"],
      ["턴 시간", "세션마다 셉니다", "1시간 0분"],
    ]);
    expect(document.body.textContent).toContain(
      "설치 전체에 적용됩니다 · 오후 9:40 기준",
    );
  });

  test("성과물 행은 받은 그대로 설명하고, 빠진 checkpoint가 있으면 값을 하한으로 쓰고 적게 셀 수 있다고 쓴다", () => {
    // Item, current and note of the storage and outputs rows.
    const rows = (limits: typeof LIMITS) => {
      const { getByRole, unmount } = withPlatform(
        <InstallationLimits limits={limits} timeZone="Asia/Seoul" />,
      );
      const cells = [
        ...getByRole("table", { name: "한도" }).querySelectorAll("tr"),
      ]
        .slice(2, 4)
        .map((row) =>
          [...row.querySelectorAll("td")]
            .filter((_, i) => i !== 2)
            .map((cell) => cell.textContent),
        );
      unmount();
      return cells;
    };
    expect(rows(LIMITS)).toEqual([
      [
        "입력 보관",
        "2 GB",
        "세션에 보낸 입력 메시지만 셉니다. 성과물은 따로 셉니다",
      ],
      [
        "성과물 저장",
        "512 MB",
        "세션 성과물이 차지한 용량. 보여 주기만 하고 막지 않습니다",
      ],
    ]);
    // The current cell stays on narrow screens, where the note column hides.
    expect(
      rows({
        ...LIMITS,
        usage: {
          ...LIMITS.usage,
          outputs: { ...LIMITS.usage.outputs, complete: false },
        },
      })[1],
    ).toEqual([
      "성과물 저장",
      "512 MB 이상",
      "성과물을 세기 전 체크포인트가 남아 있어 실제보다 적을 수 있습니다",
    ]);
  });

  test("읽는 동안 meter 없이 한 번만 알린다", () => {
    const { queryAllByRole, getAllByRole } = withPlatform(
      <InstallationLimits limits={undefined} />,
    );
    expect(queryAllByRole("meter")).toHaveLength(0);
    expect(getAllByRole("status").map((s) => s.textContent)).toEqual([
      "한도를 읽는 중",
    ]);
  });

  const MEMBER_LIMITS = {
    scope: "me" as const,
    refreshed_at: "2026-10-24T12:40:00Z",
    limits: {
      max_turn_seconds: 3600,
      session_cost_limit_usd: "25.00",
      session_token_limit: 2_000_000,
    },
  };
  const tableRows = (getByRole: (role: string, o: object) => HTMLElement) =>
    [...getByRole("table", { name: "한도" }).querySelectorAll("tr")]
      .slice(1)
      .map((row) =>
        [...row.querySelectorAll("td")].map((cell) => cell.textContent),
      );
  // The "—" is hidden from screen readers, which read the words after it.
  const STATIC_MEMBER_ROWS = [
    [
      "구성원당 동시 실행 슬롯",
      "—제공 안 됨",
      "설정 안 됨",
      "구성원별 상한은 없습니다. 설치 전체의 슬롯을 함께 씁니다",
    ],
    [
      "구성원당 성과물 저장",
      "미계측",
      "한도 없음",
      "구성원별 성과물 용량은 세지 않습니다",
    ],
  ];

  test('scope="me": 세션 한도 4개와 값을 만들지 않는 정적 행만 보이고 설치 전체 용량은 없다', () => {
    const { getByRole, queryAllByRole, queryByText } = withPlatform(
      <InstallationLimits
        scope="me"
        limits={MEMBER_LIMITS}
        timeZone="Asia/Seoul"
      />,
    );
    expect(tableRows(getByRole).map((row) => row.slice(0, 3))).toEqual([
      ...STATIC_MEMBER_ROWS.map((row) => row.slice(0, 3)),
      ["세션 비용", "세션마다 셉니다", "$25.00"],
      ["세션 토큰", "세션마다 셉니다", "2,000,000"],
      ["턴 시간", "세션마다 셉니다", "1시간 0분"],
    ]);
    expect(tableRows(getByRole).slice(0, STATIC_MEMBER_ROWS.length)).toEqual(
      STATIC_MEMBER_ROWS,
    );
    expect(
      [
        ...getByRole("table", { name: "한도" }).querySelectorAll(
          '[aria-hidden="true"]',
        ),
      ]
        .filter((el) => el.textContent === "—")
        .map((el) => el.nextElementSibling?.className),
    ).toEqual(["sr-only"]);
    expect(queryByText("실행 용량") === null).toBe(true);
    expect(queryAllByRole("meter")).toHaveLength(0);
    expect(document.body.textContent).toContain(
      "내 세션에 적용됩니다 · 오후 9:40 기준",
    );
    expect(document.body.textContent).not.toContain("/");
  });

  test('scope="me": 읽는 동안에도 정적 행은 보이고 받을 값 칸만 skeleton이다', () => {
    const { getByRole, getAllByRole } = withPlatform(
      <InstallationLimits scope="me" limits={undefined} />,
    );
    expect(tableRows(getByRole).slice(0, STATIC_MEMBER_ROWS.length)).toEqual(
      STATIC_MEMBER_ROWS,
    );
    // The value cell holds a decorative skeleton and no value yet; the one
    // status below is what a screen reader hears.
    const pending = [
      ...getByRole("table", { name: "한도" }).querySelectorAll("tr"),
    ]
      .slice(1 + STATIC_MEMBER_ROWS.length)
      .map((row) => {
        const cells = row.querySelectorAll("td");
        return [
          cells[1]?.textContent,
          cells[2]?.querySelector(".werft-skeleton") !== null,
          cells[2]?.textContent,
        ];
      });
    expect(pending).toEqual([
      ["세션마다 셉니다", true, ""],
      ["세션마다 셉니다", true, ""],
      ["세션마다 셉니다", true, ""],
    ]);
    expect(getAllByRole("status").map((s) => s.textContent)).toEqual([
      "한도를 읽는 중",
    ]);
  });

  test('scope="me": 읽기 실패는 받은 오류 하나만 한도 제목 아래에 보인다', () => {
    const { queryByRole, getByText } = withPlatform(
      <InstallationLimits
        scope="me"
        limits={undefined}
        error={<p>읽지 못했습니다</p>}
      />,
    );
    expect(getByText("읽지 못했습니다")).toBeTruthy();
    expect(queryByRole("table") === null).toBe(true);
    expect(queryByRole("heading", { name: "한도" }) === null).toBe(false);
  });
});

describe("UsageFilters", () => {
  test("scope가 없으면 범위 선택이 없고, 기간을 누르면 그 일수를 알린다", async () => {
    const user = await setupUser();
    const picked: number[] = [];
    const { getByRole, queryByRole } = withPlatform(
      <UsageFilters days={30} onDaysChange={(days) => picked.push(days)} />,
    );
    expect(queryByRole("group", { name: "집계 범위" })).toBeNull();
    expect(queryByRole("button", { name: "설치 전체" })).toBeNull();
    await user.click(getByRole("button", { name: "90일" }));
    expect(picked).toEqual([90]);
  });

  test("scope가 있으면 내 사용량·설치 전체를 고른다", async () => {
    const user = await setupUser();
    const picked: string[] = [];
    const { getByRole } = withPlatform(
      <UsageFilters
        scope="me"
        onScopeChange={(scope) => picked.push(scope)}
        days={30}
        onDaysChange={() => {}}
      />,
    );
    await user.click(getByRole("button", { name: "설치 전체" }));
    expect(picked).toEqual(["installation"]);
  });

  test("범위와 기간 전환 단추는 둘 다 시안 seg-sm(size=sm)이다", () => {
    const { getByRole } = withPlatform(
      <UsageFilters
        scope="me"
        onScopeChange={() => {}}
        days={30}
        onDaysChange={() => {}}
      />,
    );
    for (const name of ["내 사용량", "설치 전체", "7일", "30일", "90일"]) {
      const item = getByRole("button", { name }).className.split(" ");
      for (const sm of ["h-6", "px-2", "text-caption"]) {
        expect(item).toContain(sm);
      }
    }
  });
});

describe("UsageCostTable", () => {
  test("단가 미상 호출만 있는 행은 금액 미상, 섞인 행은 금액과 + 단가 미상 N건, 단가를 아는 행은 그대로 쓴다", () => {
    const figures = {
      session_count: 1,
      input_tokens: 45,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      token_count: 45,
    };
    const table = withPlatform(
      <UsageCostTable
        label="모델별"
        head="모델"
        by="model"
        rows={[
          { key: "m1", label: "m1", ...figures, cost_usd: "3.00" },
          {
            key: "m2",
            label: "m2",
            ...figures,
            cost_usd: "1.50",
            unknown_price: { call_count: 3, token_count: 20 },
          },
          {
            key: "m3",
            label: "verify-unpriced-model",
            ...figures,
            cost_usd: null,
            unknown_price: { call_count: 2, token_count: 45 },
          },
        ]}
      />,
    );
    const cells = (i: number) =>
      [
        ...(table
          .getAllByRole("row")
          [i]?.querySelectorAll<HTMLElement>("[role=cell]") ?? []),
      ].at(-1)?.textContent;
    expect(cells(1)).toBe("$3.00");
    expect(cells(2)).toBe("$1.50+ 단가 미상 3건");
    expect(cells(3)).toBe("금액 미상단가 미상 2건");
    expect(document.body.textContent).not.toContain("$0.00");
  });

  test("단가 미상 줄은 건수부터 줄 끝까지 한 덩어리(inline-block)로 렌더된다", () => {
    const figures = {
      session_count: 1,
      input_tokens: 45,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      token_count: 45,
    };
    const table = withPlatform(
      <UsageCostTable
        label="모델별"
        head="모델"
        by="model"
        rows={[
          {
            key: "m2",
            label: "m2",
            ...figures,
            cost_usd: "1.50",
            unknown_price: { call_count: 3, token_count: 20 },
          },
          {
            key: "m3",
            label: "m3",
            ...figures,
            cost_usd: null,
            unknown_price: { call_count: 2, token_count: 45 },
          },
        ]}
      />,
    );
    // Each row's cost cell, not the whole table: other inline blocks may come.
    const costCell = (i: number) =>
      [
        ...(table
          .getAllByRole("row")
          [i]?.querySelectorAll<HTMLElement>("[role=cell]") ?? []),
      ].at(-1);
    for (const [i, kept, line] of [
      [1, "3건", "+ 단가 미상 3건"],
      [2, "2건", "단가 미상 2건"],
    ] as const) {
      const block = costCell(i)?.querySelector("span.inline-block");
      expect(block?.textContent).toBe(kept);
      expect(block?.parentElement?.textContent).toBe(line);
    }
  });

  const row = (key: string | null, label: string | null, cost: string) => ({
    key,
    label,
    session_count: 4,
    input_tokens: 100,
    output_tokens: 50,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    token_count: 150,
    cost_usd: cost,
  });

  test("이름 없는 행은 에이전트 없음·호출 기록이 없는 비용으로 쓴다", () => {
    const agents = withPlatform(
      <UsageCostTable
        label="에이전트별"
        head="에이전트"
        by="agent"
        rows={[row("a1", "triage", "3.00"), row(null, null, "1.00")]}
      />,
    );
    expect(agents.getByText("에이전트 없음")).toBeTruthy();
    expect(agents.getByText("$3.00")).toBeTruthy();
    agents.unmount();
    const models = withPlatform(
      <UsageCostTable
        label="모델별"
        head="모델"
        by="model"
        rows={[row(null, null, "1.00")]}
      />,
    );
    expect(models.getByText("호출 기록이 없는 비용")).toBeTruthy();
  });

  test("세션·토큰·비용은 머리글과 셀이 함께 끝에 붙고 자릿수 폭이 같은 숫자로 쓴다", () => {
    for (const by of ["agent", "model"] as const) {
      const table = withPlatform(
        <UsageCostTable
          label="비용"
          head="이름"
          by={by}
          rows={[row("a1", "triage", "3.00")]}
        />,
      );
      const align = (element: HTMLElement) => [
        element.dataset.align,
        element.classList.contains("justify-end"),
        element.classList.contains("tabular-nums"),
      ];
      const heads = table.getAllByRole("columnheader");
      expect(heads.length).toBeGreaterThan(2);
      expect(heads.map(align)).toEqual(
        heads.map((_, i) =>
          i === 0 ? ["start", false, false] : ["end", true, true],
        ),
      );
      const cells = [
        ...(table
          .getAllByRole("row")[1]
          ?.querySelectorAll<HTMLElement>("[role=cell]") ?? []),
      ];
      expect(cells.map(align)).toEqual(heads.map(align));
      table.unmount();
    }
  });

  test("conversation이면 비용에 대화가 들고, 대화 열은 그 가운데 대화 비용과 판단 비용만 쓴다", () => {
    const talk = (other: string) => ({
      call_count: 3,
      cost_usd: (0.07 + Number(other)).toFixed(6),
      cost_complete: true,
      by_class: {
        judgment_usd: "0.010000",
        turn_usd: "0.050000",
        summary_usd: "0.010000",
        other_usd: other,
      },
      by_requester: {
        person_usd: (0.06 + Number(other)).toFixed(6),
        agent_usd: "0.010000",
      },
    });
    const table = withPlatform(
      <UsageCostTable
        label="에이전트별"
        head="에이전트"
        by="agent"
        conversation
        rows={[
          { ...row("a1", "triage", "3.00"), conversation: talk("0.020000") },
          { ...row("a2", "docs", "1.00"), conversation: talk("0") },
          {
            ...row("a3", "quiet", "0.50"),
            conversation: { ...talk("0"), call_count: 0, cost_usd: "0" },
          },
        ]}
      />,
    );
    expect(
      table.getAllByRole("columnheader").map((h) => h.textContent),
    ).toEqual(["에이전트", "세션", "토큰", "그 가운데 대화", "비용"]);
    const cells = (i: number) =>
      [
        ...(table
          .getAllByRole("row")
          [i]?.querySelectorAll<HTMLElement>("[role=cell]") ?? []),
      ].map((cell) => cell.textContent);
    expect(cells(1)[3]).toBe("$0.09판단 $0.01");
    expect(cells(2)[3]).toBe("$0.07판단 $0.01");
    expect(cells(3)[3]).toBe("$0.00");
    expect([1, 2, 3].map((i) => cells(i)[4])).toEqual([
      "$3.09",
      "$1.07",
      "$0.50",
    ]);
    table.unmount();
    const plain = withPlatform(
      <UsageCostTable
        label="에이전트별"
        head="에이전트"
        by="agent"
        rows={[{ ...row("a1", "triage", "3.00"), conversation: talk("0") }]}
      />,
    );
    expect(plain.queryByText("그 가운데 대화")).toBeNull();
    // A table that does not say so counts the sessions alone.
    expect(plain.getByText("$3.00")).toBeTruthy();
    plain.unmount();
    // Sessions of unknown price have no amount until a conversation has one.
    const unpriced = {
      ...row("a1", "triage", "0"),
      cost_usd: null,
      unknown_price: { call_count: 2, token_count: 45 },
    };
    const mixed = withPlatform(
      <UsageCostTable
        label="에이전트별"
        head="에이전트"
        by="agent"
        conversation
        rows={[
          { ...unpriced, conversation: talk("0") },
          { ...unpriced, key: "a2" },
        ]}
      />,
    );
    expect(mixed.getByText("+ 단가 미상", { exact: false })).toBeTruthy();
    expect(mixed.getAllByText("금액 미상")).toHaveLength(1);
    mixed.unmount();
    // The judgment line goes to the agent's M1 judgment records.
    const linked = withPlatform(
      <UsageCostTable
        label="에이전트별"
        head="에이전트"
        by="agent"
        conversation
        phone
        judgmentLink={(agentId, children) => (
          <a href={`/agents/${agentId}/slack#slack-judgments`}>{children}</a>
        )}
        rows={[{ ...row("a1", "triage", "3.00"), conversation: talk("0") }]}
      />,
    );
    // The column's line, and the phone line's, shown only below 460px.
    const links = linked.getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "판단 $0.01",
      "판단 $0.01",
    ]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/agents/a1/slack#slack-judgments",
      "/agents/a1/slack#slack-judgments",
    ]);
    expect(
      links.map((link) => link.closest(".hidden") !== null).sort(),
    ).toEqual([false, true]);
  });

  test("누가 시작했나(세션을 나누기 전 API): 사람·에이전트·작업 세션이 합계를 나누고, 사람 아래 사람별 줄을 둔다", () => {
    const totals = {
      session_count: 2,
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      token_count: 0,
      cost_usd: "0.400000",
      conversation: {
        call_count: 4,
        cost_usd: "0.600000",
        cost_complete: true,
        by_class: {
          judgment_usd: "0.100000",
          turn_usd: "0.500000",
          summary_usd: "0",
          other_usd: "0",
        },
        by_requester: { person_usd: "0.500000", agent_usd: "0.100000" },
      },
    };
    const person = (label: string | null, usd: string) => ({
      user_id: label ? crypto.randomUUID() : null,
      label,
      call_count: 1,
      cost_usd: usd,
      cost_complete: true,
    });
    const view = withPlatform(
      <UsageInitiatorSplit
        totals={totals}
        people={[person("Alice", "0.450000"), person(null, "0.050000")]}
        sessionsLink={(children) => <a href="/sessions">{children}</a>}
      />,
    );
    const cellsOf = (table: HTMLElement) =>
      [...table.querySelectorAll("[role=row]")].map((r) =>
        [...r.querySelectorAll("[role=cell]")].map((c) => c.textContent),
      );
    const rows = cellsOf(view.getByRole("table", { name: "누가 시작했나" }));
    expect(rows.map((cells) => [cells[0], cells[2], cells[3]])).toEqual([
      ["사람", "$0.50", "50%"],
      ["Alice", "$0.45", "45%"],
      ["사람 없는 key", "$0.05", "5%"],
      ["에이전트", "$0.10", "10%"],
      ["작업 세션", "$0.40", "40%"],
    ]);
    expect(view.getByText("세 칸을 더하면 이 기간의 비용입니다")).toBeTruthy();
    expect(view.queryByText("그 가운데 대화 호출, 사람별")).toBeNull();
    // The conversation kinds stand below in this form too.
    expect(
      cellsOf(view.getByRole("table", { name: "대화 호출 비용의 종류" })).map(
        (cells) => [cells[0], cells[2], cells[3]],
      ),
    ).toEqual([
      ["대화 턴", "$0.50", "83%"],
      ["끼어들지 판단", "$0.10", "17%"],
      ["채널 요약", "$0.00", "0%"],
    ]);
    expect(
      view.getByRole("link", { name: "작업 세션" }).getAttribute("href"),
    ).toBe("/sessions");
    view.unmount();
    // Without people the parts stand alone.
    const bare = withPlatform(<UsageInitiatorSplit totals={totals} />);
    expect(
      cellsOf(bare.getByRole("table", { name: "누가 시작했나" })),
    ).toHaveLength(3);
    bare.unmount();
    // Task sessions of calls of unknown price alone have no amount.
    const unpriced = withPlatform(
      <UsageInitiatorSplit
        totals={{
          ...totals,
          cost_usd: "0.000000",
          unknown_price: { call_count: 2, token_count: 45 },
        }}
      />,
    );
    const session = unpriced
      .getAllByRole("row")
      .map((r) =>
        [...r.querySelectorAll("[role=cell]")].map((c) => c.textContent),
      )
      .find((cells) => cells[0] === "작업 세션");
    expect(session?.[2]).toBe("금액 미상단가 미상 2건");
    unpriced.unmount();
    // A known amount with calls of unknown price says it is not all.
    const mixed = withPlatform(
      <UsageInitiatorSplit
        totals={{
          ...totals,
          unknown_price: { call_count: 2, token_count: 45 },
        }}
      />,
    );
    const mixedSession = mixed
      .getAllByRole("row")
      .map((r) =>
        [...r.querySelectorAll("[role=cell]")].map((c) => c.textContent),
      )
      .find((cells) => cells[0] === "작업 세션");
    expect(mixedSession?.[2]).toBe("$0.40+ 단가 미상 2건");
  });

  test("병합된 PR당 비용:병합된 PR 수와 하나당 비용은 API 값 그대로, 병합된 PR이 없으면 빈 상태다", () => {
    const outcomes = {
      scope: "installation" as const,
      period: {
        since: "2026-09-25T00:00:00.000Z",
        until: "2026-10-25T00:00:00.000Z",
      },
      refreshed_at: "2026-10-24T12:40:00.000Z",
      session_count: 12,
      cost_usd: "10.000000",
      cost_complete: true,
      token_count: 1000,
      sessions_with_pr: 4,
      sessions_with_merged_pr: 3,
      pr_count: 5,
      merged_pr_count: 3,
      closed_pr_count: 1,
      cost_of_merged_sessions_usd: "6.000000",
      // Not cost_usd / merged_pr_count: the screen shows the API's figure.
      cost_per_merged_pr_usd: "2.500000",
      conversation_cost_usd: "0.500000",
      conversation_cost_complete: true,
      merged_pr_file_changes: {
        added: 2,
        modified: 5,
        removed: 1,
        recorded_pr_count: 3,
      },
    };
    const rows = (view: ReturnType<typeof withPlatform>) =>
      view
        .getAllByRole("row")
        .map((r) =>
          [...r.querySelectorAll("[role=cell],[role=columnheader]")].map(
            (c) => c.textContent,
          ),
        );
    const view = withPlatform(<UsageOutcomes data={outcomes} />);
    expect(view.getByRole("table", { name: "병합된 PR당 비용" })).toBeTruthy();
    expect(rows(view)).toEqual([
      ["성과", "수", "하나당 비용"],
      ["병합된 PR파일 추가 2 · 수정 5 · 삭제 1", "3", "$2.50"],
    ]);
    expect(
      view.getByText(
        "나눈 비용은 작업 세션 12개 $10.00, 그 세션을 연 대화 $0.50입니다. 병합된 PR 수와 하나당 비용에는 미리보기 세션이 들어가고, 세션 수에는 들어가지 않습니다.",
      ),
    ).toBeTruthy();
    view.unmount();
    // A session whose cost is not reported yet makes the figure a floor.
    const partial = withPlatform(
      <UsageOutcomes data={{ ...outcomes, cost_complete: false }} />,
    );
    expect(
      partial.getByText(
        "나눈 비용은 작업 세션 12개 $10.00, 그 세션을 연 대화 $0.50입니다. 병합된 PR 수와 하나당 비용에는 미리보기 세션이 들어가고, 세션 수에는 들어가지 않습니다. 보고 안 된 비용이 있어 실제 비용은 더 많을 수 있습니다.",
      ),
    ).toBeTruthy();
    partial.unmount();
    // So does a turn's call not settled yet.
    const talking = withPlatform(
      <UsageOutcomes
        data={{ ...outcomes, conversation_cost_complete: false }}
      />,
    );
    expect(
      talking.getByText(
        "나눈 비용은 작업 세션 12개 $10.00, 그 세션을 연 대화 $0.50입니다. 병합된 PR 수와 하나당 비용에는 미리보기 세션이 들어가고, 세션 수에는 들어가지 않습니다. 보고 안 된 비용이 있어 실제 비용은 더 많을 수 있습니다.",
      ),
    ).toBeTruthy();
    talking.unmount();
    // An api from before the conversation cost answers without it.
    const older = withPlatform(
      <UsageOutcomes
        data={
          {
            ...outcomes,
            conversation_cost_usd: undefined,
            conversation_cost_complete: undefined,
          } as unknown as typeof outcomes
        }
      />,
    );
    expect(
      older.getByText(
        "나눈 비용은 작업 세션 12개 $10.00, 그 세션을 연 대화 —입니다. 병합된 PR 수와 하나당 비용에는 미리보기 세션이 들어가고, 세션 수에는 들어가지 않습니다. 보고 안 된 비용이 있어 실제 비용은 더 많을 수 있습니다.",
      ),
    ).toBeTruthy();
    expect(older.queryByText(/NaN/)).toBeNull();
    older.unmount();
    const none = withPlatform(
      <UsageOutcomes
        data={{ ...outcomes, merged_pr_count: 0, cost_per_merged_pr_usd: null }}
      />,
    );
    expect(
      none.getByText("이 기간에 시작한 세션이 병합한 PR이 없습니다."),
    ).toBeTruthy();
    expect(none.queryByRole("table")).toBeNull();
    none.unmount();
    const loading = withPlatform(<UsageOutcomes data={undefined} />);
    expect(
      loading
        .getByRole("table", { name: "병합된 PR당 비용" })
        .getAttribute("aria-busy"),
    ).toBe("true");
    expect(
      loading.queryByText("이 기간에 시작한 세션이 병합한 PR이 없습니다."),
    ).toBeNull();
    loading.unmount();
    const en = withPlatform(<UsageOutcomes data={outcomes} />, "en");
    expect(rows(en)[1]).toEqual([
      "Merged PRsFiles added 2 · modified 5 · removed 1",
      "3",
      "$2.50",
    ]);
    en.unmount();
  });

  test("병합된 PR당 비용:병합된 PR 줄 아래 변경 종류, 기록 없는 PR 수, 전부 기록 없음, 그 필드가 없는 옛 api", () => {
    const outcomes = {
      scope: "installation" as const,
      period: {
        since: "2026-09-25T00:00:00.000Z",
        until: "2026-10-25T00:00:00.000Z",
      },
      refreshed_at: "2026-10-24T12:40:00.000Z",
      session_count: 12,
      cost_usd: "10.000000",
      cost_complete: true,
      token_count: 1000,
      sessions_with_pr: 4,
      sessions_with_merged_pr: 3,
      pr_count: 5,
      merged_pr_count: 3,
      closed_pr_count: 1,
      cost_of_merged_sessions_usd: "6.000000",
      cost_per_merged_pr_usd: "2.500000",
      conversation_cost_usd: "0.500000",
      conversation_cost_complete: true,
      merged_pr_file_changes: {
        added: 1200,
        modified: 4,
        removed: 0,
        recorded_pr_count: 2,
      },
    };
    const line = (
      data: typeof outcomes,
      locale?: "en" | "ja",
    ): string | null => {
      const view = withPlatform(<UsageOutcomes data={data} />, locale);
      const cell = view
        .getAllByRole("row")[1]
        ?.querySelector("[role=cell] span span");
      const text = cell?.textContent ?? null;
      view.unmount();
      return text;
    };
    // One merged before file changes were recorded.
    expect(line(outcomes)).toBe(
      "파일 추가 1,200 · 수정 4 · 삭제 0 · 기록 없음 1건",
    );
    expect(line(outcomes, "en")).toBe(
      "Files added 1,200 · modified 4 · removed 0 · 1 not recorded",
    );
    expect(line(outcomes, "ja")).toBe(
      "ファイル 追加 1,200・変更 4・削除 0・記録なし 1 件",
    );
    const none = {
      ...outcomes,
      merged_pr_file_changes: {
        added: 0,
        modified: 0,
        removed: 0,
        recorded_pr_count: 0,
      },
    };
    expect(line(none)).toBe("변경 종류 기록 없음");
    expect(line(none, "en")).toBe("Change kinds not recorded");
    expect(line(none, "ja")).toBe("変更の種類は記録なし");
    // An api from before file changes: the row stands without the line.
    const older = withPlatform(
      <UsageOutcomes
        data={
          {
            ...outcomes,
            merged_pr_file_changes: undefined,
          } as unknown as typeof outcomes
        }
      />,
    );
    const cells = [
      ...(older.getAllByRole("row")[1]?.querySelectorAll("[role=cell]") ?? []),
    ].map((cell) => cell.textContent);
    expect(cells).toEqual(["병합된 PR", "3", "$2.50"]);
    older.unmount();
  });
  test("병합된 PR당 비용:세션이 없고 미리보기 세션이 연 PR만 있으면 하나당 비용은 —이고, 세 언어 문구가 미리보기를 포함한다고 말한다", () => {
    const previewOnly = {
      scope: "installation" as const,
      period: {
        since: "2026-09-25T00:00:00.000Z",
        until: "2026-10-25T00:00:00.000Z",
      },
      refreshed_at: "2026-10-24T12:40:00.000Z",
      session_count: 0,
      cost_usd: "12.000000",
      cost_complete: true,
      token_count: 1000,
      sessions_with_pr: 0,
      sessions_with_merged_pr: 0,
      pr_count: 1,
      merged_pr_count: 1,
      closed_pr_count: 0,
      cost_of_merged_sessions_usd: "12.000000",
      cost_per_merged_pr_usd: "12.000000",
      conversation_cost_usd: "0.000000",
      conversation_cost_complete: true,
    };
    const cells = (view: ReturnType<typeof withPlatform>) =>
      [
        ...(view.getAllByRole("row")[1]?.querySelectorAll("[role=cell]") ?? []),
      ].map((c) => c.textContent);
    setViewport({ width: 360, height: 800 });
    const ko = withPlatform(<UsageOutcomes data={previewOnly} />);
    expect(cells(ko)).toEqual(["병합된 PR", "1", "—"]);
    expect(
      ko.getByText(
        "나눈 비용은 작업 세션 0개 $12.00, 그 세션을 연 대화 $0.00입니다. 병합된 PR 수와 하나당 비용에는 미리보기 세션이 들어가고, 세션 수에는 들어가지 않습니다.",
      ),
    ).toBeTruthy();
    const markup = (view: ReturnType<typeof withPlatform>) =>
      view.container.innerHTML.replace(/_r_[0-9a-z]+_/g, "_r_");
    const narrow = markup(ko);
    ko.unmount();
    const en = withPlatform(<UsageOutcomes data={previewOnly} />, "en");
    expect(cells(en)).toEqual(["Merged PRs", "1", "—"]);
    expect(
      en.getByText(
        "The divided cost is $12.00 from 0 task sessions and $0.00 from the conversations that opened them. The merged PR count and the cost each include preview sessions; the session count does not.",
      ),
    ).toBeTruthy();
    en.unmount();
    const ja = withPlatform(<UsageOutcomes data={previewOnly} />, "ja");
    expect(cells(ja)).toEqual(["マージされたPR", "1", "—"]);
    expect(
      ja.getByText(
        "割ったコストは作業セッション0件の$12.00と、それを開いた会話の$0.00です。マージされたPRの数と1件あたりのコストにはプレビューのセッションも含まれ、セッション数には含まれません。",
      ),
    ).toBeTruthy();
    ja.unmount();
    // Breakpoints belong to CSS: the 360px markup is the wide one.
    setViewport({ width: 1280, height: 800 });
    const wide = withPlatform(<UsageOutcomes data={previewOnly} />);
    expect(markup(wide)).toBe(narrow);
    wide.unmount();
    // One counted session is enough for the API's figure to show again.
    const counted = withPlatform(
      <UsageOutcomes data={{ ...previewOnly, session_count: 1 }} />,
    );
    expect(cells(counted)).toEqual(["병합된 PR", "1", "$12.00"]);
    counted.unmount();
  });
  test("빈 rows는 빈 상태, undefined는 자리 행을 placeholderRows만큼 둔다", () => {
    const empty = withPlatform(
      <UsageCostTable
        label="에이전트별"
        head="에이전트"
        by="agent"
        rows={[]}
      />,
    );
    expect(
      empty.getByText("이 기간에 비용을 쓴 에이전트가 없습니다."),
    ).toBeTruthy();
    expect(empty.queryByRole("table")).toBeNull();
    empty.unmount();
    const loading = withPlatform(
      <UsageCostTable
        label="에이전트별"
        head="에이전트"
        by="agent"
        rows={undefined}
        placeholderRows={3}
      />,
    );
    const table = loading.getByRole("table", { name: "에이전트별" });
    expect(table.getAttribute("aria-busy")).toBe("true");
    expect(loading.getAllByRole("row")).toHaveLength(4);
  });
});

describe("OperationsHead", () => {
  test("주어진 탭만 링크로 그리고 지금 탭에 aria-current=page를 단다", () => {
    const { getAllByRole } = withPlatform(
      <OperationsHead
        tabs={["usage", "limits"]}
        current="limits"
        tabLink={(tab, label) => <a href={`/operations/${tab}`}>{label}</a>}
      />,
    );
    expect(
      getAllByRole("link").map((a) => [
        a.textContent,
        a.getAttribute("aria-current"),
      ]),
    ).toEqual([
      ["비용", null],
      ["에이전트 예산", "page"],
    ]);
  });

  test("아직 없는 탭은 제자리에 비활성으로 두고, 포커스하면 이유를 말한다", async () => {
    const { getAllByRole, getByRole } = withPlatform(
      <OperationsHead
        tabs={["usage", "now", "tools", "limits"]}
        soon={["now", "tools"]}
        current="usage"
        tabLink={(tab, label) => <a href={`/operations/${tab}`}>{label}</a>}
      />,
    );
    expect(
      getAllByRole("link").map((a) => [
        a.textContent,
        a.getAttribute("href"),
        a.getAttribute("aria-disabled"),
      ]),
    ).toEqual([
      ["비용", "/operations/usage", null],
      ["지금 도는 것", null, "true"],
      ["도구 활동", null, "true"],
      ["에이전트 예산", "/operations/limits", null],
    ]);
    const now = getByRole("link", { name: "지금 도는 것" });
    expect(now.tabIndex).toBe(0);
    const reason = (now.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(reason).toEqual(["아직 준비 중인 화면입니다."]);
    const user = await setupUser();
    await user.tab();
    await user.tab();
    expect(document.activeElement === now).toBe(true);
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="popover-content"]')?.textContent,
      ).toBe("아직 준비 중인 화면입니다."),
    );
  });
});

describe("UsageBasis", () => {
  test("기준 줄은 범위·UTC 날짜·집계 규칙을 텍스트 노드 하나로 쓴다", () => {
    const { container } = withPlatform(
      <UsageBasis
        scope="installation"
        period={{
          since: "2026-09-24T00:00:00Z",
          until: "2026-10-24T00:00:00Z",
        }}
      />,
    );
    const line = container.querySelector("p, span, div");
    expect([...(line?.childNodes ?? [])].map((n) => n.nodeType)).toEqual([
      Node.TEXT_NODE,
    ]);
    expect(line?.textContent).toBe(
      "설치 전체 · 2026-09-24 – 2026-10-23 (UTC) · 세션의 비용·토큰·실행 시간은 세션을 시작한 날에, 대화 비용은 호출한 날에 붙습니다",
    );
  });

  test("읽은 시각은 시안 꼴로 UTC 날짜와 시각을 쓴다", () => {
    const at = "2026-10-03T09:05:00Z";
    const shown = (["ko", "ja", "en"] as const).map((locale) => {
      const { container, unmount } = withPlatform(
        <UsageReadAt refreshedAt={at} />,
        locale,
      );
      const text = container.textContent;
      unmount();
      return text;
    });
    expect(shown).toEqual([
      "10월 3일 09:05 기준 · UTC",
      "10月3日 09:05 時点・UTC",
      "As of Oct 3, 09:05 · UTC",
    ]);
  });
});

describe("OPERATIONS_MESSAGES format", () => {
  test("토큰은 ko 억·만, ja 億·万, en compact로 쓴다", () => {
    expect(OPERATIONS_MESSAGES.ko.format.tokens(123_456_789)).toBe("1.2억");
    expect(OPERATIONS_MESSAGES.ja.format.tokens(38_160_000)).toBe("3,816万");
    expect(OPERATIONS_MESSAGES.en.format.tokens(9_999)).toBe("9,999");
  });

  test("단가 미상 호출이 있는 비용은 세션 화면과 같은 꼴로, 없으면 금액만 쓴다", () => {
    const cases = [
      ["1.50", 0],
      ["1.50", 3],
      ["0.000000", 3],
      [null, 2],
    ] as const;
    expect(
      cases.map(([amount, calls]) =>
        costWithUnknownPrice(OPERATIONS_MESSAGES.ko, amount, calls),
      ),
    ).toEqual([
      "$1.50",
      "$1.50 + 단가 미상 3건",
      "금액 미상 (단가 미상 3건)",
      "금액 미상 (단가 미상 2건)",
    ]);
    expect(costWithUnknownPrice(OPERATIONS_MESSAGES.en, "0", 1)).toBe(
      "Cost unknown (calls of unknown price: 1)",
    );
    expect(costWithUnknownPrice(OPERATIONS_MESSAGES.ja, "1.50", 3)).toBe(
      "$1.50 + 単価不明 3件",
    );
  });
});

describe("UsageTokenMix", () => {
  const totals = {
    session_count: 2,
    input_tokens: 60,
    output_tokens: 20,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    token_count: 80,
    cost_usd: "0.000088",
  };

  test("모든 호출의 토큰을 나누고, 단가 미상 토큰이 있으면 비용을 센 토큰과 따로 적는다", () => {
    const { getByText } = withPlatform(
      <UsageTokenMix
        totals={{
          ...totals,
          unknown_price: { call_count: 9, token_count: 45 },
        }}
      />,
    );
    expect(getByText("모든 호출의 토큰 80을 종류별로 나눴습니다")).toBeTruthy();
    expect(getByText("비용을 센 호출의 토큰 35")).toBeTruthy();
    expect(getByText("단가 미상 호출의 토큰 45")).toBeTruthy();
  });

  test("단가 미상 토큰이 없거나 옛 API가 칸 없이 답하면 그 줄이 없다", () => {
    for (const shown of [
      totals,
      { ...totals, unknown_price: { call_count: 0, token_count: 0 } },
    ]) {
      const mix = withPlatform(<UsageTokenMix totals={shown} />);
      const text = document.body.textContent ?? "";
      expect(text).toContain("모든 호출의 토큰 80을 종류별로 나눴습니다");
      expect(text).not.toContain("단가 미상");
      expect(text).not.toContain("비용을 센");
      mix.unmount();
    }
  });

  // Each row's cells as text: name, bar (empty), tokens, share.
  const rowsOf = (table: HTMLElement) =>
    [...table.querySelectorAll('[role="row"]')].map((row) =>
      [...row.querySelectorAll('[role="cell"]')].map((cell) =>
        (cell.textContent ?? "").trim(),
      ),
    );
  const mixed = {
    session_count: 3,
    cache_read_input_tokens: 600,
    input_tokens: 200,
    cache_creation_input_tokens: 100,
    cache_creation_1h_input_tokens: 32,
    output_tokens: 100,
    token_count: 1000,
    cost_usd: "0.001",
  };

  test("캐시 적중률·입력 대 출력 아래 네 갈래를 몫 합 100%로 적고, 캐시 쓰기 안의 5분·1시간은 캐시 쓰기의 몫으로 들여 쓴다", () => {
    const { getByRole, getByText } = withPlatform(
      <UsageTokenMix totals={mixed} />,
    );
    // 600 ÷ (600 + 200 + 100).
    expect(getByText("66.7%")).toBeTruthy();
    expect(getByText("캐시 적중률")).toBeTruthy();
    expect(getByText("입력 대 출력 2.0 : 1")).toBeTruthy();
    const rows = rowsOf(getByRole("table", { name: "토큰 구성과 캐시" }));
    expect(rows.map(([name, , , share]) => [name, share])).toEqual([
      ["캐시 읽기", "60%"],
      ["입력", "20%"],
      ["캐시 쓰기", "10%"],
      ["그 가운데 5분 캐시", "캐시 쓰기의 68%"],
      ["그 가운데 1시간 캐시", "캐시 쓰기의 32%"],
      ["출력", "10%"],
    ]);
    // Every bar, a nested row's too, is the one usage bar.
    const bars = [...document.querySelectorAll('[data-slot="meter"]')];
    expect(bars.map((bar) => bar.getAttribute("data-size"))).toEqual([
      "share",
      "share",
      "share",
      "share",
      "share",
      "share",
    ]);
  });

  test("반올림이 어긋나는 몫도 네 갈래의 합은 100%다", () => {
    const { getByRole } = withPlatform(
      <UsageTokenMix
        totals={{
          ...mixed,
          cache_read_input_tokens: 125,
          input_tokens: 125,
          cache_creation_input_tokens: 125,
          cache_creation_1h_input_tokens: 0,
          output_tokens: 625,
        }}
      />,
    );
    const rows = rowsOf(getByRole("table", { name: "토큰 구성과 캐시" }));
    const top = rows.filter(([name]) => !name?.startsWith("그 가운데"));
    // 12.5% three times and 62.5%: rounding each would give 102%.
    expect(top.map(([, , , share]) => share)).toEqual([
      "13%",
      "13%",
      "12%",
      "62%",
    ]);
    expect(rows.slice(3, 5).map(([, , , share]) => share)).toEqual([
      "캐시 쓰기의 100%",
      "캐시 쓰기의 0%",
    ]);
  });

  test("1시간 칸이 캐시 쓰기보다 크게 와도 세부는 캐시 쓰기 안에 머물고, 막대는 보이는 몫을 읽는다", () => {
    const { getByRole } = withPlatform(
      <UsageTokenMix
        totals={{ ...mixed, cache_creation_1h_input_tokens: 150 }}
      />,
    );
    const rows = rowsOf(getByRole("table", { name: "토큰 구성과 캐시" }));
    expect(
      rows.slice(3, 5).map(([name, , tokens, share]) => [name, tokens, share]),
    ).toEqual([
      ["그 가운데 5분 캐시", "0", "캐시 쓰기의 0%"],
      ["그 가운데 1시간 캐시", "100", "캐시 쓰기의 100%"],
    ]);
    expect(
      getByRole("meter", { name: "1시간 캐시 토큰 비율" }).getAttribute(
        "aria-valuetext",
      ),
    ).toBe("캐시 쓰기의 100%");
    expect(
      getByRole("meter", { name: "캐시 읽기 토큰 비율" }).getAttribute(
        "aria-valuetext",
      ),
    ).toBe("60%");
  });

  test("옛 API가 1시간 칸 없이 답하거나 캐시 쓰기가 0이면 세부 줄이 없고, 출력이 0이면 입력 대 출력 줄이 없다", () => {
    const { cache_creation_1h_input_tokens: _, ...old } = mixed;
    for (const shown of [
      old,
      {
        ...mixed,
        cache_creation_input_tokens: 0,
        cache_creation_1h_input_tokens: 0,
        output_tokens: 0,
        token_count: 800,
      },
    ]) {
      const mix = withPlatform(<UsageTokenMix totals={shown} />);
      const rows = rowsOf(mix.getByRole("table", { name: "토큰 구성과 캐시" }));
      expect(rows.map(([name]) => name)).toEqual([
        "캐시 읽기",
        "입력",
        "캐시 쓰기",
        "출력",
      ]);
      expect(Boolean(mix.queryByText(/입력 대 출력/))).toBe(
        shown.output_tokens > 0,
      );
      mix.unmount();
    }
  });

  test("en·ja도 세부를 제 갈래 안의 몫으로 적는다", () => {
    const en = withPlatform(<UsageTokenMix totals={mixed} />, "en");
    expect(en.getByText("of which 5-minute cache")).toBeTruthy();
    expect(en.getByText("68% of cache write")).toBeTruthy();
    expect(en.getByText("Input to output 2.0 : 1")).toBeTruthy();
    en.unmount();
    const ja = withPlatform(<UsageTokenMix totals={mixed} />, "ja");
    expect(ja.getByText("うち 1時間キャッシュ")).toBeTruthy();
    expect(ja.getByText("キャッシュ書き込みの32%")).toBeTruthy();
    ja.unmount();
  });
});
