import { describe, expect, test } from "bun:test";
import {
  type AgentBudgetLimit,
  type AgentBudgetUsage,
  type AgentDetail,
  agentBudgetLimitResponseSchema,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  budgetZeroEn,
  budgetZeroJa,
  budgetZeroKo,
} from "../../i18n/budget-zero.ts";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
} from "../../test-support/fake-api.ts";
import { workAgent } from "../../test-support/fake-work.ts";
import { appHarness } from "../../test-support/render-app.tsx";
import { usagePeriod } from "../usage.tsx";
import {
  budgetPercentOf,
  budgetStateOf,
  budgetTextOf,
  budgetUsdOf,
} from "./budget.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const CARD = `/agents/${AGENT_ID}?tab=card`;
const BUDGET = `/v1/agents/${AGENT_ID}/budget-limit`;
const AMOUNT = "월 예산 (USD)";
const CONVERTED_NOTE = budgetZeroKo["budgetSpend.convertedNote"];

/** This month's account: `billed` and `converted` together are what was spent. */
function usageOf(
  { cost_usd: of }: AgentBudgetLimit,
  figures: {
    billed?: number;
    converted?: number;
    reserved?: number;
    zone?: string;
    shortOf?: 80 | 100;
    /** Absent as from an API older than the field. */
    inWorkspace?: boolean;
  } = {},
): AgentBudgetUsage {
  const { billed = 0, converted = 0, reserved = 0 } = figures;
  const spent = billed + converted;
  return {
    period_start: "2026-12-01",
    time_zone: figures.zone ?? "UTC",
    agent_stop_percent: 80,
    ...(figures.shortOf === undefined
      ? {}
      : { short_of_percent: figures.shortOf }),
    estimated_call_count: 0,
    cost_usd: {
      spent,
      billed,
      converted,
      ...(figures.inWorkspace === undefined
        ? {}
        : { converted_in_workspace: figures.inWorkspace }),
      reserved,
      agent_stopped: spent + reserved >= of * 0.8,
      stopped: spent + reserved >= of,
    },
    tokens: { spent: 0, reserved: 0 },
  };
}

/** The budget routes as the API answers them, around the agent page. */
function budgetServer({
  limit = { cost_usd: 0 },
  usage,
  unpriced = null,
  who = me(),
  read,
  actions,
}: {
  /** What the viewer may do on the agent; a manager's by default. */
  actions?: AgentDetail["actions"];
  limit?: AgentBudgetLimit;
  usage?: AgentBudgetUsage;
  unpriced?: string | null;
  who?: ReturnType<typeof me>;
  read?: () => Response;
} = {}) {
  let held = limit;
  let revision: string | null = limit.cost_usd === 0 ? null : "1";
  let writes = 1;
  const replace = (next: AgentBudgetLimit) => {
    held = next;
    writes += 1;
    revision = `${writes}`;
  };
  return {
    get held() {
      return held;
    },
    elsewhere: replace,
    routes: {
      "GET /v1/auth/me": () => json(200, who),
      ...agentServer({
        ...(actions && { actions }),
        awaitingBudget: () =>
          held.cost_usd === 0 ? { owners: ["정서윤"], more_owners: 0 } : null,
      }).routes,
      [`GET ${BUDGET}`]: () =>
        read?.() ??
        json(200, {
          agent_id: AGENT_ID,
          limit: held,
          revision,
          usage: usage ?? usageOf(held),
          unpriced_model: unpriced,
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

const amountField = (box: HTMLElement) =>
  within(box).getByRole("textbox", { name: AMOUNT }) as HTMLInputElement;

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

const banner = () =>
  document.querySelector<HTMLElement>('[data-status="budget-zero"]');

describe("에이전트 월 예산", () => {
  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    for (const cost_usd of [0, 100]) {
      agentBudgetLimitResponseSchema.parse({
        agent_id: AGENT_ID,
        limit: { cost_usd },
        revision: "1",
        usage: usageOf({ cost_usd }, { billed: 81, converted: 3, reserved: 2 }),
        unpriced_model: "hanbit/small",
      });
    }
  });

  test("상태의 경계: 79%는 여유, 80%와 99%는 스스로 하는 일 멈춤, 100%는 멈춤, 예산 0은 기다리는 중이고 진행 중인 호출과 환산한 비용도 함께 센다", () => {
    const limit = { cost_usd: 100 };
    const at = (billed: number, reserved = 0, converted = 0) =>
      budgetStateOf(limit, usageOf(limit, { billed, reserved, converted }));
    expect([at(79), at(80), at(99), at(100)]).toEqual([
      "ok",
      "own",
      "own",
      "stop",
    ]);
    expect([at(70, 9), at(70, 10), at(90, 10)]).toEqual(["ok", "own", "stop"]);
    expect([at(70, 0, 10), at(0, 0, 100)]).toEqual(["own", "stop"]);
    const zero = { cost_usd: 0 };
    expect(budgetStateOf(zero, usageOf(zero))).toBe("zero");
  });

  test("서버의 micros 정수 비교와 같다: 예산 $5.65에 $4.52는 80%라 스스로 하는 일 멈춤", () => {
    const limit = { cost_usd: 5.65 };
    expect(
      budgetStateOf(limit, usageOf(limit, { billed: 4.52 })),
      "소수 식은 79%라 여유로 읽는다",
    ).toBe("own");
    expect(budgetPercentOf(4.52, 5.65)).toBe(80);
  });

  test("금액은 $와 쉼표를 떼고 센트 두 자리까지 읽고, 빈 칸·음수·세 자리·한도 밖은 받지 않는다", () => {
    expect(
      ["0", "25.5", " $1,200.05 ", "99999999"].map((text) => budgetUsdOf(text)),
    ).toEqual([0, 25.5, 1200.05, 99_999_999]);
    expect(
      ["", "-1", "1.005", "abc", "99999999.01", "1e3"].map((text) =>
        budgetUsdOf(text),
      ),
    ).toEqual([null, null, null, null, null, null]);
    expect([0, 25.5, 0.000001].map(budgetTextOf)).toEqual([
      "0.00",
      "25.50",
      "0.000001",
    ]);
  });

  test("다시 시작하는 때를 예산 시간대로 말한다", async () => {
    const limit = { cost_usd: 100 };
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

  test("상태는 평소와 다를 때만 점과 글로 말하고, 예산 0은 막대 없이 '예산을 기다리는 중'이다", async () => {
    for (const each of [
      { cost_usd: 100, billed: 79, text: null, status: null },
      {
        cost_usd: 100,
        billed: 80,
        text: "스스로 하는 일 멈춤",
        status: "wait",
      },
      { cost_usd: 100, billed: 100, text: "멈춤", status: "failed" },
      { cost_usd: 0, billed: 0, text: "예산을 기다리는 중", status: "wait" },
    ]) {
      const limit = { cost_usd: each.cost_usd };
      renderAt(
        CARD,
        budgetServer({ limit, usage: usageOf(limit, each) }).routes,
      );
      const box = await section();
      const at = `${each.billed}/${each.cost_usd}`;
      expect(box.querySelector('[data-slot="badge"]') === null, at).toBe(true);
      const text = box.querySelector('[data-slot="status-text"]');
      expect(text?.parentElement?.textContent ?? null, at).toBe(
        each.text && `예산 상태: ${each.text}`,
      );
      expect(text?.getAttribute("data-status") ?? null, at).toBe(each.status);
      expect(box.querySelectorAll('[role="meter"]').length > 0, at).toBe(
        each.cost_usd > 0,
      );
      cleanup();
    }
  });

  test("쓴 금액만으로는 보이지 않는 멈춤은 까닭을 말한다: 잡아 둔 금액을 더해 닿았거나, 남은 예산이 한 번 부르기에 모자란 때", async () => {
    const limit = { cost_usd: 20 };
    const held = (percent: number) =>
      `쓴 금액에 진행 중인 호출이 잡아 둔 금액을 더하면 예산의 ${percent}%에 닿아 멈췄습니다.`;
    const short = "남은 예산이 모델을 한 번 부르기에 모자라";
    for (const [figures, state, why] of [
      [{ billed: 12, reserved: 5 }, "스스로 하는 일 멈춤", held(80)],
      [{ billed: 12, reserved: 8 }, "멈춤", held(100)],
      [
        { billed: 12, shortOf: 80 },
        "스스로 하는 일 멈춤",
        `${short} 스스로 하는 일을 멈췄습니다.`,
      ],
      [{ billed: 12, shortOf: 100 }, "멈춤", `${short} 멈췄습니다.`],
      [{ billed: 17 }, "스스로 하는 일 멈춤", null],
      [{ billed: 12, reserved: 1 }, null, null],
    ] as const) {
      renderAt(
        CARD,
        budgetServer({ limit, usage: usageOf(limit, figures) }).routes,
      );
      const { textContent } = await section();
      if (state === null) expect(textContent).not.toContain("예산 상태");
      else expect(textContent).toContain(`예산 상태: ${state}`);
      if (why !== null) expect(textContent).toContain(why);
      else {
        expect(textContent).not.toContain("더하면");
        expect(textContent).not.toContain(short);
      }
      cleanup();
    }
  });

  test("워크스페이스 오너는 쓴 예산과 금액 칸 하나, 절 안의 [저장]을 보고, 토큰 예산은 없고, 위험 구역은 그 아래다", async () => {
    const limit = { cost_usd: 500 };
    renderAt(
      CARD,
      budgetServer({ limit, usage: usageOf(limit, { billed: 405 }) }).routes,
    );
    const box = await section();
    const rows = [
      ...box.querySelectorAll('[data-slot="setting-row"]'),
    ] as HTMLElement[];
    expect(
      rows.map(
        (row) => row.querySelector("label, span.font-medium")?.textContent,
      ),
    ).toEqual(["이번 달 쓴 예산", AMOUNT]);
    expect(rows[0]?.textContent).toContain("$405.00 / $500.00");
    expect(rows[0]?.textContent).toContain("81%");
    expect(amountField(box).value).toBe("500.00");
    expect(box.textContent).not.toContain("토큰");
    expect(within(box).getByRole("button", { name: "저장" })).toBeDefined();
    const zone = await screen.findByRole("region", { name: "위험 구역" });
    expect(
      box.compareDocumentPosition(zone) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  test("워크스페이스에 환산한 비용이 있으면 이 에이전트에 없어도 청구된 비용과 나눠 보이고 무엇인지 설명한다", async () => {
    const limit = { cost_usd: 100 };
    for (const [figures, spent, split] of [
      [
        { billed: 12, converted: 30, inWorkspace: true },
        "$42.00",
        "청구된 비용 $12.00 · 환산한 비용 $30.00",
      ],
      [
        { billed: 12, inWorkspace: true },
        "$12.00",
        "청구된 비용 $12.00 · 환산한 비용 $0.00",
      ],
      [{ billed: 12, inWorkspace: false }, "$12.00", null],
      // An older API does not say, so this agent's own cost decides.
      [
        { billed: 12, converted: 30 },
        "$42.00",
        "청구된 비용 $12.00 · 환산한 비용 $30.00",
      ],
      [{ billed: 12 }, "$12.00", null],
    ] as const) {
      renderAt(
        CARD,
        budgetServer({ limit, usage: usageOf(limit, figures) }).routes,
      );
      const { textContent } = await section();
      expect(textContent).toContain(`${spent} / $100.00`);
      if (split === null) {
        expect(textContent).not.toContain("청구된 비용");
        expect(textContent).not.toContain(CONVERTED_NOTE);
      } else {
        expect(textContent).toContain(split);
        expect(textContent).toContain(CONVERTED_NOTE);
      }
      cleanup();
    }
  });

  test("모델에 단가가 없으면 예산에서 빠지지 않는다고 세 언어로 말하고, 단가를 적는 곳은 오너에게만 연다", async () => {
    const limit = { cost_usd: 10 };
    const unpriced = "hanbit/hanbit-internal-small";
    for (const [locale, copy, title] of [
      ["ko", budgetZeroKo, "월 예산"],
      ["en", budgetZeroEn, "Monthly budget"],
      ["ja", budgetZeroJa, "月間予算"],
    ] as const) {
      renderAt(CARD, budgetServer({ limit, unpriced }).routes, locale);
      const box = await section(title);
      expect(box.textContent, locale).toContain(
        `${unpriced}${copy["budgetSpend.unpriced"]}`,
      );
      expect(
        within(box)
          .getByRole("link", { name: copy["budgetSpend.setRates"] })
          .getAttribute("href"),
        locale,
      ).toBe("/settings/workspace/model-connections#unpriced-models");
      cleanup();
    }
    renderAt(CARD, budgetServer({ limit, unpriced, who: memberMe() }).routes);
    const box = await section();
    expect(box.textContent).toContain(unpriced);
    expect(within(box).queryAllByRole("link")).toEqual([]);
    cleanup();

    renderAt(CARD, budgetServer({ limit }).routes);
    expect((await section()).textContent).not.toContain(
      budgetZeroKo["budgetSpend.unpriced"],
    );
  });

  test("정할 권한이 없는 에이전트 관리자에게는 예산이 값으로만 보이고 입력 칸과 [저장]이 없다", async () => {
    const limit = { cost_usd: 500 };
    renderAt(
      CARD,
      budgetServer({
        limit,
        who: memberMe(),
        usage: usageOf(limit, { billed: 100 }),
      }).routes,
    );
    const box = await section();
    await within(box).findByText("$500.00");
    expect(within(box).queryAllByRole("textbox")).toEqual([]);
    expect(within(box).queryByRole("button", { name: "저장" }) === null).toBe(
      true,
    );
  });

  test("[저장]은 구역 제목 줄에 있고, 저장하지 않은 변경이 있는지는 글로 말하지 않으며, 칸에서 Enter로도 저장한다", async () => {
    const user = await setupUser();
    const { api } = renderAt(
      CARD,
      budgetServer({ limit: { cost_usd: 100 } }).routes,
    );
    const box = await section();
    const save = await within(box).findByRole("button", { name: "저장" });
    const title = within(box).getByRole("heading", { name: "월 예산" });
    expect(title.parentElement?.parentElement?.contains(save)).toBe(true);
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(box.textContent).not.toContain("저장하지 않은");
    await user.clear(amountField(box));
    await user.type(amountField(box), "120");
    expect(save.getAttribute("aria-disabled")).toBeNull();
    expect(box.textContent).not.toContain("저장하지 않은");
    await user.keyboard("{Enter}");
    await said(box, "notice");
    expect(budgetCalls(api, "PUT").map((call) => call.body)).toEqual([
      { cost_usd: 120, expected_revision: "1" },
    ]);
  });

  test("설정 탭의 목차는 구역을 화면의 차례로 잇고, 누르면 그 구역으로 가며, 볼 수 없는 구역은 빠진다", async () => {
    const all = [
      "기본",
      "실행 격리 수준",
      "에이전트 지침",
      "스킬",
      "Docker",
      "패키지 받기",
      "변경 이력",
      "월 예산",
      "위험 구역",
    ];
    for (const [server, shown] of [
      [budgetServer(), all],
      [
        budgetServer({
          who: memberMe(),
          read: () => apiError(403, "FORBIDDEN", "Forbidden"),
        }),
        all.filter((name) => name !== "월 예산"),
      ],
    ] as const) {
      renderAt(CARD, server.routes);
      const nav = await screen.findByRole("navigation", {
        name: "이 쪽의 구역",
      });
      const links = () =>
        within(nav).getAllByRole("link") as HTMLAnchorElement[];
      await waitFor(() =>
        expect(links().map((link) => link.textContent)).toEqual([...shown]),
      );
      const targets = links().map((link) =>
        document.getElementById(link.getAttribute("href")?.slice(1) ?? ""),
      );
      expect(targets.map((target) => target?.tabIndex)).toEqual(
        shown.map(() => -1),
      );
      for (const [at, target] of targets.entries())
        expect(
          at === 0 ||
            Boolean(
              targets[at - 1]?.compareDocumentPosition(target as Node) ===
                Node.DOCUMENT_POSITION_FOLLOWING,
            ),
          shown[at],
        ).toBe(true);
      const user = await setupUser();
      await user.click(within(nav).getByRole("link", { name: "Docker" }));
      expect(document.activeElement?.id).toBe("set-docker");
      cleanup();
    }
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

  test("0에서 올려 저장하면 금액과 읽은 revision, Idempotency-Key를 보내고, 위의 안내 띠와 '기다리는 중'이 바로 사라진다", async () => {
    const user = await setupUser();
    const { api } = renderAt(CARD, budgetServer().routes);
    const box = await section();
    await waitFor(() => expect(banner() !== null).toBe(true));
    const field = amountField(box);
    expect(field.value).toBe("0.00");
    await user.clear(field);
    await user.type(field, "25.5");
    await user.click(within(box).getByRole("button", { name: "저장" }));
    expect(await said(box, "notice")).toBe(
      "월 예산을 저장했습니다. 변경 기록(영수증)을 남겼습니다.",
    );
    const puts = budgetCalls(api, "PUT");
    expect(puts.map((c) => c.body)).toEqual([
      { cost_usd: 25.5, expected_revision: null },
    ]);
    expect(puts[0]?.headers?.get("Idempotency-Key")).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() =>
      expect(box.querySelector('[data-slot="status-text"]')).toBeNull(),
    );
    await waitFor(() => expect(banner() === null).toBe(true));
  });

  test("$0으로 낮추면 무엇이 멈추는지 먼저 묻고, 취소하면 보내지 않는다", async () => {
    const user = await setupUser();
    const other = workAgent("다른 에이전트", { running: 7 });
    let own = workAgent("결제 담당", { running: 1, waiting: 2 });
    const { api } = renderAt(CARD, {
      ...budgetServer({ limit: { cost_usd: 50 } }).routes,
      "GET /v1/agents": () =>
        json(200, {
          items: [other, { ...own, id: AGENT_ID }],
          next_cursor: null,
        }),
    });
    const box = await section();
    const lower = async () => {
      const field = amountField(box);
      await user.clear(field);
      await user.type(field, "$0");
      await user.click(within(box).getByRole("button", { name: "저장" }));
      return screen.findByRole("dialog", {
        name: "결제 담당의 월 예산을 $0으로 바꿀까요?",
      });
    };
    const asked = await lower();
    expect(asked.textContent).toContain("새 일을 시작하지 않습니다.");
    await waitFor(() =>
      expect(asked.textContent).toContain(
        "지금 열린 세션 3개도 다음 모델 호출부터 멈춥니다.",
      ),
    );
    await user.click(within(asked).getByRole("button", { name: "취소" }));
    expect(budgetCalls(api, "PUT")).toEqual([]);

    own = workAgent("결제 담당");
    const again = await lower();
    await waitFor(() =>
      expect(again.textContent).not.toContain("지금 열린 세션"),
    );
    await user.click(
      within(again).getByRole("button", { name: "$0으로 바꾸기" }),
    );
    await said(box, "notice");
    expect(budgetCalls(api, "PUT").map((c) => c.body)).toEqual([
      { cost_usd: 0, expected_revision: "1" },
    ]);
  });

  test("비운 칸은 '한도 없음'이 아니라 틀린 금액이라 보내지 않고 칸이 까닭을 말한다", async () => {
    const user = await setupUser();
    const { api } = renderAt(
      CARD,
      budgetServer({ limit: { cost_usd: 50 } }).routes,
    );
    const box = await section();
    const field = amountField(box);
    // What a screen reader reads after the field's name.
    const described = () =>
      field
        .getAttribute("aria-describedby")
        ?.split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ");
    const reason =
      "0부터 99,999,999까지의 금액을 적으세요. 센트는 두 자리까지 됩니다.";
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(described()).toContain("0이면 누가 불러도 움직이지 않습니다.");
    await user.clear(field);
    await user.click(within(box).getByRole("button", { name: "저장" }));
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(described()).toContain(reason);
    expect(document.activeElement === field).toBe(true);
    expect(budgetCalls(api, "PUT")).toEqual([]);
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
    const field = amountField(box);
    await user.clear(field);
    await user.type(field, "25.5");
    await user.click(within(box).getByRole("button", { name: "저장" }));
    await user.type(field, "{Enter}");
    await user.click(within(box).getByRole("button", { name: "저장하는 중…" }));
    release();
    await said(box, "notice");
    expect(budgetCalls(api, "PUT").length).toBe(1);
  });

  test("다른 곳에서 바뀌어 저장이 409면 적은 값을 버리고 새 값을 불러와 알린다", async () => {
    const user = await setupUser();
    const server = budgetServer({ limit: { cost_usd: 66 } });
    const { api } = renderAt(CARD, server.routes);
    const box = await section();
    const field = amountField(box);
    server.elsewhere({ cost_usd: 90 });
    await user.clear(field);
    await user.type(field, "70");
    await user.click(within(box).getByRole("button", { name: "저장" }));
    expect(await said(box, "error")).toBe(
      "다른 곳에서 바뀌었습니다. 새 값을 불러왔습니다.",
    );
    expect(budgetCalls(api, "PUT").map((c) => c.body)).toEqual([
      { cost_usd: 70, expected_revision: "1" },
    ]);
    expect(server.held).toEqual({ cost_usd: 90 });
    await waitFor(() => expect(field.value).toBe("90.00"));
  });

  test("적는 동안 새 값을 다시 읽어도 적기 시작한 때의 revision으로 보내, 남의 값을 모르고 덮지 않는다", async () => {
    const user = await setupUser();
    const server = budgetServer({ limit: { cost_usd: 66 } });
    const { api, services } = renderAt(CARD, server.routes);
    const box = await section();
    const field = amountField(box);
    await user.clear(field);
    await user.type(field, "70");
    server.elsewhere({ cost_usd: 90 });
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect(box.textContent).toContain("/ $90.00"));
    expect(field.value).toBe("70");
    await user.click(within(box).getByRole("button", { name: "저장" }));
    await said(box, "error");
    expect(budgetCalls(api, "PUT").map((c) => c.body)).toEqual([
      { cost_usd: 70, expected_revision: "1" },
    ]);
  });

  test("진행 중인 호출이 잡아 둔 금액은 있을 때만 보인다", async () => {
    const limit = { cost_usd: 100 };
    for (const [reserved, shown] of [
      [2.5, true],
      [0, false],
    ] as const) {
      renderAt(
        CARD,
        budgetServer({ limit, usage: usageOf(limit, { reserved }) }).routes,
      );
      const { textContent } = await section();
      expect(textContent?.includes("잡아 둔 금액"), `${reserved}`).toBe(shown);
      expect(textContent?.includes("잡아 둔 금액 $2.50")).toBe(shown);
      cleanup();
    }
  });
});

describe("예산 0인 에이전트의 화면", () => {
  test("오너는 정하는 곳으로 가는 단추를, 에이전트 관리자와 멤버는 부탁할 오너의 이름을 본다", async () => {
    const at = async (
      who: ReturnType<typeof me>,
      actions?: AgentDetail["actions"],
    ) => {
      renderAt(`/agents/${AGENT_ID}`, {
        ...budgetServer({ who, ...(actions && { actions }) }).routes,
      });
      await waitFor(() => expect(banner() !== null).toBe(true));
      return banner() as HTMLElement;
    };
    const admin = await at(me());
    expect(admin.textContent).toContain(budgetZeroKo["budgetZero.admin"]);
    expect(
      within(admin)
        .getByRole("link", { name: "월 예산 정하기" })
        .getAttribute("href"),
    ).toBe(`/agents/${AGENT_ID}?tab=settings#set-budget`);
    cleanup();

    const own = await at(memberMe());
    await waitFor(() =>
      expect(own.textContent).toBe(
        "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 워크스페이스 오너(정서윤)가 예산을 정하면 움직입니다.",
      ),
    );
    cleanup();

    const member = await at(memberMe(), []);
    await waitFor(() =>
      expect(member.textContent).toBe(
        "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 오너(정서윤)가 예산을 정하면 쓸 수 있습니다.",
      ),
    );
    expect(member.textContent).not.toContain("$");
  });
});

describe("개요의 비용 칸", () => {
  const agentUsage = () => {
    const { since, until } = usagePeriod(30);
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
  const costed = {
    "GET /v1/usage/summary": () => json(200, agentUsage()),
    "GET /v1/usage/agent-costs": () =>
      json(200, {
        since: usagePeriod(30).since,
        items: [{ agent_id: AGENT_ID, cost_micros: 960_000 }],
      }),
  };
  const costNote = async () => {
    const glance = await screen.findByRole("list", { name: "에이전트 현황" });
    const items = within(glance).getAllByRole("listitem");
    const card = items[2]?.querySelector("[data-slot=stat-card]");
    return () => card?.lastElementChild?.textContent;
  };

  test("작은 글에 이번 달 예산의 몇 %인지 덧붙이고, 예산이 0이면 그대로다", async () => {
    const limit = { cost_usd: 100 };
    renderAt(`/agents/${AGENT_ID}`, {
      ...budgetServer({ limit, usage: usageOf(limit, { billed: 81.5 }) })
        .routes,
      ...costed,
    });
    const note = await costNote();
    await waitFor(() =>
      expect(note()).toBe("세션 3개와 대화 · 이번 달 예산의 81%"),
    );
    cleanup();

    const { api } = renderAt(`/agents/${AGENT_ID}`, {
      ...budgetServer().routes,
      ...costed,
    });
    const plain = await costNote();
    await waitFor(() => expect(budgetCalls(api, "GET").length).toBe(1));
    await waitFor(() => expect(plain()).toBe("세션 3개와 대화"));
  });
});
