import { describe, expect, test } from "bun:test";
import {
  type AgentBudgetLimit,
  type AgentBudgetUsage,
  agentBudgetLimitResponseSchema,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  agentBudgetEn,
  agentBudgetJa,
  agentBudgetKo,
} from "../../i18n/agent-budget.ts";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";
import { usagePeriod } from "../operations.tsx";
import { budgetPercentOf, budgetStateOf } from "./budget.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const CARD = `/agents/${AGENT_ID}?tab=card`;
const BUDGET = `/v1/agents/${AGENT_ID}/budget-limit`;
const COST = "월 비용 예산 (USD)";
const TOKENS = "월 토큰 예산";
const NONE =
  "월 예산이 없어 스스로 하는 일은 꺼져 있습니다. 워크스페이스 어드민이 정하면 켜집니다.";

/** This month's account: `spent` and `reserved` on both parts. */
function usageOf(
  limit: AgentBudgetLimit,
  figures: {
    cost?: number;
    tokens?: number;
    reserved?: number;
    zone?: string;
  } = {},
): AgentBudgetUsage {
  const part = (spent: number, of: number | null) => ({
    spent,
    reserved: figures.reserved ?? 0,
    agent_stopped: of === null ? null : spent >= of * 0.8,
    stopped: of === null ? null : spent >= of,
  });
  return {
    period_start: "2026-12-01",
    time_zone: figures.zone ?? "UTC",
    agent_stop_percent: 80,
    estimated_call_count: 0,
    cost_usd: part(figures.cost ?? 0, limit.cost_usd),
    tokens: part(figures.tokens ?? 0, limit.tokens),
  };
}

/** The budget routes as PR 4's answer them, around the agent page. */
function budgetServer({
  limit = { cost_usd: null, tokens: null },
  usage,
  who = me(),
  read,
}: {
  limit?: AgentBudgetLimit;
  usage?: AgentBudgetUsage;
  who?: ReturnType<typeof me>;
  read?: () => Response;
} = {}) {
  let held = limit;
  let revision: string | null =
    limit.cost_usd === null && limit.tokens === null ? null : "1";
  let writes = 1;
  const replace = (next: AgentBudgetLimit) => {
    held = next;
    writes += 1;
    revision =
      next.cost_usd === null && next.tokens === null ? null : `${writes}`;
  };
  return {
    get held() {
      return held;
    },
    elsewhere: replace,
    routes: {
      "GET /v1/auth/me": () => json(200, who),
      ...agentServer().routes,
      [`GET ${BUDGET}`]: () =>
        read?.() ??
        json(200, {
          agent_id: AGENT_ID,
          limit: held,
          revision,
          usage: usage ?? usageOf(held),
        }),
      [`PUT ${BUDGET}`]: async (request: Request) => {
        const { expected_revision, ...sent } = (await request.json()) as {
          expected_revision?: string | null;
        } & AgentBudgetLimit;
        if (expected_revision !== undefined && expected_revision !== revision)
          return apiError(409, "REVISION_CONFLICT", "changed");
        replace(sent);
        return json(200, {
          agent_id: AGENT_ID,
          limit: held,
          revision,
          receipt_id: RECEIPT_ID,
        });
      },
    },
  };
}

const section = async (name = "월 예산") =>
  (await screen.findByRole("heading", { name })).closest(
    "section",
  ) as HTMLElement;

const budgetCalls = (
  api: {
    calls: {
      method: string;
      path: string;
      body: unknown;
      headers?: Headers;
    }[];
  },
  method: string,
) => api.calls.filter((c) => c.method === method && c.path === BUDGET);

/** What the section's outcome line says: a notice, or an error as an alert. */
async function said(box: HTMLElement, kind: "notice" | "error") {
  const role = kind === "notice" ? "status" : "alert";
  return waitFor(() => {
    const text = within(box).getByRole(role).textContent ?? "";
    expect(text).not.toBe("");
    return text;
  });
}

describe("에이전트 월 예산", () => {
  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    for (const limit of [
      { cost_usd: null, tokens: null },
      { cost_usd: 100, tokens: 1_000_000 },
    ]) {
      agentBudgetLimitResponseSchema.parse({
        agent_id: AGENT_ID,
        limit,
        revision: "1",
        usage: usageOf(limit, { cost: 81, reserved: 2 }),
      });
    }
  });

  test("알약의 경계: 79%는 여유, 80%와 99%는 스스로 하는 일 멈춤, 100%는 멈춤, 한도가 없으면 예산 없음", () => {
    const limit = { cost_usd: 100, tokens: null };
    const at = (cost: number, reserved = 0) =>
      budgetStateOf(limit, usageOf(limit, { cost, reserved }));
    expect([at(79), at(80), at(99), at(100)]).toEqual([
      "ok",
      "own",
      "own",
      "stop",
    ]);
    // Reserved counts as the server's stop flags count it.
    expect([at(70, 9), at(70, 10), at(90, 10)]).toEqual(["ok", "own", "stop"]);
    // The nearer part decides; a limit of 0 is reached at once.
    const both = { cost_usd: 100, tokens: 1000 };
    expect(budgetStateOf(both, usageOf(both, { cost: 10, tokens: 800 }))).toBe(
      "own",
    );
    const zero = { cost_usd: 0, tokens: null };
    expect(budgetStateOf(zero, usageOf(zero))).toBe("stop");
    const none = { cost_usd: null, tokens: null };
    expect(budgetStateOf(none, usageOf(none))).toBe("none");
  });

  test("다시 시작하는 때를 예산 시간대로 말한다", async () => {
    const limit = { cost_usd: 100, tokens: null };
    for (const zone of ["UTC", "Asia/Tokyo"]) {
      renderAt(
        CARD,
        budgetServer({ limit, usage: usageOf(limit, { zone }) }).routes,
      );
      const box = await section();
      expect(box.textContent, zone).toContain(
        `1월 1일 00:00 (${zone})에 다시 시작`,
      );
      cleanup();
    }
  });

  test("서버의 micros 정수 비교와 같다: 한도 $5.65에 $4.52는 80%라 스스로 하는 일 멈춤", () => {
    const limit = { cost_usd: 5.65, tokens: null };
    expect(
      budgetStateOf(limit, usageOf(limit, { cost: 4.52 })),
      "소수 식은 79%라 여유로 읽는다",
    ).toBe("own");
    expect(budgetPercentOf("cost_usd", 4.52, 5.65)).toBe(80);
  });

  test("상태는 알약이 아니라 점과 글로 말하고, 점은 여유·예산 없음이 회색, 스스로 하는 일 멈춤이 주황, 멈춤이 빨강이다", async () => {
    const limit = { cost_usd: 100, tokens: null };
    const none = { cost_usd: null, tokens: null };
    for (const each of [
      { limit, cost: 79, text: "여유 있음", status: "idle" },
      { limit, cost: 80, text: "스스로 하는 일 멈춤", status: "wait" },
      { limit, cost: 100, text: "멈춤", status: "failed" },
      { limit: none, cost: 0, text: "예산 없음", status: "idle" },
    ]) {
      renderAt(
        CARD,
        budgetServer({
          limit: each.limit,
          usage: usageOf(each.limit, { cost: each.cost }),
        }).routes,
      );
      const box = await section();
      expect(box.querySelector('[data-slot="badge"]'), each.text).toBeNull();
      const text = box.querySelector(
        '[data-slot="status-text"]',
      ) as HTMLElement;
      expect(text.parentElement?.textContent, each.text).toBe(
        `예산 상태: ${each.text}`,
      );
      expect(text.getAttribute("data-status"), each.text).toBe(each.status);
      cleanup();
    }
  });

  test("워크스페이스 어드민은 줄 넷과 두 입력 칸, 절 안의 [저장]을 보고, 위험 구역은 그 아래다", async () => {
    const limit = { cost_usd: 500, tokens: 2_000_000 };
    renderAt(
      CARD,
      budgetServer({
        limit,
        usage: usageOf(limit, { cost: 405, tokens: 1_200_000 }),
      }).routes,
    );
    const box = await section();
    const rows = [
      ...box.querySelectorAll('[data-slot="setting-row"]'),
    ] as HTMLElement[];
    expect(
      rows.map(
        (row) => row.querySelector("label, span.font-medium")?.textContent,
      ),
    ).toEqual(["이번 달 쓴 돈", "이번 달 쓴 토큰", COST, TOKENS]);
    expect(rows[0]?.textContent).toContain("$405.00 / $500.00");
    expect(rows[0]?.textContent).toContain("81%");
    expect(rows[1]?.textContent).toContain("120만 / 200만");
    expect(
      (within(box).getByRole("textbox", { name: COST }) as HTMLInputElement)
        .value,
    ).toBe("500");
    expect(
      (within(box).getByRole("textbox", { name: TOKENS }) as HTMLInputElement)
        .value,
    ).toBe("2000000");
    expect(within(box).getByRole("button", { name: "저장" })).toBeDefined();
    const zone = await screen.findByRole("region", { name: "위험 구역" });
    expect(
      box.compareDocumentPosition(zone) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  test("정할 권한이 없는 에이전트 관리자에게는 두 예산이 값으로만 보이고 입력 칸과 [저장]이 없다", async () => {
    const limit = { cost_usd: 500, tokens: null };
    renderAt(
      CARD,
      budgetServer({
        limit,
        who: memberMe(),
        usage: usageOf(limit, { cost: 100 }),
      }).routes,
    );
    const box = await section();
    await within(box).findByText("$500.00");
    expect(within(box).getByText("정하지 않음")).toBeDefined();
    expect(within(box).queryAllByRole("textbox")).toEqual([]);
    expect(within(box).queryByRole("button", { name: "저장" }) === null).toBe(
      true,
    );
  });

  test("읽기가 403인 사람에게는 절을 그리지 않는다", async () => {
    const { api } = renderAt(
      CARD,
      budgetServer({
        who: memberMe(),
        read: () => apiError(403, "FORBIDDEN", "Forbidden"),
      }).routes,
    );
    await waitFor(() => expect(budgetCalls(api, "GET").length).toBe(1));
    await screen.findByRole("heading", { name: "결제 담당" });
    // While it loads the section stands with its title; refused, it goes.
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "월 예산" }) === null).toBe(
        true,
      ),
    );
  });

  test("예산이 없으면 스스로 하는 일이 꺼져 있다고 세 언어로 말한다", async () => {
    for (const [locale, copy] of [
      ["ko", agentBudgetKo],
      ["en", agentBudgetEn],
      ["ja", agentBudgetJa],
    ] as const) {
      renderAt(CARD, budgetServer().routes, locale);
      const box = await section(copy["agentBudget.title"]);
      expect(
        box.querySelector('[data-slot="alert"][data-variant="default"]')
          ?.textContent,
        locale,
      ).toBe(copy["agentBudget.none"]);
      cleanup();
    }
    const limit = { cost_usd: 1, tokens: null };
    renderAt(CARD, budgetServer({ limit }).routes);
    const box = await section();
    expect(box.textContent).not.toContain(NONE);
  });

  test("저장은 두 값과 읽은 revision, Idempotency-Key를 보내고 영수증을 남겼다고 알린다", async () => {
    const user = await setupUser();
    const { api } = renderAt(CARD, budgetServer().routes);
    const box = await section();
    await user.type(within(box).getByRole("textbox", { name: COST }), "25.5");
    await user.click(within(box).getByRole("button", { name: "저장" }));
    expect(await said(box, "notice")).toBe(
      "월 예산을 저장했습니다. 변경 기록(영수증)을 남겼습니다.",
    );
    const puts = budgetCalls(api, "PUT");
    expect(puts.map((c) => c.body)).toEqual([
      { cost_usd: 25.5, tokens: null, expected_revision: null },
    ]);
    expect(puts[0]?.headers?.get("Idempotency-Key")).toMatch(/^[0-9a-f-]{36}$/);
    // Read back: the state leaves "no budget".
    await waitFor(() =>
      expect(
        box.querySelector('[data-slot="status-text"]')?.parentElement
          ?.textContent,
      ).toBe("예산 상태: 여유 있음"),
    );
  });

  test("저장 중 두 번째 제출은 PUT을 또 보내지 않는다", async () => {
    const user = await setupUser();
    const server = budgetServer();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const put = server.routes[`PUT ${BUDGET}`];
    const { api } = renderAt(CARD, {
      ...server.routes,
      [`PUT ${BUDGET}`]: async (request: Request) => {
        await gate;
        return put(request);
      },
    });
    const box = await section();
    const cost = within(box).getByRole("textbox", { name: COST });
    await user.type(cost, "25.5");
    await user.click(within(box).getByRole("button", { name: "저장" }));
    await user.type(cost, "{Enter}");
    await user.click(within(box).getByRole("button", { name: "저장하는 중…" }));
    release();
    await said(box, "notice");
    expect(budgetCalls(api, "PUT").length).toBe(1);
  });

  test("다른 곳에서 바뀌어 저장이 409면 적은 값을 버리고 새 값을 불러와 알린다", async () => {
    const user = await setupUser();
    const server = budgetServer({ limit: { cost_usd: 66, tokens: null } });
    const { api } = renderAt(CARD, server.routes);
    const box = await section();
    const cost = within(box).getByRole("textbox", {
      name: COST,
    }) as HTMLInputElement;
    server.elsewhere({ cost_usd: 66, tokens: 5000 });
    await user.clear(cost);
    await user.type(cost, "70");
    await user.click(within(box).getByRole("button", { name: "저장" }));
    expect(await said(box, "error")).toBe(
      "다른 곳에서 바뀌었습니다. 새 값을 불러왔습니다.",
    );
    expect(budgetCalls(api, "PUT").map((c) => c.body)).toEqual([
      { cost_usd: 70, tokens: null, expected_revision: "1" },
    ]);
    expect(server.held).toEqual({ cost_usd: 66, tokens: 5000 });
    const tokens = within(box).getByRole("textbox", {
      name: TOKENS,
    }) as HTMLInputElement;
    await waitFor(() => expect(tokens.value).toBe("5000"));
    expect(cost.value).toBe("66");
  });
});

describe("개요의 비용 칸", () => {
  const agentUsage = () => {
    const { since, until } = usagePeriod(7);
    return {
      scope: "agent",
      session_count: 3,
      cost_usd: "0.960000",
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
  const costNote = async () => {
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    const items = within(glance).getAllByRole("listitem");
    const card = items[2]?.querySelector("[data-slot=stat-card]");
    return () => card?.lastElementChild?.textContent;
  };

  test("작은 글에 이번 달 예산의 몇 %인지 덧붙이고, 예산이 없으면 그대로다", async () => {
    const limit = { cost_usd: 100, tokens: 1_000_000 };
    renderAt(`/agents/${AGENT_ID}`, {
      ...budgetServer({
        limit,
        usage: usageOf(limit, { cost: 81.5, tokens: 400_000 }),
      }).routes,
      "GET /v1/usage/summary": () => json(200, agentUsage()),
    });
    const note = await costNote();
    await waitFor(() =>
      expect(note()).toBe(
        "제공업체 청구액과 다를 수 있음 · 이번 달 예산의 81%",
      ),
    );
    cleanup();

    const { api } = renderAt(`/agents/${AGENT_ID}`, {
      ...budgetServer().routes,
      "GET /v1/usage/summary": () => json(200, agentUsage()),
    });
    const plain = await costNote();
    await waitFor(() => expect(budgetCalls(api, "GET").length).toBe(1));
    await waitFor(() => expect(plain()).toBe("제공업체 청구액과 다를 수 있음"));
  });
});
