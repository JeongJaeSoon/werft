import { describe, expect, test } from "bun:test";
import {
  putTeamBudgetLimitResponseSchema,
  type TeamBudgetLimit,
  type TeamBudgetUsage,
  type TeamDetail,
  teamBudgetLimitResponseSchema,
  teamDetailSchema,
} from "@werft-ai/contracts";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import {
  teamBudgetEn,
  teamBudgetJa,
  teamBudgetKo,
} from "../i18n/team-budget.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const TEAM_ID = "9e0f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b";
const PAGE = `/members/teams/${TEAM_ID}`;
const BUDGET = `/v1/teams/${TEAM_ID}/budget-limit`;
const AT = "2026-10-11T00:00:00.000Z";
const COST = "월 비용 한도 (USD)";
const TOKENS = "월 토큰 한도 (개)";
const NONE_WARNING =
  "한도가 없어 이 팀 에이전트가 스스로 하는 작업은 실행되지 않습니다. 비용이나 토큰 한도를 하나 이상 정하면 실행됩니다.";
const SAVED = "팀 월 예산 한도를 저장했습니다. 변경 기록(영수증)을 남겼습니다.";

const team: TeamDetail = {
  id: TEAM_ID,
  workspace_id: WORKSPACE_ID,
  name: "결제팀",
  member_count: 0,
  created_by: USER_ID,
  created_at: AT,
  revision: 1,
  members: [],
};

/** Nothing spent this month; a part with a limit is judged, one without is not. */
function usageOf(
  limit: TeamBudgetLimit,
  usage: Partial<TeamBudgetUsage> = {},
): TeamBudgetUsage {
  const part = (limited: boolean) => ({
    spent: 0,
    reserved: 0,
    agent_stopped: limited ? false : null,
  });
  return {
    period_start: "2026-12-01",
    agent_stop_percent: 80,
    estimated_call_count: 0,
    cost_usd: part(limit.cost_usd !== null),
    tokens: part(limit.tokens !== null),
    ...usage,
  };
}

/** The budget-limit routes as the real ones answer, with the team page around them. */
function budgetServer({
  limit = { cost_usd: null, tokens: null },
  usage,
  who = me(),
  read,
  write,
  receipt = true,
  legacy = false,
}: {
  limit?: TeamBudgetLimit;
  usage?: TeamBudgetUsage;
  who?: ReturnType<typeof me>;
  /** Undefined answers with the held limit. */
  read?: () => Response | undefined;
  write?: () => Response | Promise<Response>;
  receipt?: boolean;
  /** An API from before revisions: none read, expected_revision ignored. */
  legacy?: boolean;
} = {}) {
  let held = limit;
  let writes = 1;
  const revisionOf = (next: TeamBudgetLimit) =>
    next.cost_usd === null && next.tokens === null ? null : `${writes}`;
  let revision = revisionOf(held);
  const replace = (next: TeamBudgetLimit) => {
    held = next;
    writes += 1;
    revision = revisionOf(next);
  };
  const answer = () => ({
    team_id: TEAM_ID,
    limit: held,
    ...(legacy ? {} : { revision }),
  });
  return {
    get held() {
      return held;
    },
    /** Another tab or admin saves after this page read. */
    elsewhere: replace,
    routes: {
      "GET /v1/auth/me": () => json(200, who),
      [`GET /v1/teams/${TEAM_ID}`]: () => json(200, team),
      [`GET ${BUDGET}`]: () =>
        read?.() ??
        json(200, {
          ...answer(),
          ...(legacy ? {} : { usage: usage ?? usageOf(held) }),
        }),
      [`PUT ${BUDGET}`]: async (request: Request) => {
        if (write) return write();
        const { expected_revision, ...sent } = (await request.json()) as {
          expected_revision?: string | null;
        } & TeamBudgetLimit;
        if (
          !legacy &&
          expected_revision !== undefined &&
          expected_revision !== revision
        ) {
          return apiError(409, "REVISION_CONFLICT", "changed");
        }
        replace(sent);
        return json(200, {
          ...answer(),
          receipt_id: receipt ? RECEIPT_ID : null,
        });
      },
    },
  };
}

const section = async () =>
  (
    await screen.findByRole("heading", { level: 3, name: "월 예산 한도" })
  ).closest("section") as HTMLElement;

/** The section once the limit has been read and its fields drawn. */
async function loaded() {
  await screen.findByRole("textbox", { name: COST });
  return section();
}

const field = (name: string) =>
  screen.getByRole("textbox", { name }) as HTMLInputElement;

const budgetCalls = (
  api: { calls: { method: string; path: string; body: unknown }[] },
  method: string,
) => api.calls.filter((c) => c.method === method && c.path === BUDGET);

// The toast's region mounts empty and is filled a beat later.
async function toastSaid(): Promise<string> {
  const region = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-slot="toast"]');
    expect(found === null).toBe(false);
    return found as HTMLElement;
  });
  await waitFor(() => expect(region.textContent).not.toBe(""));
  return region.textContent ?? "";
}

describe("팀 월 예산 한도", () => {
  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    expect(teamDetailSchema.parse(team)).toEqual(team);
    for (const limit of [
      { cost_usd: null, tokens: null },
      { cost_usd: 50, tokens: null },
      { cost_usd: null, tokens: 1_000_000 },
      { cost_usd: 50.5, tokens: 1_000_000 },
    ]) {
      teamBudgetLimitResponseSchema.parse({
        team_id: TEAM_ID,
        limit,
        revision: "1",
        usage: usageOf(limit),
      });
      putTeamBudgetLimitResponseSchema.parse({
        team_id: TEAM_ID,
        limit,
        revision: "2",
        receipt_id: RECEIPT_ID,
      });
    }
  });

  test("어드민의 팀 상세에는 월 예산 한도 칸과 저장 버튼이 있다", async () => {
    renderAt(PAGE, budgetServer().routes);
    const box = await loaded();
    expect(within(box).getByRole("textbox", { name: COST })).toBeDefined();
    expect(within(box).getByRole("textbox", { name: TOKENS })).toBeDefined();
    expect(within(box).getByRole("button", { name: "저장" })).toBeDefined();
  });

  test("관리 권한이 없는 구성원의 팀 상세에는 예산 칸이 없고 예산 한도를 묻지 않는다", async () => {
    const { api } = renderAt(PAGE, budgetServer({ who: memberMe() }).routes);
    await screen.findByRole("heading", { level: 2, name: "결제팀" });
    expect(screen.queryByRole("heading", { name: "월 예산 한도" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: COST })).toBeNull();
    expect(budgetCalls(api, "GET")).toHaveLength(0);
  });

  test("읽기가 403이면 팀 관리 권한이 없다고 말하고 칸을 그리지 않는다", async () => {
    renderAt(
      PAGE,
      budgetServer({
        read: () => apiError(403, "FORBIDDEN", "Forbidden"),
      }).routes,
    );
    const box = await section();
    const alert = await within(box).findByRole("alert");
    expect(alert.textContent).toContain("팀 관리");
    expect(within(box).queryByRole("textbox")).toBeNull();
    expect(within(box).queryByRole("button", { name: "저장" })).toBeNull();
  });

  test("저장이 403으로 거절되면 오류 알림으로 권한 문구를 말하고 적은 값은 남긴다", async () => {
    const user = await setupUser();
    renderAt(
      PAGE,
      budgetServer({
        write: () => apiError(403, "FORBIDDEN", "Forbidden"),
      }).routes,
    );
    const box = await loaded();
    await user.type(field(COST), "50");
    await user.click(within(box).getByRole("button", { name: "저장" }));
    expect(await toastSaid()).toContain("팀 관리");
    expect(field(COST).value).toBe("50");
    expect(screen.getByText("저장하지 않은 변경이 있습니다.")).toBeDefined();
  });

  test("한도 없음, 비용만, 토큰만, 둘 다의 네 경우를 상태 한 줄과 칸 값으로 보인다", async () => {
    const cases: {
      limit: TeamBudgetLimit;
      state: string;
      cost: string;
      tokens: string;
      warned: boolean;
    }[] = [
      {
        limit: { cost_usd: null, tokens: null },
        state: "한도 없음",
        cost: "",
        tokens: "",
        warned: true,
      },
      {
        limit: { cost_usd: 50, tokens: null },
        state: "비용 한도만",
        cost: "50",
        tokens: "",
        warned: false,
      },
      {
        limit: { cost_usd: null, tokens: 1_000_000 },
        state: "토큰 한도만",
        cost: "",
        tokens: "1000000",
        warned: false,
      },
      {
        limit: { cost_usd: 50.5, tokens: 1_000_000 },
        state: "비용·토큰 한도",
        cost: "50.5",
        tokens: "1000000",
        warned: false,
      },
    ];
    for (const each of cases) {
      renderAt(PAGE, budgetServer({ limit: each.limit }).routes);
      const box = await loaded();
      const status = await waitFor(() => {
        const found = box.querySelector('[data-slot="status-text"]');
        expect(found === null).toBe(false);
        return found as HTMLElement;
      });
      expect(status.textContent, each.state).toBe(each.state);
      expect(field(COST).value, each.state).toBe(each.cost);
      expect(field(TOKENS).value, each.state).toBe(each.tokens);
      expect(field(COST).placeholder).toBe("한도 없음");
      expect(within(box).queryByText(NONE_WARNING) !== null, each.state).toBe(
        each.warned,
      );
      // Unmounts the page and its toasts before the next case.
      cleanup();
    }
  });

  test("네 경우 모두 저장하면 두 값을 그대로 보내고, 다시 읽은 값을 보이며 영수증을 남겼다고 알린다", async () => {
    const cases: {
      from: TeamBudgetLimit;
      cost: string;
      tokens: string;
      sent: TeamBudgetLimit;
      state: string;
    }[] = [
      {
        from: { cost_usd: 50, tokens: 1_000_000 },
        cost: "",
        tokens: "",
        sent: { cost_usd: null, tokens: null },
        state: "한도 없음",
      },
      {
        from: { cost_usd: null, tokens: null },
        cost: "50",
        tokens: "",
        sent: { cost_usd: 50, tokens: null },
        state: "비용 한도만",
      },
      {
        from: { cost_usd: null, tokens: null },
        cost: "",
        tokens: "1000000",
        sent: { cost_usd: null, tokens: 1_000_000 },
        state: "토큰 한도만",
      },
      {
        from: { cost_usd: null, tokens: null },
        cost: "12.345678",
        tokens: "1000000",
        sent: { cost_usd: 12.345678, tokens: 1_000_000 },
        state: "비용·토큰 한도",
      },
    ];
    for (const each of cases) {
      const user = await setupUser();
      const server = budgetServer({ limit: each.from });
      const shown = renderAt(PAGE, server.routes);
      const box = await loaded();
      await user.clear(field(COST));
      if (each.cost) await user.type(field(COST), each.cost);
      await user.clear(field(TOKENS));
      if (each.tokens) await user.type(field(TOKENS), each.tokens);
      const readsBefore = budgetCalls(shown.api, "GET").length;
      await user.click(within(box).getByRole("button", { name: "저장" }));
      expect(await toastSaid(), each.state).toBe(SAVED);
      const puts = budgetCalls(shown.api, "PUT");
      // The revision read: none while there was no limit.
      expect(
        puts.map((c) => c.body),
        each.state,
      ).toEqual([
        {
          ...each.sent,
          expected_revision: each.from.cost_usd === null ? null : "1",
        },
      ]);
      expect(server.held).toEqual(each.sent);
      // Read back from the server after the save.
      await waitFor(() =>
        expect(budgetCalls(shown.api, "GET").length).toBeGreaterThan(
          readsBefore,
        ),
      );
      await waitFor(() =>
        expect(
          box.querySelector('[data-slot="status-text"]')?.textContent,
          each.state,
        ).toBe(each.state),
      );
      expect(field(COST).value).toBe(each.cost);
      expect(field(TOKENS).value).toBe(each.tokens);
      expect(
        within(box).getByText("저장하지 않은 변경이 없습니다."),
      ).toBeDefined();
      // Unmounts the page and its toasts before the next case.
      cleanup();
    }
  });

  test("저장 요청에는 Idempotency-Key 머리글이 붙는다", async () => {
    const user = await setupUser();
    const { api } = renderAt(PAGE, budgetServer().routes);
    const box = await loaded();
    await user.type(field(TOKENS), "10");
    await user.click(within(box).getByRole("button", { name: "저장" }));
    await toastSaid();
    const [put] = budgetCalls(api, "PUT") as unknown as {
      headers: Headers;
    }[];
    expect(put?.headers.get("Idempotency-Key")).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("서버가 영수증 없이 답하면 이미 같은 값이라 바꾸지 않았다고 알린다", async () => {
    const user = await setupUser();
    renderAt(PAGE, budgetServer({ receipt: false }).routes);
    const box = await loaded();
    await user.type(field(COST), "50");
    await user.click(within(box).getByRole("button", { name: "저장" }));
    expect(await toastSaid()).toBe(
      "한도가 이미 같은 값이라 바꾸지 않았습니다.",
    );
  });

  test("설명에 에이전트가 스스로 하는 작업은 한도의 80%에서 멈춘다는 안내가 있다", async () => {
    renderAt(
      PAGE,
      budgetServer({ limit: { cost_usd: 50, tokens: null } }).routes,
    );
    const box = await loaded();
    expect(
      within(box).getByText(
        "이 팀 에이전트가 스스로 하는 작업(사람이나 API 키가 시키지 않은 작업)에 쓰는 한 달 한도입니다. 달은 UTC 기준으로 나눕니다. 그런 작업은 한도의 80%에 이르면 멈춥니다.",
      ),
    ).toBeDefined();
  });

  test("잘못된 값은 보내지 않고 칸 아래에서 말하며 첫 잘못된 칸으로 포커스를 옮긴다", async () => {
    const cases: {
      cost: string;
      tokens: string;
      costError: boolean;
      tokensError: boolean;
    }[] = [
      { cost: "-1", tokens: "", costError: true, tokensError: false },
      { cost: "1.1234567", tokens: "", costError: true, tokensError: false },
      { cost: "100000000", tokens: "", costError: true, tokensError: false },
      { cost: "", tokens: "1.5", costError: false, tokensError: true },
      {
        cost: "abc",
        tokens: "9007199254740992",
        costError: true,
        tokensError: true,
      },
    ];
    for (const each of cases) {
      const user = await setupUser();
      const shown = renderAt(PAGE, budgetServer().routes);
      const box = await loaded();
      if (each.cost) await user.type(field(COST), each.cost);
      if (each.tokens) await user.type(field(TOKENS), each.tokens);
      await user.click(within(box).getByRole("button", { name: "저장" }));
      const costError = within(box).queryByText(
        "0부터 99,999,999까지의 금액을 소수 여섯째 자리까지 적으세요.",
      );
      const tokensError = within(box).queryByText(
        "0부터 9,007,199,254,740,991까지의 정수를 적으세요.",
      );
      const label = `${each.cost}/${each.tokens}`;
      expect(costError !== null, label).toBe(each.costError);
      expect(tokensError !== null, label).toBe(each.tokensError);
      expect(field(COST).getAttribute("aria-invalid"), label).toBe(
        each.costError ? "true" : null,
      );
      const first = each.costError ? COST : TOKENS;
      expect(document.activeElement === field(first), label).toBe(true);
      expect(budgetCalls(shown.api, "PUT"), label).toHaveLength(0);
      // Unmounts the page and its toasts before the next case.
      cleanup();
    }
  });

  test("바뀐 것이 없으면 저장 버튼은 aria-disabled이고 눌러도 보내지 않는다", async () => {
    const user = await setupUser();
    const { api } = renderAt(
      PAGE,
      budgetServer({ limit: { cost_usd: 50, tokens: null } }).routes,
    );
    const box = await loaded();
    const save = within(box).getByRole("button", { name: "저장" });
    expect(save.getAttribute("aria-disabled")).toBe("true");
    await user.click(save);
    expect(budgetCalls(api, "PUT")).toHaveLength(0);
  });

  test("저장하는 동안 버튼은 aria-disabled로 포커스를 지키고 다시 보내지 않는다", async () => {
    const user = await setupUser();
    let answer: (response: Response) => void = () => {};
    const { api } = renderAt(
      PAGE,
      budgetServer({
        write: () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      }).routes,
    );
    const box = await loaded();
    await user.type(field(COST), "50");
    await user.click(within(box).getByRole("button", { name: "저장" }));
    const saving = await within(box).findByRole("button", {
      name: "저장하는 중…",
    });
    expect(saving.getAttribute("aria-disabled")).toBe("true");
    await user.click(saving);
    expect(budgetCalls(api, "PUT")).toHaveLength(1);
    answer(
      json(200, {
        team_id: TEAM_ID,
        limit: { cost_usd: 50, tokens: null },
        revision: "2",
        receipt_id: RECEIPT_ID,
      }),
    );
    expect(await toastSaid()).toBe(SAVED);
  });

  test("키보드만으로 값을 적고 Enter로 저장한다", async () => {
    const user = await setupUser();
    const { api } = renderAt(PAGE, budgetServer().routes);
    await loaded();
    field(COST).focus();
    await user.keyboard("25");
    await user.tab();
    expect(document.activeElement === field(TOKENS)).toBe(true);
    await user.keyboard("500{Enter}");
    expect(await toastSaid()).toBe(SAVED);
    expect(budgetCalls(api, "PUT").map((c) => c.body)).toEqual([
      { cost_usd: 25, tokens: 500, expected_revision: null },
    ]);
  });

  test("다른 곳에서 바뀌어 저장이 409면 세 언어로 알리고, 적은 값을 버린 채 다시 읽은 값을 칸에 보인다", async () => {
    for (const [locale, copy] of [
      ["ko", teamBudgetKo],
      ["en", teamBudgetEn],
      ["ja", teamBudgetJa],
    ] as const) {
      const user = await setupUser();
      const server = budgetServer({ limit: { cost_usd: 66, tokens: null } });
      const shown = renderAt(PAGE, server.routes, locale);
      const cost = (await screen.findByRole("textbox", {
        name: copy["teamBudget.cost.label"],
      })) as HTMLInputElement;
      const box = cost.closest("section") as HTMLElement;
      // Tab B saves a token limit after this tab read {66, none}.
      server.elsewhere({ cost_usd: 66, tokens: 5000 });
      await user.clear(cost);
      await user.type(cost, "70");
      await user.click(
        box.querySelector('button[type="submit"]') as HTMLElement,
      );
      expect(await toastSaid(), locale).toContain(copy["teamBudget.conflict"]);
      expect(
        budgetCalls(shown.api, "PUT").map((c) => c.body),
        locale,
      ).toEqual([{ cost_usd: 70, tokens: null, expected_revision: "1" }]);
      expect(server.held, locale).toEqual({ cost_usd: 66, tokens: 5000 });
      const tokens = within(box).getByRole("textbox", {
        name: copy["teamBudget.tokens.label"],
      }) as HTMLInputElement;
      await waitFor(() => expect(tokens.value, locale).toBe("5000"));
      expect(cost.value, locale).toBe("66");
      expect(within(box).getByText(copy["teamBudget.clean"])).toBeDefined();
      // Unmounts the page and its toasts before the next locale.
      cleanup();
    }
  });

  test("적는 중에 탭으로 돌아와 다시 읽어 revision이 바뀌면, 저장은 적기 시작할 때의 revision을 보내 409로 거절되고 세 언어로 알린다", async () => {
    for (const [locale, copy] of [
      ["ko", teamBudgetKo],
      ["en", teamBudgetEn],
      ["ja", teamBudgetJa],
    ] as const) {
      const user = await setupUser();
      const server = budgetServer({ limit: { cost_usd: 66, tokens: null } });
      const shown = renderAt(PAGE, server.routes, locale);
      const cost = (await screen.findByRole("textbox", {
        name: copy["teamBudget.cost.label"],
      })) as HTMLInputElement;
      const box = cost.closest("section") as HTMLElement;
      // Tab A types 70 over revision 1 and does not save yet.
      await user.clear(cost);
      await user.type(cost, "70");
      // Tab B saves 80; coming back to tab A reads revision 2.
      server.elsewhere({ cost_usd: 80, tokens: null });
      const reads = budgetCalls(shown.api, "GET").length;
      window.dispatchEvent(new Event("visibilitychange"));
      await waitFor(() =>
        expect(budgetCalls(shown.api, "GET").length, locale).toBe(reads + 1),
      );
      // The draft stays as typed: 80 was never shown here.
      expect(cost.value, locale).toBe("70");
      await user.click(
        box.querySelector('button[type="submit"]') as HTMLElement,
      );
      expect(await toastSaid(), locale).toContain(copy["teamBudget.conflict"]);
      expect(
        budgetCalls(shown.api, "PUT").map((c) => c.body),
        locale,
      ).toEqual([{ cost_usd: 70, tokens: null, expected_revision: "1" }]);
      expect(server.held, locale).toEqual({ cost_usd: 80, tokens: null });
      await waitFor(() => expect(cost.value, locale).toBe("80"));
      cleanup();
    }
  });

  test("옛 API가 revision 없이 답하면 expected_revision 없이 지금처럼 보낸다", async () => {
    const user = await setupUser();
    // An older answer misses a field the contract has: production warns.
    const { api } = renderAt(
      PAGE,
      budgetServer({ limit: { cost_usd: 66, tokens: null }, legacy: true })
        .routes,
      "ko",
      "warn",
    );
    const box = await loaded();
    await user.clear(field(COST));
    await user.type(field(COST), "70");
    await user.click(within(box).getByRole("button", { name: "저장" }));
    expect(await toastSaid()).toBe(SAVED);
    const bodies = budgetCalls(api, "PUT").map((c) => c.body);
    expect(bodies).toEqual([{ cost_usd: 70, tokens: null }]);
    expect(Object.keys(bodies[0] as object).includes("expected_revision")).toBe(
      false,
    );
  });

  test("예산 한도를 읽는 동안 칸 자리에 불러오는 중 상태를 두고 칸과 저장 버튼은 그리지 않는다", async () => {
    renderAt(
      PAGE,
      budgetServer({
        read: () => new Promise<Response>(() => {}) as unknown as Response,
      }).routes,
    );
    const box = await section();
    expect(within(box).getByRole("status").textContent).toBe(
      "불러오는 중입니다",
    );
    expect(within(box).queryByRole("textbox")).toBeNull();
    expect(within(box).queryByRole("button", { name: "저장" })).toBeNull();
  });

  test("읽기에 실패하면 다시 시도를 보이고, 누르면 다시 읽어 칸을 그린다", async () => {
    const user = await setupUser();
    let fail = true;
    renderAt(
      PAGE,
      budgetServer({
        read: () =>
          fail ? apiError(503, "UNAVAILABLE", "Unavailable") : undefined,
      }).routes,
    );
    const box = await section();
    const retry = await within(box).findByRole("button", { name: "다시 시도" });
    expect(within(box).queryByRole("textbox")).toBeNull();
    fail = false;
    await user.click(retry);
    expect(
      await within(box).findByRole("textbox", { name: COST }),
    ).toBeDefined();
  });
});

const usageLines = (box: HTMLElement, part: "cost_usd" | "tokens") =>
  Array.from(
    box.querySelectorAll<HTMLElement>(
      `[data-slot="team-budget-usage"][data-part="${part}"] p`,
    ),
  ).map((line) => line.textContent);

const HUNDRED = { cost_usd: 100, tokens: null };

describe("팀 월 예산 이번 달 쓴 양", () => {
  test("예산의 달 시간대가 UTC가 아니면 설명과 쓴 양 기간이 세 언어로 그 시간대 이름을 말하고, UTC면 옛 글 그대로다", async () => {
    for (const [locale, copy, description, period] of [
      [
        "ko",
        teamBudgetKo,
        "이 팀 에이전트가 스스로 하는 작업(사람이나 API 키가 시키지 않은 작업)에 쓰는 한 달 한도입니다. 달은 Asia/Seoul 기준으로 나눕니다.",
        "쓴 양은 2026-12-01(Asia/Seoul)부터 이번 달에 쓴 것입니다.",
      ],
      [
        "en",
        teamBudgetEn,
        "The monthly limit for the work this team's agents do on their own (work no person or API key asked for). Months are cut in Asia/Seoul.",
        "Usage is this month's, from 2026-12-01 (Asia/Seoul).",
      ],
      [
        "ja",
        teamBudgetJa,
        "このチームのエージェントが自ら行う作業(人や API キーが頼んでいない作業)に使う月間の上限です。月は Asia/Seoul で区切ります。",
        "使用量は 2026-12-01(Asia/Seoul)からの今月分です。",
      ],
    ] as const) {
      renderAt(
        PAGE,
        budgetServer({
          limit: HUNDRED,
          usage: usageOf(HUNDRED, { time_zone: "Asia/Seoul" }),
        }).routes,
        locale,
      );
      const cost = await screen.findByRole("textbox", {
        name: copy["teamBudget.cost.label"],
      });
      const text = cost.closest("section")?.textContent ?? "";
      expect(text, locale).toContain(description);
      expect(text, locale).toContain(period);
      expect(text, locale).not.toContain("UTC");
      cleanup();
    }
    renderAt(
      PAGE,
      budgetServer({
        limit: HUNDRED,
        usage: usageOf(HUNDRED, { time_zone: "UTC" }),
      }).routes,
    );
    const box = await loaded();
    expect(
      within(box).getByText(
        "이 팀 에이전트가 스스로 하는 작업(사람이나 API 키가 시키지 않은 작업)에 쓰는 한 달 한도입니다. 달은 UTC 기준으로 나눕니다. 그런 작업은 한도의 80%에 이르면 멈춥니다.",
      ),
    ).toBeDefined();
    expect(
      within(box).getByText(
        "쓴 양은 2026-12-01(UTC)부터 이번 달에 쓴 것입니다.",
      ),
    ).toBeDefined();
  });

  test("한도 $100에 $83.20을 쓰면 83%와 80%에서 멈췄다는 문구를 보인다", async () => {
    renderAt(
      PAGE,
      budgetServer({
        limit: HUNDRED,
        usage: usageOf(HUNDRED, {
          estimated_call_count: 1,
          cost_usd: { spent: 83.2, reserved: 0, agent_stopped: true },
          tokens: { spent: 1050, reserved: 0, agent_stopped: null },
        }),
      }).routes,
    );
    const box = await loaded();
    expect(usageLines(box, "cost_usd")).toEqual([
      "이번 달 쓴 양: $83.20 · 한도의 83%",
      "한도의 80%에 이르러 에이전트가 스스로 하는 작업이 멈췄습니다",
    ]);
    // Said in words beside the dot, not by its colour alone.
    expect(
      box.querySelector('[data-slot="status-text"][data-status="failed"]')
        ?.textContent,
    ).toBe("한도의 80%에 이르러 에이전트가 스스로 하는 작업이 멈췄습니다");
    // No limit on tokens: what was spent, nothing more.
    expect(usageLines(box, "tokens")).toEqual(["이번 달 쓴 양: 1,050 토큰"]);
    expect(
      within(box).getByText(
        "쓴 양은 2026-12-01(UTC)부터 이번 달에 쓴 것입니다.",
      ),
    ).toBeDefined();
    expect(
      within(box).getByText(
        "추정 1건 포함: 응답이 사용량을 알리지 않아 추정으로 센 호출입니다.",
      ),
    ).toBeDefined();
  });

  test("쓴 양만으로는 80% 아래여도 서버가 진행 중 예약까지 세어 멈췄다고 하면 멈춤 문구와 예약 줄을 보인다", async () => {
    renderAt(
      PAGE,
      budgetServer({
        limit: HUNDRED,
        usage: usageOf(HUNDRED, {
          cost_usd: { spent: 70, reserved: 15, agent_stopped: true },
        }),
      }).routes,
    );
    expect(usageLines(await loaded(), "cost_usd")).toEqual([
      "이번 달 쓴 양: $70.00 · 한도의 70%",
      "한도의 80%에 이르러 에이전트가 스스로 하는 작업이 멈췄습니다",
      "멈춤 판정에 진행 중 예약 $15.00 포함",
    ]);
  });

  test("진행 중 예약이 0이면 예약 줄이 없고, 80% 아래면 멈춤 문구도 없다", async () => {
    renderAt(
      PAGE,
      budgetServer({
        limit: HUNDRED,
        usage: usageOf(HUNDRED, {
          cost_usd: { spent: 79.99, reserved: 0, agent_stopped: false },
        }),
      }).routes,
    );
    const box = await loaded();
    expect(usageLines(box, "cost_usd")).toEqual([
      "이번 달 쓴 양: $79.99 · 한도의 79%",
    ]);
    expect(
      box.querySelector('[data-slot="status-text"][data-status="failed"]'),
    ).toBeNull();
  });

  test("한도가 없는 칸은 예약이 있어도 쓴 양만 보이고 %·멈춤·예약 줄이 없다", async () => {
    const none = { cost_usd: null, tokens: null };
    renderAt(
      PAGE,
      budgetServer({
        limit: none,
        usage: usageOf(none, {
          cost_usd: { spent: 12.5, reserved: 3, agent_stopped: null },
          tokens: { spent: 300, reserved: 20, agent_stopped: null },
        }),
      }).routes,
    );
    const box = await loaded();
    expect(usageLines(box, "cost_usd")).toEqual(["이번 달 쓴 양: $12.50"]);
    expect(usageLines(box, "tokens")).toEqual(["이번 달 쓴 양: 300 토큰"]);
  });

  test("한도가 0이면 %를 보이지 않는다", async () => {
    const zero = { cost_usd: 0, tokens: null };
    renderAt(
      PAGE,
      budgetServer({
        limit: zero,
        usage: usageOf(zero, {
          cost_usd: { spent: 0, reserved: 0, agent_stopped: true },
        }),
      }).routes,
    );
    expect(usageLines(await loaded(), "cost_usd")).toEqual([
      "이번 달 쓴 양: $0.00",
      "한도의 80%에 이르러 에이전트가 스스로 하는 작업이 멈췄습니다",
    ]);
  });

  test.each([
    [
      "en",
      "Monthly budget limit",
      "Monthly cost limit (USD)",
      [
        "Used this month: $83.20 · 83% of the limit",
        "Reached 80% of the limit: the work the agents do on their own has stopped",
        "The stop also counts $1.50 held by running calls",
      ],
      [
        "The monthly limit for the work this team's agents do on their own (work no person or API key asked for). Months are cut in UTC. Such work stops at 80% of the limit.",
        "Usage is this month's, from 2026-12-01 (UTC).",
        "Estimated calls included: 2, whose answer did not say what they used.",
      ],
    ],
    [
      "ja",
      "月間予算上限",
      "月間費用上限 (USD)",
      [
        "今月の使用量: $83.20 · 上限の83%",
        "上限の80%に達したため、エージェントが自ら行う作業は止まっています",
        "停止の判定には実行中の予約 $1.50 を含みます",
      ],
      [
        "このチームのエージェントが自ら行う作業(人や API キーが頼んでいない作業)に使う月間の上限です。月は UTC で区切ります。そうした作業は上限の80%に達すると止まります。",
        "使用量は 2026-12-01(UTC)からの今月分です。",
        "推定 2件を含みます: 応答が使用量を示さなかったため推定で数えた呼び出しです。",
      ],
    ],
  ] as const)(
    "%s 문구로 쓴 양·비율·멈춤·예약·추정 줄을 보인다",
    async (locale, heading, costLabel, costLines, texts) => {
      renderAt(
        PAGE,
        budgetServer({
          limit: HUNDRED,
          usage: usageOf(HUNDRED, {
            estimated_call_count: 2,
            cost_usd: { spent: 83.2, reserved: 1.5, agent_stopped: true },
          }),
        }).routes,
        locale,
      );
      await screen.findByRole("textbox", { name: costLabel });
      const box = (
        await screen.findByRole("heading", { level: 3, name: heading })
      ).closest("section") as HTMLElement;
      expect(usageLines(box, "cost_usd")).toEqual([...costLines]);
      for (const text of texts)
        expect(within(box).getByText(text)).toBeDefined();
    },
  );

  test("옛 API가 usage 없이 답하면 쓴 양 줄 없이 한도 칸을 그대로 그린다", async () => {
    // An older answer misses a field the contract has: production warns.
    renderAt(
      PAGE,
      budgetServer({ limit: HUNDRED, legacy: true }).routes,
      "ko",
      "warn",
    );
    const box = await loaded();
    expect(field(COST).value).toBe("100");
    expect(box.querySelector('[data-slot="team-budget-usage"]')).toBeNull();
    expect(within(box).queryByText(/이번 달 쓴 양/)).toBeNull();
  });

  test("360px에서도 쓴 양과 멈춤 문구를 같은 내용으로 그린다", async () => {
    setViewport({ width: 360, height: 800 });
    try {
      await narrow();
    } finally {
      setViewport({ width: 1024, height: 768 });
    }
  });
});

async function narrow() {
  renderAt(
    PAGE,
    budgetServer({
      limit: HUNDRED,
      usage: usageOf(HUNDRED, {
        cost_usd: { spent: 83.2, reserved: 0, agent_stopped: true },
      }),
    }).routes,
  );
  const box = await loaded();
  expect(window.innerWidth).toBe(360);
  expect(usageLines(box, "cost_usd")).toEqual([
    "이번 달 쓴 양: $83.20 · 한도의 83%",
    "한도의 80%에 이르러 에이전트가 스스로 하는 작업이 멈췄습니다",
  ]);
  // The stop line wraps at a narrow width instead of running off the page.
  expect(
    box
      .querySelector('[data-slot="status-text"][data-status="failed"]')
      ?.className.includes("whitespace-normal"),
  ).toBe(true);
}
