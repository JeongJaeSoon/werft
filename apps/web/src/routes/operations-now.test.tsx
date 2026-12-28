import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const NOW = new Date("2026-10-24T12:40:00.000Z");

const LIMITS = {
  scope: "installation",
  refreshed_at: NOW.toISOString(),
  limits: {
    execution_slot_limit: 10,
    execution_seats_basis: "computed",
    storage_limit_bytes: 1_073_741_824,
    max_turn_seconds: 3600,
    session_cost_limit_usd: null,
    session_token_limit: null,
    provider_max_retries: 3,
  },
  usage: {
    execution_slots_used: 7,
    queued_input_count: 0,
    sessions_in_line: 2,
    sessions_waiting_after_slot_return: 0,
    storage: {
      used_bytes: 412_090_368,
      accounted_content: ["input_messages"],
      updated_at: NOW.toISOString(),
    },
    outputs: { used_bytes: 0, updated_at: null, complete: true },
    archived_events: { used_bytes: 0, updated_at: null },
    sessions: {
      queued: 2,
      running: 1_500,
      needs_input: 3,
      idle: null,
      failed: 1,
      stopped: 12,
      total: null,
    },
  },
};

const COUNTS = {
  counts: {
    queued: 0,
    running: 4,
    needs_input: 1,
    idle: 1_001,
    failed: 0,
    stopped: 0,
  },
  total: 1_006,
};

const inLine = [...Array<number | null>(1437).fill(0), 2, null, 5];
const session = {
  session_id: crypto.randomUUID(),
  title: "Weekly summary",
  agent: { id: crypto.randomUUID(), name: "Triage" },
  created_by: null,
  status: "running",
  held_since: "2026-10-24T12:28:00.000Z",
};
const OLDEST = {
  window_sec: 3600,
  refreshed_at: NOW.toISOString(),
  ended_turns: 42,
  claim_wait_p95_ms: 8200,
};
const FLOW = {
  ...OLDEST,
  history: {
    from: "2026-10-23T12:41:00.000Z",
    minute_sec: 60,
    sessions_in_line: inLine,
    execution_slots_used: inLine.map((v) => (v === null ? null : 1)),
    execution_slot_limit: inLine.map((v) => (v === null ? null : 10)),
  },
  agents: [
    {
      agent: { ...session.agent, slug: "night-triage" },
      sessions: { running: 1, needs_input: 0, idle: 6 },
      seat_line: null,
      model_line: { waiting: 2, oldest_wait_sec: 3 },
    },
  ],
  seat_sessions: [session],
};

const CARDS = [
  "실행 자리",
  "줄",
  "보관 용량",
  "지금 자리를 쓰는 세션",
  "에이전트별 지금",
];
/** The cards by name, each without the count beside it. */
const cards = () =>
  screen
    .queryAllByRole("region")
    .map(
      (region) =>
        within(region)
          .queryAllByRole("heading")[0]
          ?.textContent?.replace(/ \d+$/, "") ?? "",
    )
    .filter((name) => CARDS.includes(name));
/** What a figure's card says, less the name its link repeats, and its link. */
const figureOf = (drawn: Element) => {
  const [head, ...rest] = drawn.children;
  return [
    [head?.firstElementChild, ...rest]
      .map((part) => part?.textContent)
      .join(""),
    drawn.querySelector("a")?.getAttribute("href"),
  ];
};
const figures = () =>
  [...document.querySelectorAll('[data-slot="stat-card"]')].map(figureOf);

const reader = (flow: () => Response) => ({
  "GET /v1/auth/me": () => json(200, me()),
  "GET /v1/limits": () => json(200, LIMITS),
  "GET /v1/sessions/counts": () => json(200, COUNTS),
  "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
  "GET /v1/execution-queue": flow,
});

describe("지금 도는 것", () => {
  afterEach(() => {
    setSystemTime();
  });

  test("어드민은 다섯 숫자와 다섯 카드를 보고, 숫자는 설치 전체의 것이며 1,000을 넘어 세지 않은 수는 1,000+다", async () => {
    setSystemTime(NOW);
    const { api } = renderAt(
      "/operations",
      reader(() => json(200, FLOW)),
      "ko",
      "warn",
    );
    await screen.findByRole("link", { name: "Weekly summary" });
    await waitFor(() =>
      expect(figures()).toEqual([
        ["진행 중1,500", "/sessions?status=running"],
        ["답변 대기3", "/sessions?status=needs_input"],
        ["쉬는 중1,000+다음 말을 기다리는 세션", "/sessions?status=idle"],
        ["실행 자리7 / 10빈 자리 3", "/operations#seats"],
        ["줄 선 세션2", "/operations#seats"],
      ]),
    );
    expect(cards()).toEqual(CARDS);
    expect(document.getElementById("seats")).toBe(
      screen.getByRole("region", { name: "실행 자리" }).parentElement,
    );
    expect(
      screen
        .getByRole("link", { name: "먼저 내주는 기준 보기" })
        .getAttribute("href"),
    ).toBe("/settings/workspace/limits");
    expect(
      api.calls.filter((call) => call.path === "/v1/execution-queue"),
    ).toHaveLength(1);
    // Nothing of a period is on this tab.
    expect(
      api.calls.filter((call) => call.path.startsWith("/v1/usage/")),
    ).toEqual([]);
  });

  test("1시간과 24시간을 바꾸면 그래프와 가장 길었던 줄이 함께 바뀐다", async () => {
    setSystemTime(NOW);
    const early = [...inLine];
    early[0] = 9;
    renderAt(
      "/operations",
      reader(() =>
        json(200, {
          ...FLOW,
          history: { ...FLOW.history, sessions_in_line: early },
        }),
      ),
      "ko",
      "warn",
    );
    const line = await screen.findByRole("region", { name: "실행 자리" });
    await waitFor(() => expect(line.textContent).toContain("5개 · "));
    await (await setupUser()).click(
      screen.getByRole("button", { name: "24시간" }),
    );
    await waitFor(() => expect(line.textContent).toContain("9개 · "));
    expect(
      screen.getByRole("slider", { name: /^지난 24시간의 실행 자리/ }),
    ).toBeTruthy();
  });

  const seenByMember = (counts: unknown, self = memberMe()) =>
    renderAt(
      "/operations",
      {
        ...reader(() => json(200, FLOW)),
        "GET /v1/auth/me": () => json(200, self),
        "GET /v1/sessions/counts": () => json(200, counts),
      },
      "ko",
      "warn",
    );

  test("구성원은 세 숫자와 에이전트별 지금만 보고, 둘은 한 답에서 와 더하면 같으며, 숫자를 누르면 같은 상태의 세션 관리다", async () => {
    setSystemTime(NOW);
    const known = crypto.randomUUID();
    const { api } = seenByMember({
      // Those cut off are idle too.
      counts: { ...COUNTS.counts, idle: 7, cut_off: 3 },
      total: 12,
      agents: [
        {
          agent: { id: known, name: "Reviewer" },
          agent_hidden: false,
          sessions: { running: 3, needs_input: 1, idle: 2 },
        },
        {
          agent: null,
          agent_hidden: false,
          sessions: { running: 0, needs_input: 0, idle: 1 },
        },
        {
          agent: null,
          agent_hidden: true,
          sessions: { running: 1, needs_input: 0, idle: 4 },
        },
      ],
    });
    const link = await screen.findByRole("link", { name: "Reviewer" });
    expect(link.getAttribute("href")).toBe(`/agents/${known}`);
    expect(cards()).toEqual(["에이전트별 지금"]);
    const table = screen.getByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["에이전트", "진행 중", "답변 대기", "쉬는 중"]);
    const rows = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        [...row.querySelectorAll("td")].slice(1).map((td) => td.textContent),
      );
    expect(rows).toEqual([
      ["3", "1", "2"],
      ["0", "0", "1"],
      ["1", "0", "4"],
    ]);
    expect(within(table).getByText("에이전트 없음")).toBeTruthy();
    expect(within(table).getByText("볼 수 없는 에이전트")).toBeTruthy();
    for (const [column, name, status] of [
      [0, "진행 중", "running"],
      [1, "답변 대기", "needs_input"],
      [2, "쉬는 중", "idle"],
    ] as const) {
      const [said, href] = figures()[column] ?? [];
      const sum = rows.reduce((total, row) => total + Number(row[column]), 0);
      expect(said).toStartWith(`${name}${sum}`);
      expect(href).toBe(`/sessions?status=${status}`);
    }
    expect(
      api.calls
        .filter((call) => call.path === "/v1/sessions/counts")
        .every((call) => call.search.includes("by=agent")),
    ).toBe(true);
    for (const path of ["/v1/limits", "/v1/execution-queue"])
      expect(api.calls.some((call) => call.path === path)).toBe(false);
  });

  test("세션 목록을 읽을 수 없는 사람의 숫자에는 링크가 없다", async () => {
    setSystemTime(NOW);
    const self = memberMe();
    seenByMember(COUNTS, {
      ...self,
      scopes: self.scopes.filter((scope) => scope !== "sessions:read"),
    });
    await screen.findByText("1,000+");
    expect(figures()).toEqual([
      ["진행 중4", undefined],
      ["답변 대기1", undefined],
      ["쉬는 중1,000+다음 말을 기다리는 세션", undefined],
    ]);
  });

  test("에이전트별 수를 보내지 않는 옛 api면 구성원에게 세 숫자만 서고, 설치의 자리와 줄을 읽지도 않는다", async () => {
    setSystemTime(NOW);
    const { api } = seenByMember(COUNTS);
    await screen.findByText("1,000+");
    expect(figures()).toHaveLength(3);
    expect(figures()[0]?.[0]).toBe("진행 중4");
    expect(cards()).toEqual([]);
    expect(screen.queryByText("줄 선 세션")).toBeNull();
    for (const path of ["/v1/limits", "/v1/execution-queue"])
      expect(api.calls.some((call) => call.path === path)).toBe(false);
  });

  test("옛 api가 보내지 않는 값의 카드만 빠진다", async () => {
    setSystemTime(NOW);
    renderAt(
      "/operations",
      reader(() => json(200, OLDEST)),
      "ko",
      "warn",
    );
    await screen.findByText("95%가 8.2초 안에 시작");
    expect(cards()).toEqual(["줄", "보관 용량"]);
  });

  test("에이전트별 세션 수를 보내지 않는 옛 api면 줄이 비어도 일하는 에이전트가 없다고 하지 않는다", async () => {
    setSystemTime(NOW);
    const { seat_sessions: _, ...older } = FLOW;
    renderAt(
      "/operations",
      reader(() => json(200, { ...older, agents: [] })),
      "ko",
      "warn",
    );
    expect(
      await screen.findByText("지금 줄 선 에이전트가 없습니다."),
    ).toBeTruthy();
    expect(screen.queryByText(/일하거나 기다리는 에이전트/)).toBeNull();
  });

  test("이 읽기가 없던 옛 api(404)면 보관 용량만 남고 실패라고 하지 않는다", async () => {
    setSystemTime(NOW);
    renderAt(
      "/operations",
      reader(() => apiError(404, "NOT_FOUND", "Not found")),
      "ko",
      "warn",
    );
    await waitFor(() => expect(cards()).toEqual(["보관 용량"]));
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
  });

  test("줄을 읽지 못하면 그렇다고 말하고, 다시 시도하면 카드가 선다", async () => {
    setSystemTime(NOW);
    let fail = true;
    renderAt(
      "/operations",
      reader(() =>
        fail ? apiError(500, "internal", "boom") : json(200, FLOW),
      ),
      "ko",
      "warn",
    );
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(cards()).toEqual(["보관 용량"]);
    fail = false;
    await (await setupUser()).click(retry);
    await waitFor(() => expect(cards()).toEqual(CARDS));
  });

  test("자리 수를 읽지 못하면 실패를 한 번 말하고, 나머지 카드는 그대로 선다", async () => {
    setSystemTime(NOW);
    renderAt(
      "/operations",
      {
        ...reader(() => json(200, FLOW)),
        "GET /v1/limits": () => apiError(500, "internal", "boom"),
      },
      "ko",
      "warn",
    );
    await screen.findByRole("link", { name: "Weekly summary" });
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "다시 시도" })).toHaveLength(
        1,
      ),
    );
    expect(cards()).toEqual(CARDS.filter((name) => name !== "보관 용량"));
    expect(screen.queryByText("쓰는 자리 / 전체 자리")).toBeNull();
  });

  test("둘 가운데 하나라도 읽는 동안에는 바쁘다고 알린다", async () => {
    setSystemTime(NOW);
    renderAt(
      "/operations",
      {
        ...reader(() => json(200, FLOW)),
        "GET /v1/limits": () => new Promise<Response>(() => {}),
      },
      "ko",
      "warn",
    );
    const row = await screen.findByRole("link", { name: "Weekly summary" });
    expect(row.closest('div[aria-busy="true"]') !== null).toBe(true);
  });
});
