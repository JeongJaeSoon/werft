import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import type { ListAgentBudgetsResponse } from "@werft-ai/contracts";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { budgetMonth, byUrgency, runsOutOn } from "./agent-budgets.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

type Row = ListAgentBudgetsResponse["items"][number];

// 16 December, 11:40 in Seoul.
const NOW = new Date("2026-12-16T02:40:00.000Z");

const row = (
  name: string,
  limit: number,
  spent: number,
  more: {
    readonly reserved?: number;
    readonly converted?: number;
    readonly inWorkspace?: boolean;
    readonly team?: string | null;
    readonly stopped?: boolean;
  } = {},
): Row => {
  const { reserved = 0, converted = 0, inWorkspace = false } = more;
  const { team = "플랫폼", stopped = spent >= limit } = more;
  return {
    agent_id: crypto.randomUUID() as Row["agent_id"],
    name,
    team: team === null ? null : { id: crypto.randomUUID(), name: team },
    limit: { cost_usd: limit },
    revision: null,
    usage: {
      period_start: "2026-12-01",
      time_zone: "Asia/Seoul",
      agent_stop_percent: 100,
      estimated_call_count: 0,
      cost_usd: {
        spent,
        billed: spent - converted,
        converted,
        converted_in_workspace: inWorkspace,
        reserved,
        agent_stopped: stopped,
        stopped,
      },
      tokens: { spent: 0, reserved: 0 },
    },
    unpriced_model: null,
    days:
      spent > 0 ? [{ date: "2026-12-03", cost_usd: spent, tokens: 10 }] : [],
  };
};

const page = (items: readonly Row[], next_cursor: string | null = null) =>
  json(200, { items, next_cursor });

const table = () => screen.findByRole("table");
const cellsOf = (within_: HTMLElement) =>
  [...within_.querySelectorAll("tbody tr")].map((line) =>
    [...line.querySelectorAll("td")].map((cell) => cell.textContent),
  );

// Every column, whatever the workspace's agents spend.
beforeEach(() => setViewport({ width: 1600, height: 900 }));
afterEach(() => {
  setSystemTime();
});

describe("에이전트 예산 탭", () => {
  test("오너는 손볼 것부터 선 표를 보고, 이름에서 그 에이전트의 예산 설정으로 간다", async () => {
    setSystemTime(NOW);
    const ok = row("문서 지기", 100, 40);
    renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/agent-budgets": () =>
        page([
          ok,
          row("다 쓴 이", 50, 50),
          row("예산 없는 이", 0, 0, { team: null }),
          row("많이 쓴 이", 100, 85),
          row("빨리 쓰는 이", 100, 60),
        ]),
    });
    const budgets = await table();
    const cells = cellsOf(budgets);
    expect(cells.map((line) => line.slice(1))).toEqual([
      ["—", "$0.00", "$0.00", "—", "예산을 기다리는 중", "—"],
      ["플랫폼", "$50.00", "$50.00", "100%", "멈춤", "다 씀"],
      ["플랫폼", "$100.00", "$85.00", "85%", "", "12월 19일"],
      ["플랫폼", "$100.00", "$60.00", "60%", "", "12월 27일"],
      ["플랫폼", "$100.00", "$40.00", "40%", "", "이번 달 안에는 다 쓰지 않음"],
    ]);
    expect(
      within(budgets)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual([
      "예산 없는 이",
      "다 쓴 이",
      "많이 쓴 이",
      "빨리 쓰는 이",
      "문서 지기",
    ]);
    expect(
      within(budgets)
        .getByRole("link", { name: "문서 지기" })
        .getAttribute("href"),
    ).toBe(`/agents/${ok.agent_id}?tab=budget`);
    // The state is a pill, only where something has stopped.
    expect(
      [...budgets.querySelectorAll('[data-slot="badge"]')].map(
        (pill) => pill.className.match(/tone-(\w+)-bg/)?.[1],
      ),
    ).toEqual(["caution", "danger"]);
    // The bar warns from 80%.
    expect(
      [...budgets.querySelectorAll('[data-slot="meter-mark"]')].map((mark) =>
        mark.className.includes("caution"),
      ),
    ).toEqual([true, true, false, false]);
    expect(screen.getByText("12월 · 16일째")).toBeTruthy();
    expect(document.body.textContent).toContain(
      "다 쓰면 다음 달 1일까지 모든 일이 멈춥니다.",
    );
    // The budgets' own total: 40 + 50 + 85 + 60.
    expect(
      document.querySelector('[data-card="budget"]')?.textContent,
    ).toContain("$235.00");
  });

  test("세 카드의 수는 표의 상태와 다 쓰는 날을 센 것과 같고, 접힌 줄까지 센다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/agent-budgets": () =>
        page([
          row("예산 없는 이", 0, 0),
          row("다 쓴 이", 50, 50),
          row("모자란 이", 100, 60, { stopped: true }),
          row("많이 쓴 이", 100, 85),
          row("더 쓴 이", 100, 90),
          row("빨리 쓰는 이", 100, 60),
          ...Array.from({ length: 20 }, (_, at) =>
            row(`넉넉한 이 ${at + 1}`, 100, 10),
          ),
        ]),
    });
    const budgets = await table();
    await (await setupUser()).click(
      screen.getByRole("button", { name: /모두 보기/ }),
    );
    const cells = cellsOf(budgets);
    // Stopped with some of it left is not used up.
    expect(
      cells.filter((line) => line[5] === "멈춤").map((line) => line[6]),
    ).toEqual(["다 씀", "남은 예산이 모자람"]);
    const states = cells.map((line) => line[5]);
    const inState = (...names: string[]) =>
      states.filter((state) => names.includes(state ?? "")).length;
    const dated = cells.filter((line) => /^\d+월/.test(line[6] ?? ""));
    const figures = [
      ...(document.querySelector(".\\@container\\/figures")?.firstElementChild
        ?.children ?? []),
    ].map((figure) => figure.textContent);
    expect(figures).toEqual([
      "80% 이상 씀2다 쓰면 모든 일이 멈춤",
      `멈춤${inState("멈춤", "예산을 기다리는 중")}예산이 모자라거나 0`,
      `이번 달 소진 예상 에이전트${dated.length}가장 먼저 더 쓴 이, 12월 18일`,
    ]);
    expect([inState("멈춤"), dated.length]).toEqual([2, 3]);
  });

  test("휴대폰의 이름 아래에는 쓴 돈과 예산, 환산한 비용, 다 쓰는 날이 줄마다 있다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/agent-budgets": () =>
        page([
          row("빨리 쓰는 이", 100, 60, { converted: 20, inWorkspace: true }),
          row("새 이", 0, 0, { team: null }),
          row("다 쓴 이", 50, 50),
        ]),
    });
    const budgets = await table();
    const summaries = [
      ...budgets.querySelectorAll('[data-slot="table-summary"]'),
    ].map((summary) =>
      [...summary.children].map((line) => line.textContent).filter(Boolean),
    );
    expect(summaries).toEqual([
      ["$0.00 / $0.00", "청구 비용 $0.00 · 환산 비용 $0.00"],
      // Already spent: no day is left to name.
      [
        "플랫폼",
        "$50.00 / $50.00 · 100%",
        "청구 비용 $50.00 · 환산 비용 $0.00",
      ],
      [
        "플랫폼",
        "$60.00 / $100.00 · 60%",
        "청구 비용 $40.00 · 환산 비용 $20.00",
        "다 쓰는 날 12월 27일",
      ],
    ]);
  });

  test.each([
    [768, false, 0],
    [1280, false, 0],
    [1439, false, 0],
    [1440, false, 7],
    [1440, true, 0],
    [1535, true, 0],
    [1536, true, 9],
  ])(
    "%dpx에서 환산 비용이 있는지(%p)에 따라, 열이 다 들어가지 않으면 열 없이 이름 아래의 줄과 상태만 있다",
    async (width, inWorkspace, columns) => {
      setSystemTime(NOW);
      setViewport({ width, height: 900 });
      renderAt("/operations/limits", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/agent-budgets": () =>
          page([row("다 쓴 이", 100, 100, { inWorkspace })]),
      });
      const budgets = await table();
      expect(within(budgets).queryAllByRole("columnheader")).toHaveLength(
        columns,
      );
      if (columns > 0) return;
      // The avatar's initials come first in the cell.
      expect(cellsOf(budgets)).toEqual([
        [
          `다쓴다 쓴 이플랫폼$100.00 / $100.00 · 100%${
            inWorkspace ? "청구 비용 $100.00 · 환산 비용 $0.00" : ""
          }`,
          "멈춤",
        ],
      ]);
      expect(
        within(budgets).getByRole("link", { name: "다 쓴 이" }),
      ).toBeTruthy();
    },
  );

  test("진행 중인 호출이 잡아 둔 금액이 있는 에이전트에만 쓴 돈 아래에 그 금액이 있고, 그것은 멈춤으로 세지 않는다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/agent-budgets": () =>
        page([
          row("잡아 둔 이", 10, 2, { reserved: 8 }),
          row("문서 지기", 100, 40),
        ]),
    });
    const budgets = await table();
    const cells = cellsOf(budgets);
    expect(cells[1]?.slice(2, 6)).toEqual([
      "$10.00",
      "$2.00진행 중인 호출이 잡아 둔 금액 $8.00",
      "20%",
      "",
    ]);
    expect(cells[0]?.[3]).toBe("$40.00");
    const summaries = [
      ...budgets.querySelectorAll('[data-slot="table-summary"]'),
    ].map((summary) => summary.textContent);
    expect(summaries[1]).toContain("진행 중인 호출이 잡아 둔 금액 $8.00");
    expect(summaries[0]).not.toContain("잡아 둔 금액");
  });

  test("환산한 비용이 있는 워크스페이스에만 청구와 환산 열이 있다", async () => {
    setSystemTime(NOW);
    const headers = (budgets: HTMLElement) =>
      within(budgets)
        .getAllByRole("columnheader")
        .map((header) => header.textContent);
    renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/agent-budgets": () =>
        page([
          row("구독 쓰는 이", 100, 30, { converted: 20, inWorkspace: true }),
        ]),
    });
    const budgets = await table();
    expect(headers(budgets)).toEqual([
      "에이전트",
      "팀",
      "예산",
      "사용한 예산",
      "청구 비용",
      "환산 비용",
      "사용률",
      "상태",
    ]);
    expect(cellsOf(budgets)[0]?.slice(2, 6)).toEqual([
      "$100.00",
      "$30.00",
      "$10.00",
      "$20.00",
    ]);
    expect(
      document.querySelector('[data-card="budget"]')?.textContent,
    ).toContain("청구 비용 $10.00 · 환산 비용 $20.00");
  });

  test("다 쓰는 날 열은 이번 달에 다 쓰거나 이미 다 쓴 에이전트가 있을 때만 있다", async () => {
    setSystemTime(NOW);
    for (const [other, there] of [
      [row("새 이", 100, 0), false],
      [row("빨리 쓰는 이", 100, 60), true],
      [row("다 쓴 이", 50, 50), true],
    ] as const) {
      renderAt("/operations/limits", {
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/agent-budgets": () => page([row("문서 지기", 100, 40), other]),
      });
      expect(
        within(await table()).queryByRole("columnheader", {
          name: "예상 소진일",
        }) !== null,
      ).toBe(there);
      cleanup();
    }
  });

  test("쓴 것이 없으면 막대 없이 0%라고만 쓴다", async () => {
    setSystemTime(NOW);
    renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/agent-budgets": () =>
        page([row("문서 지기", 100, 40), row("새 이", 100, 0)]),
    });
    const lines = [...(await table()).querySelectorAll("tbody tr")];
    expect(
      lines.map((line) => [
        line.querySelectorAll("td")[4]?.textContent,
        line.querySelector('[data-slot="meter-mark"]') !== null,
      ]),
    ).toEqual([
      ["40%", true],
      ["0%", false],
    ]);
  });

  test("스무 줄 뒤의 에이전트는 단추를 눌러 보고, 답이 여러 쪽이어도 모두 읽어 한 번씩만 센다", async () => {
    setSystemTime(NOW);
    const many = Array.from({ length: 24 }, (_, i) =>
      row(`에이전트 ${i + 1}`, 100, i + 1),
    );
    const asked: (string | null)[] = [];
    renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/agent-budgets": (request: Request) => {
        const cursor = new URL(request.url).searchParams.get("cursor");
        asked.push(cursor);
        // The second page repeats the last agent of the first.
        return cursor === null
          ? page(many.slice(0, 15), "next")
          : page(many.slice(14));
      },
    });
    const budgets = await table();
    expect(asked).toEqual([null, "next"]);
    expect(cellsOf(budgets)).toHaveLength(20);
    expect(cellsOf(budgets)[0]?.[3]).toBe("$24.00");
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "모두 보기 (24)" }));
    expect(cellsOf(budgets)).toHaveLength(24);
    expect(screen.queryByRole("button", { name: /모두 보기/ })).toBeNull();
  });

  test("에이전트가 없으면 그렇다고 말하고 그래프는 없다", async () => {
    renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/agent-budgets": () => page([]),
    });
    expect(await screen.findByText("에이전트가 없습니다.")).toBeTruthy();
    expect(document.querySelector('[data-card="budget"]')).toBeNull();
  });

  test("읽는 동안에는 실패도, 에이전트가 없다는 말도 하지 않는다", async () => {
    renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/agent-budgets": () => new Promise<Response>(() => {}),
    });
    await screen.findByRole("heading", { name: "에이전트 예산" });
    expect(screen.queryAllByRole("button", { name: /다시 시도/ })).toHaveLength(
      0,
    );
    expect(screen.queryAllByText("에이전트가 없습니다.")).toHaveLength(0);
  });

  test("읽지 못하면 빈 표가 아니라 실패가 나오고 다시 시도할 수 있다", async () => {
    setSystemTime(NOW);
    let reads = 0;
    renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/agent-budgets": () =>
        ++reads === 1
          ? apiError(503, "UNAVAILABLE", "down", true)
          : page([row("문서 지기", 100, 40)]),
    });
    const retry = await screen.findByRole("button", { name: /다시 시도/ });
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("에이전트가 없습니다.")).toBeNull();
    const user = await setupUser();
    await user.click(retry);
    expect(cellsOf(await table())).toHaveLength(1);
  });

  test("오너가 아니면 비용 탭으로 가고 예산은 읽지도 않는다", async () => {
    const { api, history } = renderAt("/operations/limits", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await waitFor(() =>
      expect(history.location.pathname).toBe("/operations/usage"),
    );
    expect(
      api.calls.filter((call) => call.path === "/v1/agent-budgets"),
    ).toEqual([]);
  });
});

describe("예산의 달과 다 쓰는 날", () => {
  const december = { period_start: "2026-12-01", time_zone: "Asia/Seoul" };

  test("오늘은 예산의 시간대로 센다", () => {
    // Midnight on the 16th in Seoul is still the 15th in UTC.
    const at = new Date("2026-12-15T15:00:00.000Z");
    expect(budgetMonth(december, at)).toEqual({
      today: "2026-12-16",
      day: 16,
      days: 31,
    });
    expect(budgetMonth({ ...december, time_zone: "UTC" }, at).day).toBe(15);
  });

  test("답의 달이 지났으면 그 달의 마지막 날, 아직이면 첫날이다", () => {
    expect(
      budgetMonth(december, new Date("2027-01-01T00:00:00.000Z")).today,
    ).toBe("2026-12-31");
    expect(
      budgetMonth(december, new Date("2026-11-30T10:00:00.000Z")).today,
    ).toBe("2026-12-01");
    expect(
      budgetMonth(
        { ...december, period_start: "2028-02-01" },
        new Date("2028-02-10T00:00:00.000Z"),
      ).days,
    ).toBe(29);
  });

  test("하루 평균으로 예산을 다 쓰는 날을 내고, 달이 먼저 끝나면 없다", () => {
    const month = { day: 10, days: 30 };
    expect(runsOutOn(50, 100, month)).toBe(20);
    expect(runsOutOn(30, 100, month)).toBeNull();
    // The month's last day still counts.
    expect(runsOutOn(100, 300, month)).toBe(30);
    expect(runsOutOn(0, 100, month)).toBeNull();
  });

  test("같은 상태에서는 쓴 비율이, 비율도 같으면 쓴 돈이 큰 쪽이 먼저다", () => {
    const names = byUrgency([
      row("작은 반", 10, 5),
      row("큰 반", 100, 50),
      row("칠 할", 10, 7),
      row("모자라 멈춘 이", 100, 10, { stopped: true }),
    ]).map((agent) => agent.name);
    expect(names).toEqual(["모자라 멈춘 이", "칠 할", "큰 반", "작은 반"]);
  });
});
